'use strict';
// API Workbench's main process inside the extension host: the same main/*.js modules, in the same order as
// the desktop app's main.js, registered on host/ipc.js instead of Electron's ipcMain, with host/electron.js
// answering their require('electron'). Not loaded: main.js itself (app lifecycle) and main/security.js's
// hardening, which is about Electron windows (webviews are VS Code's to sandbox). main/terminal.js, main/menu.js,
// main/meetings.js and main/update.js have stand-ins (host/terminal.js, host/desktoponly.js).
const fs = require('fs');
const { install, quit } = require('./electron');
const { createIpc } = require('./ipc');
const { createPanels } = require('./panels');
const { guardDesktopMcp } = require('./sync');

const MODULES = ['windows', 'storage', 'http', 'folders', 'har', 'login', 'oauth', 'accounts', 'claude', 'files', 'importfiles', 'fileindex',
  'projectfiles', 'obsidian', 'meetingnotes', 'localhistory', 'stories', 'cleanup', 'projectcommands', 'history', 'mdhistory', 'settingscheck', 'releasecheck', 'specs', 'git', 'gitrepo', 'logs', 'db', 'liquibase', 'schemadiff', 'permissions', 'preflight',
  'springquery', 'dbsnapshots', 'runs', 'timeline', 'netguard', 'tasks', 'pipelines', 'retention', 'schedules', 'load', 'mock', 'proxy', 'protocols', 'repofiles', 'serverlogs', 'perf', 'threaddump', 'localaws', 'gitlab', 'rally', 'aws', 'alerts', 'chat', 'sessions',
  'otel', 'backup', 'timings', 'mcp', 'audio', 'dictate', 'claudesetup', 'knowledge'];

// options: { userDataDir, secrets (vscode.SecretStorage | null), state (vscode.Memento | null), extensionPath,
//            cipher (host/desktop.js's, when userDataDir is the desktop app's folder), onBar (host/panels.js) }
// → { ipc, windows (main/windows.js's), dataDir, shared, openMain(), openBehind(), openSection(id), openSearch(), openQuery(query), invoke(channel, ...args), stop() }
async function startBackend(vscode, { userDataDir, secrets, state = null, extensionPath, cipher = null, onBar }) {
  fs.mkdirSync(userDataDir, { recursive: true, mode: 0o700 });
  const shared = !!cipher;
  // VS Code makes this folder readable by the computer's other accounts; the desktop app's own folder isn't.
  if (!shared) try { fs.chmodSync(userDataDir, 0o700); } catch { /* a file system without modes */ }
  const ipc = createIpc();
  const panels = createPanels({ vscode, ipc, extensionPath, onBar, onSearch: () => openSearch() });
  await install(vscode, { userDataDir, secrets, state, panels, cipher });
  for (const name of MODULES) require(`api-workbench/main/${name}.js`).register(ipc);
  require('./login').register(ipc, vscode, { focus: () => openMain() }); // after main/login.js, main/oauth.js and main/claude.js: replaces their login-window channels
  const terminal = require('./terminal').register(ipc, vscode);
  require('./desktoponly').register(ipc, vscode, { main: () => windows.main });
  const mcp = shared ? guardDesktopMcp(ipc, userDataDir) : null;
  const winMod = require('api-workbench/main/windows.js');
  const { windows, alive } = winMod;
  const { knowledge } = require('api-workbench/main/knowledge.js'); // its worker thread would keep the process running

  const openMain = () => { if (alive(windows.main)) windows.main.focus(); else winMod.openMainWindow(); return windows.main; };
  // Its tab opened by itself, for a schedule (host/schedule.js): the file that was being edited stays in front.
  const openBehind = async () => {
    if (alive(windows.main)) return;
    const editor = vscode.window.activeTextEditor;
    panels.quietly(() => winMod.openMainWindow());
    // VS Code has no way to open a tab behind another: it loads one once it was in front, and goes on with it when it no longer is.
    // Which had the keyboard, the file or a terminal, can't be known, so it isn't given back: what is typed next must not go to the wrong one.
    await new Promise((r) => { setTimeout(r, 250); });
    if (editor && alive(windows.main) && windows.main.isVisible()) await vscode.window.showTextDocument(editor.document, { viewColumn: editor.viewColumn, preserveFocus: true, selection: editor.selection });
  };
  // A section of the app's left bar, by its icon's id (host/sections.js). Picking the open one again closes it, as in the app.
  const openSection = (id) => {
    const toggle = !!alive(windows.main) && windows.main.isVisible();
    openMain().post({ type: 'section', id, toggle });
  };
  // The app's search everywhere, as Shift Shift in its tab opens it.
  const openSearch = () => openMain().post({ type: 'search' });
  // A @Query picked in VS Code's editor (host/querylens.js), in the app's tab beside the file: { file, line, text, show }.
  const openQuery = (query) => {
    const main = windows.main;
    // One the user can see, wherever they put it, stays there.
    if (alive(main)) { if (main.isVisible()) main.focus(); else main.beside(); } else panels.beside(() => winMod.openMainWindow());
    windows.main.post({ type: 'query', query });
  };
  // A channel called as the main page would call it (for commands such as Open Tools).
  const invoke = (channel, ...args) => ipc.invoke({ sender: windows.main?.webContents, senderFrame: { url: '' } }, channel, args);
  // → a promise: the last save is on disk
  const stop = () => { terminal.dispose(); knowledge().close(); return mcp ? mcp.around(quit) : quit(); };
  return { ipc, windows, panels, dataDir: userDataDir, shared, openMain, openBehind, openSection, openSearch, openQuery, invoke, stop };
}

module.exports = { startBackend };
