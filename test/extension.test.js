'use strict';
// extension.js: the commands it registers and the messages about which data folder is used, with a fake vscode.
const { test, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const Module = require('module');
const { createFakeVscode, memorySecrets } = require('./fake-vscode');
const pkg = require('../package.json');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'aw-extension-'));
process.on('exit', () => fs.rmSync(tmp, { recursive: true, force: true }));
// Where the desktop app's data would be on Linux: never this machine's own.
process.env.XDG_CONFIG_HOME = path.join(tmp, 'config');

const fake = createFakeVscode();
const { vscode, calls, answers, config } = fake;
const commands = new Map();
let configListener = null;
// extension.js tells a Uri from other command arguments with instanceof, so Uri is a class here.
const { file, parse } = vscode.Uri;
vscode.Uri = class Uri { static file(p) { return Object.assign(new Uri(), file(p)); } static parse(s) { return parse(s); } };
vscode.commands.registerCommand = (id, fn) => { commands.set(id, fn); return { dispose() {} }; };
vscode.window.registerTreeDataProvider = () => ({ dispose() {} });
vscode.workspace.onDidChangeConfiguration = (fn) => { configListener = fn; return { dispose() {} }; };

const load = Module._load;
Module._load = function (request, ...rest) { return request === 'vscode' ? vscode : load.call(this, request, ...rest); };

// A freshly loaded extension, activated. state and secrets: what a run before it left.
let context;
function start(state = new Map(), secrets = memorySecrets()) {
  delete require.cache[require.resolve('../extension')];
  const extension = require('../extension');
  context = {
    subscriptions: [], secrets, extensionPath: path.join(__dirname, '..'),
    globalStorageUri: { fsPath: fs.mkdtempSync(path.join(tmp, 'own-')) },
    globalState: { get: (k) => state.get(k), update: async (k, v) => { state.set(k, v); } },
  };
  extension.activate(context);
  return extension;
}

beforeEach(() => {
  commands.clear();
  Object.assign(calls, { errors: [], info: [], warnings: [], commands: [] });
  for (const k of Object.keys(config)) delete config[k];
});

test('every command package.json contributes is registered', () => {
  start();
  assert.deepEqual([...commands.keys()].sort(), pkg.contributes.commands.map((c) => c.command).sort());
});

test('the audio commands run without the backend, and show what went wrong', async () => {
  start();
  const wav = path.join(tmp, 'missing.wav');
  await commands.get('apiWorkbench.decodeAudioMessage')(vscode.Uri.file(wav));
  assert.match(calls.errors[0], /^Couldn't decode missing\.wav: ENOENT/);
  answers.input = 'hello';
  vscode.window.showSaveDialog = async () => { throw new Error('no dialog'); };
  await commands.get('apiWorkbench.encodeAudioMessage')();
  assert.equal(calls.errors[1], 'no dialog');
  assert.equal(fake.panels.length, 0);
});

test('Show Data Folder starts the backend in the extension\'s own folder, and a changed setting then asks to reload', { skip: process.platform !== 'linux' }, async () => {
  config.dataFolder = 'extension';
  const extension = start();
  const changed = { affectsConfiguration: (k) => k === 'apiWorkbench.dataFolder' };
  configListener(changed);
  assert.deepEqual(calls.info, [], 'nothing to reload before the backend runs');

  await commands.get('apiWorkbench.showDataFolder')();
  assert.deepEqual(calls.errors, []);
  const reveal = calls.commands.find((c) => c[0] === 'revealFileInOS');
  assert.equal(reveal[1].fsPath, context.globalStorageUri.fsPath);

  configListener(changed);
  assert.match(calls.info[0], /^Reload the window/);
  await extension.deactivate();
});

test('no desktop app: said once; its data there but not shareable: a warning', { skip: process.platform !== 'linux' }, async () => {
  const state = new Map(), secrets = memorySecrets();
  for (let i = 0; i < 2; i++) { start(state, secrets); await commands.get('apiWorkbench.showDataFolder')(); }
  assert.equal(calls.info.filter((m) => /wasn't found/.test(m)).length, 1);
  assert.deepEqual(calls.warnings, []);

  fs.mkdirSync(path.join(process.env.XDG_CONFIG_HOME, 'api-workbench'), { recursive: true });
  start(state, secrets);
  await commands.get('apiWorkbench.showDataFolder')();
  assert.match(calls.warnings[0].message, /isn't sharing the desktop app's data: .*macOS and Windows only/);
  assert.deepEqual(calls.errors, []);
});
