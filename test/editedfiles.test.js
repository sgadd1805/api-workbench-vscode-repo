'use strict';
// host/editedfiles.js, with a stand-in for VS Code's Git extension.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { createEditedFiles } = require('../host/editedfiles');

const S = { INDEX_MODIFIED: 0, INDEX_ADDED: 1, INDEX_DELETED: 2, INDEX_RENAMED: 3, MODIFIED: 5, DELETED: 6, UNTRACKED: 7, IGNORED: 8, BOTH_MODIFIED: 18 };
const uriOf = (p, scheme = 'file') => ({ fsPath: path.resolve(p), toString: () => `${scheme}://${path.resolve(p)}` });
class EventEmitter { constructor() { this.fns = new Set(); this.event = (fn) => { this.fns.add(fn); return { dispose: () => this.fns.delete(fn) }; }; } fire(e) { for (const fn of [...this.fns]) fn(e); } dispose() {} }

function repoAt(root, state = {}) {
  const change = (status, file, from) => ({ status, uri: uriOf(`${root}/${file}`), originalUri: uriOf(`${root}/${from || file}`) });
  const moved = new EventEmitter();
  const repo = { rootUri: uriOf(root), state: { mergeChanges: [], indexChanges: [], workingTreeChanges: [], untrackedChanges: [], submodules: [], onDidChange: moved.event } };
  repo.set = (s) => { for (const [k, list] of Object.entries(s)) repo.state[k] = k === 'submodules' ? list : list.map((c) => change(...c)); moved.fire(); };
  repo.set(state);
  return repo;
}

async function start({ repos = [], state = 'initialized', enabled = true, extension = true } = {}) {
  const events = { state: new EventEmitter(), open: new EventEmitter(), close: new EventEmitter(), enabled: new EventEmitter() };
  const api = { state, repositories: repos, toGitUri: (uri, ref) => ({ ...uriOf(uri.fsPath, 'git'), ref }), onDidChangeState: events.state.event, onDidOpenRepository: events.open.event, onDidCloseRepository: events.close.event };
  const git = { enabled, getAPI: () => { if (!git.enabled) throw new Error('Git model not found'); return api; }, onDidChangeEnablement: events.enabled.event };
  let provider, view;
  const vscode = {
    EventEmitter, TreeItemCollapsibleState: { Expanded: 2 },
    TreeItem: class { constructor(label, collapsibleState = 0) { Object.assign(this, { label, collapsibleState }); } },
    ThemeIcon: Object.assign(class { constructor(id) { this.id = id; } }, { File: 'file' }),
    extensions: { getExtension: () => (extension ? { activate: async () => git } : undefined) },
    window: { createTreeView: (_id, o) => { provider = o.treeDataProvider; view = { dispose() {} }; return view; } },
  };
  const edited = createEditedFiles({ vscode });
  await edited.started;
  const rows = (of) => provider.getChildren(of).map((r) => ({ row: r, ...provider.getTreeItem(r) }));
  return { edited, view, git, api, events, rows, said: () => rows().map((r) => `${r.description ? `${r.description}/` : ''}${r.label}: ${r.tooltip.split('\n')[1]}`) };
}

test('every edited file is listed once, by path, with what happened to it', async () => {
  const t = await start({ repos: [repoAt('/r', {
    indexChanges: [[S.INDEX_MODIFIED, 'src/both.js'], [S.INDEX_ADDED, 'src/added.js'], [S.INDEX_RENAMED, 'src/after.js', 'src/before.js'], [S.INDEX_DELETED, 'back.txt'], [S.INDEX_ADDED, 'fleeting.txt'], [S.INDEX_DELETED, 'old.txt']],
    workingTreeChanges: [[S.MODIFIED, 'src/both.js'], [S.MODIFIED, 'src/added.js'], [S.DELETED, 'gone.txt'], [S.UNTRACKED, 'back.txt'], [S.DELETED, 'fleeting.txt'], [S.IGNORED, 'secret.env']],
    untrackedChanges: [[S.UNTRACKED, 'notes.md']], mergeChanges: [[S.BOTH_MODIFIED, 'pom.xml']],
  })] });
  assert.deepEqual(t.said(), ['back.txt: Changed', 'gone.txt: Deleted', 'notes.md: New', 'old.txt: Deleted', 'pom.xml: Conflict', 'src/added.js: New', 'src/after.js: Renamed from src/before.js', 'src/both.js: Changed']);
  assert.equal(t.view.description, '8');
  assert.equal(t.view.message, undefined);
});

test('picking a file shows its changes since the last commit', async () => {
  const t = await start({ repos: [repoAt('/r', { submodules: [{ path: 'lib' }], indexChanges: [[S.INDEX_RENAMED, 'c.js', 'b.js']], workingTreeChanges: [[S.MODIFIED, 'a.js'], [S.DELETED, 'd.js'], [S.MODIFIED, 'lib']], untrackedChanges: [[S.UNTRACKED, 'e.js']] })] });
  const seen = t.rows().map((r) => r.command && [r.command.command, ...r.command.arguments.map((a) => (a?.fsPath ? `${a}${a.ref ? `@${a.ref}` : ''}` : a))]);
  assert.deepEqual(seen, [
    ['vscode.diff', 'git:///r/a.js@HEAD', 'file:///r/a.js', 'a.js (changes since last commit)'],
    ['vscode.diff', 'git:///r/b.js@HEAD', 'file:///r/c.js', 'c.js (changes since last commit)'],
    ['vscode.open', 'git:///r/d.js@HEAD', undefined, 'd.js (deleted)'],
    ['vscode.open', 'file:///r/e.js'],
    undefined, // a submodule is a folder
  ]);
});

test('several repositories each have their own files, and it follows what changes', async () => {
  const one = repoAt('/one', { workingTreeChanges: [[S.MODIFIED, 'a.js']] }), two = repoAt('/two'), t = await start({ repos: [one, two] });
  assert.deepEqual(t.rows().map((r) => r.label), ['a.js'], 'one repository with edits needs no heading');
  two.set({ workingTreeChanges: [[S.MODIFIED, 'b.js'], [S.UNTRACKED, 'c.js']] });
  assert.deepEqual(t.rows().map((r) => [r.label, r.description, t.rows(r.row).map((f) => f.label)]), [['one', '1', ['a.js']], ['two', '2', ['b.js', 'c.js']]]);
  assert.equal(t.view.description, '3');
  const three = repoAt('/three');
  t.api.repositories.push(three); t.events.open.fire(three);
  three.set({ workingTreeChanges: [[S.MODIFIED, 'd.js']] });
  assert.equal(t.view.description, '4');
  t.api.repositories.splice(0, 3, two); t.events.close.fire(one); t.events.close.fire(three);
  two.set({ workingTreeChanges: [] });
  assert.deepEqual([t.rows().length, t.view.description, t.view.message], [0, '', 'No edited files.']);
  t.edited.dispose();
});

test('it says why there is nothing to list', async () => {
  const message = async (o) => (await start(o)).view.message;
  assert.match(await message({ extension: false }), /Git extension is turned off/);
  assert.match(await message({ state: 'uninitialized' }), /Looking/);
  assert.match(await message(), /No Git repository/);
  const t = await start({ enabled: false, repos: [repoAt('/r', { workingTreeChanges: [[S.MODIFIED, 'a.js']] })] });
  assert.match(t.view.message, /git\.enabled/);
  t.git.enabled = true; t.events.enabled.fire(true);
  assert.equal(t.view.message, undefined);
  assert.equal(t.rows().length, 1);
});
