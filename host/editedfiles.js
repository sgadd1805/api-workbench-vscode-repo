'use strict';
// The activity bar's Edited files view: every file with changes not committed yet, in all the repositories VS Code has
// open, whichever project API Workbench is in. The list comes from VS Code's own Git extension, which keeps it up to
// date; picking a file shows its changes since the last commit. Nothing here needs the backend.
const path = require('path');

// Status in the Git extension's API (extensions/git/src/api/git.d.ts), which exports no values.
const INDEX_ADDED = 1, INDEX_DELETED = 2, INDEX_RENAMED = 3, INDEX_COPIED = 4, DELETED = 6, UNTRACKED = 7, IGNORED = 8, INTENT_TO_ADD = 9, INTENT_TO_RENAME = 10;
const NEW = [INDEX_ADDED, INDEX_COPIED, UNTRACKED, INTENT_TO_ADD], RENAMED = [INDEX_RENAMED, INTENT_TO_RENAME];

// A repository's state → [{ uri, was (the uri it had in the last commit, null for a new file), what }], one per file
// however many of git's lists it is in, by path.
function editedIn(state) {
  const files = new Map();
  const add = (changes, list) => { for (const c of changes || []) { const key = c.uri.toString(); if (!files.has(key)) files.set(key, { uri: c.uri }); files.get(key)[list] = c; } };
  add(state.mergeChanges, 'conflict'); add(state.indexChanges, 'staged'); add(state.workingTreeChanges, 'here'); add(state.untrackedChanges, 'here');
  const out = [];
  for (const { uri, conflict, staged, here } of files.values()) {
    if (here?.status === IGNORED) continue;
    const either = (statuses) => [staged, here].find((c) => c && statuses.includes(c.status));
    const renamed = either(RENAMED), gone = here ? here.status === DELETED : staged?.status === INDEX_DELETED;
    // Staged as deleted and there again: git calls it new, but the last commit has it.
    const isNew = staged?.status !== INDEX_DELETED && !!either(NEW);
    if (isNew && gone) continue; // came and went since the last commit
    out.push({ uri, was: isNew ? null : renamed?.originalUri || uri, what: conflict ? 'Conflict' : gone ? 'Deleted' : isNew ? 'New' : renamed ? 'Renamed' : 'Changed' });
  }
  return out.sort((a, b) => (a.uri.fsPath < b.uri.fsPath ? -1 : 1));
}

// → a vscode.Disposable
function createEditedFiles({ vscode }) {
  const changed = new vscode.EventEmitter();
  const subscriptions = [changed], watched = new Map(); // repository → its listener
  let api = null, off = '';

  const repos = () => (api?.repositories || []).map((repo) => ({ repo, files: editedIn(repo.state) })).filter((r) => r.files.length);

  function fileItem(repo, { uri, was, what }) {
    const rel = path.relative(repo.rootUri.fsPath, uri.fsPath), name = path.basename(rel), dir = path.dirname(rel);
    const item = new vscode.TreeItem(name);
    item.id = `${repo.rootUri}|${uri}`;
    item.resourceUri = uri; // its icon, and Git's colour and letter
    item.iconPath = vscode.ThemeIcon.File;
    item.description = dir === '.' ? '' : dir;
    item.tooltip = `${rel}\n${what}${what === 'Renamed' ? ` from ${path.relative(repo.rootUri.fsPath, was.fsPath)}` : ''}`;
    item.accessibilityInformation = { label: `${name}, ${what}${item.description ? `, in ${dir}` : ''}` };
    const open = (command, ...args) => { item.command = { title: 'Show Changes', command, arguments: args }; };
    if ((repo.state.submodules || []).some((s) => path.join(repo.rootUri.fsPath, s.path) === uri.fsPath)) return item; // a folder: nothing to show
    if (what === 'New' || what === 'Conflict') open('vscode.open', uri);
    else if (what === 'Deleted') open('vscode.open', api.toGitUri(was, 'HEAD'), undefined, `${name} (deleted)`);
    else open('vscode.diff', api.toGitUri(was, 'HEAD'), uri, `${name} (changes since last commit)`);
    return item;
  }
  function repoItem({ repo, files }) {
    const item = new vscode.TreeItem(path.basename(repo.rootUri.fsPath), vscode.TreeItemCollapsibleState.Expanded);
    item.id = String(repo.rootUri);
    item.iconPath = new vscode.ThemeIcon('repo');
    item.description = String(files.length);
    item.tooltip = repo.rootUri.fsPath;
    return item;
  }

  const view = vscode.window.createTreeView('apiWorkbench.edited', {
    treeDataProvider: {
      onDidChangeTreeData: changed.event,
      getTreeItem: (row) => (row.file ? fileItem(row.repo, row.file) : repoItem(row)),
      getChildren(row) {
        const rows = ({ repo, files }) => files.map((file) => ({ repo, file }));
        if (row) return rows(row);
        const list = repos();
        return list.length === 1 ? rows(list[0]) : list;
      },
    },
  });
  subscriptions.push(view);

  function refresh() {
    const n = repos().reduce((sum, r) => sum + r.files.length, 0);
    view.description = n ? String(n) : '';
    view.message = n ? undefined : off || (api.state !== 'initialized' ? 'Looking for edited files…' : api.repositories.length ? 'No edited files.' : 'No Git repository is open in VS Code.');
    changed.fire();
  }

  function follow(repo) { if (!watched.has(repo)) watched.set(repo, repo.state.onDidChange(refresh)); }
  function connect(git) {
    if (!git.enabled) { api = null; off = 'Turn on VS Code\'s Git (the git.enabled setting) to list edited files.'; refresh(); return; }
    off = '';
    api = git.getAPI(1);
    for (const listener of watched.values()) listener.dispose();
    watched.clear();
    api.repositories.forEach(follow);
    subscriptions.push(
      api.onDidChangeState(refresh),
      api.onDidOpenRepository((repo) => { follow(repo); refresh(); }),
      api.onDidCloseRepository((repo) => { watched.get(repo)?.dispose(); watched.delete(repo); refresh(); }),
    );
    refresh();
  }

  async function start() {
    const extension = vscode.extensions.getExtension('vscode.git');
    if (!extension) { off = 'VS Code\'s Git extension is turned off, so edited files can\'t be listed.'; refresh(); return; }
    view.message = 'Looking for edited files…';
    const git = await extension.activate();
    subscriptions.push(git.onDidChangeEnablement(() => connect(git)));
    connect(git);
  }
  const started = start().catch((err) => { api = null; off = `VS Code's Git extension didn't start, so edited files can't be listed: ${err.message.split('\n')[0]}`; refresh(); });

  return { started, dispose() { for (const s of [...subscriptions, ...watched.values()]) s.dispose(); } };
}

module.exports = { createEditedFiles, editedIn };
