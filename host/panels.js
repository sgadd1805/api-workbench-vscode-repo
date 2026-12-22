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
const { EventEmitter } = require('events');

const UPSTREAM = path.dirname(require.resolve('api-workbench/package.json'));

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

// The channels a page may call: the ones the package's preload.js uses, as Electron's preload is the only way
// a page reaches ipcMain there. A page message naming any other channel is refused.
function preloadChannels() {
  const preload = fs.readFileSync(path.join(UPSTREAM, 'preload.js'), 'utf8');
  const of = (re) => new Set([...preload.matchAll(re)].map((m) => m[1]));
  const channels = { invoke: of(/(?:\binv|ipcRenderer\.invoke)\(\s*'([\w-]+)'/g), send: of(/ipcRenderer\.send\(\s*'([\w-]+)'/g) };
  if (!channels.invoke.size) throw new Error('Couldn\'t read the channels from API Workbench\'s preload.js');
  return channels;
}
const refused = (channel) => new Error(`Refused '${channel}': not a channel API Workbench's pages use`);

// The page's HTML with the <base> and the bridge, and its own Content-Security-Policy with the webview's
// resource origin in place of 'self' (each page keeps its own policy: only the main one allows eval and workers).
function pageHtml(vscode, webview, bridgeFile, file, query) {
  const root = webview.asWebviewUri(vscode.Uri.file(UPSTREAM)).toString().replace(/\/?$/, '/');
  const bridge = webview.asWebviewUri(vscode.Uri.file(bridgeFile)).toString();
  const html = fs.readFileSync(path.join(UPSTREAM, file), 'utf8');
  const own = /<meta http-equiv="Content-Security-Policy" content="([^"]*)"[^>]*>/i.exec(html)?.[1] || "default-src 'self'";
  const csp = own.replace(/'self'/g, webview.cspSource);
  const head = `<meta http-equiv="Content-Security-Policy" content="${attr(csp)}" />
  <base href="${attr(root)}" />
  <script src="${attr(bridge)}" data-query="${attr(query || '')}"></script>
  <script src="preload.js"></script>`;
  // Fails closed: a page whose own policy was removed but where ours couldn't go in must not load.
  let inserted = false;
  const out = html.replace(/<meta http-equiv="Content-Security-Policy"[^>]*>\s*/i, '')
    .replace(/<meta\s+charset=["']?utf-8["']?\s*\/?>/i, (m) => { inserted = true; return `${m}\n  ${head}`; });
  if (!inserted) throw new Error(`Couldn't add the Content-Security-Policy to ${file}: no <meta charset="UTF-8"> found`);
  return out;
}

// options: { vscode, ipc (host/ipc.js), extensionPath } → { create(browserWindowOptions), all() }
function createPanels({ vscode, ipc, extensionPath }) {
  const bridgeFile = path.join(extensionPath, 'webview', 'bridge.js');
  const channels = preloadChannels();
  const open = new Set();
  let nextId = 1;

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

    // The page again, as it was opened (it reads its data afresh).
    reload() { return this.file && !this.destroyed ? this.loadFile(this.file, { query: this.query }) : Promise.resolve(); }

    loadFile(file, { query } = {}) {
      this.file = path.relative(UPSTREAM, path.resolve(UPSTREAM, file));
      this.query = query;
      const qs = query ? new URLSearchParams(query).toString() : '';
      if (!this.panel) {
        this.panel = vscode.window.createWebviewPanel('apiWorkbench', this.options.title || 'API Workbench',
          { viewColumn: this.file === 'index.html' ? vscode.ViewColumn.Active : vscode.ViewColumn.Beside, preserveFocus: false },
          { enableScripts: true, retainContextWhenHidden: true, localResourceRoots: [vscode.Uri.file(UPSTREAM), vscode.Uri.file(path.dirname(bridgeFile))] });
        this.panel.iconPath = vscode.Uri.file(path.join(UPSTREAM, 'assets', 'icon.png'));
        this.panel.webview.onDidReceiveMessage((m) => this.receive(m));
        this.panel.onDidDispose(() => { this.destroyed = true; open.delete(this); this.emit('closed'); });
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
      } else if (m?.type === 'alert') {
        vscode.window.showWarningMessage(String(m.message ?? ''));
      } else if (m?.type === 'confirm') {
        Promise.resolve(vscode.window.showWarningMessage(String(m.message ?? ''), { modal: true }, 'OK'))
          .then((choice) => answer({ type: 'confirmed', id: m.id, ok: choice === 'OK' }));
      }
    }

    isDestroyed() { return this.destroyed; }
    focus() { this.panel?.reveal(undefined, false); }
    show() { this.focus(); }
    hide() {}
    close() { this.panel?.dispose(); }
    destroy() { this.panel?.dispose(); }
    setTitle(title) { if (this.panel) this.panel.title = title; }
    isVisible() { return !!this.panel?.visible; }
  }

  return { create: (options) => new AppWindow(options), all: () => [...open] };
}

module.exports = { createPanels, pageHtml, pack, preloadChannels, UPSTREAM };
