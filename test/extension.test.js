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
let provider = null;
vscode.window.registerWebviewViewProvider = (_id, p) => { provider = p; return { dispose() {} }; };
// The Edited by Claude view (test/editedfiles.test.js), off screen.
vscode.EventEmitter = class { constructor() { this.event = () => ({ dispose() {} }); } fire() {} dispose() {} };
vscode.window.createTreeView = () => ({ visible: false, onDidChangeVisibility: () => ({ dispose() {} }), dispose() {} });
vscode.languages = { registerCodeLensProvider: () => ({ dispose() {} }) }; // Run query above each @Query (test/querylens.test.js)
vscode.workspace.onDidChangeTextDocument = () => ({ dispose() {} });
vscode.window.tabGroups = { all: [], activeTabGroup: {}, onDidChangeTabs: () => ({ dispose() {} }), onDidChangeTabGroups: () => ({ dispose() {} }) }; // Recent Files (test/recentfiles.test.js)
vscode.workspace.onWillRenameFiles = vscode.workspace.onDidRenameFiles = vscode.workspace.onDidDeleteFiles = () => ({ dispose() {} });
vscode.workspace.onDidChangeWorkspaceFolders = () => ({ dispose() {} });
vscode.workspace.registerTextDocumentContentProvider = () => ({ dispose() {} });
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
    workspaceState: { get: () => undefined, update: async () => {} },
    globalState: { get: (k) => state.get(k), update: async (k, v) => { state.set(k, v); } },
  };
  fs.chmodSync(context.globalStorageUri.fsPath, 0o755); // as VS Code makes it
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
  if (process.platform !== 'win32') assert.equal(fs.statSync(context.globalStorageUri.fsPath).mode & 0o777, 0o700, 'only this account can open the data folder');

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

// The activity bar's view, shown: items() is what it was last told to draw, pick(id) a click on one.
function showView() {
  const posted = []; let receive;
  provider.resolveWebviewView({ onDidDispose() {}, webview: { cspSource: 'https://webview', asWebviewUri: (u) => u, postMessage: (m) => posted.push(m), onDidReceiveMessage: (fn) => { receive = fn; } } });
  receive({ type: 'ready' });
  return { items: () => posted.at(-1)?.items, pick: (id) => receive({ type: 'pick', id }), search: () => receive({ type: 'search' }) };
}
const until = async (ok) => { for (let i = 0; i < 500 && !ok(); i++) await new Promise((r) => setTimeout(r, 10)); assert.ok(ok()); };

test('the activity bar view: a pick opens the section in the app\'s tab, and the view follows the app\'s bar and remembers its icons', async () => {
  config.dataFolder = 'extension';
  const state = new Map(), extension = start(state), view = showView(), before = fake.panels.length;
  await until(() => view.items());
  assert.deepEqual([view.items().length, view.items()[0].id, view.items().at(-1).id], [8, 'requests', 'settings']);
  view.pick('database');
  await until(() => fake.panels.length > before);
  const main = fake.panels.at(-1);
  main.send({ type: 'ready' });
  assert.deepEqual(main.posted.find((m) => m.type === 'section'), { type: 'section', id: 'database', toggle: false });
  main.send({ type: 'bar', icons: [{ id: 'git', on: true, badge: '3', hint: 'Source control (3 changed files)' }, { id: 'requests', on: false }, { id: 'unknown' }] });
  await until(() => view.items().length === 3);
  assert.deepEqual(view.items().map((x) => [x.id, x.on, x.badge]), [['requests', false, ''], ['git', true, '3'], ['settings', false, '']]);
  view.pick('requests');
  await until(() => main.posted.filter((m) => m.type === 'section').length === 2);
  assert.equal(main.posted.findLast((m) => m.type === 'section').toggle, true, 'the tab is in front');
  main.dispose();
  await until(() => view.items().every((x) => !x.on && !x.badge)); // nothing is open any more
  assert.deepEqual(view.items().map((x) => x.id), ['requests', 'git', 'settings']);
  await extension.deactivate();
  start(state);
  const again = showView(); await until(() => again.items());
  assert.deepEqual(again.items().map((x) => x.id), ['requests', 'git', 'settings']);
  assert.deepEqual(calls.errors, []);
});

test('the view\'s Audio lists the audio commands, without the app', async () => {
  start();
  const before = fake.panels.length; let listed;
  vscode.window.showQuickPick = async (items) => { listed = items.map((x) => x.command); return items[3]; };
  showView().pick('audio');
  await until(() => calls.commands.some((c) => c[0] === 'apiWorkbench.decodeAudioMessage'));
  assert.deepEqual(listed, ['recordAudio', 'playAudioMessage', 'encodeAudioMessage', 'decodeAudioMessage'].map((c) => `apiWorkbench.${c}`));
  assert.equal(fake.panels.length, before);
});

test('Search Everywhere opens the app\'s tab with its search; Shift Shift in the Tools tab and in the view does too', async () => {
  config.dataFolder = 'extension';
  const extension = start();
  await commands.get('apiWorkbench.searchEverywhere')();
  const main = fake.panels.at(-1);
  main.send({ type: 'ready' });
  assert.equal(main.posted.filter((m) => m.type === 'search').length, 1);
  assert.deepEqual(calls.errors, []);
  await commands.get('apiWorkbench.openTools')();
  const tools = fake.panels.at(-1);
  assert.match(tools.webview.html, /data-double-shift="[^"]*doubleshift\.js"/);
  assert.doesNotMatch(main.webview.html, /data-double-shift/, 'the app listens itself');
  tools.send({ type: 'ready' }); tools.send({ type: 'search' });
  assert.equal(main.posted.filter((m) => m.type === 'search').length, 2);
  showView().search();
  assert.deepEqual(calls.commands.at(-1), ['apiWorkbench.searchEverywhere']);
  main.dispose(); tools.dispose();
  await extension.deactivate();
});
