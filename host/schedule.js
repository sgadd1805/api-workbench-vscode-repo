'use strict';
// Schedules of the app's Dashboard while API Workbench's tab isn't open. The app's page is what runs them, so when one is due and
// nothing took it, this opens the tab, behind the file being edited. Looking costs a read of db.json when that has changed: the app's
// main modules aren't loaded for it. Alerts (main/alerts.js) don't need the page, only the backend: with one on, that is started, without a tab. Only a data folder that API Workbench was opened with before is looked at.
const fs = require('fs');
const path = require('path');

const EVERY = 20000;
const GRACE = 30000; // the desktop app, or another VS Code window whose tab is open, takes a run within 10 s of its time
const ONE_OPENS = 120000; // for so long the other VS Code windows leave the opening to the one that began it
const DATA = 'api-workbench.scheduleData'; // globalState: { setting, dir } of the last start

const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (err) { return err.code === 'EPERM'; } };

// → the schedules that are due and that nobody runs: [{ id, due }]
function waiting(places, runsDir, { dueNow }, now = Date.now()) {
  return places.flatMap((p) => p?.schedules || []).flatMap((s) => {
    if (!s.on || !/^[\w-]+$/.test(s.id)) return [];
    const dir = path.join(runsDir, s.id);
    let last = 0; try { last = Math.max(0, ...fs.readdirSync(dir).map((n) => +/^(\d+)\.json$/.exec(n)?.[1] || 0)); } catch { /* it never ran */ }
    let d = null; try { d = dueNow(s, last, now); } catch { return []; }
    if (!d || now - d.due < GRACE || (d.missed && s.missed === 'skip')) return [];
    if (last) try { const r = JSON.parse(fs.readFileSync(path.join(dir, `${last}.json`), 'utf8')); if (r.state === 'running' && alive(r.pid)) return []; } catch { /* cut short */ }
    return [{ id: s.id, due: d.due }];
  });
}

// Whether this window is the one to open the tab
function first(runsDir, now = Date.now()) {
  const file = path.join(runsDir, '.opening');
  fs.mkdirSync(runsDir, { recursive: true, mode: 0o700 });
  try { if (now - fs.statSync(file).mtimeMs > ONE_OPENS) fs.rmSync(file, { force: true }); } catch { /* not there */ }
  try { fs.writeFileSync(file, '', { flag: 'wx', mode: 0o600 }); return true; } catch { return false; }
}

// options: { state (vscode.Memento), setting() (apiWorkbench.dataFolder), isOpen() (this window's tab), open(), start() (the backend) }
// → { started(dir): the backend runs with that data folder, look() → whether it opened the tab, dispose() }
function createScheduleWatch({ state, setting, isOpen, open, start = async () => {} }) {
  let read = { at: 0, places: [] }, busy = false, began = false;
  const places = (dir) => {
    const file = path.join(dir, 'db.json'), at = fs.statSync(file).mtimeMs;
    if (at !== read.at || dir !== read.dir) {
      // Every window does this after every save. Taking the file apart holds the other extensions up too, so not without a schedule or an
      // alert in it, and only those are kept.
      const text = fs.readFileSync(file, 'utf8'); let found = [];
      if (!/\}\s*$/.test(text.slice(-20))) throw new Error('half written');
      if (/"(?:schedules|watches)"\s*:\s*\[\s*\{/.test(text)) { const { db: d } = JSON.parse(text); found = [...(d.projects || []), d.general].filter((p) => p?.schedules?.length || p?.watches?.length).map(({ schedules, watches }) => ({ schedules, watches })); }
      read = { at, dir, places: found };
    }
    return read.places;
  };
  async function look() {
    const at = state.get(DATA); if (busy || isOpen() || !at || at.setting !== setting()) return false;
    busy = true;
    try {
      const all = places(at.dir);
      if (!began && all.some((p) => p?.watches?.some((w) => w.on))) { began = true; await start(); } // tried once: it says itself why it can't
      if (!all.some((p) => p?.schedules?.some((s) => s.on))) return false;
      const runsDir = path.join(at.dir, 'schedule-runs'), times = await import('api-workbench/renderer/app/schedules.js');
      if (!waiting(all, runsDir, times).length || !first(runsDir)) return false;
      await open(); return true;
    } catch { return false; } finally { busy = false; } // no data yet, half written, or it couldn't open and said why
  }
  const timer = setInterval(look, EVERY); timer.unref?.();
  return { look, started: (dir) => { began = true; return state.update(DATA, { setting: setting(), dir }); }, dispose: () => clearInterval(timer) };
}

module.exports = { createScheduleWatch, waiting, DATA };
