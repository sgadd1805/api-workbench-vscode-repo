'use strict';
// host/mdhistory.js: Markdown files opened in VS Code, added to the app's Markdown history; and a file picked on its page.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createMdWatch } = require('../host/mdhistory');
const { createMdHistory } = require('api-workbench/main/mdhistory.js');
const { DATA } = require('../host/schedule');

const memento = (from = {}) => { const m = new Map(Object.entries(from)); return { get: (k) => m.get(k), update: (k, v) => { m.set(k, v); } }; };
function start(t, { state = memento(), workspace = memento(), setting = 'desktop', platform = 'darwin', open = [] } = {}) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'aw-mdw-')); t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const at = (...p) => path.join(tmp, ...p), uri = (p) => ({ scheme: 'file', fsPath: at(p) }), on = {}, hear = (name) => (fn) => { on[name] = fn; return { dispose() {} }; };
  fs.mkdirSync(at('desktop')); const group = { tabs: [] }, tabs = (...list) => { group.tabs = list.map((p) => ({ input: { uri: uri(p) } })); }; tabs(...open);
  const vscode = { window: { tabGroups: { all: [group], onDidChangeTabs: hear('tabs'), onDidChangeTabGroups: hear('groups') } }, workspace: { onWillRenameFiles: hear('will'), onDidRenameFiles: hear('did') } };
  const watch = createMdWatch({ vscode, state: typeof state === 'function' ? state(at) : state, workspace: typeof workspace === 'function' ? workspace(at) : workspace, setting: () => setting, ownDir: at('own'), desktopDir: at('desktop'), platform });
  return { at, watch, show: (...list) => { tabs(...list); on.tabs(); }, rename(from, to) { const e = { files: [{ oldUri: uri(from), newUri: uri(to) }] }; on.will(e); on.did(e); },
    in: async (dir) => (await createMdHistory({ dir: at(dir) }).list()).entries.map((e) => [path.relative(tmp, e.path), !!e.at]) };
}

test('files go to the desktop app\'s folder without the backend; the ones known from before have no date', async (t) => {
  const w = start(t, { open: ['front.md'], workspace: (at) => memento({ 'api-workbench.recentFiles': [at('r.md'), at('r.js')] }) });
  w.show('front.md', 'a.md'); w.show('front.md', 'a.md', 'b.js'); w.show('front.md'); w.show('front.md', 'a.md');
  assert.deepEqual(await w.in('desktop'), [['a.md', true], ['a.md', true], ['r.md', false], ['front.md', false]]);
  w.rename('a.md', 'z.md'); w.show('front.md', 'z.md');
  assert.deepEqual((await w.in('desktop')).slice(0, 2), [['z.md', true], ['z.md', true]]);
  w.watch.started(w.at('desktop')); assert.equal((await w.in('desktop')).length, 4, 'not added twice');
});

test('separate data, another system, or the folder of the last start', async (t) => {
  for (const o of [{ setting: 'extension' }, { platform: 'linux' }]) { const w = start(t, o); w.show('a.md'); assert.deepEqual([await w.in('own'), await w.in('desktop')], [[['a.md', true]], []]); }
  const w = start(t, { state: (at) => memento({ [DATA]: { setting: 'desktop', dir: at('own') } }) }); w.show('a.md'); assert.deepEqual(await w.in('own'), [['a.md', true]]);
});

test('when the backend starts with another folder, this session\'s files are in it too', async (t) => {
  const w = start(t); w.show('a.md'); w.watch.started(w.at('own')); w.show('a.md', 'b.md');
  assert.deepEqual(await w.in('own'), [['b.md', true], ['a.md', true]]);
});

test('a file picked on the page opens in VS Code, or is said to be gone; the rest is the app\'s', async () => {
  const wraps = {}, ran = [], ipc = { wrap: (c, make) => { wraps[c] = make; }, handle() {} };
  const vscode = { Uri: { file: (p) => ({ fsPath: p }) }, workspace: { fs: { stat: async (u) => { if (/gone/.test(u.fsPath)) throw new Error('no'); } } }, commands: { executeCommand: async (...a) => { ran.push(a); } } };
  require('../host/desktoponly').register(ipc, vscode, { main: () => null });
  const call = wraps['md-history'](async (_e, a) => ({ app: a.op }));
  assert.deepEqual(await call({}, { op: 'list' }), { app: 'list' });
  assert.deepEqual([await call({}, { op: 'open', path: '/a.md' }), ran], [{ ok: true }, [['vscode.open', { fsPath: '/a.md' }]]]);
  assert.match((await call({}, { op: 'open', path: '/gone.md' })).error, /gone\.md is no longer there/);
});
