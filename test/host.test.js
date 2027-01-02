'use strict';
// The extension host side against a fake vscode API: API Workbench's main modules load with the electron
// stand-in, answer the pages' channels over webview messages, and use VS Code for dialogs, links and secrets.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const Module = require('module');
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
  const html = main.webview.html.replace(/<meta name="aw-tools-page" content="[^"]*" \/>\s*/, ''); // see the Tools iframe test
  assert.match(html, new RegExp(`<base href="https://file\\+\\.vscode-resource\\.vscode-cdn\\.net${UPSTREAM.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/" />`));
  assert.match(html, /<script src="[^"]*\/webview\/bridge\.js" data-query=""><\/script>\s*<script src="preload\.js"><\/script>/);
  assert.match(html, /<script type="module" src="renderer\/app\/main\.js"><\/script>/, 'the app\'s own module script is untouched');
  const csp = /Content-Security-Policy" content="([^"]*)"/.exec(html)[1];
  assert.equal(csp.replace(/'sha256-[^']+'/, "'sha256-…'"), "default-src https://file+.vscode-resource.vscode-cdn.net; script-src https://file+.vscode-resource.vscode-cdn.net 'unsafe-eval' 'sha256-…'; worker-src blob:; style-src https://file+.vscode-resource.vscode-cdn.net 'unsafe-inline'; img-src https://file+.vscode-resource.vscode-cdn.net data:; media-src https://file+.vscode-resource.vscode-cdn.net blob:");
  assert.equal((html.match(/Content-Security-Policy/g) || []).length, 1, 'the page\'s own policy is replaced, not doubled');
  assert.equal(backend.windows.main.webContents.isDestroyed(), false);
});

test('the main page carries tools.html for its side panel: Tools\' own policy, no bridge, the theme copied from the main page', () => {
  const content = /<meta name="aw-tools-page" content="([^"]*)" \/>/.exec(main.webview.html)[1];
  const tools = content.replace(/&lt;/g, '<').replace(/&quot;/g, '"').replace(/&amp;/g, '&');
  assert.match(tools, /<script type="module" src="renderer\/tools\/main\.js"><\/script>/);
  assert.match(tools, /<script src="[^"]*\/webview\/embedded\.js"><\/script>/);
  assert.doesNotMatch(tools, /bridge\.js|preload\.js|unsafe-eval|aw-tools-page/);
});

test('pages load layout.css and, unless apiWorkbench.theme is "app", theme.css, after the app\'s own styles', () => {
  const { pageHtml } = require('../host/panels');
  const styles = () => [...pageHtml(fake.vscode, main.webview, path.join(ROOT, 'webview', 'bridge.js'), 'notes.html', '').matchAll(/<link rel="stylesheet" href="([^"]*)"/g)].map((m) => m[1].split('/').slice(-2).join('/'));
  assert.deepEqual(styles(), ['styles/app.css', 'webview/layout.css', 'webview/theme.css']);
  fake.config.theme = 'app';
  try { assert.deepEqual(styles(), ['styles/app.css', 'webview/layout.css']); } finally { delete fake.config.theme; }
  for (const f of ['layout.css', 'theme.css', 'embedded.js']) assert.ok(fs.existsSync(path.join(ROOT, 'webview', f)), f);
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

test('the api-client.json picker opens when the page names no file type', async () => {
  // Through webview/bridge.js's JSON, a type left out has to arrive left out (test/bridge.test.js).
  const file = path.join(dataDir, 'api-client.json');
  fs.writeFileSync(file, '{"version":1}');
  fake.answers.open = file;
  const r = await fake.invoke(main, 'open-text-file');
  assert.deepEqual([r.ok, r.value.filePath, r.value.content], [true, file, '{"version":1}']);
  assert.deepEqual(fake.calls.lastOpen.filters, { JSON: ['json'], 'All files': ['*'] });
});

test('the page is told the folders open in VS Code, on this computer only', async () => {
  assert.deepEqual((await fake.invoke(main, 'open-folders')).value, []);
  fake.vscode.workspace.workspaceFolders = [{ uri: { scheme: 'file', fsPath: '/work/pets' } }, { uri: { scheme: 'vscode-vfs', fsPath: '/remote' } }];
  try { assert.deepEqual((await fake.invoke(main, 'open-folders')).value, ['/work/pets']); } finally { fake.vscode.workspace.workspaceFolders = undefined; }
});

test('events: a task streams its log to the page that started it', async () => {
  main.posted.length = 0;
  const r = await fake.invoke(main, 'task-start', { id: 'k1', name: 'Echo', shell: 'sh', command: 'echo hello-from-host', cwd: dataDir, env: [] });
  assert.equal(r.value.ok, true, JSON.stringify(r));
  const seen = () => JSON.stringify(main.posted.filter((m) => m.type === 'event'));
  const until = Date.now() + 5000;
  while (!/hello-from-host/.test(seen()) && Date.now() < until) await new Promise((res) => setTimeout(res, 20));
  assert.match(seen(), /hello-from-host/);
});

test('pipelines: a script step runs and ends, and a run is kept and read back', { skip: process.platform === 'win32' }, async () => {
  fs.writeFileSync(path.join(dataDir, 'step.sh'), 'echo "got $1"\n'); main.posted.length = 0;
  assert.equal((await fake.invoke(main, 'pipeline-shells')).value.ok, true);
  const r = await fake.invoke(main, 'pipeline-step-start', { id: 'step-1', name: 'Step', kind: 'script', file: 'step.sh', args: '{{v}}', vars: { v: 'a $(b)' }, base: dataDir, cwd: '' });
  assert.equal(r.value.ok, true, JSON.stringify(r));
  const seen = () => JSON.stringify(main.posted.filter((m) => m.type === 'event')), until = Date.now() + 5000;
  while (!/exited with code 0/.test(seen()) && Date.now() < until) await new Promise((res) => setTimeout(res, 20));
  assert.match(seen(), /got a \$\(b\)/);
  const run = { id: 'r1', pipelineId: 'p1', name: 'P', startedAt: 1, endedAt: 2, state: 'passed', steps: [{ id: 's', kind: 'script', name: 'Step', state: 'passed', message: null, ms: null, lines: [] }] };
  assert.equal((await fake.invoke(main, 'pipeline-run-save', run)).value.ok, true);
  assert.equal((await fake.invoke(main, 'pipeline-run-open', { pipelineId: 'p1', id: 'r1' })).value.run.steps[0].name, 'Step');
  // What a comparison with a later run needs: a script's checks, and the run in the list
  const checks = [{ state: 'failed', name: '', text: 'orders exist' }];
  await fake.invoke(main, 'pipeline-run-save', { ...run, id: 'r2', startedAt: 3, endedAt: 4, steps: [{ ...run.steps[0], checks }] });
  assert.deepEqual((await fake.invoke(main, 'pipeline-run-list', { pipelineId: 'p1' })).value.runs.map((x) => x.id), ['r2', 'r1']);
  assert.deepEqual((await fake.invoke(main, 'pipeline-run-open', { pipelineId: 'p1', id: 'r2' })).value.run.steps[0].checks, checks);
});

test('pipelines: a script gets variables, a connection and typed values, and what it takes is read', { skip: process.platform === 'win32' }, async () => {
  fs.writeFileSync(path.join(dataDir, 'given.sh'), '# Usage: given.sh before|after\necho "[$A|$DB_HOST|$PGOPTIONS|${DB_PASSWORD:-}]"\nread -rp "Go on? " x || echo "no answer"\n'); main.posted.length = 0;
  const { scan } = (await fake.invoke(main, 'pipeline-script-scan', { file: 'given.sh', base: dataDir })).value;
  assert.deepEqual([scan.choices, scan.env, scan.asks], [['before', 'after'], ['DB_PASSWORD'], true]);
  const r = await fake.invoke(main, 'pipeline-step-start', { id: 'step-2', name: 'Step', kind: 'script', file: 'given.sh', args: '', vars: { v: 'x y' }, env: 'A={{v}}', connection: { host: 'db.example.test', port: '5432', database: 'shop', user: 'reader', password: '' }, asked: { DB_PASSWORD: 'typed' }, base: dataDir, cwd: '' });
  assert.equal(r.value.ok, true, JSON.stringify(r));
  const seen = () => JSON.stringify(main.posted.filter((m) => m.type === 'event')), until = Date.now() + 5000;
  while (!/exited with code 0/.test(seen()) && Date.now() < until) await new Promise((res) => setTimeout(res, 20));
  assert.ok(seen().includes('[x y|db.example.test|-c default_transaction_read_only=on|typed]'), seen()); assert.match(seen(), /no answer/);
});

test('schema comparison: reaches the app, which answers what is wrong', async () => {
  const one = { name: 'test', host: 'db.example.test', port: '5432', database: 'shop', user: 'reader', schema: 'public' };
  const r = await fake.invoke(main, 'schema-compare', { id: 'c1', first: one, second: { ...one, name: 'again' }, changelog: null, ignore: '' });
  assert.equal(r.value.ok, false); assert.match(r.value.error, /same schema of the same database/);
});

test('permissions check: reaches the app, which answers what is wrong', async () => {
  const connection = { name: 'test', host: 'db.example.test', port: '5432', database: 'shop', user: 'reader', schema: 'public' };
  const r = await fake.invoke(main, 'permissions-check', { id: 'c1', sides: [{ connection, role: '' }, { connection: { ...connection, name: 'again' }, role: 'reader' }], ignore: '' });
  assert.equal(r.value.ok, false); assert.match(r.value.error, /same role in the same schema/);
});

test('pipelines: the Compare tables step reaches the app, which answers what is wrong', async () => {
  const r = await fake.invoke(main, 'db-compare-tables', { id: 'c1', connection: { host: 'db.example.test', database: 'shop', user: 'reader', schema: 'public' }, left: { name: 'orders; x' }, right: { name: 'new_orders' }, keys: ['id'], ignore: [], where: '', rows: '', vars: {} });
  assert.deepEqual([r.value.ok, /isn't the name of a table/.test(r.value.error)], [false, true], JSON.stringify(r));
});

test('the packages of the file editor and terminal load from where npm put them, allowed by the policy', () => {
  const html = main.webview.html;
  const map = /<script type="importmap">([\s\S]*?)<\/script>/.exec(html)[1];
  const files = Object.entries(JSON.parse(map).imports).map(([, url]) => url.replace('https://file+.vscode-resource.vscode-cdn.net', ''));
  assert.ok(files.length > 30);
  for (const f of files) assert.ok(fs.existsSync(f), f);
  const hash = require('crypto').createHash('sha256').update(map).digest('base64');
  assert.ok(html.includes(`'sha256-${hash}'`), 'the policy has the changed import map\'s hash');
  const css = /href="https:\/\/file\+\.vscode-resource\.vscode-cdn\.net([^"]*xterm\.css)"/.exec(html)[1];
  assert.ok(fs.existsSync(css), css);
  assert.ok(main.options.localResourceRoots.some((r) => css.startsWith(r.fsPath + path.sep) && files.every((f) => f.startsWith(r.fsPath + path.sep))), 'VS Code may serve them');
});

test('the newer pages\' modules answer: Git page, project commands, Database, GitLab, Rally, AWS', async () => {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'awv-repo-'));
  try {
    const git = (...a) => require('child_process').execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...a], { cwd: repo });
    git('init', '-q', '-b', 'main'); fs.writeFileSync(path.join(repo, 'a.txt'), 'a\n'); git('add', '.'); git('commit', '-qm', 'one');
    fs.writeFileSync(path.join(repo, 'new.txt'), 'b\n');
    const call = async (channel, ...a) => (await fake.invoke(main, channel, ...a)).value;
    const o = await call('git-repo', { op: 'overview', folder: repo });
    assert.deepEqual([o.ok, o.branch, o.files.map((f) => f.path)], [true, 'main', ['new.txt']]);
    assert.equal((await call('project-commands', { folders: [repo] })).ok, true);
    assert.equal((await call('project-file', { op: 'trash', path: path.join(repo, 'new.txt') })).ok, true);
    assert.deepEqual(fake.calls.deleted.at(-1), { path: path.join(repo, 'new.txt'), recursive: true, useTrash: true });
    assert.match((await call('db-test', {})).error, /needs a host/);
    for (const c of ['gitlab', 'rally', 'aws']) assert.match((await call(c, { op: 'nope' })).error, /Unknown operation/);
    fake.answers.save = path.join(repo, 'x.csv'); const saved = await call('s3-download', { project: 'p', source: 'pasted', region: 'eu-west-1', bucket: 'shop', key: 'a/x:1.csv', name: 'x:1.csv', id: 'd' }); delete fake.answers.save;
    assert.match(saved.error, /Sign in to AWS first/); assert.match(fake.calls.lastSave.defaultUri.fsPath, /x_1\.csv$/); assert.ok(!fs.existsSync(path.join(repo, 'x.csv')));
    assert.equal((await call('cleanup-clear', { kinds: ['pages'] })).ok, true);
  } finally { fs.rmSync(repo, { recursive: true, force: true }); }
});

test('Knowledge: a Claude Code session is kept and found; without SQLite the page says which VS Code it needs', async (t) => {
  const claude = fs.mkdtempSync(path.join(os.tmpdir(), 'awv-claude-')), was = process.env.CLAUDE_CONFIG_DIR, { isBuiltin } = Module;
  const ask = async (op, args) => (await fake.invoke(main, 'knowledge', { ...args, op })).value;
  process.env.CLAUDE_CONFIG_DIR = claude;
  t.after(() => { if (was === undefined) delete process.env.CLAUDE_CONFIG_DIR; else process.env.CLAUDE_CONFIG_DIR = was; fs.rmSync(claude, { recursive: true, force: true }); });
  const line = (type, content, s) => JSON.stringify({ type, cwd: '/work/shop', sessionId: 's1', timestamp: `2026-01-01T00:00:0${s}Z`, message: { role: type, content } });
  fs.mkdirSync(path.join(claude, 'projects', '-work-shop'), { recursive: true });
  fs.writeFileSync(path.join(claude, 'projects', '-work-shop', 's1.jsonl'), `${line('user', 'Why do the orders deadlock?', 1)}\n${line('assistant', [{ type: 'text', text: 'Two transactions lock the same rows.' }], 2)}\n`);
  if (isBuiltin('node:sqlite')) {
    assert.deepEqual(await ask('update').then((r) => [r.ok, r.added, r.error]), [true, 1, undefined]);
    assert.deepEqual((await ask('search', { query: 'deadlocks' })).hits.map((h) => h.id), ['s1']);
  }
  t.mock.method(Module, 'isBuiltin', (name) => name !== 'node:sqlite' && isBuiltin(name));
  for (const op of ['state', 'update', 'search']) assert.match((await ask(op)).error, /needs VS Code 1\.101/);
  assert.equal((await ask('clear')).ok, true);
  assert.equal(fs.existsSync(path.join(dataDir, 'knowledge')), false);
});

test('what is about the desktop app\'s own window is answered: menu bar, full screen, meetings', async () => {
  assert.equal((await fake.invoke(main, 'menu-set', [])).ok, true);
  assert.equal((await fake.invoke(main, 'window-do', 'fullscreen')).value, false);
  assert.equal((await fake.invoke(main, 'app-root')).value, UPSTREAM);
  // preload.js puts these names together, so they aren't in the channels read from it.
  for (const op of ['finish', 'arm', 'list']) assert.match((await fake.invoke(main, `meeting-${op}`, {})).value.error, /only.*in the desktop app/);
});

test('speaking to the Claude chat: ffmpeg listens, a Whisper on this computer writes it down', { skip: process.platform === 'win32' }, async (t) => {
  const bin = fs.mkdtempSync(path.join(os.tmpdir(), 'awv-bin-')), PATH = process.env.PATH; let posted = 0;
  // A second of a loud square wave, then it waits for q
  fs.writeFileSync(path.join(bin, 'ffmpeg'), `#!${process.execPath}\nconst b = Buffer.alloc(32000); for (let i = 0; i < 16000; i++) b.writeInt16LE(i % 40 < 20 ? 9000 : -9000, i * 2); process.stdout.write(b); process.stdin.on('data', () => process.exit(0));\nrequire('fs').writeFileSync(${JSON.stringify(path.join(bin, 'args'))}, process.argv.join(' '));`, { mode: 0o755 });
  const whisper = http.createServer((req, res) => { req.on('data', (d) => { posted += d.length; }); req.on('end', () => res.end('{"segments":[{"start":0,"end":1,"text":"Hello"}]}')); });
  await new Promise((r) => whisper.listen(0, '127.0.0.1', r)); process.env.PATH = `${bin}:${PATH}`;
  t.after(() => { process.env.PATH = PATH; whisper.close(); fs.rmSync(bin, { recursive: true, force: true }); });
  assert.deepEqual((await fake.invoke(main, 'dictate-start', {})).value, { ok: true });
  assert.deepEqual((await fake.invoke(main, 'dictate-hear', { settings: { kind: 'server', url: `127.0.0.1:${whisper.address().port}` } })).value, { ok: true, text: 'Hello' });
  assert.ok(posted > 32000); assert.match(fs.readFileSync(path.join(bin, 'args'), 'utf8'), /pipe:1$/);
  assert.match((await fake.invoke(main, 'dictate-listen', {})).error, /Refused/);
});

test('finding the Whisper on this computer: its program and model, ready to be tried', { skip: process.platform === 'win32' }, async (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'whisper-home-')), { HOME } = process.env; process.env.HOME = home;
  t.after(() => { process.env.HOME = HOME; fs.rmSync(home, { recursive: true, force: true }); });
  const program = path.join(home, 'whisper.cpp', 'whisper-cli'), model = path.join(home, 'ggml-base.en.bin'); fs.mkdirSync(path.dirname(program)); fs.writeFileSync(program, '', { mode: 0o755 }); fs.writeFileSync(model, '');
  const { value } = await fake.invoke(main, 'whisper-find', { language: 'en-US' });
  assert.ok(value.ready.some((x) => x.settings.program === program && x.settings.model === model && x.settings.language === 'en'), JSON.stringify(value));
});

test('speaking to the Claude chat: a message played as tones is decoded, without a Whisper', { skip: process.platform === 'win32' }, async (t) => {
  const { encodeMessage } = require('api-workbench/main/audiomodem.js'), bin = fs.mkdtempSync(path.join(os.tmpdir(), 'awv-bin-')), PATH = process.env.PATH; t.after(() => { process.env.PATH = PATH; fs.rmSync(bin, { recursive: true, force: true }); });
  for (const baud of ['fast', 400]) {
    const x = encodeMessage(Buffer.from('Why is it slow?'), { baud }), pcm = Buffer.alloc(Math.floor(x.length / 3) * 2); for (let i = 0; i < pcm.length / 2; i++) pcm.writeInt16LE(Math.round(x[i * 3 + 1] * 12000), i * 2);
    fs.writeFileSync(path.join(bin, 'pcm'), pcm); fs.writeFileSync(path.join(bin, 'ffmpeg'), `#!${process.execPath}\nprocess.stdout.write(require('fs').readFileSync(${JSON.stringify(path.join(bin, 'pcm'))}), () => process.stdin.on('data', () => process.exit(0)));`, { mode: 0o755 });
    process.env.PATH = `${bin}:${PATH}`;
    assert.equal((await fake.invoke(main, 'dictate-start', {})).value.ok, true);
    assert.deepEqual((await fake.invoke(main, 'dictate-hear', { settings: null, baud: 100 })).value, { ok: true, text: 'Why is it slow?', encoded: true });
  }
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

test('Login → Open opens the URL in a VS Code tab; Use session and Investigate say what to do instead', async () => {
  const before = fake.panels.length;
  const r = await fake.invoke(main, 'open-login-window', { url: 'https://login.example.com/sign-in?next=/' });
  assert.deepEqual(r.value, { ok: true, error: null });
  const [cmd, uri, opts] = fake.calls.commands.at(-1);
  assert.deepEqual([cmd, uri.toString(), opts], ['simpleBrowser.api.open', 'https://login.example.com/sign-in?next=/', { viewColumn: fake.vscode.ViewColumn.Beside, preserveFocus: false }]);
  assert.match(fake.calls.info.at(-1), /Opened login\.example\.com in a VS Code tab/);
  assert.equal(fake.calls.openExternal.length, 0, 'not the default browser');
  assert.equal(fake.panels.length, before, 'no app panel');
  const commandsBefore = fake.calls.commands.length;
  for (const url of ['', 'file:///etc/passwd', 'javascript:alert(1)', 'not a url']) {
    const bad = await fake.invoke(main, 'open-login-window', { url });
    assert.deepEqual(bad.value, { ok: false, error: 'Enter a valid http(s) login URL' }, url);
  }
  assert.deepEqual([fake.calls.commands.length, fake.calls.openExternal.length], [commandsBefore, 0], 'nothing else opened');
  // apiWorkbench.openLinksIn = browser: the default browser, as before.
  fake.config.openLinksIn = 'browser';
  try {
    await fake.invoke(main, 'open-login-window', { url: 'https://login.example.com/' });
    assert.equal(fake.calls.openExternal.at(-1), 'https://login.example.com/');
    assert.match(fake.calls.info.at(-1), /Opened login\.example\.com in your browser/);
  } finally { delete fake.config.openLinksIn; }
  assert.match((await fake.invoke(main, 'login-session', { url: '' })).value.error, /can't read your browser's cookies/);
  assert.match((await fake.invoke(main, 'investigate-browser')).value.error, /Import → HAR/);
  assert.equal((await fake.invoke(main, 'hide-login-window')).value, true);
});

test('a token source\'s browser sign-in opens in the user\'s own browser, its address as it is, and gets the code back', async () => {
  const opts = { id: 's1', authUrl: 'https://id.example.com/authorize', clientId: 'app', scope: 'openid email', redirectUri: 'http://127.0.0.1/callback', params: [] };
  const opened = fake.calls.openExternal.length;
  const answer = fake.invoke(main, 'oauth-sign-in', opts);
  while (fake.calls.openExternal.length === opened) await new Promise((r) => setTimeout(r, 10));
  const url = fake.calls.openExternal.at(-1);
  assert.match(url, /scope=openid\+email/);
  const q = new URL(url).searchParams;
  await fetch(`${q.get('redirect_uri')}?code=c0de&state=${q.get('state')}`);
  const { value } = await answer;
  assert.deepEqual([value.ok, value.code, value.redirectUri], [true, 'c0de', q.get('redirect_uri')], JSON.stringify(value));

  const other = await fake.invoke(main, 'oauth-sign-in', { ...opts, redirectUri: 'https://app.example.com/callback' });
  assert.match(other.value.error, /has to be on this computer/);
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

test('binary values reach the page as bytes', () => {
  const { pack } = require('../host/panels');
  assert.deepEqual(pack({ a: Buffer.from('hi'), b: [new Uint8Array([1, 2])], c: 1 }), { a: { __awBytes: 'aGk=' }, b: [{ __awBytes: 'AQI=' }], c: 1 });
});

test('a page reaches only the channels preload.js uses', async () => {
  backend.ipc.handle('not-for-pages', () => 'secret');
  try {
    const r = await fake.invoke(main, 'not-for-pages');
    assert.equal(r.ok, false);
    assert.match(r.error, /Refused 'not-for-pages': not a channel API Workbench's pages use/);
    assert.match((await fake.invoke(main, 'no-such-channel')).error, /Refused 'no-such-channel'/);
    assert.equal(await backend.ipc.invoke({}, 'not-for-pages', []), 'secret', 'the extension itself still can');
    let sent = 0;
    backend.ipc.on('page-send', () => { sent++; });
    main.send({ type: 'send', channel: 'page-send', args: [] });
    assert.equal(sent, 0, 'preload.js sends on no channel, so none gets through');
  } finally { backend.ipc.removeHandler('not-for-pages'); }
});

test('a page whose Content-Security-Policy can\'t be put in doesn\'t load', async () => {
  const { pageHtml, UPSTREAM: up } = require('../host/panels');
  const tmp = fs.mkdtempSync(path.join(up, '.awv-test-'));
  try {
    const file = path.join(path.basename(tmp), 'page.html');
    fs.writeFileSync(path.join(up, file), '<html><head><meta http-equiv="Content-Security-Policy" content="default-src \'self\'"><title>x</title></head></html>');
    assert.throws(() => pageHtml(fake.vscode, main.webview, path.join(ROOT, 'webview', 'bridge.js'), file, ''), /Couldn't add the Content-Security-Policy/);
    fs.writeFileSync(path.join(up, file), '<html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src \'self\'"></head></html>');
    assert.match(pageHtml(fake.vscode, main.webview, path.join(ROOT, 'webview', 'bridge.js'), file, ''), /<meta charset="utf-8">\n {2}<meta http-equiv="Content-Security-Policy"/);
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});

test('a dismissed message box answers its Cancel / No button, as Electron does', async () => {
  const { electron } = require('../host/electron');
  const ask = (opts) => electron.dialog.showMessageBox(opts).then((r) => r.response); // the fake dismisses every box
  assert.equal(await ask({ message: 'm', buttons: ['Delete', 'Cancel'] }), 1);
  assert.equal(await ask({ message: 'm', buttons: ['Yes', '&No'] }), 1);
  assert.equal(await ask({ message: 'm', buttons: ['Delete', 'Keep'], cancelId: 1 }), 1);
  assert.equal(await ask({ message: 'm', buttons: ['OK'] }), 0);
});

test('require(\'electron\') is answered only for API Workbench\'s own files', () => {
  assert.throws(() => require('electron'), /Cannot find module 'electron'/);
});

test('automatic cleanup is off at first, shows what would go, and deletes only once it was agreed to', async () => {
  const ask = async (op, args) => (await fake.invoke(main, 'retention', { ...args, op })).value, dir = path.join(dataDir, 'job-runs', 'nightly');
  fs.mkdirSync(dir, { recursive: true });
  for (let i = 1; i <= 4; i++) fs.writeFileSync(path.join(dir, `r${i}.json`), JSON.stringify({ version: 1, id: `r${i}`, taskId: 'nightly', task: 'Nightly', state: 'finished', exitCode: 0, startedAt: `2026-01-0${i}T00:00:00Z`, body: {} }));
  const left = () => fs.readdirSync(dir).sort(), limits = { runs: { last: 1, days: null }, pipelines: { last: 30, days: null }, snapshots: { last: null, days: null } };
  assert.equal((await ask('state')).settings.on, false);
  assert.equal((await ask('pin', { kind: 'runs', id: 'r1', on: true })).ok, true);
  const { plan } = await ask('plan', { limits });
  assert.deepEqual([plan.groups[0].gone.map((x) => x.id), plan.groups[0].pinned, left().length], [['r3', 'r2'], 1, 4]);
  assert.equal((await ask('on', { limits })).ok, false);
  assert.equal((await ask('on', { limits, seen: ['r3', 'r2'] })).count, 2);
  assert.deepEqual(left(), ['r1.json', 'r4.json']);
  assert.equal((await ask('off')).settings.on, false);
});
