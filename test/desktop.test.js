'use strict';
// Sharing the desktop app's data folder (host/desktop.js, host/sync.js): the desktop app's secret format,
// when sharing is refused, and a backend running on the shared folder. Its own process: install() sets the
// electron stand-in's one cipher.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { execFileSync } = require('child_process');
const { createFakeVscode, memorySecrets } = require('./fake-vscode');
const { desktopDataDir, chromiumCipher, macKeyFromPassword, sealedValues, resolveDataFolder, CACHE } = require('../host/desktop');
const { openLink } = require('../host/browser');

const ROOT = path.join(__dirname, '..');
const tmp = (name) => fs.mkdtempSync(path.join(os.tmpdir(), `awv-${name}-`));
const KEY = macKeyFromPassword('test-keychain-password');
const sealedB64 = (cipher, text) => cipher.seal(text).toString('base64');

function desktopFolder(cipher) {
  const dir = tmp('desktop');
  const db = { db: { settings: { mcp: { token: { $secret: sealedB64(cipher, 'mcp-token-123456789012345') } } },
    projects: [{ id: 'p1', name: 'Pets', auth: { type: 'bearer', token: { $secret: sealedB64(cipher, 'tok-DESKTOP') } }, envs: [], folders: [], requests: [] }],
    features: [], notes: [], tokenSources: [] } };
  fs.writeFileSync(path.join(dir, 'db.json'), JSON.stringify(db));
  fs.mkdirSync(path.join(dir, 'proxy-ca'));
  fs.writeFileSync(path.join(dir, 'proxy-ca', 'ca.key'), 'sealed:' + sealedB64(cipher, '-----BEGIN PRIVATE KEY-----'));
  return dir;
}

test('the desktop app\'s data folder is the one its CLI reads', () => {
  assert.equal(desktopDataDir('darwin', {}, '/Users/me'), '/Users/me/Library/Application Support/api-workbench');
  assert.equal(desktopDataDir('win32', { APPDATA: 'C:\\Users\\me\\AppData\\Roaming' }, 'C:\\Users\\me'), 'C:\\Users\\me\\AppData\\Roaming\\api-workbench');
  assert.equal(desktopDataDir('linux', {}, '/home/me'), '/home/me/.config/api-workbench');
});

test('macOS format: Chromium\'s v10, AES-128-CBC with an IV of spaces (checked against openssl)', () => {
  const c = chromiumCipher(KEY, 'darwin');
  const sealed = c.seal('tok-1');
  assert.equal(sealed.subarray(0, 3).toString(), 'v10');
  const viaOpenssl = execFileSync('openssl', ['enc', '-aes-128-cbc', '-K', KEY.toString('hex'), '-iv', '20'.repeat(16)], { input: 'tok-1' });
  assert.deepEqual(sealed.subarray(3), viaOpenssl);
  assert.equal(c.open(sealed), 'tok-1');
  assert.throws(() => chromiumCipher(macKeyFromPassword('another'), 'darwin').open(sealed));
});

test('Windows format: v10, 12-byte nonce, AES-256-GCM with its tag last', () => {
  const key = crypto.randomBytes(32);
  const c = chromiumCipher(key, 'win32');
  const sealed = c.seal('tok-1');
  assert.equal(sealed.subarray(0, 3).toString(), 'v10');
  const d = crypto.createDecipheriv('aes-256-gcm', key, sealed.subarray(3, 15));
  d.setAuthTag(sealed.subarray(sealed.length - 16));
  assert.equal(Buffer.concat([d.update(sealed.subarray(15, sealed.length - 16)), d.final()]).toString(), 'tok-1');
  assert.equal(c.open(sealed), 'tok-1');
  const altered = Buffer.from(sealed); altered[16] ^= 1;
  assert.throws(() => c.open(altered));
});

test('every sealed value in the folder is found: db.json, accounts.json and the proxy CA key', () => {
  const c = chromiumCipher(KEY, 'darwin');
  const dir = desktopFolder(c);
  fs.writeFileSync(path.join(dir, 'accounts.json'), JSON.stringify({ version: 2, accounts: [{ id: 'a', pass: { $secret: sealedB64(c, 'pw') } }] }));
  assert.deepEqual(sealedValues(dir).map((v) => c.open(v)).sort(), ['-----BEGIN PRIVATE KEY-----', 'mcp-token-123456789012345', 'pw', 'tok-DESKTOP']);
});

const STAMP = 'mac:20261030003008Z/20261030003008Z';
const stampIs = (s) => async () => s;
const kept = (secrets) => JSON.parse(secrets.map.get(CACHE));

test('sharing: the desktop app\'s key is used once it opens everything, and kept so the Keychain is asked once', async () => {
  const dir = desktopFolder(chromiumCipher(KEY, 'darwin'));
  const secrets = memorySecrets();
  let asked = 0;
  const readKey = async () => { asked++; return KEY; };
  const opts = { setting: 'desktop', ownDir: '/own', secrets, platform: 'darwin', dir, readKey, readStamp: stampIs(STAMP) };
  const first = await resolveDataFolder(opts);
  assert.deepEqual([first.shared, first.dir, asked], [true, dir, 1]);
  assert.deepEqual(kept(secrets), { key: KEY.toString('hex'), stamp: STAMP });
  const again = await resolveDataFolder(opts);
  assert.deepEqual([again.shared, asked], [true, 1], 'the kept key, no second prompt');
});

test('a kept key is used only while it is still the desktop app\'s: same stamp, or with no stamp, it opens the secrets there', async () => {
  const empty = tmp('desktop-empty'); // nothing sealed yet: the secrets can't show a key is stale
  const run = async ({ dir = empty, cache, stamp, key = KEY }) => {
    const secrets = memorySecrets();
    if (cache !== undefined) secrets.map.set(CACHE, cache);
    let asked = 0;
    const r = await resolveDataFolder({ setting: 'desktop', ownDir: '/own', secrets, platform: 'darwin', dir, readKey: async () => { asked++; return key; }, readStamp: stampIs(stamp) });
    return { r, asked, secrets };
  };
  const old = macKeyFromPassword('old').toString('hex');
  const same = await run({ cache: JSON.stringify({ key: old, stamp: STAMP }), stamp: STAMP });
  assert.equal(same.asked, 0, 'same stamp: the kept key');

  const reset = await run({ cache: JSON.stringify({ key: old, stamp: STAMP }), stamp: 'mac:20261201000000Z/20261201000000Z' });
  assert.equal(reset.asked, 1, 'the desktop app has a new key: asked again, even with nothing sealed to check');
  assert.deepEqual(kept(reset.secrets), { key: KEY.toString('hex'), stamp: 'mac:20261201000000Z/20261201000000Z' });

  assert.equal((await run({ cache: old, stamp: null })).asked, 1, 'no stamp and nothing sealed: asked again');
  assert.equal((await run({ cache: old, stamp: STAMP })).asked, 1, 'a key kept before stamps, nothing sealed: asked again');
  const full = desktopFolder(chromiumCipher(KEY, 'darwin'));
  assert.equal((await run({ dir: full, cache: KEY.toString('hex'), stamp: null })).asked, 0, 'no stamp, but it opens the secrets there');
  const changed = await run({ dir: full, cache: JSON.stringify({ key: KEY.toString('hex'), stamp: STAMP }), stamp: 'mac:other' });
  assert.equal(changed.asked, 1, 'a changed stamp wins over secrets that still open');
});

test('sharing is refused, never forced, when it would lose the desktop app\'s secrets', async () => {
  const dir = desktopFolder(chromiumCipher(KEY, 'darwin'));
  const own = { setting: 'desktop', ownDir: '/own', secrets: memorySecrets(), platform: 'darwin', dir, readStamp: stampIs(STAMP) };
  const refused = async (opts, why) => {
    const r = await resolveDataFolder({ ...own, ...opts });
    assert.deepEqual([r.shared, r.dir], [false, '/own']);
    if (why) assert.match(r.reason, why);
  };
  await refused({ setting: 'extension' });
  await refused({ dir: path.join(dir, 'missing') }, /wasn't found/);
  await refused({ platform: 'linux' }, /macOS and Windows only/);
  await refused({ readKey: async () => macKeyFromPassword('wrong') }, /doesn't open its saved secrets/);
  await refused({ readKey: async () => null }, /no encryption key yet/);
  await refused({ readKey: async () => { throw new Error('The Keychain didn\'t give VS Code the desktop app\'s key (User canceled)'); } }, /User canceled/);
  const stale = memorySecrets(); stale.map.set(CACHE, macKeyFromPassword('old').toString('hex'));
  const r = await resolveDataFolder({ ...own, secrets: stale, readKey: async () => KEY });
  assert.equal(r.shared, true, 'a kept key that no longer fits is replaced by asking again');
  assert.deepEqual(kept(stale), { key: KEY.toString('hex'), stamp: STAMP });
});

test('web links open in a VS Code tab; other schemes, the browser setting or no Simple Browser go outside', async () => {
  const fake = createFakeVscode();
  assert.equal(await openLink(fake.vscode, 'https://docs.example.com/'), 'tab');
  assert.equal(fake.calls.commands.at(-1)[0], 'simpleBrowser.api.open');
  assert.equal(await openLink(fake.vscode, 'mailto:me@example.com'), 'browser');
  assert.equal(await openLink(fake.vscode, 'https://docs.example.com/', { external: true }), 'browser');
  fake.config.openLinksIn = 'browser';
  assert.equal(await openLink(fake.vscode, 'https://docs.example.com/'), 'browser');
  delete fake.config.openLinksIn;
  fake.failingCommands.add('simpleBrowser.api.open');
  assert.equal(await openLink(fake.vscode, 'https://docs.example.com/'), 'browser');
  assert.deepEqual(fake.calls.openExternal, ['mailto:me@example.com', 'https://docs.example.com/', 'https://docs.example.com/', 'https://docs.example.com/']);
});

// ---- a backend on the shared folder
let fake, backend, main, dir, blocker; // blocker: holds a port, as the desktop app's MCP server would
const cipher = chromiumCipher(KEY, 'darwin');
const until = async (fn, ms = 3000) => { const end = Date.now() + ms; while (!fn()) { if (Date.now() > end) return false; await new Promise((r) => setTimeout(r, 20)); } return true; };

before(async () => {
  dir = desktopFolder(cipher);
  fake = createFakeVscode();
  const { startBackend } = require('../host/backend');
  backend = await startBackend(fake.vscode, { userDataDir: dir, cipher, secrets: memorySecrets(), extensionPath: ROOT });
  backend.openMain();
  main = fake.panels[0];
  main.send({ type: 'ready' });
  blocker = require('net').createServer();
  await new Promise((r) => blocker.listen(0, '127.0.0.1', r));
});
after(() => { backend.stop(); blocker.close(); fs.rmSync(dir, { recursive: true, force: true }); });

test('shared: the desktop app\'s secrets open, and the extension\'s are sealed so the desktop app can open them', async () => {
  assert.equal(backend.shared, true);
  assert.equal(backend.dataDir, dir);
  const got = await fake.invoke(main, 'storage-get');
  assert.equal(got.value.secretsUnreadable, undefined);
  assert.equal(got.value.db.projects[0].auth.token, 'tok-DESKTOP');
  got.value.db.projects[0].auth.token = 'tok-FROM-VSCODE';
  assert.equal((await fake.invoke(main, 'storage-set', got.value)).ok, true);
  const onDisk = JSON.parse(fs.readFileSync(path.join(dir, 'db.json'), 'utf8'));
  const sealed = Buffer.from(onDisk.db.projects[0].auth.token.$secret, 'base64');
  assert.equal(sealed.subarray(0, 3).toString(), 'v10', 'the desktop app\'s format');
  assert.equal(chromiumCipher(KEY, 'darwin').open(sealed), 'tok-FROM-VSCODE');
});

test('shared: a change the desktop app saves reloads the main page; the extension\'s own saves don\'t', async () => {
  let reloads = 0;
  const win = backend.panels.all().find((w) => w.file === 'index.html');
  const reload = win.reload.bind(win);
  win.reload = () => { reloads++; return reload(); };

  const got = await fake.invoke(main, 'storage-get');
  got.value.db.projects[0].name = 'Pets (VS Code)';
  await fake.invoke(main, 'storage-set', got.value);
  await new Promise((r) => setTimeout(r, 700));
  assert.equal(reloads, 0, 'its own save');

  const db = JSON.parse(fs.readFileSync(path.join(dir, 'db.json'), 'utf8'));
  db.db.projects[0].name = 'Pets (desktop)';
  fs.writeFileSync(path.join(dir, 'db.json'), JSON.stringify(db)); // as the desktop app saves
  assert.ok(await until(() => reloads === 1), 'reloaded');
  assert.match(fake.calls.status.at(-1), /reloaded with changes from the desktop app/);
});

test('shared: a desktop save that lands while the extension reads or saves still reloads the page', async () => {
  let reloads = 0;
  const win = backend.panels.all().find((w) => w.file === 'index.html');
  const reload = win.reload.bind(win);
  win.reload = () => { reloads++; return reload(); };
  const db = JSON.parse(fs.readFileSync(path.join(dir, 'db.json'), 'utf8'));
  db.db.projects[0].name = 'Pets (desktop, again)';
  main.send({ type: 'ready' }); // the page the last test reloaded is listening again
  fs.writeFileSync(path.join(dir, 'db.json'), JSON.stringify(db)); // as the desktop app saves …
  await fake.invoke(main, 'storage-get'); // … while the extension reads (this once took the file as its own)
  assert.ok(await until(() => reloads === 1), 'reloaded');
  main.send({ type: 'ready' }); // the reloaded page's bridge says it's listening
});

test('shared: the reloaded page really loads again, and nothing from the page it replaced gets through', async () => {
  const win = backend.panels.all().find((w) => w.file === 'index.html');
  const loads = main.loads;
  let finish;
  backend.ipc.removeHandler('term-shells');
  backend.ipc.handle('term-shells', () => new Promise((r) => { finish = r; }));
  main.send({ type: 'invoke', id: 9001, channel: 'term-shells', args: [] }); // still running when the page reloads
  await win.reload();
  assert.equal(main.loads, loads + 1, 'VS Code was given different HTML');

  const before = fs.readFileSync(path.join(dir, 'db.json'), 'utf8');
  main.send({ type: 'invoke', id: 9002, channel: 'storage-set', args: [{ db: { settings: {}, projects: [] } }] }); // the old page's last save
  main.send({ type: 'ready' });
  finish('late');
  assert.equal((await fake.invoke(main, 'storage-get')).ok, true, 'the new page is answered');
  assert.equal(fs.readFileSync(path.join(dir, 'db.json'), 'utf8'), before, 'the old page\'s copy isn\'t saved');
  assert.equal(main.posted.some((m) => m.id === 9001 || m.id === 9002), false, 'the new page gets no answer meant for the old one');
});

test('shared: a failed MCP start (the desktop app has the port) leaves mcp.json the desktop app\'s', async () => {
  const r = await fake.invoke(main, 'mcp-start', { port: blocker.address().port, token: 'x'.repeat(32) });
  assert.equal(r.value.ok, false);
  assert.match(r.value.error, /already in use/);
});

test('shared: quitting leaves the desktop app\'s mcp.json in place', () => {
  const info = JSON.stringify({ url: 'http://127.0.0.1:3920/mcp', port: 3920, token: 'desktop-token' });
  fs.writeFileSync(path.join(dir, 'mcp.json'), info);
  backend.stop();
  assert.equal(fs.readFileSync(path.join(dir, 'mcp.json'), 'utf8'), info);
});
