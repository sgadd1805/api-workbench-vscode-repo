'use strict';
// API Workbench for VS Code. The app's own pages and main-process modules (the api-workbench package) run
// here: pages in webview panels, main modules in the extension host (host/backend.js). The backend starts on
// the first command, so activating costs nothing until API Workbench is opened.
// Data: the desktop app's own folder, shared with it (host/desktop.js), unless apiWorkbench.dataFolder is
// "extension" or sharing isn't possible; then the extension's global storage.
const fs = require('fs');
const path = require('path');
const vscode = require('vscode');
const { startBackend } = require('./host/backend');
const { resolveDataFolder } = require('./host/desktop');
const { createRecorder } = require('./host/recorder');
const { createAudioMessages } = require('./host/audiomessages');

const SHARED_NOTICE = 'api-workbench.sharedNoticeShown';
const NOT_FOUND_NOTICE = 'api-workbench.desktopNotFoundShown';

let backend = null;
let starting = null;
let recorder = null;

const dataSetting = () => vscode.workspace.getConfiguration('apiWorkbench').get('dataFolder', 'desktop');

async function pickData(context) {
  const ownDir = context.globalStorageUri.fsPath;
  const data = await resolveDataFolder({
    setting: dataSetting(), ownDir, secrets: context.secrets,
    onAsk: () => {
      if (process.platform === 'darwin') {
        vscode.window.showInformationMessage('To share the desktop app\'s data, macOS will ask whether VS Code may use the '
          + '"api-workbench Safe Storage" key. Choose Allow (Always Allow would let any program read it without asking).');
      }
    },
  });
  if (data.shared) {
    if (!context.globalState.get(SHARED_NOTICE)) {
      context.globalState.update(SHARED_NOTICE, true);
      if (fs.existsSync(path.join(ownDir, 'db.json'))) {
        vscode.window.showInformationMessage('API Workbench now shares the desktop app\'s projects, history and settings. '
          + 'What you made in the extension before is still in its own folder: to bring it over, set API Workbench › Data Folder '
          + 'to "extension", use Backup → Export, set it back, then Backup → Restore.');
      }
    }
  } else if (data.reason) {
    if (/wasn't found/.test(data.reason)) {
      if (!context.globalState.get(NOT_FOUND_NOTICE)) {
        context.globalState.update(NOT_FOUND_NOTICE, true);
        vscode.window.showInformationMessage(`${data.reason}, so API Workbench keeps its own data in VS Code. Install and open the desktop app, then reload the window to share it.`);
      }
    } else {
      const USE_OWN = 'Use Extension\'s Own Data';
      Promise.resolve(vscode.window.showWarningMessage(`API Workbench isn't sharing the desktop app's data: ${data.reason}. `
        + 'It is using the extension\'s own data for now; reload the window to try again.', USE_OWN))
        .then((c) => c === USE_OWN && vscode.workspace.getConfiguration('apiWorkbench').update('dataFolder', 'extension', vscode.ConfigurationTarget.Global));
    }
  }
  return data;
}

function ensureBackend(context) {
  return (starting ||= pickData(context).then((data) => startBackend(vscode, {
    userDataDir: data.dir,
    cipher: data.cipher || null,
    secrets: context.secrets,
    state: context.globalState,
    extensionPath: context.extensionPath,
  })).then((b) => (backend = b)).catch((err) => {
    starting = null;
    if (!err.shown) vscode.window.showErrorMessage(`API Workbench couldn't start: ${err.message}`); // shown: host/electron.js said why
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
  command('apiWorkbench.showDataFolder', (b) => vscode.commands.executeCommand('revealFileInOS', vscode.Uri.file(b.dataDir)));

  // Recording runs on its own (ffmpeg or sox from the extension host, host/recorder.js): no backend needed.
  recorder = createRecorder({ vscode });
  const run = (fn) => async () => { try { await fn(); } catch (err) { vscode.window.showErrorMessage(err.message); } };
  context.subscriptions.push(vscode.commands.registerCommand('apiWorkbench.recordAudio', run(() => recorder.start())));
  context.subscriptions.push(vscode.commands.registerCommand('apiWorkbench.stopRecording', run(() => recorder.stop())));
  // Text sent as sound (audiomodem.py's format), from and to WAV files: no backend needed either.
  const messages = createAudioMessages({ vscode });
  context.subscriptions.push(vscode.commands.registerCommand('apiWorkbench.decodeAudioMessage', (uri) => run(() => messages.decode(uri instanceof vscode.Uri ? uri : undefined))()));
  context.subscriptions.push(vscode.commands.registerCommand('apiWorkbench.encodeAudioMessage', run(() => messages.encode())));
  context.subscriptions.push(vscode.commands.registerCommand('apiWorkbench.playAudioMessage', run(() => messages.play())));

  // The activity bar's API Workbench view: empty, so VS Code shows its welcome buttons (package.json viewsWelcome).
  context.subscriptions.push(vscode.window.registerTreeDataProvider('apiWorkbench.home', { getChildren: () => [], getTreeItem: (x) => x }));

  // Which data folder is used is settled when the backend starts: a change needs a reload once it's running.
  context.subscriptions.push(vscode.workspace.onDidChangeConfiguration((e) => {
    if (!e.affectsConfiguration('apiWorkbench.dataFolder') || !backend) return;
    const RELOAD = 'Reload Window';
    Promise.resolve(vscode.window.showInformationMessage('Reload the window for API Workbench to use the other data folder.', RELOAD))
      .then((c) => c === RELOAD && vscode.commands.executeCommand('workbench.action.reloadWindow'));
  }));
}

// Stops tasks, log sources, servers and the MCP server, as quitting the desktop app does, and finishes the
// file of a recording under way.
function deactivate() { backend?.stop(); return recorder?.stop(); }

module.exports = { activate, deactivate };
