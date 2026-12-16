'use strict';
// Decode Audio Message… and Save Text as Audio… (host/audiomessages.js) against a fake vscode API.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { EventEmitter } = require('events');
const { createFakeVscode } = require('./fake-vscode');
const { createAudioMessages } = require('../host/audiomessages');
const am = require('../host/audiomodem');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'awv-msg-'));
const setup = () => { const fake = createFakeVscode(); return { fake, dir: tmp(), messages: createAudioMessages({ vscode: fake.vscode, platform: 'darwin' }) }; };
const saveWav = (file, data, baud = 400) => fs.writeFileSync(file, am.writeWav(am.encodeMessage(Buffer.from(data), { baud })));

test('Decode: the text opens in a new editor, verified', async () => {
  const { fake, dir, messages } = setup();
  const file = path.join(dir, 'take.wav');
  saveWav(file, 'Sent as sound: café 🎵');
  await messages.decode(fake.vscode.Uri.file(file));
  assert.equal(fake.calls.shown.length, 1);
  assert.equal(fake.calls.shown[0].doc.content, 'Sent as sound: café 🎵');
  assert.match(fake.calls.info.at(-1), /^Decoded take\.wav: 25 bytes at 400 baud, SHA-256 verified\.$/);
  assert.deepEqual(fake.calls.progress, ['Decoding take.wav…']);
});

test('Decode with no file asks for one; cancelling does nothing', async () => {
  const { fake, dir, messages } = setup();
  await messages.decode();
  assert.deepEqual(fake.calls.lastOpen.filters, { 'WAV audio': ['wav'] });
  assert.equal(fake.calls.shown, undefined);
  const file = path.join(dir, 'picked.wav');
  saveWav(file, 'picked');
  fake.answers.open = file;
  await messages.decode();
  assert.equal(fake.calls.shown[0].doc.content, 'picked');
});

test('Decode: data that isn\'t text is saved where the user says', async () => {
  const { fake, dir, messages } = setup();
  const file = path.join(dir, 'blob.wav');
  const bytes = Buffer.from([0xff, 0xfe, 0x00, 0x80, 0xc3]);
  saveWav(file, bytes);
  fake.answers.info = 'Save…';
  fake.answers.save = path.join(dir, 'out.bin');
  await messages.decode(fake.vscode.Uri.file(file));
  assert.match(fake.calls.info[0], /blob\.wav holds 5 bytes that aren't text/);
  assert.equal(fake.calls.lastSave.defaultUri.fsPath, path.join(dir, 'blob.bin'));
  assert.deepEqual(fs.readFileSync(path.join(dir, 'out.bin')), bytes);
  assert.equal(fake.calls.shown, undefined);
});

test('Decode: no message, or not a WAV, says so', async () => {
  const { fake, dir, messages } = setup();
  const quiet = path.join(dir, 'quiet.wav');
  fs.writeFileSync(quiet, am.writeWav(new Float32Array(am.SR)));
  await messages.decode(fake.vscode.Uri.file(quiet));
  const notWav = path.join(dir, 'notes.wav');
  fs.writeFileSync(notWav, 'hello');
  await messages.decode(fake.vscode.Uri.file(notWav));
  assert.deepEqual(fake.calls.errors, ['No verified message in quiet.wav: No message start found.', 'Couldn\'t decode notes.wav: Not a WAV file.']);
});

test('Save Text as Audio: the selected text, at the baud set, into a WAV that decodes back', async () => {
  const { fake, dir, messages } = setup();
  fake.config.audioMessageBaud = 200;
  fake.answers.editor = { text: 'ignore SELECTED TEXT ignore', selection: [7, 20] };
  fake.answers.save = path.join(dir, 'msg');
  fake.answers.info = 'Reveal in Finder';
  await messages.encode();
  assert.equal(fake.calls.lastInput, undefined, 'no input box when there is a selection');
  const file = path.join(dir, 'msg.wav');
  const got = am.decodeMessage(am.readWav(fs.readFileSync(file)), { baud: 200 });
  assert.equal(got.ok, true, got.error);
  assert.equal(got.data.toString(), 'SELECTED TEXT');
  assert.equal(got.baud, 200);
  assert.match(fake.calls.info[0], /^Saved msg\.wav: 13 bytes in 2 packets, 0:\d\d of sound at 200 baud\.$/);
  const reveal = fake.calls.commands.find((c) => c[0] === 'revealFileInOS');
  assert.equal(reveal[1].fsPath, file);
});

test('Save Text as Audio with no selection asks for the text; cancelling either step writes nothing', async () => {
  const { fake, dir, messages } = setup();
  fake.answers.editor = { text: 'abc', selection: [1, 1] };
  await messages.encode();
  assert.ok(fake.calls.lastInput, 'asked');
  assert.equal(fake.calls.lastSave, undefined, 'cancelled: no save dialog');

  fake.answers.input = 'typed in';
  await messages.encode();
  assert.equal(path.basename(fake.calls.lastSave.defaultUri.fsPath), 'message.wav');
  assert.deepEqual(fs.readdirSync(dir), [], 'save dialog cancelled');

  fake.answers.save = path.join(dir, 'typed.wav');
  await messages.encode();
  assert.equal(am.decodeMessage(am.readWav(fs.readFileSync(path.join(dir, 'typed.wav')))).data.toString(), 'typed in');
});

// Play Text as Sound with a fake player: it records the WAV it was given (as it was while playing) and exits
// when told to.
function playing({ platform = 'darwin', found = ['afplay'] } = {}) {
  const fake = createFakeVscode();
  const spawned = [];
  const spawn = (file, args, options) => {
    const child = new EventEmitter();
    child.stderr = new EventEmitter();
    child.file = file; child.args = args; child.options = options; child.killed = [];
    const wavArg = args.find((a) => /\.wav/.test(a));
    const wavPath = /'(.*)'/.exec(wavArg)?.[1]?.replace(/''/g, "'") || wavArg;
    child.wav = { path: wavPath, bytes: fs.existsSync(wavPath) ? fs.readFileSync(wavPath) : null };
    child.kill = (sig) => { child.killed.push(sig || 'SIGTERM'); setImmediate(() => child.emit('exit', null, 'SIGTERM')); };
    spawned.push(child);
    return child;
  };
  const findExecutable = (name) => (found.includes(name) ? `/bin/${name}` : null);
  const messages = createAudioMessages({ vscode: fake.vscode, platform, spawn, findExecutable });
  return { fake, spawned, messages };
}
const until = async (fn) => { for (let i = 0; i < 200 && !fn(); i++) await new Promise((r) => setTimeout(r, 5)); assert.ok(fn()); };

test('Play Text as Sound: the selected text plays as a message that decodes, from a temp WAV that is then deleted', async () => {
  const { fake, spawned, messages } = playing();
  fake.config.audioMessageBaud = 400;
  fake.answers.editor = { text: 'xx Play me xx', selection: [3, 10] };
  const done = messages.play();
  await until(() => spawned.length === 1);
  const child = spawned[0];
  assert.equal(child.file, '/bin/afplay');
  if (process.platform !== 'win32') {
    assert.equal(fs.statSync(path.dirname(child.wav.path)).mode & 0o777, 0o700, 'only this user can enter the folder');
    assert.equal(fs.statSync(child.wav.path).mode & 0o777, 0o600, 'only this user can read the WAV');
  }
  assert.match(fake.calls.progress[0], /^Playing 7 bytes as sound \(0:\d\d at 400 baud\)…$/);
  assert.equal(fake.calls.tokens[0].cancellable, true);
  const got = am.decodeMessage(am.readWav(child.wav.bytes), { baud: 400 });
  assert.equal(got.data.toString(), 'Play me');
  assert.equal(fs.existsSync(child.wav.path), true, 'there while it plays');
  child.emit('exit', 0, null);
  await done;
  assert.equal(fs.existsSync(child.wav.path), false, 'deleted after');
  const folder = path.dirname(child.wav.path);
  assert.match(path.basename(folder), /^api-workbench-message-\w{6}$/, 'a folder of its own, with a random name');
  assert.equal(path.dirname(folder), os.tmpdir());
  assert.equal(fs.existsSync(folder), false, 'the folder is deleted too');
  assert.deepEqual(fake.calls.errors, []);
});

test('Play Text as Sound: Cancel stops the player, with no error', async () => {
  const { fake, spawned, messages } = playing();
  fake.answers.input = 'stop me';
  const done = messages.play();
  await until(() => spawned.length === 1);
  fake.calls.tokens[0].cancel();
  await done;
  assert.deepEqual(spawned[0].killed, ['SIGTERM']);
  assert.equal(fs.existsSync(spawned[0].wav.path), false);
  assert.deepEqual(fake.calls.errors, []);
});

test('Play Text as Sound: each platform\'s player, a player that fails, and none found', async () => {
  const run = async (opts, finish) => {
    const p = playing(opts);
    p.fake.answers.input = 'hi';
    const done = p.messages.play();
    if (finish) { await until(() => p.spawned.length === 1); finish(p.spawned[0]); }
    await done;
    return p;
  };
  const linux = await run({ platform: 'linux', found: ['aplay', 'ffplay'] }, (c) => c.emit('exit', 0, null));
  assert.deepEqual([linux.spawned[0].file, linux.spawned[0].args[0]], ['/bin/aplay', '-q']);
  const win = await run({ platform: 'win32', found: ['powershell'] }, (c) => c.emit('exit', 0, null));
  assert.match(win.spawned[0].args.at(-1), /^\(New-Object Media\.SoundPlayer '.+api-workbench-message-\w+[\\/]message\.wav'\)\.PlaySync\(\)$/);
  assert.ok(win.spawned[0].wav.bytes, 'the path in the PowerShell command is the WAV');
  const ff = await run({ platform: 'darwin', found: ['ffplay'] }, (c) => c.emit('exit', 0, null));
  assert.deepEqual(ff.spawned[0].args.slice(0, 4), ['-nodisp', '-autoexit', '-loglevel', 'error']);

  const failed = await run({}, (c) => { c.stderr.emit('data', Buffer.from('Error: AudioQueueStart failed\n')); c.emit('exit', 1, null); });
  assert.deepEqual(failed.fake.calls.errors, ['Couldn\'t play the message: Error: AudioQueueStart failed.']);

  const none = await run({ platform: 'linux', found: [] });
  assert.equal(none.spawned.length, 0);
  assert.deepEqual(none.fake.calls.errors, ['Playing sound needs one of paplay, pw-play, aplay, ffplay, and none was found.']);
});

test('Decode runs in a worker: Cancel stops it, and a speed audiomodem doesn\'t have is taken as 100', async () => {
  const { fake, dir, messages } = setup();
  const file = path.join(dir, 'slow.wav');
  saveWav(file, 'at 100', 100);
  fake.config.audioMessageBaud = 300;
  await messages.decode(fake.vscode.Uri.file(file));
  assert.equal(fake.calls.shown[0].doc.content, 'at 100');
  assert.match(fake.calls.info.at(-1), /at 100 baud/);

  const cancelled = setup();
  const done = cancelled.messages.decode(cancelled.fake.vscode.Uri.file(file));
  await until(() => cancelled.fake.calls.tokens?.length === 1);
  assert.equal(cancelled.fake.calls.tokens[0].cancellable, true);
  cancelled.fake.calls.tokens[0].cancel();
  await done;
  assert.equal(cancelled.fake.calls.shown, undefined, 'nothing opened');
  assert.deepEqual(cancelled.fake.calls.errors, []);
});

test('Save Text as Audio: .wav added to a name asks before replacing a file that already has it', async () => {
  const { fake, dir, messages } = setup();
  fs.writeFileSync(path.join(dir, 'msg.wav'), 'keep me');
  fake.answers.input = 'hello';
  fake.answers.save = path.join(dir, 'msg');
  await messages.encode();
  assert.match(fake.calls.warnings[0].message, /^msg\.wav already exists\. Replace it\?$/);
  assert.equal(fs.readFileSync(path.join(dir, 'msg.wav'), 'utf8'), 'keep me', 'not replaced without a yes');
  fake.answers.warning = 'Replace';
  await messages.encode();
  assert.equal(am.decodeMessage(am.readWav(fs.readFileSync(path.join(dir, 'msg.wav')))).data.toString(), 'hello');
});

test('Play Text as Sound: one message at a time', async () => {
  const { fake, spawned, messages } = playing();
  fake.answers.input = 'first';
  const first = messages.play();
  await until(() => spawned.length === 1);
  await messages.play();
  assert.equal(spawned.length, 1, 'no second player');
  assert.match(fake.calls.info.at(-1), /already playing/);
  spawned[0].emit('exit', 0, null);
  await first;
  const second = messages.play();
  await until(() => spawned.length === 2);
  spawned[1].emit('exit', 0, null);
  await second;
});
