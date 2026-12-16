'use strict';
// When the extension shares the desktop app's data folder (host/desktop.js):
//   - db.json changed by the desktop app → the open main and Notes pages reload, so they show the change
//     (and don't later save their older copy over it). The extension's own saves aren't taken for changes:
//     they are known by the digest of what it wrote, so a desktop save landing while the extension saves
//     still counts as theirs.
//   - quitting VS Code leaves the desktop app's mcp.json alone: API Workbench's MCP module removes it on quit
//     whoever wrote it, which would cut the desktop app's MCP server off from its clients.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const RELOADED = ['index.html', 'notes.html'];
const sha256 = (data) => crypto.createHash('sha256').update(data).digest('hex');

// What the extension writes: API Workbench saves db.json (and its other files) with main/fsutil.js's
// replaceFile. main/storage.js takes that function when it loads, so it is wrapped here, when this file
// loads (host/backend.js requires it before any API Workbench module).
const written = []; // [{ file, digest }], the latest few
{
  const fsutil = require('api-workbench/main/fsutil.js');
  const replaceFile = fsutil.replaceFile;
  fsutil.replaceFile = function (file, data, ...rest) {
    const out = replaceFile.call(this, file, data, ...rest);
    written.push({ file: path.resolve(file), digest: sha256(data) });
    if (written.length > 64) written.shift();
    return out;
  };
}
const wroteOurselves = (file, digest) => written.some((w) => w.file === file && w.digest === digest);

// → { close(), check() }
function watchSharedData({ vscode, panels, dir, debounceMs = 400 }) {
  const file = path.resolve(dir, 'db.json');
  const digest = () => { try { return sha256(fs.readFileSync(file)); } catch { return null; } };
  let seen = digest(), timer = null;

  const check = () => {
    timer = null;
    const now = digest();
    if (!now || now === seen) return;
    seen = now;
    if (wroteOurselves(file, now)) return;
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
  // A start that failed (the port is the desktop app's, as when both start it from the shared setting) leaves
  // the server, and mcp.json, theirs.
  ipc.wrap('mcp-start', (fn) => async (...a) => { const r = await fn(...a); if (r?.ok) ours = true; return r; });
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
