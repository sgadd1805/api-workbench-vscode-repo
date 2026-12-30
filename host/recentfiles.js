'use strict';
// The activity bar's Recent Files view: the files last in front in VS Code's editors, newest first, whatever folder they're in.
// Each workspace has its own list, kept over restarts. It needs neither a project nor the backend.
// The extension starts with VS Code (onStartupFinished) so that files opened before its view is first shown are listed too.
const path = require('path');

const STORED = 'api-workbench.recentFiles', MOST = 50;
const OPEN = 'apiWorkbench.openRecentFile', FORGET = 'apiWorkbench.forgetRecentFile', CLEAR = 'apiWorkbench.clearRecentFiles';

// → { dispose }. state: the workspace's memento
function createRecentFiles({ vscode, state }) {
  const changed = new vscode.EventEmitter();
  let files = state.get(STORED) || []; // [path]

  // Its folder, from the open folder it is in; whole when it's in none.
  function placeOf(file) {
    const root = vscode.workspace.getWorkspaceFolder(vscode.Uri.file(file)); if (!root) return path.dirname(file);
    const dir = path.dirname(path.relative(root.uri.fsPath, file));
    return [vscode.workspace.workspaceFolders.length > 1 && root.name, dir !== '.' && dir].filter(Boolean).join(path.sep);
  }
  function getTreeItem(file) {
    const item = new vscode.TreeItem(path.basename(file));
    item.id = file;
    item.resourceUri = vscode.Uri.file(file); // its icon, and Git's colour
    item.iconPath = vscode.ThemeIcon.File;
    item.description = placeOf(file);
    item.tooltip = file;
    item.contextValue = 'recentFile';
    item.command = { title: 'Open', command: OPEN, arguments: [file] };
    return item;
  }
  const view = vscode.window.createTreeView('apiWorkbench.recent', { treeDataProvider: { onDidChangeTreeData: changed.event, getTreeItem, getChildren: (row) => (row ? [] : files) } });

  function draw() { view.message = files.length ? undefined : 'Files you open are listed here.'; changed.fire(); }
  function keep(list) {
    if (list.length === files.length && list.every((f, i) => f === files[i])) return;
    files = list; state.update(STORED, files); draw();
  }
  // The file in front: text, a notebook, or an image or other custom editor. A diff has no uri of its own and isn't one.
  function note() {
    const uri = vscode.window.tabGroups.activeTabGroup.activeTab?.input?.uri;
    if (uri?.scheme === 'file') keep([uri.fsPath, ...files.filter((f) => f !== uri.fsPath)].slice(0, MOST));
  }
  // The path from a folder that was there → where it is now, for the file itself or any inside a folder; null when it's neither.
  const under = (from, file, to) => (file === from ? to : file.startsWith(from + path.sep) ? to + file.slice(from.length) : null);
  const forget = (gone) => keep(files.filter((f) => under(gone, f, gone) === null));

  async function open(file) {
    const uri = vscode.Uri.file(file);
    try { await vscode.workspace.fs.stat(uri); } catch (err) {
      if (err.code !== 'FileNotFound') throw err;
      forget(file); vscode.window.showInformationMessage(`${path.basename(file)} is no longer there.`); return;
    }
    await vscode.commands.executeCommand('vscode.open', uri);
  }

  const subscriptions = [changed, view,
    vscode.window.tabGroups.onDidChangeTabs(note), vscode.window.tabGroups.onDidChangeTabGroups(note),
    vscode.workspace.onDidChangeWorkspaceFolders(draw),
    vscode.workspace.onDidRenameFiles((e) => { for (const { oldUri, newUri } of e.files) keep([...new Set(files.map((f) => under(oldUri.fsPath, f, newUri.fsPath) || f))]); }),
    vscode.workspace.onDidDeleteFiles((e) => { for (const uri of e.files) forget(uri.fsPath); }),
    vscode.commands.registerCommand(OPEN, (file) => open(file).catch((err) => vscode.window.showErrorMessage(err.message))),
    vscode.commands.registerCommand(FORGET, forget),
    vscode.commands.registerCommand(CLEAR, () => keep([]))];
  draw(); note();
  return { dispose() { for (const s of subscriptions) s.dispose(); } };
}

module.exports = { createRecentFiles, STORED };
