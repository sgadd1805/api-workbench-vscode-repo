'use strict';
// API Workbench's main process inside the extension host: the same main/*.js modules, in the same order as
// the desktop app's main.js, registered on host/ipc.js instead of Electron's ipcMain, with host/electron.js
// answering their require('electron'). Not loaded: main.js itself (app lifecycle) and main/security.js's
// hardening, which is about Electron windows (webviews are VS Code's to sandbox).
const fs = require('fs');
const { install, quit } = require('./electron');
const { createIpc } = require('./ipc');
const { createPanels } = require('./panels');

const MODULES = ['windows', 'storage', 'http', 'folders', 'har', 'login', 'accounts', 'claude', 'files', 'history', 'specs',
  'git', 'terminal', 'logs', 'tasks', 'load', 'mock', 'proxy', 'protocols', 'repofiles', 'serverlogs', 'otel', 'backup',
  'timings', 'mcp'];

// options: { userDataDir, secrets (vscode.SecretStorage | null), extensionPath }
// → { ipc, windows (main/windows.js's), openMain(), invoke(channel, ...args), stop() }
async function startBackend(vscode, { userDataDir, secrets, extensionPath }) {
  fs.mkdirSync(userDataDir, { recursive: true });
  const ipc = createIpc();
  const panels = createPanels({ vscode, ipc, extensionPath });
  await install(vscode, { userDataDir, secrets, panels });
  for (const name of MODULES) require(`api-workbench/main/${name}.js`).register(ipc);
  require('./login').register(ipc, vscode); // after main/login.js and main/claude.js: replaces their login-window channels
  const winMod = require('api-workbench/main/windows.js');
  const { windows, alive } = winMod;

  const openMain = () => { if (alive(windows.main)) windows.main.focus(); else winMod.openMainWindow(); return windows.main; };
  // A channel called as the main page would call it (for commands such as Open Tools).
  const invoke = (channel, ...args) => ipc.invoke({ sender: windows.main?.webContents, senderFrame: { url: '' } }, channel, args);
  return { ipc, windows, openMain, invoke, stop: quit };
}

module.exports = { startBackend, MODULES };
