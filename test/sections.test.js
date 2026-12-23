'use strict';
// host/sections.js lists the app's left bar by hand: it must be the app's own list.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { SECTIONS, SETTINGS } = require('../host/sections');

test('the view has every icon of the app\'s left bar, with its name, drawing and order', async () => {
  // Just enough of a page for the app's modules to load.
  const el = () => new Proxy({ style: {}, dataset: {} }, { get: (t, k) => (k in t ? t[k] : () => null), set: (t, k, v) => { t[k] = v; return true; } });
  globalThis.window = { electronAPI: new Proxy({}, { get: () => async () => null }) };
  globalThis.document = { getElementById: el, body: el(), documentElement: el(), addEventListener() {}, querySelector: () => null, querySelectorAll: () => [] };
  const { ICONS } = await import('api-workbench/renderer/app/views/activity.js');
  const { ICON_NAMES } = await import('api-workbench/renderer/shared/icons.js');
  assert.deepEqual(SECTIONS, ICONS.map(({ id, title, name }) => ({ id, title, icon: name })));
  assert.ok(ICON_NAMES.includes(SETTINGS.icon));
});
