'use strict';
// A stand-in for the `electron` module, so API Workbench's main-process modules (node_modules/api-workbench/main)
// run unchanged in the VS Code extension host. It covers what they use:
//   app          user-data path (the extension's global storage), lifecycle events (before-quit on deactivate)
//   dialog       open / save / error dialogs → vscode.window
//   shell        web links → a VS Code tab (host/browser.js), files → vscode.env.openExternal, reveal in Finder / Explorer,
//                the trash → vscode.workspace.fs
//   safeStorage  the desktop app's own format and key when sharing its data (host/desktop.js); else AES-256-GCM
//                with a key kept in VS Code's SecretStorage (the OS keychain)
//   BrowserWindow  app pages (they have the preload) open as webview panels (host/panels.js); the login
//                window, which loads real sites, isn't available
//   Notification a VS Code message with a Show button, in this window (VS Code gives extensions no notifications of the system)
// install(vscode, context) must run before any API Workbench module is required.
const Module = require('module');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { EventEmitter } = require('events');
const { sealedValues } = require('./desktop');
const { openLink } = require('./browser');
const { UPSTREAM } = require('./panels');

const KEY_NAME = 'api-workbench.safeStorageKey';
const LOGIN_UNAVAILABLE = 'The login window isn\'t available in VS Code. Sign in in your browser, then copy the cookie or token into the project (Session → Creds, or the project\'s auth).';

let vscode = null, userData = null, key = null, panels = null;
let keyMissing = false; // a key was made before but the keychain didn't give it back

// ---- app

const lifecycle = new EventEmitter();
const app = {
  getPath(name) {
    switch (name) {
      case 'userData': return userData;
      case 'appData': return path.dirname(userData);
      case 'home': return os.homedir();
      case 'temp': return os.tmpdir();
      case 'downloads': return path.join(os.homedir(), 'Downloads');
      default: return userData;
    }
  },
  getName: () => 'API Workbench',
  getVersion: () => require('api-workbench/package.json').version,
  isPackaged: true,
  whenReady: () => Promise.resolve(),
  isReady: () => true,
  on: (event, fn) => { lifecycle.on(event, fn); return app; },
  once: (event, fn) => { lifecycle.once(event, fn); return app; },
  quit() { quitAgain(); },
  setAppUserModelId() {},
};

// ---- dialog

// Electron filters [{ name, extensions }] → VS Code's { name: extensions } ('*' means any file in both).
const filtersOf = (list) => (list?.length ? Object.fromEntries(list.map((f) => [f.name, f.extensions])) : undefined);
const uriOf = (p) => {
  if (!p) return undefined;
  const base = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath || os.homedir();
  return vscode.Uri.file(path.isAbsolute(p) ? p : path.join(base, p));
};

const dialog = {
  async showOpenDialog(_win, opts) {
    const o = opts || _win || {};
    const props = o.properties || ['openFile'];
    const uris = await vscode.window.showOpenDialog({
      title: o.title, defaultUri: uriOf(o.defaultPath), filters: filtersOf(o.filters), openLabel: o.buttonLabel,
      canSelectFiles: props.includes('openFile') || !props.includes('openDirectory'),
      canSelectFolders: props.includes('openDirectory'), canSelectMany: props.includes('multiSelections'),
    });
    return uris?.length ? { canceled: false, filePaths: uris.map((u) => u.fsPath) } : { canceled: true, filePaths: [] };
  },
  async showSaveDialog(_win, opts) {
    const o = opts || _win || {};
    const uri = await vscode.window.showSaveDialog({ title: o.title, defaultUri: uriOf(o.defaultPath), filters: filtersOf(o.filters), saveLabel: o.buttonLabel });
    return uri ? { canceled: false, filePath: uri.fsPath } : { canceled: true, filePath: undefined };
  },
  showErrorBox(title, content) { vscode.window.showErrorMessage(`${title}: ${content}`); },
  async showMessageBox(_win, opts) {
    const o = opts || _win || {};
    const buttons = o.buttons || ['OK'];
    const picked = await vscode.window.showInformationMessage(o.message, { modal: true, detail: o.detail }, ...buttons);
    const index = buttons.indexOf(picked);
    if (index >= 0) return { response: index, checkboxChecked: false };
    // Dismissed (Esc / VS Code's own Cancel): Electron answers cancelId, else the first Cancel / No button, else 0.
    const cancelId = Number.isInteger(o.cancelId) ? o.cancelId : buttons.findIndex((b) => /^(cancel|no)$/i.test(String(b).replace(/&/g, '').trim()));
    return { response: Math.max(0, cancelId), checkboxChecked: false };
  },
};

// ---- shell (Electron's openPath resolves to an error message, '' on success)

const shell = {
  async openExternal(url) { await openLink(vscode, url); }, // web pages in a VS Code tab (host/browser.js)
  async openPath(p) {
    try { return (await vscode.env.openExternal(vscode.Uri.file(p))) ? '' : `Couldn't open ${p}`; } catch (err) { return err.message; }
  },
  async trashItem(p) { await vscode.workspace.fs.delete(vscode.Uri.file(p), { recursive: true, useTrash: true }); },
  showItemInFolder(p) { vscode.commands.executeCommand('revealFileInOS', vscode.Uri.file(p)); },
};

// ---- safeStorage: the async API main/vault.js uses (the key is loaded once, by install())

const NO_KEY = 'API Workbench\'s encryption key isn\'t available (see the warning about the keychain)';
const ownCipher = {
  seal(text) {
    if (!key) throw new Error(NO_KEY);
    const iv = crypto.randomBytes(12);
    const c = crypto.createCipheriv('aes-256-gcm', key, iv);
    const body = Buffer.concat([c.update(String(text), 'utf8'), c.final()]);
    return Buffer.concat([Buffer.from('awv1'), iv, c.getAuthTag(), body]);
  },
  open(buf) {
    const b = Buffer.from(buf);
    if (b.length < 32 || b.subarray(0, 4).toString() !== 'awv1') throw new Error('Not encrypted by API Workbench for VS Code');
    if (!key) throw new Error(NO_KEY);
    const d = crypto.createDecipheriv('aes-256-gcm', key, b.subarray(4, 16), { authTagLength: 16 });
    d.setAuthTag(b.subarray(16, 32));
    return Buffer.concat([d.update(b.subarray(32)), d.final()]).toString('utf8');
  },
};
// Sharing the desktop app's data (host/desktop.js): its own format and key instead, so both read each other's.
let shared = null; // { seal, open } | null
const seal = (text) => (shared || ownCipher).seal(text);
const open = (buf) => (shared || ownCipher).open(buf);
const protectedNow = () => !!shared || !!key || keyMissing;
const safeStorage = {
  // keyMissing still counts as available, so secrets fail to seal (an error) rather than being saved in plain text.
  isEncryptionAvailable: protectedNow,
  isAsyncEncryptionAvailable: async () => protectedNow(),
  getSelectedStorageBackend: () => (shared ? 'desktop_app' : key || keyMissing ? 'vscode_secret_storage' : 'basic_text'),
  encryptString: seal,
  decryptString: open,
  encryptStringAsync: async (text) => seal(text),
  decryptStringAsync: async (buf) => ({ result: open(buf), shouldReEncrypt: false }),
};

// ---- BrowserWindow: app pages only

function BrowserWindow(options = {}) {
  if (!options.webPreferences?.preload) throw new Error(LOGIN_UNAVAILABLE);
  return panels.create(options);
}
BrowserWindow.getAllWindows = () => panels.all();

// ---- Notification (main/alerts.js)

class Notification extends EventEmitter {
  constructor({ title = '', body = '' } = {}) { super(); this.title = title; this.body = body; }
  static isSupported() { return true; }
  show() {
    const SHOW = 'Show';
    Promise.resolve(vscode.window.showWarningMessage([this.title, this.body].filter(Boolean).join('. '), SHOW)).then((picked) => this.emit(picked === SHOW ? 'click' : 'close'));
  }
}

// ---- installing

// The extension's key for safeStorage: made once and kept in SecretStorage (the OS keychain). globalState
// remembers that it was made, so a keychain that answers nothing (locked, or access refused) never leads to a
// new key replacing it, which would leave every secret sealed so far unreadable. Then the key is null (secrets
// can't be opened or sealed) and the user decides: try again, or make a new key. Secrets already saved in the
// data folder say the same as the flag: they were sealed with a key that isn't here now.
const KEY_MADE = 'api-workbench.safeStorageKeyMade';
const hasSealed = () => sealedValues(userData).length > 0;
const isKey = (hex) => typeof hex === 'string' && /^[0-9a-f]{64}$/i.test(hex);
async function loadKey(secrets, state) {
  const madeBefore = !!state?.get(KEY_MADE) || hasSealed();
  let hex = null;
  try { hex = await secrets.get(KEY_NAME); } catch (err) { if (!madeBefore) throw err; }
  if (isKey(hex)) { if (state && !state.get(KEY_MADE)) await state.update(KEY_MADE, true); return Buffer.from(hex, 'hex'); }
  if (madeBefore) { keyMissing = true; offerNewKey(secrets); return null; }
  const made = crypto.randomBytes(32).toString('hex');
  await secrets.store(KEY_NAME, made);
  await state?.update(KEY_MADE, true);
  return Buffer.from(made, 'hex');
}

const NEW_KEY = 'Make a new key';
function offerNewKey(secrets) {
  const next = hasSealed() ? 'It hasn\'t opened, so that they aren\'t lost. Unlock the keychain or allow VS Code access to it, then open API Workbench again. '
    : 'Allow VS Code access to the keychain and reload the window. ';
  Promise.resolve(vscode.window.showWarningMessage(
    'API Workbench couldn\'t read its encryption key from the keychain, so saved secrets (tokens, passwords) can\'t be '
    + `opened. ${next}If the key is gone for good, make a new one: `
    + 'secrets saved with the old key are then lost and need entering again.', NEW_KEY,
  )).then(async (choice) => {
    if (choice !== NEW_KEY) return;
    await secrets.store(KEY_NAME, crypto.randomBytes(32).toString('hex'));
    vscode.window.showInformationMessage('New key made. Reload the window (Developer: Reload Window) to use it.');
  }).catch((err) => vscode.window.showErrorMessage(`API Workbench couldn't save a new key: ${err.message}`));
}

// Its caches are VS Code's, which has no way to clear them for one extension.
const defaultSession = { clearCache: async () => {}, clearCodeCaches: async () => {} };

const electron = { app, dialog, shell, safeStorage, BrowserWindow, Notification, ipcMain: null, session: { defaultSession } };

// Answers require('electron') from API Workbench's own files; nothing else is affected.
let hooked = false;
function hook() {
  if (hooked) return;
  hooked = true;
  const load = Module._load;
  Module._load = function (request, parent, ...rest) {
    if (request === 'electron' && parent?.filename?.startsWith(UPSTREAM + path.sep)) return electron;
    return load.call(this, request, parent, ...rest);
  };
}

// options: { userDataDir, secrets (vscode.SecretStorage) | null, state (vscode.Memento) | null, panels (host/panels.js) }
// cipher: the desktop app's (host/desktop.js) when sharing its data folder; then the extension's own key isn't used.
async function install(vscodeApi, { userDataDir, secrets, state, panels: windowPanels, cipher = null }) {
  vscode = vscodeApi;
  userData = userDataDir;
  panels = windowPanels;
  keyMissing = false;
  shared = cipher;
  key = null;
  // No SecretStorage at all (or it throws on first use): secrets stay plain, as on Linux without a keyring.
  // A key made before that the keychain now withholds is keyMissing instead (see loadKey).
  if (!shared && secrets) {
    try { key = await loadKey(secrets, state); } catch {
      keyMissing = !!state?.get(KEY_MADE);
      if (keyMissing) offerNewKey(secrets);
    }
  }
  hook();
  // API Workbench's storage turns a secret it can't open into '' and saves, so it must not open these.
  if (keyMissing && hasSealed()) throw Object.assign(new Error('its encryption key couldn\'t be read from the keychain'), { shown: true });
  return electron;
}

// deactivate: what Electron's before-quit / will-quit listeners do (stop tasks, remove mcp.json …). One that isn't
// done yet (main/storage.js, saving) prevents will-quit and calls app.quit() when it is. → a promise of that
let quitAgain = () => {};
function quit() {
  lifecycle.emit('before-quit', { preventDefault() {} });
  let waiting = false;
  const done = new Promise((resolve) => { quitAgain = resolve; });
  lifecycle.emit('will-quit', { preventDefault() { waiting = true; } });
  return waiting ? done : Promise.resolve();
}

module.exports = { install, quit, electron };
