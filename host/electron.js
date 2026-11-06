'use strict';
// A stand-in for the `electron` module, so API Workbench's main-process modules (node_modules/api-workbench/main)
// run unchanged in the VS Code extension host. It covers what they use:
//   app          user-data path (the extension's global storage), lifecycle events (before-quit on deactivate)
//   dialog       open / save / error dialogs → vscode.window
//   shell        open links and files → vscode.env.openExternal, reveal in Finder / Explorer
//   safeStorage  AES-256-GCM with a key kept in VS Code's SecretStorage (the OS keychain)
//   BrowserWindow  app pages (they have the preload) open as webview panels (host/panels.js); the login
//                window, which loads real sites, isn't available
// install(vscode, context) must run before any API Workbench module is required.
const Module = require('module');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { EventEmitter } = require('events');

const UPSTREAM = path.dirname(require.resolve('api-workbench/package.json'));
const KEY_NAME = 'api-workbench.safeStorageKey';
const LOGIN_UNAVAILABLE = 'The login window isn\'t available in VS Code. Sign in in your browser, then copy the cookie or token into the project (Session → Creds, or the project\'s auth).';

let vscode = null, userData = null, key = null, panels = null;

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
  quit() {},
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
    return { response: Math.max(0, buttons.indexOf(picked)), checkboxChecked: false };
  },
};

// ---- shell (Electron's openPath resolves to an error message, '' on success)

const shell = {
  async openExternal(url) { await vscode.env.openExternal(vscode.Uri.parse(url)); },
  async openPath(p) {
    try { return (await vscode.env.openExternal(vscode.Uri.file(p))) ? '' : `Couldn't open ${p}`; } catch (err) { return err.message; }
  },
  showItemInFolder(p) { vscode.commands.executeCommand('revealFileInOS', vscode.Uri.file(p)); },
};

// ---- safeStorage: the async API main/vault.js uses (the key is loaded once, by install())

const sealed = (text) => {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', key, iv);
  const body = Buffer.concat([c.update(String(text), 'utf8'), c.final()]);
  return Buffer.concat([Buffer.from('awv1'), iv, c.getAuthTag(), body]);
};
const opened = (buf) => {
  const b = Buffer.from(buf);
  if (b.subarray(0, 4).toString() !== 'awv1') throw new Error('Not encrypted by API Workbench for VS Code');
  const d = crypto.createDecipheriv('aes-256-gcm', key, b.subarray(4, 16));
  d.setAuthTag(b.subarray(16, 32));
  return Buffer.concat([d.update(b.subarray(32)), d.final()]).toString('utf8');
};
const safeStorage = {
  isEncryptionAvailable: () => !!key,
  isAsyncEncryptionAvailable: async () => !!key,
  getSelectedStorageBackend: () => (key ? 'vscode_secret_storage' : 'basic_text'),
  encryptString: (text) => sealed(text),
  decryptString: (buf) => opened(buf),
  encryptStringAsync: async (text) => sealed(text),
  decryptStringAsync: async (buf) => ({ result: opened(buf), shouldReEncrypt: false }),
};

// ---- BrowserWindow: app pages only

function BrowserWindow(options = {}) {
  if (!options.webPreferences?.preload) throw new Error(LOGIN_UNAVAILABLE);
  return panels.create(options);
}
BrowserWindow.getAllWindows = () => panels.all();

// ---- installing

// The extension's key for safeStorage: made once and kept in SecretStorage (the OS keychain).
async function loadKey(secrets) {
  let hex = await secrets.get(KEY_NAME);
  if (!hex) { hex = crypto.randomBytes(32).toString('hex'); await secrets.store(KEY_NAME, hex); }
  return Buffer.from(hex, 'hex');
}

const electron = { app, dialog, shell, safeStorage, BrowserWindow, ipcMain: null, session: { defaultSession: null } };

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

// options: { userDataDir, secrets (vscode.SecretStorage) | null, panels (host/panels.js) }
async function install(vscodeApi, { userDataDir, secrets, panels: windowPanels }) {
  vscode = vscodeApi;
  userData = userDataDir;
  panels = windowPanels;
  try { key = secrets ? await loadKey(secrets) : null; } catch { key = null; } // no keychain: secrets stay plain, as on Linux without one
  hook();
  return electron;
}

// deactivate: what Electron's before-quit / will-quit listeners do (stop tasks, remove mcp.json …).
function quit() { lifecycle.emit('before-quit', { preventDefault() {} }); lifecycle.emit('will-quit', { preventDefault() {} }); }

module.exports = { install, quit, electron, UPSTREAM, LOGIN_UNAVAILABLE };
