'use strict';
// The activity bar's API Workbench view: the pages of the desktop app's left bar in the app's own groups, which fold. A page
// opens in the app's tab. Before the app is open it shows the pages as they were last time (or the default); while it's open
// it follows the app's: order, hidden pages, which is open, counts (webview/bridge.js reports them).
const path = require('path');
const crypto = require('crypto');
const { UPSTREAM } = require('./panels');

// The app's pages (ICONS in its renderer/app/views/activity.js, plus Settings below them): id, name, and the name of its
// drawing in renderer/shared/icons.js. A test checks this against the app.
const SECTIONS = [['requests', 'Requests', 'requests'], ['files', 'Files', 'files'], ['search', 'Search in files', 'search'],
  ['git', 'Source control', 'git'], ['branches', 'Compare branches', 'branches'], ['stories', 'Story changes', 'layers'], ['releasecheck', 'Release check', 'release'], ['mdhistory', 'Markdown history', 'history'], ['settingscheck', 'Settings check', 'compare'], ['morning', 'Morning', 'morning'], ['projects', 'Projects', 'projects'], ['rally', 'Rally', 'rally'], ['gitlab', 'GitLab', 'gitlab'],
  ['database', 'Database', 'database'], ['run', 'Tasks and logs', 'run'], ['pipelines', 'Pipelines', 'pipeline'], ['commands', 'Project commands', 'commands'], ['dashboard', 'Dashboard', 'dashboard'], ['localaws', 'Local AWS', 'localcloud'], ['hang', 'Why it hangs', 'threads'], ['todos', 'To-do list', 'todos'],
  ['vault', 'Obsidian vault', 'vault'], ['meetnotes', 'Meeting notes', 'meetnotes'],
  ['swagger', 'Swagger viewer', 'book'], ['aws', 'AWS Batch', 'cloud'], ['jobschedules', 'Job schedules', 'clock'], ['cloudwatch', 'CloudWatch logs', 'cloudlogs'], ['s3', 'S3 files', 'bucket'], ['sqs', 'SQS queues', 'queue'], ['ddb', 'DynamoDB', 'keytable'], ['claude', 'Claude chat', 'chat'], ['claudesetup', 'Claude Code setup', 'gear'], ['knowledge', 'Knowledge', 'knowledge'],
  ['notes', 'Notes', 'edit'], ['audio', 'Audio', 'audio'], ['performance', 'Performance', 'pulse'],
  ['tools', 'Tools', 'tools']].map(([id, title, icon]) => ({ id, title, icon }));
const SETTINGS = { id: 'settings', title: 'Settings', icon: 'gear' };
const byId = new Map([...SECTIONS, SETTINGS].map((s) => [s.id, s]));
const REMEMBERED = 'api-workbench.barIcons'; // the ids the bar had last time, in order
const KNOWN = 'api-workbench.barKnown'; // every id there was then: an icon that came with an update isn't a hidden one
const UNFOLDED = 'api-workbench.barUnfolded'; // the groups whose pages show
const LATER = ['dashboard', 'pipelines', 'stories', 'aws', 'cloudwatch', 'claude', 'claudesetup', 'knowledge', 'morning', 'mdhistory', 'vault', 'meetnotes', 's3', 'sqs', 'ddb', 'hang', 'settingscheck', 'releasecheck', 'localaws', 'projects', 'jobschedules']; // came with KNOWN or after it, so state without it doesn't know them

// The bar as it was last time, with the icons that came since after the one they follow by default.
function remembered(state) {
  const all = SECTIONS.map((s) => s.id), ids = state.get(REMEMBERED); if (!ids) return all;
  const known = state.get(KNOWN) || all.filter((id) => !LATER.includes(id)), out = [...ids];
  for (const [i, id] of all.entries()) if (!known.includes(id) && !out.includes(id)) { const after = all.slice(0, i).findLast((x) => out.includes(x)); out.splice(after ? out.indexOf(after) + 1 : 0, 0, id); }
  return out;
}

// The app's own grouping (its renderer/app/bar.js), an ES module.
const loadBar = () => import('api-workbench/renderer/app/bar.js');

const attr = (s) => String(s).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');

function viewHtml(vscode, webview, extensionPath) {
  const uri = (...p) => attr(webview.asWebviewUri(vscode.Uri.file(path.join(...p))));
  const nonce = crypto.randomBytes(16).toString('base64');
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${attr(webview.cspSource)}; script-src 'nonce-${nonce}' ${attr(webview.cspSource)}" />
  <link rel="stylesheet" href="${uri(extensionPath, 'webview', 'sections.css')}" />
</head>
<body>
  <nav id="sections" aria-label="API Workbench sections"></nav>
  <script nonce="${nonce}" src="${uri(extensionPath, 'webview', 'sections.js')}" data-icons="${uri(UPSTREAM, 'renderer', 'shared', 'icons.js')}" data-double-shift="${uri(UPSTREAM, 'renderer', 'shared', 'doubleshift.js')}"></script>
</body>
</html>`;
}

// options: { vscode, extensionPath, state (vscode.Memento), onPick(id), onSearch() (Shift Shift in the view) }
// → { resolveWebviewView (vscode.WebviewViewProvider), follow(icons | null), recording(on) }
function createSectionsView({ vscode, extensionPath, state, onPick, onSearch }) {
  let view = null, isRecording = false, bar = null;
  let icons = remembered(state).map((id) => ({ id }));
  let unfolded = state.get(UNFOLDED) || ['running'], current = '';

  const page = (x) => {
    const { id, title, icon } = byId.get(x.id), dot = id === 'audio' && isRecording;
    return { id, title, icon, on: !!x.on, badge: x.badge || '', dot, hint: dot ? `${title} (recording)` : x.hint || title };
  };
  // A group of one page is that page, under the group's name.
  function items() {
    const known = icons.filter((x) => x.id !== SETTINGS.id && byId.has(x.id));
    const groups = bar.grouped(known.map((x) => ({ id: x.id, title: byId.get(x.id).title, name: byId.get(x.id).icon })));
    return [...groups.map((g) => {
      const pages = g.pages.map((p) => page(known.find((x) => x.id === p.id)));
      if (pages.length === 1) return { ...pages[0], title: g.title, icon: g.icon };
      const total = pages.reduce((n, p) => n + (parseInt(p.badge, 10) || 0), 0);
      return { group: g.id, title: g.title, icon: g.icon, on: pages.some((p) => p.on && p.id !== 'notes'), open: unfolded.includes(g.id), badge: total ? (total > 99 ? '99+' : String(total)) : '', dot: pages.some((p) => p.dot), hint: g.title, pages };
    }), page({ id: SETTINGS.id })];
  }
  const fold = (id, open) => { unfolded = open ? [...new Set([...unfolded, id])] : unfolded.filter((x) => x !== id); state.update(UNFOLDED, unfolded); };
  const post = async () => { bar ||= await loadBar(); view?.webview.postMessage({ type: 'sections', items: items() }); };
  // The group of a page that was just opened unfolds; folded by hand after that, it stays so.
  async function unfoldCurrent() {
    const on = icons.find((x) => x.on && x.id !== 'notes')?.id || ''; if (on === current) return;
    current = on; if (!on) return;
    bar ||= await loadBar();
    const g = bar.groupOf(on).id; if (!unfolded.includes(g)) fold(g, true);
  }

  return {
    resolveWebviewView(v) {
      view = v;
      v.webview.options = { enableScripts: true, localResourceRoots: [path.join(extensionPath, 'webview'), path.join(UPSTREAM, 'renderer', 'shared')].map((d) => vscode.Uri.file(d)) };
      v.webview.onDidReceiveMessage((m) => {
        if (m?.type === 'ready') post();
        else if (m?.type === 'pick' && byId.has(m.id)) onPick(m.id);
        else if (m?.type === 'fold') { fold(String(m.group), !!m.open); post(); }
        else if (m?.type === 'search') onSearch();
      });
      v.onDidDispose(() => { if (view === v) view = null; });
      v.webview.html = viewHtml(vscode, v.webview, extensionPath);
    },
    // What the app's own bar has now: [{ id, on, badge, hint }], or null once its tab is closed.
    follow(now) {
      if (now) {
        icons = now;
        const ids = now.map((x) => x.id);
        const keep = (key, list) => { if (JSON.stringify(list) !== JSON.stringify(state.get(key))) state.update(key, list); };
        keep(REMEMBERED, ids); keep(KNOWN, SECTIONS.map((s) => s.id));
      } else icons = icons.map(({ id }) => ({ id }));
      return unfoldCurrent().then(post);
    },
    recording(on) { isRecording = on; post(); },
  };
}

module.exports = { createSectionsView, SECTIONS, SETTINGS };
