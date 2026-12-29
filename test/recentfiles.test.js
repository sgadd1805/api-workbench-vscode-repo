'use strict';
// host/recentfiles.js: the activity bar's list of the files last open in VS Code.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { createRecentFiles } = require('../host/recentfiles');

const at = (p) => path.resolve(p);
function start({ stored = new Map(), folders = [at('/w')], missing = [] } = {}) {
  const uri = (p, scheme = 'file') => ({ scheme, fsPath: p }), events = {}, on = (name) => (fn) => { events[name] = fn; return { dispose() {} }; };
  const commands = new Map(), ran = [], info = [], view = { dispose() {} }; let provider;
  const roots = folders.map((f) => ({ name: path.basename(f), uri: uri(f) }));
  const vscode = {
    EventEmitter: class { fire() {} dispose() {} }, Uri: { file: (p) => uri(p) }, ThemeIcon: { File: 'file' }, TreeItem: class { constructor(label) { this.label = label; } },
    window: { createTreeView: (_id, o) => { provider = o.treeDataProvider; return view; }, showInformationMessage: (m) => info.push(m), showErrorMessage: (m) => info.push(`error: ${m}`),
      tabGroups: { activeTabGroup: {}, onDidChangeTabs: on('tabs'), onDidChangeTabGroups: on('groups') } },
    workspace: { workspaceFolders: roots, getWorkspaceFolder: (u) => roots.find((r) => u.fsPath.startsWith(r.uri.fsPath + path.sep)), onDidChangeWorkspaceFolders: on('folders'), onDidRenameFiles: on('renamed'), onDidDeleteFiles: on('deleted'),
      fs: { stat: async (u) => { if (missing.includes(u.fsPath)) throw Object.assign(new Error('gone'), { code: 'FileNotFound' }); } } },
    commands: { registerCommand: (id, fn) => { commands.set(id.replace('apiWorkbench.', ''), fn); return { dispose() {} }; }, executeCommand: async (id, u) => { ran.push([id, u.fsPath]); } },
  };
  createRecentFiles({ vscode, state: { get: (k) => stored.get(k), update: (k, v) => stored.set(k, v) } });
  return { stored, view, ran, info, run: (id, ...a) => commands.get(id)(...a),
    front: (input) => { vscode.window.tabGroups.activeTabGroup = { activeTab: input && { input } }; events.tabs(); },
    show(p, scheme) { this.front({ uri: uri(at(p), scheme) }); },
    renamed: (from, to) => events.renamed({ files: [{ oldUri: uri(at(from)), newUri: uri(at(to)) }] }), deleted: (p) => events.deleted({ files: [uri(at(p))] }),
    rows: () => provider.getChildren().map((f) => provider.getTreeItem(f)), files: () => provider.getChildren() };
}

test('the files in front, once each, newest first, kept for the next start', () => {
  const t = start();
  assert.match(t.view.message, /listed here/);
  t.show('/w/src/a.js'); t.show('/else/b.png'); t.show('/w/c.js'); t.show('/w/src/a.js');
  t.show('/w/x.js', 'git'); t.front({ original: {}, modified: {} }); t.front(undefined); // an old version, a diff, and no tab at all
  assert.deepEqual(t.rows().map((r) => [r.label, r.description]), [['a.js', 'src'], ['c.js', ''], ['b.png', at('/else')]]);
  assert.equal(t.view.message, undefined);
  const again = start({ stored: t.stored, folders: [at('/w'), at('/else')] });
  assert.deepEqual(again.rows().map((r) => r.description), [path.join('w', 'src'), 'w', 'else'], 'with several folders open, which one');
  for (let i = 0; i < 60; i++) t.show(`/w/${i}`);
  assert.equal(t.files().length, 50);
});

test('they follow renames and go with deleted files', () => {
  const t = start(); for (const f of ['/w/src/a.js', '/w/src2/b.js', '/w/c.js']) t.show(f);
  t.renamed('/w/src', '/w/lib'); t.renamed('/w/c.js', '/w/d.js');
  assert.deepEqual(t.files(), ['/w/d.js', '/w/src2/b.js', '/w/lib/a.js'].map(at));
  t.deleted('/w/lib');
  assert.deepEqual(t.files(), ['/w/d.js', '/w/src2/b.js'].map(at));
});

test('picking one opens it, or says it is gone; one or all can be taken off', async () => {
  const t = start({ missing: [at('/w/gone.js')] }); for (const f of ['/w/gone.js', '/w/a.js', '/w/b.js']) t.show(f);
  await t.run('openRecentFile', at('/w/a.js')); await t.run('openRecentFile', at('/w/gone.js'));
  assert.deepEqual([t.ran, t.info], [[['vscode.open', at('/w/a.js')]], ['gone.js is no longer there.']]);
  t.run('forgetRecentFile', at('/w/a.js')); assert.deepEqual(t.files(), [at('/w/b.js')]);
  t.run('clearRecentFiles'); assert.deepEqual([t.files(), t.stored.get('api-workbench.recentFiles')], [[], []]);
  assert.match(t.view.message, /listed here/);
});
