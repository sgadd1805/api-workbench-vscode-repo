'use strict';
// API Workbench: Record Audio. VS Code webviews aren't given the microphone, so the recording is made by
// ffmpeg (or sox's rec, on macOS and Linux) run from the extension host, into a file the user picks. A status
// bar item shows the time and a wave of the sound, and stops it. Stopping asks the tool to finish the file (ffmpeg: q on stdin, rec:
// SIGINT), so its header is complete; one that doesn't exit within STOP_GRACE_MS is killed.
// On macOS the first recording makes the system ask whether VS Code may use the microphone.
const fs = require('fs');
const path = require('path');
const { spawn: nodeSpawn, execFile: nodeExecFile } = require('child_process');
const { levelReader, tailLevels } = require('./soundlevel');
const { clock, sentence, lastLine, revealLabel, defaultFolder, saveTarget } = require('./audiofiles');

const CONTEXT_KEY = 'apiWorkbench.recording';
const STOP_GRACE_MS = 5000;

// Where package managers install, for a VS Code whose PATH leaves them out.
const EXTRA_DIRS = { darwin: ['/opt/homebrew/bin', '/usr/local/bin', '/opt/local/bin'], linux: ['/usr/local/bin', '/usr/bin', '/snap/bin'] };
const INSTALL = { darwin: 'brew install ffmpeg', linux: 'sudo apt install ffmpeg', win32: 'winget install ffmpeg' };

function isExecutable(file, platform) {
  try {
    if (!fs.statSync(file).isFile()) return false;
    if (platform !== 'win32') fs.accessSync(file, fs.constants.X_OK);
    return true;
  } catch { return false; }
}

// → the full path of a program on PATH (or in EXTRA_DIRS), or null.
function findExecutable(name, { env = process.env, platform = process.platform, isFile = isExecutable } = {}) {
  const p = platform === 'win32' ? path.win32 : path.posix;
  const dirs = [...(env.PATH || env.Path || '').split(platform === 'win32' ? ';' : ':'), ...(EXTRA_DIRS[platform] || [])].filter(Boolean);
  const names = platform === 'win32' ? [`${name}.exe`] : [name];
  for (const dir of dirs) for (const n of names) { const file = p.join(dir, n); if (isFile(file, platform)) return file; }
  return null;
}

// → { name: 'ffmpeg' | 'rec', file } or null. sox's rec only on macOS and Linux: on Windows it can't be asked
// to finish its file (no SIGINT there), and killing it would leave the WAV header wrong.
function findTool({ env = process.env, platform = process.platform, isFile } = {}) {
  const ffmpeg = findExecutable('ffmpeg', { env, platform, isFile });
  if (ffmpeg) return { name: 'ffmpeg', file: ffmpeg };
  const rec = platform === 'win32' ? null : findExecutable('rec', { env, platform, isFile });
  return rec ? { name: 'rec', file: rec } : null;
}

// ffmpeg's second output, for the wave: the same sound as plain samples on stdout, sent on as soon as they are there
const LEVEL_RATE = 16000;
const LEVELS = ['-ac', '1', '-ar', String(LEVEL_RATE), '-f', 's16le', '-flush_packets', '1', 'pipe:1'];

// The command line that records from `device` (empty: the system default) into `out`. → { args, env }
// Mono at 48 kHz, and a WAV as 16-bit PCM: what Decode Audio Message reads (host/audiomodem.js).
function recordArgs({ tool, platform, device = '', out, env = process.env }) {
  const wav = /\.wav$/i.test(out);
  // PulseAudio would otherwise hand sox its sound two seconds at a time, and the wave would stand still between.
  if (tool === 'rec') return { args: ['-q', '-c', '1', '-r', '48000', ...(wav ? ['-b', '16'] : []), out], env: { PULSE_LATENCY_MSEC: '80', ...env, ...(device && { AUDIODEV: device }) } };
  const input = {
    darwin: ['-f', 'avfoundation', '-i', `:${device || 'default'}`],
    win32: ['-f', 'dshow', '-i', `audio=${device}`],
  }[platform] || ['-f', 'pulse', '-i', device || 'default'];
  return { args: ['-hide_banner', '-loglevel', 'error', '-nostats', '-y', ...input, ...LEVELS, '-ac', '1', '-ar', '48000', ...(wav ? ['-c:a', 'pcm_s16le'] : []), out], env };
}

// The audio devices in `ffmpeg -list_devices true -f dshow -i dummy`'s output, in either of its formats:
//   [dshow @ …] "Microphone (Realtek(R) Audio)" (audio)        (ffmpeg 5 and later)
//   [dshow @ …] DirectShow audio devices  …  [dshow @ …]  "Microphone (Realtek(R) Audio)"   (older)
function parseDshowAudio(text) {
  const names = [];
  let section = null;
  for (const line of String(text).split(/\r?\n/)) {
    if (/DirectShow audio devices/i.test(line)) { section = 'audio'; continue; }
    if (/DirectShow video devices/i.test(line)) { section = 'video'; continue; }
    if (/Alternative name/i.test(line)) continue;
    const m = /"([^"]+)"(?:\s*\(([^)]*)\))?/.exec(line);
    if (!m) continue;
    const audio = m[2] !== undefined ? /audio/.test(m[2]) : section === 'audio';
    if (audio && !names.includes(m[1])) names.push(m[1]);
  }
  return names;
}

// The last WAVE levels as a wave of text, as a status bar item can't hold a picture. Quiet speech is only a few hundredths of full
// scale, so the height goes with the square root.
const WAVE = 12, BLOCKS = '▁▂▃▄▅▆▇█';
const waveText = (levels) => levels.slice(-WAVE).map((l) => BLOCKS[Math.min(7, Math.floor(Math.sqrt(l) * 8))]).join('').padStart(WAVE, BLOCKS[0]);

const elapsed = (ms) => clock(Math.floor(ms / 1000));
const stamp = (d = new Date()) => d.toISOString().slice(0, 19).replace('T', '-').replace(/:/g, '');
const fileSize = (file) => { try { return fs.statSync(file).size; } catch { return 0; } };
// Where to let VS Code use the microphone, for a recording that failed at once.
const MIC_HINT = {
  darwin: ' If macOS didn\'t let VS Code use the microphone, allow it in System Settings → Privacy & Security → Microphone.',
  win32: ' If Windows keeps desktop apps from the microphone, turn on Settings → Privacy & security → Microphone → Let desktop apps access your microphone.',
};

// options: { vscode, onChange(recording), and for tests: spawn, execFile, platform, env, findTool }
// → { start(), stop() → Promise (the file finished), active() }
function createRecorder({ vscode, onChange = () => {}, spawn = nodeSpawn, execFile = nodeExecFile, platform = process.platform, env = process.env, findTool: find = findTool }) {
  let current = null; // the recording under way
  const setContext = (on) => { onChange(on); return Promise.resolve(vscode.commands.executeCommand('setContext', CONTEXT_KEY, on)).catch(() => {}); };
  const device = () => String(vscode.workspace.getConfiguration('apiWorkbench').get('recordingDevice', '') || '').trim();

  function missing() {
    const COPY = 'Copy Install Command';
    const tools = platform === 'win32' ? 'ffmpeg' : 'ffmpeg (or sox)'; // rec isn't used on Windows (findTool)
    Promise.resolve(vscode.window.showErrorMessage(`Recording audio needs ${tools}, which wasn't found on your PATH. `
      + `Install it (${INSTALL[platform] || INSTALL.linux}), then try again.`, COPY))
      .then((c) => c === COPY && vscode.env.clipboard.writeText(INSTALL[platform] || INSTALL.linux));
  }

  // Windows: dshow has no "default" device, so the first microphone ffmpeg lists. → its name, or ''
  const firstDshowDevice = (ffmpeg) => new Promise((resolve) => {
    execFile(ffmpeg, ['-hide_banner', '-list_devices', 'true', '-f', 'dshow', '-i', 'dummy'], { windowsHide: true, timeout: 10000 },
      (_err, stdout, stderr) => resolve(parseDshowAudio(`${stdout || ''}\n${stderr || ''}`)[0] || ''));
  });

  const defaultUri = () => vscode.Uri.file(path.join(defaultFolder(vscode), `recording-${stamp()}.wav`));

  async function start() {
    if (current) { vscode.window.showInformationMessage('API Workbench is already recording. Click the recording time in the status bar to stop.'); return; }
    const tool = find({ env, platform });
    if (!tool) { missing(); return; }
    let dev = device();
    if (tool.name === 'ffmpeg' && platform === 'win32' && !dev) {
      dev = await firstDshowDevice(tool.file);
      if (!dev) { vscode.window.showErrorMessage('ffmpeg found no microphone to record from.'); return; }
    }
    const uri = await vscode.window.showSaveDialog({ title: 'Record Audio', saveLabel: 'Record', defaultUri: defaultUri(), filters: { 'WAV audio': ['wav'] } });
    if (!uri || current) return;
    // No extension: WAV (ffmpeg picks the format from it; with ffmpeg, .m4a, .mp3 or .flac work too).
    const out = await saveTarget(vscode, uri);
    if (!out || current) return;

    const { args, env: childEnv } = recordArgs({ tool: tool.name, platform, device: dev, out, env });
    const rec = { tool: tool.name, file: out, started: Date.now(), stoppedAt: 0, stopping: false, finished: false, stderr: '', levels: [] };
    rec.done = new Promise((resolve) => { rec.resolve = resolve; });
    current = rec;

    rec.item = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 1000);
    rec.item.name = 'API Workbench Recording';
    rec.item.command = 'apiWorkbench.stopRecording';
    rec.item.tooltip = `Recording to ${out}. Click to stop.`;
    rec.item.backgroundColor = new vscode.ThemeColor('statusBarItem.errorBackground');
    // The text changes several times a second: a screen reader gets one that doesn't.
    rec.item.accessibilityInformation = { label: 'Recording audio. Click to stop.', role: 'button' };
    const tick = () => { rec.item.text = `$(record) ${elapsed(Date.now() - rec.started)}${rec.levels.length ? ` ${waveText(rec.levels)}` : ''}`; };
    // Drawn at every second level, about six times a second
    let n = 0;
    const level = (l) => { if (rec.stopping || rec.finished) return; rec.levels = [...rec.levels, l].slice(-WAVE); if (++n % 2 === 0) tick(); };
    tick();
    rec.item.show();
    rec.timer = setInterval(tick, 1000);
    setContext(true);

    try {
      rec.child = spawn(tool.file, args, { env: childEnv, stdio: ['pipe', tool.name === 'ffmpeg' ? 'pipe' : 'ignore', 'pipe'], windowsHide: true });
    } catch (err) { finish(rec, err); return; }
    rec.child.stderr?.on('data', (d) => { rec.stderr = (rec.stderr + d).slice(-4000); });
    if (tool.name === 'ffmpeg') rec.child.stdout?.on('data', levelReader(LEVEL_RATE, level));
    else if (/\.wav$/i.test(out)) rec.untail = tailLevels(out, 48000, level);
    rec.child.stdin?.on('error', () => {}); // the tool may already have gone when q is written
    rec.child.on('error', (err) => finish(rec, err));
    rec.child.on('exit', (code, signal) => finish(rec, null, code, signal));
  }

  function stop() {
    const rec = current;
    if (!rec) return Promise.resolve();
    if (!rec.stopping) {
      rec.stopping = true;
      rec.stoppedAt = Date.now();
      clearInterval(rec.timer);
      rec.item.text = '$(loading~spin) Saving recording…';
      rec.item.command = undefined;
      rec.item.accessibilityInformation = undefined;
      if (rec.tool === 'ffmpeg') { try { rec.child?.stdin?.end('q'); } catch { /* exited already */ } } else rec.child?.kill('SIGINT');
      rec.killTimer = setTimeout(() => rec.child?.kill('SIGKILL'), STOP_GRACE_MS);
    }
    return rec.done;
  }

  function finish(rec, err, code, signal) {
    if (rec.finished) return;
    rec.finished = true;
    clearInterval(rec.timer);
    clearTimeout(rec.killTimer);
    rec.untail?.();
    rec.item.dispose();
    if (current === rec) current = null;
    setContext(false);

    const saved = rec.stopping && !err && fileSize(rec.file) > 44; // more than a WAV header
    if (saved) {
      const OPEN = 'Open', DECODE = 'Decode Message', REVEAL = revealLabel(platform);
      const buttons = /\.wav$/i.test(rec.file) ? [OPEN, DECODE, REVEAL] : [OPEN, REVEAL];
      Promise.resolve(vscode.window.showInformationMessage(`Saved recording ${path.basename(rec.file)} (${elapsed(rec.stoppedAt - rec.started)}).`, ...buttons))
        .then((c) => {
          if (c === OPEN) vscode.commands.executeCommand('vscode.open', vscode.Uri.file(rec.file));
          else if (c === DECODE) vscode.commands.executeCommand('apiWorkbench.decodeAudioMessage', vscode.Uri.file(rec.file));
          else if (c === REVEAL) vscode.commands.executeCommand('revealFileInOS', vscode.Uri.file(rec.file));
        });
    } else {
      const why = err?.message || lastLine(rec.stderr) || (signal ? `${rec.tool} was stopped (${signal})` : `${rec.tool} exited with code ${code}`);
      const hint = rec.stopping ? '' : MIC_HINT[platform] || '';
      vscode.window.showErrorMessage(`The recording couldn't be saved: ${sentence(why)}${hint}`);
    }
    rec.resolve();
  }

  return { start, stop, active: () => !!current };
}

module.exports = { createRecorder, findExecutable, findTool, recordArgs, parseDshowAudio, waveText, CONTEXT_KEY };
