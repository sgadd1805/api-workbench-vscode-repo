'use strict';
// The app's terminal as VS Code terminals (host/terminal.js), against a fake vscode API.
const { test, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const os = require('os');
const path = require('path');
const { createFakeVscode } = require('./fake-vscode');
const { createIpc } = require('../host/ipc');
const { register, shellFor, extraEnv } = require('../host/terminal');

const upstream = { listShells: () => [{ id: 'bash', label: 'bash' }], interactiveShell: (id) => [`/bin/${id}`, ['-l'], { PROMPT: 'x' }] };
const dir = os.tmpdir();
let fake, ipc, sent, event;
const later = () => new Promise((r) => setTimeout(r, 5));
const start = (id, more = {}) => ipc.invoke(event, 'term-start', [{ id, shell: 'bash', cwd: dir, env: {}, ...more }]);
const state = (id) => ipc.invoke(event, 'term-state', [{ id }]);
const type = (id, text) => ipc.send(event, 'term-input', [{ id, text }]);

beforeEach(() => {
  fake = createFakeVscode(); ipc = createIpc(); sent = [];
  event = { sender: { isDestroyed: () => false, send: (channel, msg) => sent.push([channel, msg]) } };
  register(ipc, fake.vscode, upstream);
});

test('a shell opens in VS Code\'s Terminal panel, with the environment\'s variables, and the page is told where it is', async () => {
  const r = await start('a', { env: { API_HOST: 'x', PATH: '/evil', 'not-a-name': '1' } });
  assert.deepEqual([r.ok, r.cwd], [true, dir]);
  const { options, shown } = fake.terminals[0];
  assert.deepEqual([options.cwd, options.shellPath, options.shellArgs, options.env, options.isTransient, shown], [dir, '/bin/bash', ['-l'], { API_HOST: 'x' }, true, 1]);
  await later();
  assert.match(sent.find(([c]) => c === 'term-data')[1].data, new RegExp(`Terminal panel: "API Workbench: ${path.basename(dir)}"`));
});

test('what the app types goes to the terminal as it is, Enter included', async () => {
  await start('a');
  type('a', './gradlew build'); type('a', '\r');
  assert.equal(fake.terminals[0].sent, './gradlew build\r');
});

test('a shell is busy while its command runs; one VS Code can\'t follow counts as busy once typed into', async () => {
  await start('a');
  const t = fake.terminals[0];
  assert.equal((await state('a')).program, '');
  type('a', 'psql\r');
  assert.equal((await state('a')).program, 'a command', 'no shell integration: nobody knows whether it ended');
  t.shellIntegration = {};
  t.starts('psql -h db');
  assert.equal((await state('a')).program, 'psql');
  t.ends();
  assert.equal((await state('a')).program, '');
});

test('closed by the user: the page hears it ended; closed by the page: the terminal goes', async () => {
  await start('a'); await start('b', { shell: 'sh' });
  fake.terminals[0].close(3);
  assert.deepEqual(sent.find(([c]) => c === 'term-exit')[1], { id: 'a', code: 3, signal: 0 });
  assert.deepEqual(await state('a'), { ok: true, gone: true });
  ipc.send(event, 'term-kill', ['b']);
  assert.equal(fake.terminals[1].disposed, true);
});

test('a reloaded page leaves its terminals open and uses an idle one again', async () => {
  await start('a'); type('a', ' '); await start('b');
  type('b', 'sleep 100\r');
  await ipc.invoke(event, 'term-shells', []);
  assert.deepEqual(fake.terminals.map((t) => t.disposed), [false, false]);
  await start('c'); await start('d');
  assert.equal(fake.terminals.length, 3, 'the idle one is used again, the busy one is left alone');
  type('c', 'x');
  assert.equal(fake.terminals[0].sent, ' x');
});

test('the Terminal tab\'s first shell and the one a command runs in, started together, are one terminal', async () => {
  await start('tab'); await start('command');
  assert.equal(fake.terminals.length, 1);
  ipc.send(event, 'term-kill', ['tab']);
  assert.equal(fake.terminals[0].disposed, false, 'the command still has it');
  type('command', 'make\r');
  await start('next');
  assert.equal(fake.terminals.length, 2, 'one that was typed into is not shared');
});

test('shells on Windows start without the changes to the prompt that only the app\'s terminal reads', () => {
  const win = { interactiveShell: (id) => [`${id}.exe`, ['-Command', 'prompt'], {}] };
  assert.deepEqual(shellFor('pwsh', win, true).args, ['-NoLogo']);
  assert.deepEqual(shellFor('cmd', win, true).args, []);
  assert.deepEqual(extraEnv({ A: 1 }, { A: '0' }), {});
});
