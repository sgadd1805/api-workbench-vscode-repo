'use strict';
// host/schedule.js: a schedule that is due while the app's tab is closed opens the tab, in one window only.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createScheduleWatch, waiting } = require('../host/schedule');
const { startBackend } = require('../host/backend');
const { createFakeVscode, memorySecrets } = require('./fake-vscode');

const temp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'awv-sched-')), minute = 60000;
const schedule = (f) => ({ id: 'k', kind: 'task', targetId: 't', on: true, since: 1, every: 'minutes', minutes: 1, from: '', to: '', days: [], missed: 'run', busy: 'skip', ...f });

test('due and taken by nobody: only that waits', async () => {
  const times = await import('api-workbench/renderer/app/schedules.js'), dir = temp(), due = new Date(2026, 11, 29, 9).getTime();
  const daily = (f) => schedule({ every: 'day', at: '09:00', ...f }), look = (s, after) => waiting([null, { schedules: [s] }], dir, times, due + after).length;
  assert.deepEqual([look(daily(), 5000), look(daily(), 40000), look(daily({ on: false }), 40000), look(daily({ since: due + 1 }), 40000)], [0, 1, 0, 0]);
  assert.deepEqual([look(daily(), 60 * minute), look(daily({ missed: 'skip' }), 60 * minute)], [1, 0]);
  fs.mkdirSync(path.join(dir, 'k')); const run = (at, state, pid) => fs.writeFileSync(path.join(dir, 'k', `${at}.json`), JSON.stringify({ state, pid }));
  run(due - 86400000, 'running', process.pid); assert.equal(look(daily(), 40000), 0, 'the last one is still going');
  run(due - 86400000, 'running', 2 ** 22 + 5); assert.equal(look(daily(), 40000), 1);
  run(due, 'passed'); assert.equal(look(daily(), 40000), 0);
});

test('one window opens the tab, and only for the data folder that was used', async () => {
  const dir = temp(), state = new Map([['api-workbench.scheduleData', { setting: 'desktop', dir }]]), opened = [];
  const watch = (name, f = {}) => { const w = createScheduleWatch({ state: { get: (k) => state.get(k), update: (k, v) => state.set(k, v) }, setting: () => 'desktop', isOpen: () => false, open: async () => { opened.push(name); }, ...f }); w.dispose(); return w; };
  assert.equal(await watch('none').look(), false, 'no data yet');
  fs.writeFileSync(path.join(dir, 'db.json'), JSON.stringify({ db: { projects: [{ schedules: [schedule({ every: 'day', at: '00:00', since: 1 })] }] } }));
  const now = new Date(); if (now.getHours() === 0 && now.getMinutes() === 0) return; // within the grace period
  assert.equal(await watch('open', { isOpen: () => true }).look(), false);
  assert.equal(await watch('other', { setting: () => 'extension' }).look(), false);
  assert.deepEqual([await watch('a').look(), await watch('b').look(), opened], [true, false, ['a']]);
});

test('the tab opens without taking the keyboard, and the file comes back in front', async () => {
  const fake = createFakeVscode(), dir = temp(), backend = await startBackend(fake.vscode, { userDataDir: dir, secrets: memorySecrets(), extensionPath: path.join(__dirname, '..') });
  fake.answers.editor = { text: 'my file' };
  const opening = backend.openBehind(); await new Promise((r) => setTimeout(r, 20));
  assert.equal(fake.panels[0].showOptions.preserveFocus, true); await opening;
  assert.deepEqual([fake.calls.shown.length, fake.calls.shown[0].doc.getText(), fake.calls.shown[0].opts.preserveFocus], [1, 'my file', true]);
  await backend.openBehind(); assert.equal(fake.panels.length, 1);
  await backend.stop();
});

test('an alert that is on starts the backend once, without a tab', async () => {
  const dir = temp(), state = new Map([['api-workbench.scheduleData', { setting: 'desktop', dir }]]), did = [];
  const w = createScheduleWatch({ state: { get: (k) => state.get(k), update: () => {} }, setting: () => 'desktop', isOpen: () => false, open: async () => { did.push('tab'); }, start: async () => { did.push('backend'); } }); w.dispose();
  const save = (on, at) => { const f = path.join(dir, 'db.json'); fs.writeFileSync(f, JSON.stringify({ db: { projects: [], general: { watches: [{ id: 'w', on }] } } })); fs.utimesSync(f, at, at); };
  save(false, 1000); await w.look(); assert.deepEqual(did, []);
  save(true, 2000); await w.look(); await w.look(); assert.deepEqual(did, ['backend']);
});

test('a failed job is a VS Code message, and Show opens the app at it', async () => {
  const fake = createFakeVscode(), dir = temp(), backend = await startBackend(fake.vscode, { userDataDir: dir, secrets: memorySecrets(), extensionPath: path.join(__dirname, '..') });
  fake.vscode.window.showWarningMessage = async (m, ...rest) => { fake.calls.warnings = [[m, ...rest]]; return 'Show'; };
  backend.windows.main?.close(); // the test before left its tab
  const target = { place: 'general', kind: 'schedule', item: 's' };
  await backend.invoke('alerts-tell', { title: 'Import failed', body: 'exit code 1', target }); await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual([fake.calls.warnings, fake.panels.length], [[['Import failed. exit code 1', 'Show']], 1]);
  assert.deepEqual((await backend.invoke('alerts-state')).opening, target); assert.equal((await backend.invoke('alerts-state')).opening, null, 'once');
  // In front, the page says it itself
  fake.calls.warnings = []; await backend.invoke('alerts-tell', { title: 'x', target }); assert.deepEqual(fake.calls.warnings, []);
  fake.vscode.window.state = { focused: false }; await backend.invoke('alerts-tell', { title: 'x', target }); assert.equal(fake.calls.warnings.length, 1);
  await backend.stop();
});

test('a schedule or an alert is found again after a save without any, and a half written file changes nothing', async () => {
  const dir = temp(), state = new Map([['api-workbench.scheduleData', { setting: 'desktop', dir }]]), did = [], file = path.join(dir, 'db.json');
  const w = createScheduleWatch({ state: { get: (k) => state.get(k), update: () => {} }, setting: () => 'desktop', isOpen: () => false, open: async () => {}, start: async () => { did.push('backend'); } }); w.dispose();
  const save = (text, at) => { fs.writeFileSync(file, text); fs.utimesSync(file, at, at); };
  save(JSON.stringify({ db: { projects: [{ requests: [{ body: '"watches":[{' }] }] } }), 1000); assert.equal(await w.look(), false);
  save('{"db":{"projects":[', 2000); assert.equal(await w.look(), false); assert.deepEqual(did, []);
  save(JSON.stringify({ db: { projects: [{ schedules: [], watches: [{ id: 'w', on: true }] }] } }, null, 2), 3000); await w.look(); assert.deepEqual(did, ['backend']);
});
