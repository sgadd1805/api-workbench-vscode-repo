'use strict';
// The app's main/claudeedits.js on session files as Claude Code 2.1.358 writes them, and host/editedfiles.js, the view that lists them.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createClaudeEdits, isIn } = require('api-workbench/main/claudeedits');
const { createEditedFiles } = require('../host/editedfiles');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'aw-claude-'));
process.on('exit', () => fs.rmSync(tmp, { recursive: true, force: true }));
let n = 0;

// One session's file, written as it goes. minute: when it started
function session(projects, id, cwd, minute, title) {
  const file = path.join(projects, 'some-project', `${id}.jsonl`);
  let second = 0;
  const line = (to, x) => { fs.mkdirSync(path.dirname(to), { recursive: true }); fs.appendFileSync(to, `${JSON.stringify({ uuid: `u${++n}`, cwd, sessionId: id, timestamp: new Date(Date.UTC(2026, 0, 1, 10, minute, ++second)).toISOString(), ...x })}\n`); };
  line(file, { type: 'user', message: { role: 'user', content: title } });
  const step = (to, name, input, { error = false, text = 'The file has been updated successfully.', result } = {}) => {
    const use = `toolu_${++n}`;
    line(to, { type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id: use, name, input }] } });
    line(to, { type: 'user', toolUseResult: result, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: use, content: text, ...(error && { is_error: true }) }] } });
  };
  const at = (rel) => path.resolve(cwd, rel);
  return {
    file, step,
    edit: (rel, before, o) => step(file, 'Edit', { file_path: at(rel), old_string: 'a', new_string: 'b' }, { result: { filePath: at(rel), originalFile: before }, ...o }),
    write: (rel) => step(file, 'Write', { file_path: at(rel), content: 'x' }, { text: `File created successfully at: ${at(rel)}`, result: { type: 'create', filePath: at(rel), originalFile: null } }),
    subagent: (name, input, o) => step(path.join(projects, 'some-project', id, 'subagents', 'agent-1.jsonl'), name, input, o),
  };
}
const home = () => fs.mkdtempSync(path.join(tmp, 'projects-'));
const brief = (sessions) => sessions.map((s) => [s.title, s.files.map((f) => `${f.created ? 'new' : 'edited'} ${f.file}`)]);

test('the files Claude edited or made, once each, with those of its subagents and without what failed', async () => {
  const dir = home(), s = session(dir, 's1', '/work/app', 0, 'Fix the orders');
  s.edit('b.js', 'first'); s.edit('b.js', 'second'); s.write('src/new.js'); s.edit('src/new.js', 'x');
  s.edit('no.js', 'x', { error: true, result: 'Error: String to replace not found in file.' });
  s.step(s.file, 'Read', { file_path: '/work/app/read.js' }); s.step(s.file, 'Bash', { command: 'rm b.js' });
  s.step(s.file, 'NotebookEdit', { notebook_path: '/work/app/a.ipynb' });
  s.subagent('Write', { file_path: '/work/app/sub.js', content: '' }, { text: 'File created successfully at: /work/app/sub.js' });
  s.subagent('Edit', { file_path: '/work/app/c.js' });
  fs.appendFileSync(s.file, 'not json "tool_use"\n{"type":"assistant","message":{"content":[null,{"type":"tool_use","name":"Edit"}]}}\n');
  const edits = createClaudeEdits({ folder: () => dir }), all = await edits.read(['/work/app']);
  assert.deepEqual(brief(all), [['Fix the orders', ['edited /work/app/a.ipynb', 'edited /work/app/b.js', 'edited /work/app/c.js', 'new /work/app/src/new.js', 'new /work/app/sub.js']]]);
  assert.equal(await edits.textBefore(all[0].files[1].before), 'first', 'as it was before the session, not before its last edit');
  assert.equal(all[0].files[2].before, null);
});

test('only the sessions of the open folders, newest first; every one when none is open', async () => {
  const dir = home();
  session(dir, 's1', '/work/app', 0, 'Old').edit('a.js', '');
  session(dir, 's2', '/work/app/web', 5, 'New').edit('b.js', '');
  session(dir, 's3', '/work/application', 6, 'Elsewhere').edit('c.js', '');
  session(dir, 's4', '/work/app', 7, 'Only talk');
  const above = session(dir, 's5', '/work', 8, 'From above'); above.edit('app/d.js', ''); above.edit('other/e.js', '');
  const edits = createClaudeEdits({ folder: () => dir });
  assert.deepEqual(brief(await edits.read(['/work/app'])), [['From above', ['edited /work/app/d.js']], ['New', ['edited /work/app/web/b.js']], ['Old', ['edited /work/app/a.js']]]);
  assert.deepEqual((await edits.read([])).map((s) => s.title), ['From above', 'Elsewhere', 'New', 'Old']);
  assert.deepEqual(await createClaudeEdits({ folder: () => path.join(dir, 'missing') }).read([]), []);
});

test('a session is read on as Claude works, also from the middle of a line, and long lines are whole', async () => {
  const dir = home(), s = session(dir, 's1', '/w', 0, 'Work'), edits = createClaudeEdits({ folder: () => dir });
  s.edit('a.js', 'é'.repeat(1_500_000));
  const [{ files: [a] }] = await edits.read(['/w']);
  assert.equal((await edits.textBefore(a.before)).length, 1_500_000);
  const before = fs.readFileSync(s.file); s.edit('b.js', 'b was this');
  const added = fs.readFileSync(s.file).subarray(before.length);
  fs.writeFileSync(s.file, Buffer.concat([before, added.subarray(0, added.length - 30)]));
  assert.equal((await edits.read(['/w']))[0].files.length, 1);
  fs.appendFileSync(s.file, added.subarray(added.length - 30));
  const [{ files }] = await edits.read(['/w']);
  assert.deepEqual(files.map((f) => f.file), ['/w/a.js', '/w/b.js']);
  assert.equal(await edits.textBefore(files[1].before), 'b was this');
});

test('folders on Windows: whatever the case, not one that only starts the same, not another drive', () => {
  const w = path.win32;
  assert.ok(isIn('C:\\Repos\\app', 'c:\\repos\\App\\src\\A.java', w));
  assert.ok(isIn('C:\\Repos\\app', 'C:\\Repos\\app', w));
  assert.ok(!isIn('C:\\Repos\\app', 'C:\\Repos\\app2\\A.java', w));
  assert.ok(!isIn('C:\\Repos\\app', 'D:\\Repos\\app\\A.java', w));
  assert.ok(isIn('/r', '/r/..odd/a', path.posix));
});

// ---- the view
class EventEmitter { constructor() { this.fns = new Set(); this.event = (fn) => { this.fns.add(fn); return { dispose: () => this.fns.delete(fn) }; }; } fire(e) { for (const fn of [...this.fns]) fn(e); } dispose() {} }
function start(read, { folders = ['/w'], git } = {}) {
  const uri = (o) => ({ scheme: 'file', ...o, fsPath: o.path, toString: () => `${o.scheme || 'file'}://${o.path}` }), nothing = { dispose() {} };
  const ran = [], info = [], commands = new Map(), visible = new EventEmitter(); let provider;
  const view = { visible: false, onDidChangeVisibility: visible.event, dispose() {} };
  const vscode = {
    EventEmitter, Uri: { file: (p) => uri({ path: p }), from: uri }, TreeItemCollapsibleState: { Collapsed: 1, Expanded: 2 },
    TreeItem: class { constructor(label, collapsibleState = 0) { Object.assign(this, { label, collapsibleState }); } }, ThemeIcon: { File: 'file' },
    window: { createTreeView: (_id, o) => { provider = o.treeDataProvider; return view; }, showInformationMessage: (m) => info.push(m), showErrorMessage: (m) => info.push(m) },
    workspace: { workspaceFolders: folders.map((f) => ({ uri: uri({ path: f }) })), onDidChangeWorkspaceFolders: () => nothing, registerTextDocumentContentProvider: () => nothing },
    commands: { registerCommand: (id, fn) => { commands.set(id, fn); return nothing; }, executeCommand: async (...a) => { ran.push(a.map((x) => (x?.path ? String(x) : x))); } },
    extensions: { getExtension: () => git && { activate: async () => git } },
  };
  const list = createEditedFiles({ vscode, edits: { read, textBefore: async () => '' } });
  const rows = (of) => provider.getChildren(of).map((r) => ({ row: r, ...provider.getTreeItem(r) }));
  const click = async (item) => { ran.length = 0; info.length = 0; await commands.get(item.command.command)(...item.command.arguments); return ran[0] || info[0]; };
  return { list, view, rows, click, show: (on) => { view.visible = on; visible.fire(); } };
}
const file = (f, o = {}) => ({ file: f, created: false, at: 0, before: null, ...o });

test('the view lists sessions with their files, and says when there are none', async () => {
  let found = [];
  const t = start(async () => found); await t.list.refresh();
  assert.match(t.view.message, /hasn't edited any files here/);
  found = [{ id: '2', title: 'Newer', at: 0, files: [file('/w/a.js'), file('/w/src/b.js', { created: true }), file('/else/c.js')] }, { id: '1', title: 'Older', at: 0, files: [file('/w/a.js')] }];
  await t.list.refresh();
  assert.deepEqual([t.view.message, t.view.description], [undefined, '3'], 'a file in two sessions counts once');
  const [newer, older] = t.rows();
  assert.deepEqual([newer.label, newer.collapsibleState, older.label, older.collapsibleState], ['Newer', 2, 'Older', 1]);
  assert.match(newer.description, /^3 files, /); assert.match(older.description, /^1 file, /);
  assert.deepEqual(t.rows(newer.row).map((r) => [r.label, r.description]), [['a.js', ''], ['b.js', 'New · src'], ['c.js', '/else']]);
  t.list.dispose();
  const broken = start(async () => { throw new Error('no access'); }); await broken.list.refresh();
  assert.match(broken.view.message, /can't be read: no access/); broken.list.dispose();
});

test('it reads only while it is on screen', async () => {
  let reads = 0;
  const t = start(async () => { reads++; return []; });
  await new Promise((r) => setTimeout(r, 20)); assert.equal(reads, 0);
  t.show(true); await new Promise((r) => setTimeout(r, 20)); assert.equal(reads, 1);
  t.show(false); await new Promise((r) => setTimeout(r, 2200)); assert.equal(reads, 1);
  t.list.dispose();
});

test('picking a file shows what changed', async () => {
  const here = fs.mkdtempSync(path.join(tmp, 'ws-')), a = path.join(here, 'a.js'), gone = path.join(here, 'gone.js'); fs.writeFileSync(a, 'now');
  const before = { session: '/s.jsonl', from: 0, length: 1 };
  const repo = { show: async (_ref, p) => { if (p !== a) throw new Error('not in the commit'); return ''; } };
  const git = { enabled: true, getAPI: () => ({ getRepository: () => repo, toGitUri: (u) => ({ ...u, path: u.path, toString: () => `git:${u.path}` }) }) };
  const clicked = async (f, o) => { const t = start(async () => [{ id: '1', title: 'S', at: 0, files: [f] }], { folders: [here], ...o }); await t.list.refresh(); const r = await t.click(t.rows(t.rows()[0].row)[0]); t.list.dispose(); return r; };
  assert.deepEqual(await clicked(file(a, { before })), ['vscode.diff', `api-workbench-before://${a}`, `file://${a}`, "a.js (since Claude's first edit)"]);
  assert.deepEqual(await clicked(file(a, { created: true })), ['vscode.open', `file://${a}`]);
  assert.deepEqual(await clicked(file(a), { git }), ['vscode.diff', `git:${a}`, `file://${a}`, 'a.js (since last commit)']);
  assert.deepEqual(await clicked(file(a)), ['vscode.open', `file://${a}`]);
  assert.deepEqual(await clicked(file(gone, { before })), ['vscode.open', `api-workbench-before://${gone}`, undefined, 'gone.js (before Claude, now deleted)']);
  assert.equal(await clicked(file(gone), { git }), 'gone.js is no longer there.');
});
