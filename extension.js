'use strict';
// API Workbench for VS Code. The app's own pages and main-process modules (the api-workbench package) run
// here: pages in webview panels, main modules in the extension host (host/backend.js). The backend starts on
// the first command, so activating costs nothing until API Workbench is opened.
const vscode = require('vscode');
const { startBackend } = require('./host/backend');

let backend = null;
let starting = null;

function ensureBackend(context) {
  return (starting ||= startBackend(vscode, {
    userDataDir: context.globalStorageUri.fsPath,
    secrets: context.secrets,
    extensionPath: context.extensionPath,
  }).then((b) => (backend = b)).catch((err) => {
    starting = null;
    vscode.window.showErrorMessage(`API Workbench couldn't start: ${err.message}`);
    throw err;
  }));
}

function activate(context) {
  const command = (id, run) => context.subscriptions.push(vscode.commands.registerCommand(id, async () => {
    try { await run(await ensureBackend(context)); } catch (err) { if (backend) vscode.window.showErrorMessage(err.message); }
  }));
  command('apiWorkbench.open', (b) => b.openMain());
  // Tools works on its own; Notes reads and edits its notes through the main page, so that opens first.
  command('apiWorkbench.openTools', (b) => b.invoke('open-tools-window'));
  command('apiWorkbench.openNotes', (b) => { b.openMain(); return b.invoke('open-notes-window'); });
  command('apiWorkbench.showDataFolder', () => vscode.commands.executeCommand('revealFileInOS', context.globalStorageUri));
}

// Stops tasks, log sources, servers and the MCP server, as quitting the desktop app does.
function deactivate() { backend?.stop(); }

module.exports = { activate, deactivate };
