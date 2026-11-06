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
  return html.replace(/<meta http-equiv="Content-Security-Policy"[^>]*>\s*/i, '')
    .replace(/<meta charset="UTF-8" \/>/i, (m) => `${m}\n  ${head}`);
}

// options: { vscode, ipc (host/ipc.js), extensionPath } → { create(browserWindowOptions), all() }
function createPanels({ vscode, ipc, extensionPath }) {
  const bridgeFile = path.join(extensionPath, 'webview', 'bridge.js');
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
      this.queue = []; // events sent before the page's bridge said it's listening
      this.webContents = new WebContents(this);
      open.add(this);
    }

    loadFile(file, { query } = {}) {
      this.file = path.relative(UPSTREAM, path.resolve(UPSTREAM, file));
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
      this.panel.webview.html = pageHtml(vscode, this.panel.webview, bridgeFile, this.file, qs);
      return Promise.resolve();
    }
    loadURL() { return Promise.reject(new Error('Only API Workbench\'s own pages open in VS Code')); }

    post(message) {
      if (this.destroyed) return;
      if (!this.ready) { this.queue.push(message); return; }
      this.panel.webview.postMessage(message);
    }

    receive(m) {
      const event = { sender: this.webContents, senderFrame: { url: this.webContents.getURL() } };
      if (m?.type === 'ready') {
        this.ready = true;
        for (const q of this.queue.splice(0)) this.panel.webview.postMessage(q);
      } else if (m?.type === 'invoke') {
        ipc.invoke(event, m.channel, m.args || [])
          .then((value) => this.post({ type: 'result', id: m.id, ok: true, value: pack(value) }))
          .catch((err) => this.post({ type: 'result', id: m.id, ok: false, error: err.message }));
      } else if (m?.type === 'send') {
        ipc.send(event, m.channel, m.args || []);
      } else if (m?.type === 'alert') {
        vscode.window.showWarningMessage(String(m.message ?? ''));
      } else if (m?.type === 'confirm') {
        Promise.resolve(vscode.window.showWarningMessage(String(m.message ?? ''), { modal: true }, 'OK'))
          .then((choice) => this.post({ type: 'confirmed', id: m.id, ok: choice === 'OK' }));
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

module.exports = { createPanels, pageHtml, pack, UPSTREAM };
