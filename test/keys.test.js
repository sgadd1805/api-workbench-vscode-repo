'use strict';
// safeStorage's key (host/electron.js), in a process of its own: install() sets the module's one key.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createFakeVscode, memorySecrets } = require('./fake-vscode');
const { install, electron } = require('../host/electron');

const KEY = 'api-workbench.safeStorageKey';
const memento = () => { const m = new Map(); return { get: (k) => m.get(k), update: async (k, v) => { m.set(k, v); }, map: m }; };
const setup = (secrets, state) => {
  const fake = createFakeVscode();
  return install(fake.vscode, { userDataDir: os.tmpdir(), secrets, state, panels: null }).then(() => fake);
};
const tick = () => new Promise((res) => setTimeout(res, 10));

test('first run: a key is made, kept in SecretStorage, and remembered as made', async () => {
  const secrets = memorySecrets(), state = memento();
  await setup(secrets, state);
  assert.match(secrets.map.get(KEY), /^[0-9a-f]{64}$/);
  assert.equal(state.get('api-workbench.safeStorageKeyMade'), true);
  const { safeStorage } = electron;
  assert.equal(safeStorage.decryptString(safeStorage.encryptString('tok-1')), 'tok-1');
});

test('a key from before the flag existed is kept and the flag set', async () => {
  const secrets = memorySecrets(), state = memento();
  const hex = 'ab'.repeat(32);
  secrets.map.set(KEY, hex);
  await setup(secrets, state);
  assert.equal(secrets.map.get(KEY), hex);
  assert.equal(state.get('api-workbench.safeStorageKeyMade'), true);
});

test('a keychain that doesn\'t give the key back never gets a new one silently, and nothing is saved in plain text', async () => {
  const secrets = memorySecrets(), state = memento();
  await setup(secrets, state);
  const sealedBefore = electron.safeStorage.encryptString('tok-old');
  secrets.map.delete(KEY); // the keychain answers nothing (locked, access refused)
  const fake = await setup(secrets, state);
  assert.equal(secrets.map.has(KEY), false, 'no new key replaced it');
  const { safeStorage } = electron;
  assert.equal(await safeStorage.isAsyncEncryptionAvailable(), true, 'still counts as protected: the vault must not fall back to plain text');
  assert.throws(() => safeStorage.encryptString('tok-new'), /encryption key isn't available/);
  assert.throws(() => safeStorage.decryptString(sealedBefore), /encryption key isn't available/);
  assert.match(fake.calls.warnings.at(-1).message, /couldn't read its encryption key/);
  assert.equal(fake.calls.warnings.at(-1).rest[0], 'Make a new key');
});

test('saved secrets and no key: it doesn\'t open, so they aren\'t blanked, and opens once the keychain gives the key', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'awv-keys-'));
  try {
    const secrets = memorySecrets(), state = memento();
    const start = () => install(createFakeVscode().vscode, { userDataDir: dir, secrets, state, panels: null });
    await start();
    const sealed = electron.safeStorage.encryptString('tok-old').toString('base64');
    fs.writeFileSync(path.join(dir, 'db.json'), JSON.stringify({ db: { projects: [{ auth: { token: { $secret: sealed } } }] } }));
    const hex = secrets.map.get(KEY);
    const { get } = secrets;

    secrets.map.delete(KEY); // answers nothing
    await assert.rejects(start(), /encryption key/);
    secrets.get = async () => { throw new Error('locked'); };
    await assert.rejects(start(), /encryption key/);
    secrets.get = get;
    state.map.clear(); // not remembered as made: the saved secrets show it was
    await assert.rejects(start(), /encryption key/);
    assert.equal(secrets.map.has(KEY), false, 'no new key replaced it');

    secrets.map.set(KEY, hex);
    await start();
    assert.equal(electron.safeStorage.decryptString(Buffer.from(sealed, 'base64')), 'tok-old');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('the user can choose to make a new key', async () => {
  const secrets = memorySecrets(), state = memento();
  state.map.set('api-workbench.safeStorageKeyMade', true);
  const fake = createFakeVscode();
  fake.vscode.window.showWarningMessage = async () => 'Make a new key';
  await install(fake.vscode, { userDataDir: os.tmpdir(), secrets, state, panels: null });
  await tick();
  assert.match(secrets.map.get(KEY), /^[0-9a-f]{64}$/);
  assert.match(fake.calls.info.at(-1), /Reload the window/);
});

test('no SecretStorage: no protection, as on Linux without a keyring', async () => {
  await setup(null, memento());
  assert.equal(electron.safeStorage.isEncryptionAvailable(), false);
  assert.equal(electron.safeStorage.getSelectedStorageBackend(), 'basic_text');
});

test('sealed values with a shortened or altered tag are refused', async () => {
  await setup(memorySecrets(), memento());
  const { safeStorage } = electron;
  const sealed = safeStorage.encryptString('tok-1');
  assert.throws(() => safeStorage.decryptString(sealed.subarray(0, 20)), /Not encrypted by API Workbench/);
  const altered = Buffer.from(sealed); altered[20] ^= 1;
  assert.throws(() => safeStorage.decryptString(altered));
});
