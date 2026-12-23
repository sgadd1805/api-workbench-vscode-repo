'use strict';
// webview/bridge.js in a vm with just enough of a page around it: require('electron') once, a frozen
// electronAPI, and confirm() replaying only the click that asked.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const SOURCE = fs.readFileSync(path.join(__dirname, '..', 'webview', 'bridge.js'), 'utf8');

function page({ toolsPage = null, platform = 'Linux x86_64' } = {}) {
  const posted = [], listeners = {}, onDocument = [];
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
    document: { querySelector: () => (toolsPage ? { content: toolsPage } : null), currentScript: { dataset: { query: '' } }, documentElement: { style: {} } },
    history: { replaceState() {} },
    location: { href: 'https://webview/index.html' },
    addEventListener: (type, fn) => { (listeners[type] ||= []).push(fn); },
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
