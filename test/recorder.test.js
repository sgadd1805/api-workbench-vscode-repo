'use strict';
// Record Audio (host/recorder.js) with a fake ffmpeg / rec: finding the tool, its command line on each
// platform, and a recording's start, stop and failure as the user sees them.
const { test, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { EventEmitter } = require('events');
const { createFakeVscode } = require('./fake-vscode');
const { createRecorder, findExecutable, findTool, recordArgs, parseDshowAudio, waveText, CONTEXT_KEY } = require('../host/recorder');

// Recordings a test left running: stopped after it, so no status bar timer keeps the test process alive.
const running = [];
afterEach(async () => {
  for (const { recorder, spawned } of running.splice(0)) {
    const done = recorder.stop();
    for (const child of spawned) child.emit('exit', 0, null);
    await done;
  }
});

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'awv-rec-'));
const tick = () => new Promise((r) => setImmediate(r));

// A child process that records nothing until told how to end: finish(bytes) writes the file and exits 0.
function fakeSpawn() {
  const spawned = [];
  const spawn = (file, args, options) => {
    const child = new EventEmitter();
    child.stderr = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stdin = Object.assign(new EventEmitter(), { written: [], end(d) { this.written.push(d); } });
    child.killed = [];
    child.kill = (sig) => { child.killed.push(sig); };
    child.file = file; child.args = args; child.options = options;
    child.out = args[args.length - 1];
    child.finish = (bytes = 1000, code = 0) => { if (bytes) fs.writeFileSync(child.out, Buffer.alloc(bytes)); child.emit('exit', code, null); };
    spawned.push(child);
    return child;
  };
  return { spawn, spawned };
}

function setup({ platform = 'darwin', tool = { name: 'ffmpeg', file: '/opt/homebrew/bin/ffmpeg' }, save } = {}) {
  const fake = createFakeVscode();
  const dir = tmp();
  fake.answers.save = save === undefined ? path.join(dir, 'take.wav') : save;
  const { spawn, spawned } = fakeSpawn();
  const recorder = createRecorder({ vscode: fake.vscode, spawn, platform, env: { PATH: '/usr/bin' }, findTool: () => tool });
  running.push({ recorder, spawned });
  const context = () => fake.calls.commands.filter((c) => c[0] === 'setContext' && c[1] === CONTEXT_KEY).map((c) => c[2]);
  return { fake, dir, spawned, recorder, context };
}

test('findExecutable looks on PATH, then where package managers install, and only at executable files', () => {
  const a = tmp(), b = tmp();
  fs.writeFileSync(path.join(a, 'ffmpeg'), '');
  fs.chmodSync(path.join(a, 'ffmpeg'), 0o644);
  fs.writeFileSync(path.join(b, 'ffmpeg'), '');
  fs.chmodSync(path.join(b, 'ffmpeg'), 0o755);
  assert.equal(findExecutable('ffmpeg', { env: { PATH: `${a}:${b}` }, platform: 'linux' }), path.join(b, 'ffmpeg'), 'not the one that can\'t run');
  assert.equal(findExecutable('nope-not-a-program', { env: { PATH: `${a}:${b}` }, platform: 'linux' }), null);

  const seen = [];
  findExecutable('ffmpeg', { env: { PATH: '/x' }, platform: 'darwin', isFile: (f) => { seen.push(f); return false; } });
  assert.deepEqual(seen, ['/x/ffmpeg', '/opt/homebrew/bin/ffmpeg', '/usr/local/bin/ffmpeg', '/opt/local/bin/ffmpeg']);
  const win = [];
  findExecutable('ffmpeg', { env: { Path: 'C:\\ff\\bin;C:\\Windows' }, platform: 'win32', isFile: (f) => { win.push(f); return false; } });
  assert.deepEqual(win, ['C:\\ff\\bin\\ffmpeg.exe', 'C:\\Windows\\ffmpeg.exe']);
});

test('findTool prefers ffmpeg, falls back to rec, and never uses rec on Windows', () => {
  const only = (...names) => (f) => names.includes(path.basename(f).replace(/\.exe$/, ''));
  assert.equal(findTool({ env: { PATH: '/bin' }, platform: 'linux', isFile: only('ffmpeg', 'rec') }).name, 'ffmpeg');
  assert.deepEqual(findTool({ env: { PATH: '/bin' }, platform: 'linux', isFile: only('rec') }), { name: 'rec', file: '/bin/rec' });
  assert.equal(findTool({ env: { Path: 'C:\\bin' }, platform: 'win32', isFile: only('rec') }), null);
  assert.equal(findTool({ env: { PATH: '/bin' }, platform: 'darwin', isFile: only() }), null);
});

test('recordArgs: the default microphone, or the one set, on each platform', () => {
  const ff = (platform, device) => recordArgs({ tool: 'ffmpeg', platform, device, out: 'o.wav' }).args;
  assert.deepEqual(ff('darwin'), ['-hide_banner', '-loglevel', 'error', '-nostats', '-y', '-f', 'avfoundation', '-i', ':default',
    '-ac', '1', '-ar', '16000', '-f', 's16le', '-flush_packets', '1', 'pipe:1', // the wave's
    '-ac', '1', '-ar', '48000', '-c:a', 'pcm_s16le', 'o.wav'], 'mono 48 kHz 16-bit: what Decode Audio Message reads');
  assert.deepEqual(recordArgs({ tool: 'ffmpeg', platform: 'darwin', out: 'o.m4a' }).args.slice(18), ['-ac', '1', '-ar', '48000', 'o.m4a'], 'other formats: ffmpeg\'s codec for them');
  assert.deepEqual(ff('darwin', 'MacBook Air Microphone').slice(5, 9), ['-f', 'avfoundation', '-i', ':MacBook Air Microphone']);
  assert.deepEqual(ff('linux').slice(5, 9), ['-f', 'pulse', '-i', 'default']);
  assert.deepEqual(ff('win32', 'Microphone (USB)').slice(5, 9), ['-f', 'dshow', '-i', 'audio=Microphone (USB)']);
  const rec = recordArgs({ tool: 'rec', platform: 'linux', device: 'hw:1', out: 'o.wav', env: { PATH: '/bin' } });
  assert.deepEqual(rec, { args: ['-q', '-c', '1', '-r', '48000', '-b', '16', 'o.wav'], env: { PULSE_LATENCY_MSEC: '80', PATH: '/bin', AUDIODEV: 'hw:1' } });
  assert.equal(recordArgs({ tool: 'rec', platform: 'linux', out: 'o.wav', env: { PATH: '/bin' } }).env.AUDIODEV, undefined);
});

test('parseDshowAudio reads the microphones from both of ffmpeg\'s listing formats', () => {
  const recent = `[dshow @ 0000] "HD Webcam" (video)
[dshow @ 0000]   Alternative name "@device_pnp_\\\\?\\usb#vid"
[dshow @ 0000] "Microphone (Realtek(R) Audio)" (audio)
[dshow @ 0000]   Alternative name "@device_cm_{33D9A762}\\wave_{1}"
[dshow @ 0000] "Headset (USB)" (audio)`;
  assert.deepEqual(parseDshowAudio(recent), ['Microphone (Realtek(R) Audio)', 'Headset (USB)']);
  const older = `[dshow @ 0000] DirectShow video devices (some may be both video and audio devices)
[dshow @ 0000]  "HD Webcam"
[dshow @ 0000] DirectShow audio devices
[dshow @ 0000]  "Microphone (Realtek(R) Audio)"
[dshow @ 0000]     Alternative name "@device_cm_{33D9A762}"`;
  assert.deepEqual(parseDshowAudio(older), ['Microphone (Realtek(R) Audio)']);
  assert.deepEqual(parseDshowAudio('dummy: Immediate exit requested'), []);
});

test('a recording: ffmpeg into the chosen file, a status bar timer that stops it, then the file saved', async () => {
  const { fake, dir, spawned, recorder, context } = setup();
  await recorder.start();
  assert.equal(spawned.length, 1);
  const child = spawned[0];
  assert.equal(child.file, '/opt/homebrew/bin/ffmpeg');
  assert.equal(child.out, path.join(dir, 'take.wav'));
  assert.deepEqual(child.options.stdio, ['pipe', 'pipe', 'pipe']);
  assert.match(fake.calls.lastSave.defaultUri.fsPath, /recording-\d{4}-\d\d-\d\d-\d{6}\.wav$/);
  assert.deepEqual(fake.calls.lastSave.filters, { 'WAV audio': ['wav'] });

  const item = fake.calls.statusItems[0];
  assert.equal(item.shown, true);
  assert.equal(item.text, '$(record) 0:00');
  assert.equal(item.command, 'apiWorkbench.stopRecording');
  assert.equal(item.backgroundColor.id, 'statusBarItem.errorBackground');
  assert.deepEqual(context(), [true]);
  assert.equal(recorder.active(), true);

  await recorder.start(); // a second start while recording doesn't start another
  assert.equal(spawned.length, 1);
  assert.match(fake.calls.info.at(-1), /already recording/);

  const stopped = recorder.stop();
  assert.deepEqual(child.stdin.written, ['q'], 'ffmpeg is asked to finish its file');
  assert.match(item.text, /Saving/);
  child.finish(5000);
  await stopped;
  assert.equal(item.disposed, true);
  assert.deepEqual(context(), [true, false]);
  assert.equal(recorder.active(), false);
  assert.match(fake.calls.info.at(-1), /^Saved recording take\.wav \(0:00\)\.$/);
  assert.deepEqual(fake.calls.errors, []);
  await recorder.stop(); // nothing to stop: no error
});

test('Open, Decode Message and Reveal on the saved message open the file, decode it and show it in Finder', async () => {
  for (const [button, command] of [['Open', 'vscode.open'], ['Decode Message', 'apiWorkbench.decodeAudioMessage'], ['Reveal in Finder', 'revealFileInOS']]) {
    const { fake, dir, spawned, recorder } = setup();
    fake.answers.info = button;
    await recorder.start();
    const stopped = recorder.stop();
    spawned[0].finish();
    await stopped;
    await tick();
    const call = fake.calls.commands.find((c) => c[0] === command);
    assert.ok(call, `${button} runs ${command}`);
    assert.equal(call[1].fsPath, path.join(dir, 'take.wav'));
  }
});

test('a name without an extension is saved as .wav', async () => {
  const dir = tmp();
  const { spawned, recorder } = setup({ save: path.join(dir, 'memo') });
  await recorder.start();
  assert.equal(spawned[0].out, path.join(dir, 'memo.wav'));
});

test('sox\'s rec is stopped with SIGINT, and killed if it doesn\'t finish', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  const { spawned, recorder } = setup({ platform: 'linux', tool: { name: 'rec', file: '/usr/bin/rec' } });
  await recorder.start();
  assert.deepEqual(spawned[0].args.slice(0, 1), ['-q']);
  recorder.stop();
  assert.deepEqual(spawned[0].killed, ['SIGINT']);
  t.mock.timers.tick(5000);
  assert.deepEqual(spawned[0].killed, ['SIGINT', 'SIGKILL']);
});

test('the status bar shows the time recorded', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval', 'Date'] });
  const { fake, recorder } = setup();
  await recorder.start();
  t.mock.timers.tick(65000);
  assert.equal(fake.calls.statusItems[0].text, '$(record) 1:05');
});

test('the status bar shows a wave of the sound: from ffmpeg\'s stdout, and from the WAV that sox is writing', async () => {
  const samples = (n, v) => { const b = Buffer.alloc(n * 2); for (let i = 0; i < n; i++) b.writeInt16LE(i % 2 ? -v : v, i * 2); return b; };
  assert.equal(waveText([0, 0.02, 0.25, 1]), '▁▁▁▁▁▁▁▁▁▂▅█');
  assert.equal(waveText(Array(40).fill(1)), '█'.repeat(12), 'only the newest');

  const { fake, spawned, recorder } = setup();
  await recorder.start();
  const item = fake.calls.statusItems[0], sound = Buffer.concat([samples(1280, 8192), samples(1280, 32767)]); // 80 ms each at 16 kHz
  for (let at = 0; at < sound.length; at += 333) spawned[0].stdout.emit('data', sound.subarray(at, at + 333)); // pieces that cut samples in two
  assert.equal(item.text, '$(record) 0:00 ▁▁▁▁▁▁▁▁▁▁▅█');
  assert.equal(item.accessibilityInformation.label, 'Recording audio. Click to stop.', 'not read out as it changes');
  recorder.stop();
  spawned[0].stdout.emit('data', sound);
  assert.match(item.text, /Saving/, 'nothing after Stop');

  const sox = setup({ platform: 'linux', tool: { name: 'rec', file: '/usr/bin/rec' } });
  await sox.recorder.start();
  fs.writeFileSync(sox.spawned[0].out, Buffer.concat([Buffer.alloc(44, 255), samples(7680, 8192)])); // a header, then 160 ms at 48 kHz
  for (let i = 0; i < 400 && !/▅▅$/.test(sox.fake.calls.statusItems[0].text); i++) await new Promise((r) => setTimeout(r, 5));
  assert.match(sox.fake.calls.statusItems[0].text, /▁▅▅$/);
});

test('a tool that fails at once: its error, and on macOS where to allow the microphone', async () => {
  const { fake, spawned, recorder, context } = setup();
  await recorder.start();
  spawned[0].stderr.emit('data', Buffer.from('[AVFoundation indev @ 0x1] Failed to create AV capture input device\n:default: Input/output error\n'));
  spawned[0].finish(0, 1);
  assert.equal(fake.calls.errors.length, 1);
  assert.match(fake.calls.errors[0], /couldn't be saved: :default: Input\/output error\./);
  assert.match(fake.calls.errors[0], /Privacy & Security → Microphone/);
  assert.deepEqual(context(), [true, false]);
  assert.equal(recorder.active(), false);
});

test('a tool that can\'t be started says so', async () => {
  const { fake, spawned, recorder } = setup({ platform: 'linux' });
  await recorder.start();
  spawned[0].emit('error', new Error('spawn ffmpeg EACCES'));
  spawned[0].emit('exit', null, null); // after error: reported once
  assert.deepEqual(fake.calls.errors, ['The recording couldn\'t be saved: spawn ffmpeg EACCES.']);
});

test('no ffmpeg or sox: says how to install it and copies the command', async () => {
  const { fake, spawned, recorder } = setup({ tool: null });
  fake.answers.error = 'Copy Install Command';
  await recorder.start();
  await tick();
  assert.equal(spawned.length, 0);
  assert.equal(fake.calls.lastSave, undefined, 'no save dialog');
  assert.match(fake.calls.errors[0], /needs ffmpeg \(or sox\).*brew install ffmpeg/);
  assert.deepEqual(fake.calls.clipboard, ['brew install ffmpeg']);
});

test('cancelling the save dialog records nothing', async () => {
  const { fake, spawned, recorder, context } = setup({ save: null });
  await recorder.start();
  assert.equal(spawned.length, 0);
  assert.equal(fake.calls.statusItems.length, 0);
  assert.deepEqual(context(), []);
});

test('the recording device setting is used', async () => {
  const { fake, spawned, recorder } = setup();
  fake.config.recordingDevice = '  1 ';
  await recorder.start();
  assert.ok(spawned[0].args.includes(':1'));
});

test('a name without an extension asks before replacing the .wav that exists', async () => {
  const dir = tmp();
  fs.writeFileSync(path.join(dir, 'memo.wav'), 'keep me');
  const { fake, spawned, recorder } = setup({ save: path.join(dir, 'memo') });
  await recorder.start();
  assert.equal(spawned.length, 0, 'not recorded over without a yes');
  assert.match(fake.calls.warnings[0].message, /memo\.wav already exists/);
  fake.answers.warning = 'Replace';
  await recorder.start();
  assert.equal(spawned[0].out, path.join(dir, 'memo.wav'));
});

test('Windows: the install message names only ffmpeg, and a recording that fails at once says where to allow the microphone', async () => {
  const none = setup({ platform: 'win32', tool: null });
  await none.recorder.start();
  assert.match(none.fake.calls.errors[0], /^Recording audio needs ffmpeg, which wasn't found.*winget install ffmpeg/);

  const { fake, spawned, recorder } = setup({ platform: 'win32', tool: { name: 'ffmpeg', file: 'C:\\ffmpeg\\bin\\ffmpeg.exe' } });
  fake.config.recordingDevice = 'Microphone (USB)';
  await recorder.start();
  spawned[0].stderr.emit('data', Buffer.from('audio=Microphone (USB): I/O error\n'));
  spawned[0].finish(0, 1);
  assert.match(fake.calls.errors[0], /I\/O error\. If Windows keeps desktop apps from the microphone, turn on Settings → Privacy & security → Microphone/);
});
