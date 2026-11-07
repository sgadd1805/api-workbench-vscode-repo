'use strict';
// When the extension shares the desktop app's data folder (host/desktop.js):
//   - db.json changed by the desktop app → the open main and Notes pages reload, so they show the change
//     (and don't later save their older copy over it). The extension's own saves aren't taken for changes.
//   - quitting VS Code leaves the desktop app's mcp.json alone: API Workbench's MCP module removes it on quit
//     whoever wrote it, which would cut the desktop app's MCP server off from its clients.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const RELOADED = ['index.html', 'notes.html'];

// → { close() }
function watchSharedData({ vscode, ipc, panels, dir, debounceMs = 400 }) {
  const file = path.join(dir, 'db.json');
  const digest = () => { try { return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex'); } catch { return null; } };
  let ours = digest(), busy = 0, timer = null;

  // storage-get can rewrite db.json too (bringing it in line with the encryption setting).
  for (const channel of ['storage-get', 'storage-set']) {
    ipc.wrap(channel, (fn) => async (e, ...args) => {
      busy++;
      try { return await fn(e, ...args); } finally { ours = digest(); busy--; }
    });
  }

  const check = () => {
    timer = null;
    if (busy) { timer = setTimeout(check, debounceMs); return; } // our own save is still being written
    const now = digest();
    if (!now || now === ours) return;
    ours = now;
    const pages = panels.all().filter((w) => !w.isDestroyed() && RELOADED.includes(w.file));
    for (const w of pages) w.reload();
    if (pages.length) vscode.window.setStatusBarMessage?.('$(sync) API Workbench: reloaded with changes from the desktop app', 5000);
  };
  let watcher = null;
  try {
    watcher = fs.watch(dir, (_event, name) => {
      if (name && name !== 'db.json') return;
      clearTimeout(timer);
      timer = setTimeout(check, debounceMs);
    });
    watcher.on('error', () => {});
  } catch { /* no watching on this file system: changes show on the next open */ }

  return { close() { clearTimeout(timer); watcher?.close(); }, check };
}

// Tracks whether the MCP server running is the extension's. → { around(quit) }: runs quit, then puts back
// an mcp.json that wasn't the extension's.
function guardDesktopMcp(ipc, dir) {
  const file = path.join(dir, 'mcp.json');
  let ours = false;
  ipc.wrap('mcp-start', (fn) => async (...a) => { const r = await fn(...a); ours = true; return r; });
  ipc.wrap('mcp-stop', (fn) => async (...a) => { const r = await fn(...a); ours = false; return r; });
  return {
    around(quit) {
      let theirs = null;
      if (!ours) { try { theirs = fs.readFileSync(file); } catch { /* none */ } }
      quit();
      if (theirs && !fs.existsSync(file)) { try { fs.writeFileSync(file, theirs, { mode: 0o600 }); } catch { /* left out */ } }
    },
  };
}

module.exports = { watchSharedData, guardDesktopMcp };
