'use strict';
// The extension host side against a fake vscode API: API Workbench's main modules load with the electron
// stand-in, answer the pages' channels over webview messages, and use VS Code for dialogs, links and secrets.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { createFakeVscode, memorySecrets } = require('./fake-vscode');
const { startBackend } = require('../host/backend');

const ROOT = path.join(__dirname, '..');
const UPSTREAM = path.dirname(require.resolve('api-workbench/package.json'));
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'awv-test-'));
const fake = createFakeVscode();
const secrets = memorySecrets();
let backend, main, server, base;

before(async () => {
  backend = await startBackend(fake.vscode, { userDataDir: dataDir, secrets, extensionPath: ROOT });
  backend.openMain();
  main = fake.panels[0];
  main.send({ type: 'ready' });
  server = http.createServer((req, res) => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ path: req.url, auth: req.headers.authorization || null })); });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => { server.close(); backend.stop(); fs.rmSync(dataDir, { recursive: true, force: true }); });

test('every channel preload.js uses has a handler', () => {
  const preload = fs.readFileSync(path.join(UPSTREAM, 'preload.js'), 'utf8');
  const used = new Set([...preload.matchAll(/(?:inv|ipcRenderer\.invoke)\('([\w-]+)'/g)].map((m) => m[1]));
  const missing = [...used].filter((c) => !backend.ipc.channels().includes(c));
  assert.ok(used.size > 50, `found ${used.size} channels`);
  assert.deepEqual(missing, []);
});

test('the main page opens as a webview panel with the app\'s page, its own CSP, the bridge and preload.js', () => {
  assert.equal(main.viewType, 'apiWorkbench');
  assert.equal(main.showOptions.viewColumn, fake.vscode.ViewColumn.Active);
  assert.deepEqual([main.options.enableScripts, main.options.retainContextWhenHidden], [true, true]);
  const html = main.webview.html;
  assert.match(html, new RegExp(`<base href="https://file\\+\\.vscode-resource\\.vscode-cdn\\.net${UPSTREAM.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/" />`));
  assert.match(html, /<script src="[^"]*\/webview\/bridge\.js" data-query=""><\/script>\s*<script src="preload\.js"><\/script>/);
  assert.match(html, /<script type="module" src="renderer\/app\/main\.js"><\/script>/, 'the app\'s own module script is untouched');
  const csp = /Content-Security-Policy" content="([^"]*)"/.exec(html)[1];
  assert.equal(csp, "default-src https://file+.vscode-resource.vscode-cdn.net; script-src https://file+.vscode-resource.vscode-cdn.net 'unsafe-eval'; worker-src blob:; style-src https://file+.vscode-resource.vscode-cdn.net 'unsafe-inline'; img-src https://file+.vscode-resource.vscode-cdn.net data:");
  assert.equal((html.match(/Content-Security-Policy/g) || []).length, 1, 'the page\'s own policy is replaced, not doubled');
  assert.equal(backend.windows.main.webContents.isDestroyed(), false);
});

test('storage: the DB round-trips; secrets are sealed on disk with a key kept in SecretStorage', async () => {
  const db = { db: { settings: {}, projects: [{ id: 'p1', name: 'Pets', auth: { type: 'bearer', token: 'tok-SECRET-123' }, envs: [], folders: [], requests: [] }] } };
  const set = await fake.invoke(main, 'storage-set', db);
  assert.equal(set.ok, true, set.error);
  const onDisk = fs.readFileSync(path.join(dataDir, 'db.json'), 'utf8');
  assert.ok(onDisk.includes('Pets') && !onDisk.includes('tok-SECRET-123'), 'the token is sealed');
  assert.equal(secrets.map.size, 1, 'one key, in SecretStorage');
  const got = await fake.invoke(main, 'storage-get');
  assert.equal(got.value.db.projects[0].auth.token, 'tok-SECRET-123');
});

test('sending a request goes out from the extension host', async () => {
  const r = await fake.invoke(main, 'do-fetch', { id: 'f1', method: 'GET', url: `${base}/pets/1`, headers: { Authorization: 'Bearer abc' } });
  assert.equal(r.ok, true, r.error);
  assert.equal(r.value.status, 200);
  assert.deepEqual(JSON.parse(r.value.body), { path: '/pets/1', auth: 'Bearer abc' });
});

test('dialogs and links go through VS Code', async () => {
  fake.answers.open = dataDir;
  assert.equal((await fake.invoke(main, 'pick-folder')).value, dataDir);
  assert.equal(fake.calls.lastOpen.canSelectFolders, true);
  fake.answers.open = null;
  assert.equal((await fake.invoke(main, 'pick-folder')).value, null, 'cancelled');
  fake.answers.save = path.join(dataDir, 'out.json');
  const saved = await fake.invoke(main, 'save-text-file', { defaultName: 'out.json', content: '{"a":1}' });
  assert.deepEqual([saved.value.ok, fs.readFileSync(path.join(dataDir, 'out.json'), 'utf8')], [true, '{"a":1}']);
  assert.deepEqual(fake.calls.lastSave.filters, { JSON: ['json'], 'All files': ['*'] });
});

test('events: a terminal command streams its output to the page that ran it', async () => {
  main.posted.length = 0;
  const r = await fake.invoke(main, 'term-run', { id: 't1', shell: 'sh', command: 'echo hello-from-host', cwd: dataDir });
  assert.equal(r.value.ok, true, JSON.stringify(r));
  const until = Date.now() + 5000;
  while (!main.posted.some((m) => m.channel === 'term-exit') && Date.now() < until) await new Promise((res) => setTimeout(res, 20));
  const out = main.posted.filter((m) => m.channel === 'term-data').map((m) => m.args[0].data).join('');
  assert.match(out, /hello-from-host/);
  assert.equal(main.posted.find((m) => m.channel === 'term-exit').args[0].code, 0);
});

test('Tools and log windows open beside, with their own (stricter) policy and the page query', async () => {
  await fake.invoke(main, 'open-tools-window');
  const tools = fake.panels.at(-1);
  assert.deepEqual([tools.title, tools.showOptions.viewColumn], ['Tools', fake.vscode.ViewColumn.Beside]);
  assert.doesNotMatch(tools.webview.html, /unsafe-eval/);
  await fake.invoke(main, 'open-logs-window', { id: 'src 1', title: 'pet-service' });
  const logs = fake.panels.at(-1);
  assert.match(logs.webview.html, /data-query="id=src\+1"/);
  // Events sent before the page's bridge is listening wait for it.
  backend.windows.logs.get('src 1').webContents.send('log-lines', { id: 'src 1', lines: ['x'] });
  assert.equal(logs.posted.length, 0);
  logs.send({ type: 'ready' });
  assert.deepEqual(logs.posted.map((m) => m.channel), ['log-lines']);
  logs.dispose();
  assert.equal(backend.windows.logs.has('src 1'), false, 'closing the tab is closing the window');
});

test('Login → Open opens the URL in the user\'s browser; Use session and Investigate say what to do instead', async () => {
  const before = fake.panels.length;
  const r = await fake.invoke(main, 'open-login-window', { url: 'https://login.example.com/sign-in?next=/' });
  assert.deepEqual(r.value, { ok: true, error: null });
  assert.equal(fake.calls.openExternal.at(-1), 'https://login.example.com/sign-in?next=/');
  assert.match(fake.calls.info.at(-1), /Opened login\.example\.com in your browser/);
  assert.equal(fake.panels.length, before, 'no panel');
  for (const url of ['', 'file:///etc/passwd', 'javascript:alert(1)', 'not a url']) {
    const bad = await fake.invoke(main, 'open-login-window', { url });
    assert.deepEqual(bad.value, { ok: false, error: 'Enter a valid http(s) login URL' }, url);
  }
  assert.equal(fake.calls.openExternal.length, 1, 'nothing else opened');
  assert.match((await fake.invoke(main, 'login-session', { url: '' })).value.error, /can't read your browser's cookies/);
  assert.match((await fake.invoke(main, 'investigate-browser')).value.error, /Import → HAR/);
  assert.equal((await fake.invoke(main, 'hide-login-window')).value, true);
});

test('alert and confirm from a page are shown by VS Code; the confirm answer goes back to that page', async () => {
  main.send({ type: 'alert', message: 'Open failed: x' });
  assert.deepEqual(fake.calls.warnings.at(-1), { message: 'Open failed: x', rest: [] });
  for (const [answer, ok] of [['OK', true], [undefined, false]]) {
    fake.answers.warning = answer;
    main.posted.length = 0;
    main.send({ type: 'confirm', id: 7, message: 'Delete "Notes"?' });
    await new Promise((res) => setTimeout(res, 10));
    assert.deepEqual(fake.calls.warnings.at(-1).rest, [{ modal: true }, 'OK']);
    assert.deepEqual(main.posted, [{ type: 'confirmed', id: 7, ok }]);
  }
});

test('binary values reach the page as bytes; unknown channels fail like Electron', async () => {
  const { pack } = require('../host/panels');
  assert.deepEqual(pack({ a: Buffer.from('hi'), b: [new Uint8Array([1, 2])], c: 1 }), { a: { __awBytes: 'aGk=' }, b: [{ __awBytes: 'AQI=' }], c: 1 });
  const r = await fake.invoke(main, 'no-such-channel');
  assert.match(r.error, /No handler registered for 'no-such-channel'/);
});

test('require(\'electron\') is answered only for API Workbench\'s own files', () => {
  assert.throws(() => require('electron'), /Cannot find module 'electron'/);
});
