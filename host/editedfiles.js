'use strict';
// The activity bar's Edited by Claude view: the files Claude Code changed or made, by session (the app's main/claudeedits.js reads them).
// It shows the sessions of the folders open in VS Code, whichever project API Workbench is in, and needs no backend. Picking a
// file shows what changed since before that session first touched it.
const fs = require('fs');
const path = require('path');
const { createClaudeEdits, isIn } = require('api-workbench/main/claudeedits');

const SCHEME = 'api-workbench-before', EVERY_MS = 2000, OPEN = 'apiWorkbench.openClaudeEdit';
const plural = (n, what) => `${n} ${what}${n === 1 ? '' : 's'}`;

// → { dispose, refresh() }. edits: for tests
function createEditedFiles({ vscode, edits = createClaudeEdits() }) {
  const changed = new vscode.EventEmitter(), when = new Intl.DateTimeFormat([], { dateStyle: 'medium', timeStyle: 'short' });
  let sessions = [], shown = '', running = null, timer = null, disposed = false;

  const folders = () => (vscode.workspace.workspaceFolders || []).filter((f) => f.uri.scheme === 'file').map((f) => f.uri.fsPath);
  // Its folder, from the open folder it is in; whole when it's in none.
  function placeOf(file) {
    const all = folders(), root = all.find((f) => isIn(f, file)); if (!root) return path.dirname(file);
    const dir = path.dirname(path.relative(root, file)), parts = [all.length > 1 && path.basename(root), dir !== '.' && dir];
    return parts.filter(Boolean).join(path.sep);
  }

  function sessionItem(s) {
    const item = new vscode.TreeItem(s.title, s === sessions[0] ? vscode.TreeItemCollapsibleState.Expanded : vscode.TreeItemCollapsibleState.Collapsed);
    item.id = s.id;
    item.description = `${plural(s.files.length, 'file')}, ${when.format(s.at)}`;
    item.tooltip = `${s.title}\n${item.description}`;
    return item;
  }
  function fileItem({ session, file }) {
    const name = path.basename(file.file), place = placeOf(file.file), item = new vscode.TreeItem(name);
    item.id = `${session.id}|${file.file}`;
    item.resourceUri = vscode.Uri.file(file.file); // its icon, and Git's colour
    item.iconPath = vscode.ThemeIcon.File;
    item.description = [file.created && 'New', place].filter(Boolean).join(' · ');
    item.tooltip = `${file.file}\n${file.created ? 'Created' : 'Edited'} by Claude, ${when.format(file.at)}`;
    item.command = { title: 'Show Changes', command: OPEN, arguments: [{ file: file.file, created: file.created, before: file.before }] };
    return item;
  }

  const view = vscode.window.createTreeView('apiWorkbench.edited', {
    treeDataProvider: {
      onDidChangeTreeData: changed.event,
      getTreeItem: (row) => (row.file ? fileItem(row) : sessionItem(row)),
      getChildren: (row) => (row ? row.files.map((file) => ({ session: row, file })) : sessions),
    },
  });

  function show(found, message) {
    const now = JSON.stringify([found, message, folders()]); if (now === shown) return;
    shown = now; sessions = found;
    const n = new Set(found.flatMap((s) => s.files.map((f) => f.file))).size;
    view.description = n ? String(n) : '';
    view.message = message;
    changed.fire();
  }
  async function readAll() {
    try {
      const found = await edits.read(folders());
      if (!disposed) show(found, found.length ? undefined : `Claude Code hasn't edited any files${folders().length ? ' here' : ''} yet.`);
    } catch (err) { if (!disposed) show([], `Claude Code's sessions can't be read: ${err.message}`); }
  }
  const refresh = () => (running ||= readAll().finally(() => { running = null; }));
  // Claude Code works in a program of its own: looked at again and again, only while the view is on screen.
  function follow() {
    clearTimeout(timer);
    if (view.visible && !disposed) refresh().finally(() => { if (view.visible && !disposed) { clearTimeout(timer); timer = setTimeout(follow, EVERY_MS); } });
  }

  // What the last commit has of a file, for one whose text from before isn't in the session (a subagent changed it) → a uri or null
  async function committed(uri) {
    try {
      const git = await vscode.extensions.getExtension('vscode.git')?.activate(), api = git?.enabled && git.getAPI(1), repo = api?.getRepository(uri);
      if (!repo) return null;
      await repo.show('HEAD', uri.fsPath); // throws when the commit doesn't have it
      return api.toGitUri(uri, 'HEAD');
    } catch { return null; }
  }
  async function open({ file, created, before }) {
    const uri = vscode.Uri.file(file), name = path.basename(file), here = fs.existsSync(file);
    const old = created ? null : before ? vscode.Uri.from({ scheme: SCHEME, path: uri.path, query: JSON.stringify(before) }) : await committed(uri);
    if (here && old) await vscode.commands.executeCommand('vscode.diff', old, uri, `${name} (${before ? 'since Claude\'s first edit' : 'since last commit'})`);
    else if (here) await vscode.commands.executeCommand('vscode.open', uri);
    else if (old) await vscode.commands.executeCommand('vscode.open', old, undefined, `${name} (before Claude, now deleted)`);
    else vscode.window.showInformationMessage(`${name} is no longer there.`);
  }

  if (!view.visible) view.message = 'Looking for files Claude Code edited…';
  const subscriptions = [changed, view,
    view.onDidChangeVisibility(follow),
    vscode.workspace.onDidChangeWorkspaceFolders(follow),
    vscode.workspace.registerTextDocumentContentProvider(SCHEME, { provideTextDocumentContent: (uri) => edits.textBefore(JSON.parse(uri.query)) }),
    vscode.commands.registerCommand(OPEN, (row) => open(row).catch((err) => vscode.window.showErrorMessage(err.message)))];
  follow();
  return { refresh, dispose() { disposed = true; clearTimeout(timer); for (const s of subscriptions) s.dispose(); } };
}

module.exports = { createEditedFiles };
