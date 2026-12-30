'use strict';
// The app's Markdown history (its main/mdhistory.js) for files opened in VS Code itself. Every window follows its own tabs, whatever
// folder they're from, and adds to the same list as the desktop app when their data is shared. The backend isn't needed for it.
const fs = require('fs');
const { followMarkdown } = require('api-workbench/main/vscode-link/mdwatch.js');
const { createMdHistory } = require('api-workbench/main/mdhistory.js');
const { desktopDataDir, SUPPORTED } = require('./desktop');
const { DATA } = require('./schedule');
const { STORED: RECENT } = require('./recentfiles');

// options: { vscode, state (globalState), workspace (workspaceState), setting() (apiWorkbench.dataFolder), ownDir, desktopDir }
// → { started(dir): the backend runs with that data folder, dispose() }
function createMdWatch({ vscode, state, workspace, setting, ownDir, desktopDir = desktopDataDir(), platform = process.platform }) {
  // Where the backend kept its data last time or, before its first start, where it will most likely.
  const last = state.get(DATA);
  let dir = last?.setting === setting() ? last.dir : setting() === 'desktop' && SUPPORTED.has(platform) && fs.existsSync(desktopDir) ? desktopDir : ownDir;
  let session = []; // what was added since the start, to add again if the folder turns out to be another one
  // Never in the way of the file: a full disk, or a folder that can't be written.
  const write = (fn) => { try { fn(createMdHistory({ dir })); } catch (err) { console.error(`Markdown history: ${err.message}`); } };
  const add = (fn) => { if (session) session.push(fn); write(fn); };
  const follow = followMarkdown({ vscode, state: workspace,
    note: (file) => { const at = Date.now(); add(() => createMdHistory({ dir, now: () => at }).note(file)); },
    first: (open) => add((h) => h.before([...(workspace.get(RECENT) || []), ...open])) });
  const renamed = vscode.workspace.onDidRenameFiles((e) => { for (const { oldUri, newUri } of e.files) if (oldUri.scheme === 'file' && newUri.scheme === 'file') write((h) => h.moved(oldUri.fsPath, newUri.fsPath)); });
  return {
    started(now) { if (now !== dir) { dir = now; for (const fn of session || []) write(fn); } session = null; },
    dispose() { follow.dispose(); renamed.dispose(); },
  };
}

module.exports = { createMdWatch };
