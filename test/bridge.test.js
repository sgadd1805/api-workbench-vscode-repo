'use strict';
// webview/bridge.js in a vm with just enough of a page around it: require('electron') once, a frozen
// electronAPI, and confirm() replaying only the click that asked.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const SOURCE = fs.readFileSync(path.join(__dirname, '..', 'webview', 'bridge.js'), 'utf8');

// bar: the app's left bar, { drawn, pages }; barDrawn() plays the app drawing it.
function page({ toolsPage = null, platform = 'Linux x86_64', bar = {}, modal = () => false } = {}) {
  const posted = [], listeners = {}, onDocument = [], observers = [], ready = [];
  const find = (selector) => {
    if (selector === 'meta[name="aw-tools-page"]') return toolsPage ? { content: toolsPage } : null;
    if (selector === '#modal-root .modal') return modal() ? {} : null;
    return selector === '#activity-bar button' && bar.drawn ? {} : null;
  };
  class Node { addEventListener(type, fn) { onDocument.push([type, fn]); } removeEventListener(type, fn) { const i = onDocument.findIndex(([t, f]) => t === type && f === fn); if (i >= 0) onDocument.splice(i, 1); } constructor() { this.isConnected = true; this.clicks = 0; } dispatchEvent() { this.clicks++; this.onclick?.(); return true; } }
  class HTMLIFrameElement {
    get src() { return this.url; }
    set src(url) { this.url = url; }
    addEventListener(type, fn) { (this.on ||= []).push(fn); }
  }
  const win = {
    HTMLIFrameElement, setTimeout,
    performance: { getEntriesByType: () => [{ name: 'https://webview/fake.html?id=1' }] },
    posted, Node, navigator: { platform },
    press: (key) => { for (const [type, fn] of onDocument) if (type === 'keydown') fn(key); },
    acquireVsCodeApi: () => ({ postMessage: (m) => posted.push(JSON.parse(JSON.stringify(m))) }),
    MutationObserver: class { constructor(fn) { observers.push(fn); } observe() {} },
    barDrawn: () => { for (const fn of ready.splice(0)) fn(); for (const fn of observers) fn(); },
    document: { querySelector: find, querySelectorAll: () => [], getElementById: () => ({ dataset: { pages: bar.pages && JSON.stringify(bar.pages) } }), addEventListener: (_type, fn) => ready.push(fn), currentScript: { dataset: { query: '' } }, documentElement: { style: {}, dataset: {} } },
    history: { replaceState() {} },
    location: { href: 'https://webview/index.html' },
    addEventListener: (type, fn) => { (listeners[type] ||= []).push(fn); },
    dispatched: [], dispatchEvent: (e) => { win.dispatched.push(e.detail ? [e.type, e.detail.id, e.detail.toggle] : e.type); }, CustomEvent: class { constructor(type, { detail } = {}) { this.type = type; this.detail = detail; } },
    MouseEvent: class { constructor(type) { this.type = type; } },
    atob: (s) => Buffer.from(s, 'base64').toString('binary'),
    console,
    deliver: (data) => { for (const fn of listeners.message || []) fn({ data }); },
  };
  win.window = win;
  vm.createContext(win);
  vm.runInContext(SOURCE, win);
  return win;
}

test('require(\'electron\') answers once, for preload.js, then is gone', () => {
  const w = page();
  const electron = w.require('electron');
  assert.equal(typeof electron.ipcRenderer.invoke, 'function');
  assert.equal(w.require, undefined, 'no later script can get the raw ipcRenderer');
});

test('what preload.js exposes can\'t be replaced or changed by page code', () => {
  const w = page();
  w.require('electron').contextBridge.exposeInMainWorld('electronAPI', { doFetch: () => 'real' });
  vm.runInContext('window.electronAPI = { doFetch: () => "fake" }; try { window.electronAPI.doFetch = () => "fake"; } catch {} delete window.electronAPI;', w);
  assert.equal(w.electronAPI.doFetch(), 'real');
  assert.equal(Object.isFrozen(w.electronAPI), true);
});

test('an argument left out stays left out in the message\'s JSON; null and the ones before it are kept', () => {
  const w = page(), { ipcRenderer } = w.require('electron');
  ipcRenderer.invoke('a', undefined); ipcRenderer.invoke('b', null); ipcRenderer.invoke('c', undefined, 1); ipcRenderer.send('d', undefined);
  const sent = JSON.parse(JSON.stringify(w.posted.filter((m) => m.channel)));
  assert.deepEqual(sent.map((m) => m.args), [[], [null], [null, 1], []]);
});

test('keys that are VS Code\'s don\'t run the app\'s menu commands too; the app keeps the others', () => {
  const pressed = (platform, keys) => {
    const w = page({ platform }), got = [], el = new w.Node(), gone = () => got.push('removed');
    el.addEventListener('keydown', (e) => got.push(e.name));
    el.addEventListener('keydown', gone); el.removeEventListener('keydown', gone);
    for (const [name, code, ...mods] of keys) w.press({ name, code, key: code === 'F11' ? 'F11' : code.replace('Key', ''), ...Object.fromEntries(['ctrlKey', 'metaKey', 'shiftKey', 'altKey'].map((m) => [m, mods.includes(m)])) });
    return got;
  };
  assert.deepEqual(pressed('Linux x86_64', [['new', 'KeyN', 'ctrlKey'], ['find in files', 'KeyF', 'ctrlKey', 'shiftKey'], ['terminal', 'Backquote', 'ctrlKey'], ['full', 'F11'],
    ['palette', 'KeyK', 'ctrlKey'], ['send', 'Enter', 'ctrlKey'], ['save', 'KeyS', 'ctrlKey'], ['typed', 'KeyN'], ['typed capital', 'KeyF', 'shiftKey']]), ['palette', 'send', 'save', 'typed', 'typed capital']);
  assert.deepEqual(pressed('MacIntel', [['new', 'KeyN', 'metaKey'], ['source control', 'KeyG', 'ctrlKey', 'shiftKey'], ['line down', 'KeyN', 'ctrlKey']]), ['line down']);
});

test('confirm during the user\'s click: OK replays that click, and confirm then answers true', () => {
  const w = page();
  const button = new w.Node();
  const answers = [];
  button.onclick = () => { answers.push(w.confirm('Delete "Notes"?')); };
  w.event = { type: 'click', isTrusted: true, target: button };
  button.onclick(); // the user's click
  w.event = undefined;
  assert.deepEqual(answers, [false]);
  const ask = w.posted.find((m) => m.type === 'confirm');
  assert.equal(ask.message, 'Delete "Notes"?');
  w.deliver({ type: 'confirmed', id: ask.id, ok: true });
  assert.deepEqual(answers, [false, true]);
  assert.equal(button.clicks, 1);
});

test('confirm outside a click (a key, a timer, after an await) is never confirmed and replays nothing', () => {
  const w = page();
  const earlier = new w.Node();
  w.event = { type: 'click', isTrusted: true, target: earlier };
  w.event = { type: 'keydown', isTrusted: true, target: new w.Node() }; // a later key press asks
  assert.equal(w.confirm('Discard changes?'), false);
  w.event = undefined;
  assert.equal(w.confirm('Discard changes?'), false);
  w.event = { type: 'click', isTrusted: false, target: earlier }; // a script's click() isn't the user's
  assert.equal(w.confirm('Discard changes?'), false);
  assert.equal(w.posted.filter((m) => m.type === 'confirm').length, 0);
  assert.match(w.posted.at(-1).message, /Discard changes\? \(Not confirmed/);
  assert.equal(earlier.clicks, 0);
});

test('the Tools iframe starts from VS Code\'s empty document and gets the page the host sent; other frames are untouched', async () => {
  const w = page({ toolsPage: '<p>Tools</p>' });
  const other = new w.HTMLIFrameElement();
  other.src = 'https://example.com/tools.html';
  assert.deepEqual([other.src, other.on], ['https://example.com/tools.html', undefined]);

  const frame = new w.HTMLIFrameElement(), did = [];
  frame.contentDocument = { open: () => did.push('open'), write: (h) => did.push(h), close: () => did.push('close') };
  frame.src = 'tools.html?embedded=1';
  assert.equal(frame.src, 'https://webview/fake.html?id=1');
  frame.on[0]({ stopImmediatePropagation: () => did.push('load hidden from the app') });
  await new Promise((r) => setTimeout(r, 5));
  assert.deepEqual(did, ['load hidden from the app', 'open', '<p>Tools</p>', 'close']);
});

test('the left bar: its pages are reported when they change, and one picked in the activity bar\'s view is opened by the app', () => {
  const bar = {}; let modal = false;
  const w = page({ bar, modal: () => modal }), reports = () => w.posted.filter((m) => m.type === 'bar').map((m) => m.icons);
  const pick = (id, toggle) => w.deliver({ type: 'section', id, toggle });
  assert.equal(w.document.documentElement.dataset.barWithout, 'files search audio');
  pick('git', false); // before the app has drawn anything
  assert.deepEqual(w.dispatched, []);
  Object.assign(bar, { drawn: true, pages: [{ id: 'requests', on: true, badge: '', hint: 'Requests' }, { id: 'git', on: false, badge: '3', hint: 'Source control (3 changed files)' }] });
  w.barDrawn(); w.barDrawn();
  assert.deepEqual(w.dispatched, [['app:open-page', 'git', false]], 'opened once the bar is there, once');
  assert.deepEqual(reports(), [bar.pages]);
  pick('requests', true); assert.deepEqual(w.dispatched.at(-1), ['app:open-page', 'requests', true]);
  modal = true; pick('git', true);
  assert.equal(w.dispatched.length, 2, 'a dialog is answered first');
});

test('the search asked for by VS Code\'s command opens once the app is drawn', () => {
  const bar = {}, w = page({ bar });
  w.deliver({ type: 'search' });
  assert.deepEqual(w.dispatched, []);
  bar.drawn = true;
  w.barDrawn(); w.barDrawn();
  assert.deepEqual(w.dispatched, ['app:search-everywhere']);
});

test('a @Query picked in the editor opens once the app is drawn and no dialog is open', () => {
  const bar = {}; let modal = false;
  const w = page({ bar, modal: () => modal }), query = { file: '/code/OrderRepository.java', line: 12, text: null, show: '' };
  w.deliver({ type: 'query', query });
  assert.deepEqual(w.dispatched, []);
  modal = true; bar.drawn = true; w.barDrawn();
  assert.deepEqual(w.dispatched, []);
  modal = false; w.barDrawn(); w.barDrawn();
  assert.equal(w.dispatched.length, 1);
  assert.deepEqual([].concat(w.dispatched[0])[0], 'app:run-query');
});

test('window.open, which a webview ignores, becomes a click on a link; only for web addresses', () => {
  const w = page(), clicked = [];
  w.document.createElement = () => ({ click() { clicked.push([this.href, this.target, this.rel]); }, remove() {} }); w.document.body = { append() {} };
  assert.equal(w.open('https://gitlab.example/shop/orders', '_blank', 'noopener'), null); w.open('file:///etc/passwd'); w.open('command:x');
  assert.deepEqual(clicked, [['https://gitlab.example/shop/orders', '_blank', 'noopener']]);
});
