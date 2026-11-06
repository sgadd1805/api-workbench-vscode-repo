// Runs first in every API Workbench page shown in a VS Code webview (host/panels.js), as a classic script.
// It provides what API Workbench's preload.js takes from Electron: preload.js runs right after it, unchanged,
// with require('electron') answered here, and sets up window.electronAPI exactly as in the desktop app.
//   ipcRenderer.invoke / send  → a message to the extension host (host/ipc.js), answered by the same handler
//   ipcRenderer.on             ← events the host sends with webContents.send
//   contextBridge              → a plain property on window (the page is the only code in this webview)
//   webFrame.setZoomFactor     → CSS zoom
(function () {
  'use strict';
  const vscode = acquireVsCodeApi();
  const pending = new Map(); // invoke id → { resolve, reject }
  const listeners = new Map(); // channel → [listener]
  let nextId = 1;

  // The page's query (logs.html?id=…), which a webview's own URL can't carry: put in place of the webview's.
  const query = document.currentScript?.dataset.query || '';
  history.replaceState(null, '', location.href.split(/[?#]/)[0] + (query ? '?' + query : ''));

  const revive = (v) => {
    if (Array.isArray(v)) return v.map(revive);
    if (v && typeof v === 'object') {
      if (typeof v.__awBytes === 'string') return Uint8Array.from(atob(v.__awBytes), (c) => c.charCodeAt(0));
      for (const k of Object.keys(v)) v[k] = revive(v[k]);
    }
    return v;
  };

  window.addEventListener('message', ({ data: m }) => {
    if (m?.type === 'result') {
      const p = pending.get(m.id); if (!p) return;
      pending.delete(m.id);
      if (m.ok) p.resolve(revive(m.value)); else p.reject(new Error(m.error));
    } else if (m?.type === 'confirmed') {
      const target = confirming.get(m.id);
      confirming.delete(m.id);
      // Yes: do the same click again, and this time confirm() answers true.
      // (dispatchEvent, not click(): the clicked element is often an icon's <svg>, which has no click()).
      if (m.ok && target?.isConnected) {
        confirmedOnce = true;
        try { target.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, composed: true, view: window })); } finally { confirmedOnce = false; }
      }
    } else if (m?.type === 'event') {
      const args = revive(m.args || []);
      for (const fn of listeners.get(m.channel) || []) {
        try { fn({ sender: ipcRenderer }, ...args); } catch (err) { console.error(err); }
      }
    }
  });

  const ipcRenderer = {
    invoke(channel, ...args) {
      const id = nextId++;
      return new Promise((resolve, reject) => {
        pending.set(id, { resolve, reject });
        vscode.postMessage({ type: 'invoke', id, channel, args });
      });
    },
    send(channel, ...args) { vscode.postMessage({ type: 'send', channel, args }); },
    on(channel, fn) { listeners.set(channel, [...(listeners.get(channel) || []), fn]); return ipcRenderer; },
    once(channel, fn) { const once = (...a) => { ipcRenderer.removeListener(channel, once); fn(...a); }; return ipcRenderer.on(channel, once); },
    removeListener(channel, fn) { listeners.set(channel, (listeners.get(channel) || []).filter((x) => x !== fn)); return ipcRenderer; },
    removeAllListeners(channel) { listeners.delete(channel); return ipcRenderer; },
  };
  const contextBridge = { exposeInMainWorld: (key, api) => { window[key] = api; } };
  const webFrame = { setZoomFactor: (f) => { document.documentElement.style.zoom = String(f); }, getZoomFactor: () => Number(document.documentElement.style.zoom) || 1 };

  // VS Code webviews have no alert / confirm (their sandbox leaves out allow-modals: alert does nothing and
  // confirm answers false), so they're shown by VS Code. confirm() can't wait for an answer, so it answers
  // false at once; if the user then picks OK, the click that asked is replayed and confirm() answers true.
  const confirming = new Map(); // confirm id → the element whose click asked
  let confirmedOnce = false, lastClicked = null, nextConfirm = 1;
  document.addEventListener('click', (e) => { if (e.isTrusted) lastClicked = e.target; }, true);
  window.alert = (message) => { vscode.postMessage({ type: 'alert', message: String(message ?? '') }); };
  window.confirm = (message) => {
    if (confirmedOnce) { confirmedOnce = false; return true; }
    const id = nextConfirm++;
    confirming.set(id, lastClicked);
    vscode.postMessage({ type: 'confirm', id, message: String(message ?? '') });
    return false;
  };

  const electron = { ipcRenderer, contextBridge, webFrame };
  // preload.js is CommonJS: the only thing it requires is electron. Removed once the page's modules have run.
  window.require = (name) => {
    if (name === 'electron') return electron;
    throw new Error(`Cannot find module '${name}'`);
  };
  window.addEventListener('DOMContentLoaded', () => { delete window.require; });

  vscode.postMessage({ type: 'ready' });
})();
