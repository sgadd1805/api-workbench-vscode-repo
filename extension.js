'use strict';
// API Workbench for VS Code. The app's own pages and main-process modules (the api-workbench package) run
// here: pages in webview panels, main modules in the extension host (host/backend.js). The backend starts on
// the first command, when a schedule is due or an alert is on (host/schedule.js), so activating costs next to nothing until then.
// Data: the desktop app's own folder, shared with it (host/desktop.js), unless apiWorkbench.dataFolder is
// "extension" or sharing isn't possible; then the extension's global storage.
const fs = require('fs');
const path = require('path');
const vscode = require('vscode');
const { startBackend } = require('./host/backend');
const { resolveDataFolder } = require('./host/desktop');
const { createRecorder } = require('./host/recorder');
const { createAudioMessages } = require('./host/audiomessages');
const { createSectionsView } = require('./host/sections');
const { createScheduleWatch } = require('./host/schedule');
const { createEditedFiles } = require('./host/editedfiles');
const { createRecentFiles } = require('./host/recentfiles');
const { createQueryLens } = require('./host/querylens');
const { createMdWatch } = require('./host/mdhistory');

const SHARED_NOTICE = 'api-workbench.sharedNoticeShown';
const NOT_FOUND_NOTICE = 'api-workbench.desktopNotFoundShown';

let backend = null;
let starting = null;
let recorder = null;
let sections = null;
let schedules = null;
let markdown = null;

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
  if (data.shared) noticeSharing(context, ownDir);
  else if (data.reason) noticeNotSharing(context, data.reason);
  return data;
}

// → true the first time it is asked about `flag`, which globalState remembers.
function firstTime(context, flag) {
  if (context.globalState.get(flag)) return false;
  context.globalState.update(flag, true);
  return true;
}

function noticeSharing(context, ownDir) {
  if (!firstTime(context, SHARED_NOTICE) || !fs.existsSync(path.join(ownDir, 'db.json'))) return;
  vscode.window.showInformationMessage('API Workbench now shares the desktop app\'s projects, history and settings. '
    + 'What you made in the extension before is still in its own folder: to bring it over, set API Workbench › Data Folder '
    + 'to "extension", use Backup → Export, set it back, then Backup → Restore.');
}

function noticeNotSharing(context, reason) {
  if (/wasn't found/.test(reason)) {
    if (firstTime(context, NOT_FOUND_NOTICE)) {
      vscode.window.showInformationMessage(`${reason}, so API Workbench keeps its own data in VS Code. Install and open the desktop app, then reload the window to share it.`);
    }
    return;
  }
  const USE_OWN = 'Use Extension\'s Own Data';
  Promise.resolve(vscode.window.showWarningMessage(`API Workbench isn't sharing the desktop app's data: ${reason}. `
    + 'It is using the extension\'s own data for now; reload the window to try again.', USE_OWN))
    .then((c) => c === USE_OWN && vscode.workspace.getConfiguration('apiWorkbench').update('dataFolder', 'extension', vscode.ConfigurationTarget.Global));
}

function ensureBackend(context) {
  return (starting ||= pickData(context).then((data) => startBackend(vscode, {
    userDataDir: data.dir,
    cipher: data.cipher || null,
    secrets: context.secrets,
    state: context.globalState,
    extensionPath: context.extensionPath,
    onBar: (icons) => sections.follow(icons),
  })).then((b) => { backend = b; schedules.started(b.dataDir); markdown.started(b.dataDir); return b; }).catch((err) => {
    starting = null;
    if (!err.shown) vscode.window.showErrorMessage(`API Workbench couldn't start: ${err.message}`); // shown: host/electron.js said why
    throw err;
  }));
}

// Opening a tab takes the keyboard from the file: not in the middle of a sentence, but a schedule can't wait for ever either.
let typed = 0;
async function pauseInTyping() { for (const until = Date.now() + 90000; Date.now() - typed < 5000 && Date.now() < until;) await new Promise((r) => { setTimeout(r, 500); }); }

// The view's Audio icon. The app's Audio page needs the microphone, which VS Code gives no webview: the extension's own commands.
async function pickAudio() {
  const picked = await vscode.window.showQuickPick([
    recorder.active() ? { label: '$(debug-stop) Stop Recording', command: 'apiWorkbench.stopRecording' } : { label: '$(record) Record Audio', command: 'apiWorkbench.recordAudio' },
    { label: '$(unmute) Play Text as Sound…', command: 'apiWorkbench.playAudioMessage' },
    { label: '$(save) Save Text as Audio…', command: 'apiWorkbench.encodeAudioMessage' },
    { label: '$(search) Decode Audio Message…', command: 'apiWorkbench.decodeAudioMessage' },
  ], { title: 'Audio' });
  if (picked) await vscode.commands.executeCommand(picked.command);
}

function activate(context) {
  const subscribe = (disposable) => context.subscriptions.push(disposable);
  // A command that needs the backend. One that couldn't start has already said why (ensureBackend).
  const command = (id, run) => subscribe(vscode.commands.registerCommand(id, async () => {
    try { await run(await ensureBackend(context)); } catch (err) { if (backend) vscode.window.showErrorMessage(err.message); }
  }));
  // A command that runs without it.
  const standalone = (id, run) => subscribe(vscode.commands.registerCommand(id, async (...args) => {
    try { await run(...args); } catch (err) { vscode.window.showErrorMessage(err.message); }
  }));
  command('apiWorkbench.open', (b) => b.openMain());
  command('apiWorkbench.searchEverywhere', (b) => b.openSearch());
  // Tools works on its own; Notes reads and edits its notes through the main page, so that opens first.
  command('apiWorkbench.openTools', (b) => b.invoke('open-tools-window'));
  command('apiWorkbench.openNotes', (b) => { b.openMain(); return b.invoke('open-notes-window'); });
  command('apiWorkbench.showDataFolder', (b) => vscode.commands.executeCommand('revealFileInOS', vscode.Uri.file(b.dataDir)));

  // Recording runs on its own (ffmpeg or sox from the extension host, host/recorder.js): no backend needed.
  recorder = createRecorder({ vscode, onChange: (on) => sections.recording(on) });
  standalone('apiWorkbench.recordAudio', () => recorder.start());
  standalone('apiWorkbench.stopRecording', () => recorder.stop());
  // Text sent as sound (audiomodem.py's format), from and to WAV files: no backend needed either.
  const messages = createAudioMessages({ vscode });
  standalone('apiWorkbench.decodeAudioMessage', (uri) => messages.decode(uri instanceof vscode.Uri ? uri : undefined));
  standalone('apiWorkbench.encodeAudioMessage', () => messages.encode());
  standalone('apiWorkbench.playAudioMessage', () => messages.play());

  standalone('apiWorkbench.openSettings', () => vscode.commands.executeCommand('workbench.action.openSettings', 'apiWorkbench'));

  // The activity bar's API Workbench view: the app's left bar (host/sections.js).
  sections = createSectionsView({
    vscode, extensionPath: context.extensionPath, state: context.globalState,
    onSearch: () => vscode.commands.executeCommand('apiWorkbench.searchEverywhere'),
    onPick: async (id) => {
      try { if (id === 'audio') await pickAudio(); else (await ensureBackend(context)).openSection(id); } catch (err) { if (id === 'audio' || backend) vscode.window.showErrorMessage(err.message); }
    },
  });
  subscribe(vscode.window.registerWebviewViewProvider('apiWorkbench.home', sections));
  // Below it, the files Claude Code edited or made.
  subscribe(createEditedFiles({ vscode }));
  // And the files last open in VS Code.
  subscribe(createRecentFiles({ vscode, state: context.workspaceState }));

  // "Run query" above each Spring @Query in Java files.
  subscribe(createQueryLens({ vscode, open: async (query) => { try { (await ensureBackend(context)).openQuery(query); } catch (err) { if (backend) vscode.window.showErrorMessage(err.message); } } }));

  // Every Markdown file opened, in any window, for the app's Markdown history page.
  markdown = createMdWatch({ vscode, state: context.globalState, workspace: context.workspaceState, setting: dataSetting, ownDir: context.globalStorageUri.fsPath });
  subscribe(markdown);

  // Schedules run, and alerts look, as long as VS Code is open, also with the app's tab closed.
  schedules = createScheduleWatch({ state: context.globalState, setting: dataSetting, isOpen: () => !!backend?.windows.main && !backend.windows.main.isDestroyed(),
    open: async () => { const b = await ensureBackend(context); await pauseInTyping(); await b.openBehind(); },
    start: () => ensureBackend(context) });
  subscribe(schedules);
  subscribe(vscode.workspace.onDidChangeTextDocument(() => { typed = Date.now(); }));

  // Which data folder is used is settled when the backend starts: a change needs a reload once it's running.
  subscribe(vscode.workspace.onDidChangeConfiguration((e) => {
    if (!e.affectsConfiguration('apiWorkbench.dataFolder') || !backend) return;
    const RELOAD = 'Reload Window';
    Promise.resolve(vscode.window.showInformationMessage('Reload the window for API Workbench to use the other data folder.', RELOAD))
      .then((c) => c === RELOAD && vscode.commands.executeCommand('workbench.action.reloadWindow'));
  }));
}

// Stops tasks, log sources, servers and the MCP server, as quitting the desktop app does, and finishes the
// file of a recording under way.
function deactivate() { return Promise.all([backend?.stop(), recorder?.stop()]); }

module.exports = { activate, deactivate };
