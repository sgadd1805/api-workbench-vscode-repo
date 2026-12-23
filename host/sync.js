'use strict';
// When the extension shares the desktop app's data folder (host/desktop.js), API Workbench itself merges what either
// saves (main/storage.js). What's left for here: quitting VS Code leaves the desktop app's mcp.json alone. API
// Workbench's MCP module removes it on quit whoever wrote it, which would cut the desktop app's MCP server off from
// its clients.
const fs = require('fs');
const path = require('path');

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
      const done = quit();
      if (theirs && !fs.existsSync(file)) { try { fs.writeFileSync(file, theirs, { mode: 0o600 }); } catch { /* left out */ } }
      return done;
    },
  };
}

module.exports = { guardDesktopMcp };
