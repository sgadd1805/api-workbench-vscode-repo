'use strict';
// host/sections.js lists the app's left bar by hand: it must be the app's own list.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createSectionsView, SECTIONS, SETTINGS } = require('../host/sections');

test('the view has every page of the app\'s left bar, with its name, drawing and order', async () => {
  // Just enough of a page for the app's modules to load.
  const el = () => new Proxy({ style: {}, dataset: {} }, { get: (t, k) => (k in t ? t[k] : () => null), set: (t, k, v) => { t[k] = v; return true; } });
  globalThis.window = { electronAPI: new Proxy({}, { get: () => async () => null }) };
  globalThis.location = { protocol: 'vscode-webview:' }; // the app leaves its VS Code page out unless it's the desktop app
  globalThis.document = { getElementById: el, body: el(), documentElement: el(), addEventListener() {}, querySelector: () => null, querySelectorAll: () => [] };
  const { ICONS } = await import('api-workbench/renderer/app/views/activity.js');
  const { ICON_NAMES } = await import('api-workbench/renderer/shared/icons.js');
  assert.deepEqual(SECTIONS, ICONS.map(({ id, title, name }) => ({ id, title, icon: name })));
  assert.ok(ICON_NAMES.includes(SETTINGS.icon));
});

// The view as VS Code shows it: what it was last sent, and what a click in it says.
function open(saved = {}) {
  const state = new Map(Object.entries(saved)), said = {}; let items;
  const webview = { asWebviewUri: String, cspSource: '', onDidReceiveMessage: (fn) => { said.say = fn; }, postMessage: (m) => { items = m.items; } };
  const view = createSectionsView({ vscode: { Uri: { file: String } }, extensionPath: '/x', state: { get: (k) => state.get(k), update: (k, v) => state.set(k, v) } });
  view.resolveWebviewView({ webview, onDidDispose() {} });
  const settle = () => new Promise((r) => { setTimeout(r, 20); });
  return { view, state, say: async (m) => { said.say(m); await settle(); }, settle, items: () => items,
    pages: () => items.flatMap((x) => (x.group ? x.pages : [x])).map((x) => x.id), unfolded: () => items.filter((x) => x.open).map((x) => x.group) };
}

test('pages that came with an update are in the view before the app is opened; hidden ones stay hidden', async () => {
  const saved = { 'api-workbench.barIcons': ['git', 'swagger', 'requests'] };
  const old = open(saved); await old.say({ type: 'ready' });
  assert.deepEqual(old.pages(), ['requests', 'git', 'stories', 'releasecheck', 'mdhistory', 'settingscheck', 'pipelines', 'dashboard', 'localaws', 'hang', 'aws', 'jobschedules', 'cloudwatch', 's3', 'sqs', 'ddb', 'morning', 'projects', 'vault', 'meetnotes', 'claude', 'claudesetup', 'knowledge', 'swagger', 'settings']);
  const known = open({ ...saved, 'api-workbench.barKnown': SECTIONS.map((s) => s.id) }); await known.say({ type: 'ready' });
  assert.deepEqual(known.pages(), ['requests', 'git', 'swagger', 'settings']);
  assert.deepEqual(known.items().map((x) => x.title), ['Requests', 'Source control', 'Swagger viewer', 'Settings'], 'no group around a single page');
});

test('groups: they fold and stay so, the open page\'s unfolds, counts add up', async () => {
  const w = open(); await w.say({ type: 'ready' });
  assert.deepEqual(w.items().map((x) => x.title), ['Requests', 'Code', 'Run', 'Data', 'Work', 'Claude', 'More', 'Settings']);
  assert.deepEqual(w.unfolded(), ['running']);
  await w.say({ type: 'fold', group: 'running', open: false }); assert.deepEqual(w.unfolded(), []);
  const now = (on, badges = {}) => SECTIONS.map(({ id }) => ({ id, on: id === on, badge: badges[id] || '', hint: id }));
  await w.view.follow(now('git', { git: '4' }));
  assert.deepEqual(w.unfolded(), ['code']); const code = w.items().find((x) => x.group === 'code');
  assert.equal(code.badge, '4'); assert.ok(code.on); assert.deepEqual(code.pages.filter((x) => x.on).map((x) => x.id), ['git']);
  await w.say({ type: 'fold', group: 'code', open: false }); await w.view.follow(now('git', { git: '5' }));
  assert.deepEqual(w.unfolded(), [], 'folded by hand: a new count doesn\'t unfold it');
  await w.view.follow(now('database')); assert.deepEqual(w.unfolded(), ['data']);
  assert.deepEqual(w.state.get('api-workbench.barUnfolded'), ['data']);
  w.view.recording(true); await w.settle(); assert.ok(w.items().find((x) => x.group === 'more').dot);
});
