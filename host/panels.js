'use strict';
// BrowserWindow for app pages, as VS Code webview panels. API Workbench's main/windows.js opens its windows
// (main, Tools, Notes, popped-out logs) with new BrowserWindow + loadFile; here each one is an editor tab that
// shows the same bundled page (node_modules/api-workbench/*.html):
//   - the page's relative URLs resolve against a <base> pointing at the package, so its ES modules, styles and
//     assets load as they are;
//   - webview/bridge.js stands in for Electron's ipcRenderer, then the package's own preload.js runs and sets
//     up window.electronAPI exactly as in the app;
//   - messages carry invoke / send calls to host/ipc.js and webContents.send events back.
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const { EventEmitter } = require('events');
const { MEETING_CHANNELS } = require('./desktoponly');

const UPSTREAM = path.dirname(require.resolve('api-workbench/package.json'));

// The folder npm put a package of API Workbench's in: its own node_modules, or the one it is in itself.
function packagesDir(name) {
  const own = path.join(UPSTREAM, 'node_modules');
  return fs.existsSync(path.join(own, name)) ? own : path.dirname(UPSTREAM);
}
const PACKAGE_DIRS = [path.join(UPSTREAM, 'node_modules'), path.dirname(UPSTREAM)];

// The page names packages as node_modules/… beside it (the import map of the file editor and terminal, a stylesheet),
// where npm doesn't put them when API Workbench is a package itself: their real addresses instead. The policy allows
// the import map by its hash, so that is taken again.
function withPackages(html, uri) {
  const address = (rel) => { const name = /^(?:@[^/]+\/)?[^/]+/.exec(rel)[0]; return uri(path.join(packagesDir(name), rel.replace(/\/$/, ''))) + (rel.endsWith('/') ? '/' : ''); };
  const sha = (text) => `'sha256-${crypto.createHash('sha256').update(text).digest('base64')}'`;
  let out = html.replace(/(<link\b[^>]*\shref=")(?:\.\/)?node_modules\/([^"]+)"/g, (_m, start, rel) => `${start}${address(rel)}"`);
  const map = /<script type="importmap">([\s\S]*?)<\/script>/.exec(out)?.[1];
  if (map) {
    const ours = map.replace(/"(?:\.\/)?node_modules\/([^"]+)"/g, (_m, rel) => `"${address(rel)}"`);
    out = out.replace(sha(map.replace(/\r\n?/g, '\n')), () => sha(ours.replace(/\r\n?/g, '\n'))).replace(map, () => ours);
  }
  return out;
}

// Buffers / typed arrays don't survive the webview's JSON messages: sent as base64, revived by the bridge
// as the Uint8Array Electron's IPC would deliver.
function pack(value) {
  if (Buffer.isBuffer(value) || value instanceof Uint8Array) return { __awBytes: Buffer.from(value).toString('base64') };
  if (Array.isArray(value)) return value.map(pack);
  if (value && typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype) {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, pack(v)]));
  }
  return value;
}

const attr = (s) => String(s).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');

// apiWorkbench.theme: "vscode" (default), VS Code's colours and fonts | "app", the app's own (Settings → Theme).
const followsVsCode = (vscode) => vscode.workspace.getConfiguration('apiWorkbench').get('theme', 'vscode') !== 'app';

// The channels a page may call: the ones the package's preload.js uses, as Electron's preload is the only way
// a page reaches ipcMain there. A page message naming any other channel is refused.
function preloadChannels() {
  const preload = fs.readFileSync(path.join(UPSTREAM, 'preload.js'), 'utf8');
  const of = (re) => new Set([...preload.matchAll(re)].map((m) => m[1]));
  const channels = { invoke: of(/(?:\binv|ipcRenderer\.invoke)\(\s*'([\w-]+)'/g), send: of(/ipcRenderer\.send\(\s*'([\w-]+)'/g) };
  if (!channels.invoke.size) throw new Error('Couldn\'t read the channels from API Workbench\'s preload.js');
  for (const c of MEETING_CHANNELS) channels.invoke.add(c);
  return channels;
}
const refused = (channel) => new Error(`Refused '${channel}': not a channel API Workbench's pages use`);

// The page's HTML with the <base> and the bridge, and its own Content-Security-Policy with the webview's
// resource origin in place of 'self' (each page keeps its own policy: only the main one allows eval and workers).
// After the app's styles come ours: layout.css always, theme.css unless apiWorkbench.theme is "app".
//   embedded: the page goes in an iframe inside the main page (webview/bridge.js), whose electronAPI it uses: no bridge.
function pageHtml(vscode, webview, bridgeFile, file, query, { embedded = false } = {}) {
  const uri = (p) => attr(webview.asWebviewUri(vscode.Uri.file(p)).toString());
  const ours = (name) => uri(path.join(path.dirname(bridgeFile), name));
  const html = withPackages(fs.readFileSync(path.join(UPSTREAM, file), 'utf8'), uri);
  const own = /<meta http-equiv="Content-Security-Policy" content="([^"]*)"[^>]*>/i.exec(html)?.[1] || "default-src 'self'";
  // frame-src is for the desktop app's VS Code page, which isn't here: nothing from this computer's ports is framed.
  const csp = own.replace(/;\s*frame-src[^;]*/i, '').replace(/'self'/g, webview.cspSource);
  // The main page shows Tools in an iframe, but VS Code serves a webview's files to its own page only, so
  // tools.html can't load there by URL: the bridge gives the iframe this copy instead.
  const tools = file === 'index.html' ? `<meta name="aw-tools-page" content="${attr(pageHtml(vscode, webview, bridgeFile, 'tools.html', '', { embedded: true }))}" />\n  ` : '';
  const scripts = embedded ? `<script src="${ours('embedded.js')}"></script>`
    : `${tools}<script src="${uri(bridgeFile)}" data-query="${attr(query || '')}"${file === 'index.html' ? '' : ` data-double-shift="${uri(path.join(UPSTREAM, 'renderer', 'shared', 'doubleshift.js'))}"`}></script>
  <script src="preload.js"></script>`;
  const head = `<meta http-equiv="Content-Security-Policy" content="${attr(csp)}" />
  <base href="${uri(UPSTREAM).replace(/\/?$/, '/')}" />
  ${scripts}`;
  const styles = ['layout.css', ...(followsVsCode(vscode) ? ['theme.css'] : [])].map((name) => `  <link rel="stylesheet" href="${ours(name)}" />\n`).join('');
  // Fails closed: a page whose own policy was removed but where ours couldn't go in must not load.
  let inserted = false;
  const out = html.replace(/<meta http-equiv="Content-Security-Policy"[^>]*>\s*/i, '')
    .replace(/<\/head>/i, (m) => styles + m)
    .replace(/<meta\s+charset=["']?utf-8["']?\s*\/?>/i, (m) => { inserted = true; return `${m}\n  ${head}`; });
  if (!inserted) throw new Error(`Couldn't add the Content-Security-Policy to ${file}: no <meta charset="UTF-8"> found`);
  return out;
}

// options: { vscode, ipc (host/ipc.js), extensionPath, onBar(icons | null): what the main page's left bar shows, null once it's closed,
//            onSearch(): Shift Shift in a page other than the main one }
// → { create(browserWindowOptions), all(), quietly(fn): what fn opens doesn't take the focus, beside(fn): what fn opens goes beside the file in front }
function createPanels({ vscode, ipc, extensionPath, onBar = () => {}, onSearch = () => {} }) {
  const bridgeFile = path.join(extensionPath, 'webview', 'bridge.js');
  const channels = preloadChannels();
  const open = new Set();
  let nextId = 1;
  let quiet = false; // a tab opened now leaves the keyboard where it is
  let aside = false; // the main page opened now goes beside the file in front

  class WebContents extends EventEmitter {
    constructor(win) { super(); this.win = win; this.id = nextId++; }
    send(channel, ...args) { this.win.post({ type: 'event', channel, args: pack(args) }); }
    isDestroyed() { return this.win.destroyed; }
    getURL() { return this.win.file ? `file://${path.join(UPSTREAM, this.win.file)}` : ''; }
    getTitle() { return this.win.panel?.title || ''; }
    setWindowOpenHandler() {} // links in a webview already open in the browser
    executeJavaScript() { return Promise.reject(new Error('Not available in VS Code')); }
    openDevTools() { vscode.commands.executeCommand('workbench.action.webview.openDeveloperTools'); }
    isDevToolsOpened() { return false; }
  }

  class AppWindow extends EventEmitter {
    constructor(options) {
      super();
      this.options = options;
      this.destroyed = false;
      this.panel = null;
      this.file = null;
      this.ready = false;
      this.loads = 0; // how many times the page was loaded: tells one load's messages from the next's
      this.queue = []; // events sent before the page's bridge said it's listening
      this.webContents = new WebContents(this);
      open.add(this);
    }

    loadFile(file, { query } = {}) {
      this.file = path.relative(UPSTREAM, path.resolve(UPSTREAM, file));
      this.query = query;
      const qs = query ? new URLSearchParams(query).toString() : '';
      if (!this.panel) {
        this.panel = vscode.window.createWebviewPanel('apiWorkbench', this.options.title || 'API Workbench',
          { viewColumn: this.file === 'index.html' && !aside ? vscode.ViewColumn.Active : vscode.ViewColumn.Beside, preserveFocus: quiet },
          { enableScripts: true, retainContextWhenHidden: true, localResourceRoots: [UPSTREAM, ...PACKAGE_DIRS].map((d) => vscode.Uri.file(d)).concat(vscode.Uri.file(path.dirname(bridgeFile))) });
        this.panel.iconPath = vscode.Uri.file(path.join(UPSTREAM, 'assets', 'icon.png'));
        this.panel.webview.onDidReceiveMessage((m) => this.receive(m));
        this.panel.onDidDispose(() => { this.destroyed = true; open.delete(this); this.emit('closed'); if (this.file === 'index.html') onBar(null); });
      }
      this.ready = false;
      this.loads++;
      try {
        // VS Code ignores HTML equal to what the panel already shows, so each load's is made different: without
        // that a reload does nothing, and the page waits forever for a host that waits for its 'ready'.
        this.panel.webview.html = `${pageHtml(vscode, this.panel.webview, bridgeFile, this.file, qs)}\n<!-- load ${this.loads} -->`;
      } catch (err) {
        this.panel.webview.html = `<!DOCTYPE html><meta http-equiv="Content-Security-Policy" content="default-src 'none'"><p>${attr(err.message)}</p>`;
        return Promise.reject(err);
      }
      return Promise.resolve();
    }
    loadURL() { return Promise.reject(new Error('Only API Workbench\'s own pages open in VS Code')); }

    post(message) {
      if (this.destroyed) return;
      if (!this.ready) { this.queue.push(message); return; }
      this.panel.webview.postMessage(message);
    }

    receive(m) {
      // Until the new page says it's ready, only the one it replaces can be talking. Its last save would put its
      // older copy over the change it is being reloaded for.
      if (!this.ready && m?.type !== 'ready') return;
      const load = this.loads;
      const answer = (message) => { if (load === this.loads) this.post(message); }; // ids start again with each load
      const event = { sender: this.webContents, senderFrame: { url: this.webContents.getURL() } };
      if (m?.type === 'ready') {
        this.ready = true;
        for (const q of this.queue.splice(0)) this.panel.webview.postMessage(q);
      } else if (m?.type === 'invoke') {
        const args = Array.isArray(m.args) ? m.args : [];
        (channels.invoke.has(m.channel) ? ipc.invoke(event, m.channel, args) : Promise.reject(refused(m.channel)))
          .then((value) => answer({ type: 'result', id: m.id, ok: true, value: pack(value) }))
          .catch((err) => answer({ type: 'result', id: m.id, ok: false, error: err.message }));
      } else if (m?.type === 'send') {
        if (channels.send.has(m.channel)) ipc.send(event, m.channel, Array.isArray(m.args) ? m.args : []);
      } else if (m?.type === 'bar') {
        if (this.file === 'index.html' && Array.isArray(m.icons)) onBar(m.icons);
      } else if (m?.type === 'search') {
        onSearch();
      } else if (m?.type === 'alert') {
        vscode.window.showWarningMessage(String(m.message ?? ''));
      } else if (m?.type === 'confirm') {
        Promise.resolve(vscode.window.showWarningMessage(String(m.message ?? ''), { modal: true }, 'OK'))
          .then((choice) => answer({ type: 'confirmed', id: m.id, ok: choice === 'OK' }));
      }
    }

    isDestroyed() { return this.destroyed; }
    focus() { this.panel?.reveal(undefined, false); }
    beside() { this.panel?.reveal(vscode.ViewColumn.Beside, false); }
    show() { this.focus(); }
    hide() {}
    close() { this.panel?.dispose(); }
    destroy() { this.panel?.dispose(); }
    setTitle(title) { if (this.panel) this.panel.title = title; }
    isVisible() { return !!this.panel?.visible; }
    isFocused() { return this.isVisible() && vscode.window.state?.focused !== false; } // a notice in the page is seen
  }

  return { create: (options) => new AppWindow(options), all: () => [...open], quietly: (fn) => { quiet = true; try { return fn(); } finally { quiet = false; } },
    beside: (fn) => { aside = true; try { return fn(); } finally { aside = false; } } };
}

module.exports = { createPanels, pageHtml, pack, preloadChannels, UPSTREAM };
