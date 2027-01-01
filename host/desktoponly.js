'use strict';
// Channels of the desktop app that are about its own window: the menu bar (main/menu.js), and recording a meeting
// (main/meetings.js), which needs the microphone and the computer's sound that VS Code gives no webview. And its updates
// (main/update.js): VS Code updates this extension. The pages call them, so they are answered here instead. And the folders open in VS Code.
const path = require('path');
const Module = require('module');

const UPSTREAM = path.dirname(require.resolve('api-workbench/package.json'));

const NO_MEETINGS = 'Meetings can only be recorded, played and written down in the desktop app: VS Code doesn\'t give extensions the microphone or the computer\'s sound.';
const NO_SQLITE = 'Knowledge needs VS Code 1.101 or newer: older ones come without the database that it searches with.';
// preload.js puts these channels' names together from 'meeting-' and one of these.
const MEETING = ['arm', 'start', 'disarm', 'write', 'finish', 'list', 'rename', 'remove', 'read', 'reveal', 'export',
  'textbegin', 'textpart', 'textsound', 'textwrite', 'textend', 'textread'];
const MEETING_CHANNELS = MEETING.map((op) => `meeting-${op}`);
const UPDATE_CHANNELS = ['state', 'check', 'automatic', 'restart', 'releases'].map((op) => `update-${op}`);

function register(ipc, vscode, { main }) {
  // The app offers to import an api-client.json at the root of one of these. The desktop app's answer: none.
  ipc.wrap('open-folders', () => () => (vscode.workspace.workspaceFolders || []).filter((f) => f.uri.scheme === 'file').map((f) => f.uri.fsPath));
  ipc.handle('menu-set', () => true); // VS Code has its own menus; the app's commands are in its ⌘K palette
  ipc.handle('window-do', (_e, what) => { if (what === 'close') main()?.close(); return false; }); // → is it full screen
  ipc.handle('app-root', () => UPSTREAM);
  // Speaking to the Claude chat: the desktop app's page listens itself. A webview can't, so ffmpeg or sox does (main/dictate.js), as for Record Audio.
  ipc.wrap('dictate-start', () => (e) => ipc.invoke(e, 'dictate-listen', [{ device: String(vscode.workspace.getConfiguration('apiWorkbench').get('recordingDevice', '') || '') }]));
  ipc.handle('vscode', () => ({ ok: false, error: 'This is VS Code already.' })); // the desktop app's VS Code page (main/vscode.js), which the app leaves out here
  // A file picked in the Markdown history opens in VS Code's own editor.
  ipc.wrap('md-history', (fn) => async (e, args) => {
    if (args?.op !== 'open') return fn(e, args);
    const uri = vscode.Uri.file(String(args.path));
    try { await vscode.workspace.fs.stat(uri); } catch { return { ok: false, error: `${path.basename(uri.fsPath)} is no longer there.` }; }
    try { await vscode.commands.executeCommand('vscode.open', uri); return { ok: true }; } catch (err) { return { ok: false, error: err.message }; }
  });
  // The Node.js that older versions of VS Code run extensions with has no SQLite. What was kept can still be deleted there.
  ipc.wrap('knowledge', (fn) => (e, args) => (args?.op === 'clear' || Module.isBuiltin('node:sqlite') ? fn(e, args) : { ok: false, error: NO_SQLITE }));
  for (const channel of UPDATE_CHANNELS) ipc.handle(channel, () => null); // null: no updater here
  for (const channel of MEETING_CHANNELS) ipc.handle(channel, () => ({ ok: false, error: NO_MEETINGS }));
}

module.exports = { register, MEETING_CHANNELS };
