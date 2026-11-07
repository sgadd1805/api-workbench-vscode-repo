'use strict';
// API Workbench's main process inside the extension host: the same main/*.js modules, in the same order as
// the desktop app's main.js, registered on host/ipc.js instead of Electron's ipcMain, with host/electron.js
// answering their require('electron'). Not loaded: main.js itself (app lifecycle) and main/security.js's
// hardening, which is about Electron windows (webviews are VS Code's to sandbox).
const fs = require('fs');
const { install, quit } = require('./electron');
const { createIpc } = require('./ipc');
const { createPanels } = require('./panels');
const { watchSharedData, guardDesktopMcp } = require('./sync');

const MODULES = ['windows', 'storage', 'http', 'folders', 'har', 'login', 'accounts', 'claude', 'files', 'history', 'specs',
  'git', 'terminal', 'logs', 'tasks', 'load', 'mock', 'proxy', 'protocols', 'repofiles', 'serverlogs', 'otel', 'backup',
  'timings', 'mcp'];

// options: { userDataDir, secrets (vscode.SecretStorage | null), state (vscode.Memento | null), extensionPath,
//            cipher (host/desktop.js's, when userDataDir is the desktop app's folder) }
// → { ipc, windows (main/windows.js's), dataDir, shared, openMain(), invoke(channel, ...args), stop() }
async function startBackend(vscode, { userDataDir, secrets, state = null, extensionPath, cipher = null }) {
  fs.mkdirSync(userDataDir, { recursive: true });
  const shared = !!cipher;
  const ipc = createIpc();
  const panels = createPanels({ vscode, ipc, extensionPath });
  await install(vscode, { userDataDir, secrets, state, panels, cipher });
  for (const name of MODULES) require(`api-workbench/main/${name}.js`).register(ipc);
  require('./login').register(ipc, vscode); // after main/login.js and main/claude.js: replaces their login-window channels
  const sync = shared ? watchSharedData({ vscode, ipc, panels, dir: userDataDir }) : null;
  const mcp = shared ? guardDesktopMcp(ipc, userDataDir) : null;
  const winMod = require('api-workbench/main/windows.js');
  const { windows, alive } = winMod;

  const openMain = () => { if (alive(windows.main)) windows.main.focus(); else winMod.openMainWindow(); return windows.main; };
  // A channel called as the main page would call it (for commands such as Open Tools).
  const invoke = (channel, ...args) => ipc.invoke({ sender: windows.main?.webContents, senderFrame: { url: '' } }, channel, args);
  const stop = () => { sync?.close(); if (mcp) mcp.around(quit); else quit(); };
  return { ipc, windows, panels, dataDir: userDataDir, shared, sync, openMain, invoke, stop };
}

module.exports = { startBackend, MODULES };
