'use strict';
// API Workbench: Play Text as Sound…, Save Text as Audio… and Decode Audio Message…: text sent as sound
// (host/audiomodem.js, the format of audiomodem.py), played on the speakers, or written to and read from WAV
// files. A recording made with Record Audio is decoded from the button on its "Saved recording" message, or from
// the WAV's context menu in the Explorer.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn: nodeSpawn } = require('child_process');
const { Worker } = require('worker_threads');
const { encodeMessage, writeWav, buildMessage, SR, BAUDS } = require('./audiomodem');
const { findExecutable: findExe, replaceOk } = require('./recorder');

// Programs that play a WAV and exit when it ends, in the order tried. → [name, args(file)]
const ffplay = ['ffplay', (f) => ['-nodisp', '-autoexit', '-loglevel', 'error', f]];
const PLAYERS = {
  darwin: [['afplay', (f) => [f]], ffplay],
  linux: [['paplay', (f) => [f]], ['pw-play', (f) => [f]], ['aplay', (f) => ['-q', f]], ffplay],
  win32: [['powershell', (f) => ['-NoProfile', '-NonInteractive', '-Command', `(New-Object Media.SoundPlayer '${f.replace(/'/g, "''")}').PlaySync()`]], ffplay],
};

const clock = (seconds) => { const s = Math.round(seconds); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };
const sentence = (text) => { const t = String(text).trim(); return /[.!?]$/.test(t) ? t : `${t}.`; };

// Decodes WAV bytes in a worker thread (host/decode-worker.js). → decodeMessage's result, or null if cancelled
function decodeInWorker(wav, baud, token) {
  return new Promise((resolve, reject) => {
    const worker = new Worker(path.join(__dirname, 'decode-worker.js'), { workerData: { wav, baud } });
    let settled = false;
    const settle = (fn, value) => { if (!settled) { settled = true; fn(value); } worker.terminate(); };
    token?.onCancellationRequested(() => settle(resolve, null));
    worker.once('message', (m) => (m.error ? settle(reject, new Error(m.error)) : settle(resolve, m.result)));
    worker.once('error', (err) => settle(reject, err));
    worker.once('exit', (code) => settle(reject, new Error(`The decoder stopped (exit code ${code})`)));
  });
}

const lastLine = (text) => String(text).trim().split(/\r?\n/).filter(Boolean).pop() || '';
const utf8 = (bytes) => { try { return new TextDecoder('utf-8', { fatal: true }).decode(bytes); } catch { return null; } };

// options: { vscode, platform, spawn, env, findExecutable } (all but vscode for tests) → { decode(uri?), encode(), play() }
function createAudioMessages({ vscode, platform = process.platform, spawn = nodeSpawn, env = process.env, findExecutable = findExe }) {
  // One of the speeds audiomodem knows; anything else set (settings.json allows it, with a warning) is 100.
  const baud = () => { const b = Number(vscode.workspace.getConfiguration('apiWorkbench').get('audioMessageBaud', 100)); return BAUDS.includes(b) ? b : 100; };
  const folder = () => vscode.workspace.workspaceFolders?.find((f) => f.uri.scheme === 'file')?.uri.fsPath || os.homedir();
  const REVEAL = platform === 'darwin' ? 'Reveal in Finder' : platform === 'win32' ? 'Reveal in File Explorer' : 'Open Containing Folder';

  // Decoding is CPU work in the extension host: under a progress notification, after it has had a moment to show.
  const busy = (title, fn) => vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title },
    () => new Promise((resolve, reject) => setTimeout(() => { try { resolve(fn()); } catch (err) { reject(err); } }, 50)));

  async function decode(uri) {
    let file = uri?.fsPath;
    if (!file) {
      const picked = await vscode.window.showOpenDialog({ title: 'Decode Audio Message', openLabel: 'Decode', canSelectMany: false, filters: { 'WAV audio': ['wav'] } });
      if (!picked?.length) return;
      file = picked[0].fsPath;
    }
    const name = path.basename(file);
    let result;
    try {
      const wav = fs.readFileSync(file);
      result = await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: `Decoding ${name}…`, cancellable: true },
        (_progress, token) => decodeInWorker(wav, baud(), token));
    } catch (err) {
      vscode.window.showErrorMessage(`Couldn't decode ${name}: ${sentence(err.message)}`);
      return;
    }
    if (!result) return; // cancelled
    if (!result.ok) {
      vscode.window.showErrorMessage(`No verified message in ${name}: ${sentence(result.error)}`);
      return;
    }
    result.data = Buffer.from(result.data); // a Uint8Array once it has come from the worker
    const text = utf8(result.data);
    if (text !== null) {
      const doc = await vscode.workspace.openTextDocument({ content: text });
      await vscode.window.showTextDocument(doc, { preview: false });
      vscode.window.showInformationMessage(`Decoded ${name}: ${result.data.length} bytes at ${result.baud} baud, SHA-256 verified.`);
      return;
    }
    // Not text (sent from a file): saved as bytes where the user says.
    const SAVE = 'Save…';
    const choice = await vscode.window.showInformationMessage(`${name} holds ${result.data.length} bytes that aren't text (SHA-256 verified).`, SAVE);
    if (choice !== SAVE) return;
    const target = await vscode.window.showSaveDialog({ title: 'Save Decoded Data', defaultUri: vscode.Uri.file(path.join(path.dirname(file), `${path.parse(file).name}.bin`)) });
    if (target) fs.writeFileSync(target.fsPath, result.data);
  }

  // The selected text, or else text the user types. → Buffer, or null when cancelled or too large
  async function askText(title) {
    const editor = vscode.window.activeTextEditor;
    let text = editor && !editor.selection.isEmpty ? editor.document.getText(editor.selection) : '';
    if (!text) {
      text = await vscode.window.showInputBox({ title, prompt: 'The text to turn into sound', ignoreFocusOut: true });
      if (!text) return null;
    }
    const data = Buffer.from(text, 'utf8');
    try { buildMessage(data); } catch (err) { vscode.window.showErrorMessage(err.message); return null; }
    return data;
  }

  // Plays the text as sound now: a WAV in the temp folder, played by the system's player, then deleted.
  let playing = false; // one message at a time: two at once overlap and decode as neither
  async function play() {
    if (playing) { vscode.window.showInformationMessage('A message is already playing. Cancel it on its notification first.'); return; }
    const data = await askText('Play Text as Sound');
    if (!data || playing) return;
    const candidates = PLAYERS[platform] || PLAYERS.linux;
    const player = candidates.map(([name, args]) => ({ name, args, file: findExecutable(name, { env, platform }) })).find((p) => p.file);
    if (!player) {
      vscode.window.showErrorMessage(`Playing sound needs one of ${candidates.map(([n]) => n).join(', ')}, and none was found.`);
      return;
    }
    const b = baud();
    const samples = encodeMessage(data, { baud: b });
    // In a folder of its own (random name, only this user can enter it), so no one else on the machine can
    // plant a file or link at the path first; 'wx' refuses to write through anything already there.
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'api-workbench-message-'));
    const file = path.join(folder, 'message.wav');
    fs.writeFileSync(file, writeWav(samples), { flag: 'wx', mode: 0o600 });
    let outcome;
    playing = true;
    try {
      outcome = await vscode.window.withProgress({
        location: vscode.ProgressLocation.Notification, cancellable: true,
        title: `Playing ${data.length} bytes as sound (${clock(samples.length / SR)} at ${b} baud)…`,
      }, (_progress, token) => new Promise((resolve) => {
        let stderr = '';
        let child;
        try { child = spawn(player.file, player.args(file), { stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true }); } catch (err) { resolve({ error: err.message }); return; }
        child.stderr?.on('data', (d) => { stderr = (stderr + d).slice(-2000); });
        token.onCancellationRequested(() => child.kill());
        child.on('error', (err) => resolve({ error: err.message }));
        child.on('exit', (code) => resolve(code === 0 || token.isCancellationRequested ? {} : { error: lastLine(stderr) || `${player.name} exited with code ${code}` }));
      }));
    } finally {
      playing = false;
      fs.rmSync(folder, { recursive: true, force: true });
    }
    if (outcome.error) vscode.window.showErrorMessage(`Couldn't play the message: ${sentence(outcome.error)}`);
  }

  async function encode() {
    const data = await askText('Save Text as Audio');
    if (!data) return;
    const packets = buildMessage(data).packets.length;
    const target = await vscode.window.showSaveDialog({ title: 'Save Text as Audio', saveLabel: 'Save', defaultUri: vscode.Uri.file(path.join(folder(), 'message.wav')), filters: { 'WAV audio': ['wav'] } });
    if (!target) return;
    const file = path.extname(target.fsPath) ? target.fsPath : `${target.fsPath}.wav`;
    if (file !== target.fsPath && !(await replaceOk(vscode, file))) return; // the dialog asked about the name without .wav
    const b = baud();
    const samples = await busy('Saving text as audio…', () => encodeMessage(data, { baud: b }));
    fs.writeFileSync(file, writeWav(samples));
    const OPEN = 'Open';
    const choice = await vscode.window.showInformationMessage(`Saved ${path.basename(file)}: ${data.length} bytes in ${packets} packets, ${clock(samples.length / SR)} of sound at ${b} baud.`, OPEN, REVEAL);
    if (choice === OPEN) vscode.commands.executeCommand('vscode.open', vscode.Uri.file(file));
    else if (choice === REVEAL) vscode.commands.executeCommand('revealFileInOS', vscode.Uri.file(file));
  }

  return { decode, encode, play };
}

module.exports = { createAudioMessages };
