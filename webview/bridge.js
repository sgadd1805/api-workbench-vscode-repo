// Runs first in every API Workbench page shown in a VS Code webview (host/panels.js), as a classic script.
// It provides what API Workbench's preload.js takes from Electron: preload.js runs right after it, unchanged,
// with require('electron') answered here, and sets up window.electronAPI exactly as in the desktop app.
//   ipcRenderer.invoke / send  → a message to the extension host (host/ipc.js), answered by the same handler
//   ipcRenderer.on             ← events the host sends with webContents.send
//   contextBridge              → a plain property on window (the page is the only code in this webview)
//   webFrame.setZoomFactor     → CSS zoom
// It also lets the side panel's Tools iframe load (see toolsPage), and links the app's left bar to the activity bar's
// view (host/sections.js).
(function () {
  'use strict';
  const vscode = acquireVsCodeApi();
  // Shift Shift opens the main page's search from the other pages' tabs too. VS Code's own "shift shift" keybindings
  // don't run while a webview has the focus.
  const doubleShift = document.currentScript?.dataset.doubleShift;
  if (doubleShift) import(doubleShift).then((m) => m.wireDoubleShift(() => vscode.postMessage({ type: 'search' })));
  const pending = new Map(); // invoke id → { resolve, reject }
  const listeners = new Map(); // channel → [listener]
  let nextId = 1;

  // The page's query (logs.html?id=…), which a webview's own URL can't carry: put in place of the webview's.
  const query = document.currentScript?.dataset.query || '';
  history.replaceState(null, '', location.href.split(/[?#]/)[0] + (query ? '?' + query : ''));

  // window.open does nothing in a webview, but VS Code opens a link that is clicked. (host/browser.js isn't asked: as for the page's own links.)
  window.open = (url) => {
    if (!/^https?:/i.test(url)) return null;
    const a = Object.assign(document.createElement('a'), { href: url, target: '_blank', rel: 'noopener' });
    document.body.append(a); a.click(); a.remove(); return null;
  };

  // The side panel's iframe asks for tools.html by URL, which VS Code doesn't serve to a frame inside a webview. So it
  // starts as VS Code itself starts this page: from the same empty document (its address names the webview, which is
  // how VS Code knows whose files are asked for), with the page then written into it. The page's text is the copy
  // host/panels.js put in this one.
  const toolsPage = document.querySelector('meta[name="aw-tools-page"]')?.content;
  const emptyDocument = performance.getEntriesByType('navigation')[0]?.name; // not location: VS Code's document.open changed that
  if (toolsPage && emptyDocument) {
    const src = Object.getOwnPropertyDescriptor(HTMLIFrameElement.prototype, 'src');
    Object.defineProperty(HTMLIFrameElement.prototype, 'src', {
      ...src,
      set(url) {
        if (!/^tools\.html(\?|$)/.test(url)) { src.set.call(this, url); return; }
        this.addEventListener('load', (e) => {
          e.stopImmediatePropagation(); // the app waits for load to know Tools is ready: only the next one says so
          // After this event: a page written while its frame's load is being handled never gets a load of its own.
          setTimeout(() => {
            const doc = this.contentDocument;
            doc.open(); doc.write(toolsPage); doc.close();
          });
        }, { once: true });
        src.set.call(this, emptyDocument);
      },
    });
  }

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
    } else if (m?.type === 'section') {
      wanted = m;
      openWanted();
    } else if (m?.type === 'search') {
      wantsSearch = true;
      openWanted();
    } else if (m?.type === 'query') {
      wantedQuery = m.query;
      openWanted();
    } else if (m?.type === 'event') {
      const args = revive(m.args || []);
      for (const fn of listeners.get(m.channel) || []) {
        try { fn({ sender: ipcRenderer }, ...args); } catch (err) { console.error(err); }
      }
    }
  });

  // Messages are JSON, where undefined becomes null: an argument left out (preload.js passes it on as undefined) has to
  // stay left out, or a handler's default for it isn't used.
  const given = (args) => { while (args.length && args[args.length - 1] === undefined) args.pop(); return args; };

  const ipcRenderer = {
    invoke(channel, ...args) {
      const id = nextId++;
      return new Promise((resolve, reject) => {
        pending.set(id, { resolve, reject });
        vscode.postMessage({ type: 'invoke', id, channel, args: given(args) });
      });
    },
    send(channel, ...args) { vscode.postMessage({ type: 'send', channel, args: given(args) }); },
    on(channel, fn) { listeners.set(channel, [...(listeners.get(channel) || []), fn]); return ipcRenderer; },
    once(channel, fn) { const once = (...a) => { ipcRenderer.removeListener(channel, once); fn(...a); }; return ipcRenderer.on(channel, once); },
    removeListener(channel, fn) { listeners.set(channel, (listeners.get(channel) || []).filter((x) => x !== fn)); return ipcRenderer; },
    removeAllListeners(channel) { listeners.delete(channel); return ipcRenderer; },
  };
  // Electron's contextBridge hands the page a copy it can't change. The closest here: a frozen object on a
  // property that can't be reassigned or deleted, so page code can't wrap or replace what preload.js set up.
  const contextBridge = {
    exposeInMainWorld: (key, api) => {
      Object.defineProperty(window, key, { value: Object.freeze({ ...api }), writable: false, configurable: false, enumerable: true });
    },
  };
  const webFrame = { setZoomFactor: (f) => { document.documentElement.style.zoom = String(f); }, getZoomFactor: () => Number(document.documentElement.style.zoom) || 1 };

  // VS Code webviews have no alert / confirm (their sandbox leaves out allow-modals: alert does nothing and
  // confirm answers false), so they're shown by VS Code. confirm() can't wait for an answer, so it answers
  // false at once; if the user then picks OK, the click that asked is replayed and confirm() answers true.
  // Only a confirm made while the user's own click is being handled can be replayed: that click is what
  // asked. Any other (after an await, from a key or a timer) is shown as a message and answers false, so OK
  // can never run some other action.
  const confirming = new Map(); // confirm id → the element whose click asked
  let confirmedOnce = false, nextConfirm = 1;
  window.alert = (message) => { vscode.postMessage({ type: 'alert', message: String(message ?? '') }); };
  window.confirm = (message) => {
    if (confirmedOnce) { confirmedOnce = false; return true; }
    const asking = window.event;
    if (!(asking?.type === 'click' && asking.isTrusted && asking.target instanceof Node)) {
      vscode.postMessage({ type: 'alert', message: `${String(message ?? '')} (Not confirmed: VS Code can only confirm an action started with a click.)` });
      return false;
    }
    const id = nextConfirm++;
    confirming.set(id, asking.target);
    vscode.postMessage({ type: 'confirm', id, message: String(message ?? '') });
    return false;
  };

  // Keys that are VS Code's here: it gets every key pressed in a webview too, so the app's menu commands with the same
  // keys (New Text File, Open File, Find in Files, its terminal …) would run as well as VS Code's own. So its
  // listeners, on the document and in it, don't hear those. VS Code's own is on the window.
  const mac = navigator.platform.startsWith('Mac');
  const isVsCodeKey = (e) => {
    if (e.key === 'F11' || (e.ctrlKey && e.code === 'Backquote')) return true;
    if (e.altKey || !(mac ? e.metaKey : e.ctrlKey)) return mac && e.ctrlKey && e.shiftKey && e.code === 'KeyG';
    return (e.shiftKey ? /^Key[DEFGHSTUW]$/ : /^(Key[JNO]|Comma)$/).test(e.code);
  };
  const { addEventListener, removeEventListener } = Node.prototype;
  const unlessVsCodes = new WeakMap(); // the page's listener → the one that is really added
  const forKeys = (type, fn) => {
    if (type !== 'keydown' || typeof fn !== 'function') return fn;
    if (!unlessVsCodes.has(fn)) unlessVsCodes.set(fn, function (e) { return isVsCodeKey(e) ? undefined : fn.call(this, e); });
    return unlessVsCodes.get(fn);
  };
  Node.prototype.addEventListener = function (type, fn, ...rest) { return addEventListener.call(this, type, forKeys(type, fn), ...rest); };
  Node.prototype.removeEventListener = function (type, fn, ...rest) { return removeEventListener.call(this, type, forKeys(type, fn), ...rest); };

  // The app's left bar (index.html's #activity-bar, drawn anew on every change): its pages (data-pages) go to the activity
  // bar's view, and one picked there is opened here. One picked while the app is starting waits for the bar.
  // The search (Shift Shift) opens the same way, and is left alone where it is open already.
  let wanted = null, wantsSearch = false, wantedQuery = null, reported = '';
  function openWanted() {
    if (!document.querySelector('#activity-bar button')) return;
    if (wantsSearch) { wantsSearch = false; window.dispatchEvent(new CustomEvent('app:search-everywhere')); }
    // A @Query from VS Code's editor (host/querylens.js). With a dialog open it waits until that is answered.
    if (wantedQuery && !document.querySelector('#modal-root .modal')) { const detail = wantedQuery; wantedQuery = null; window.dispatchEvent(new CustomEvent('app:run-query', { detail })); }
    if (!wanted) return;
    const { id, toggle } = wanted;
    wanted = null;
    // A dialog is answered first, as in the app, where it covers the bar. A page that is open already is closed by
    // picking it, which is only meant when the user could see it (toggle).
    if (document.querySelector('#modal-root .modal')) return;
    window.dispatchEvent(new CustomEvent('app:open-page', { detail: { id, toggle: !!toggle } }));
  }
  function reportBar() {
    const text = document.getElementById('activity-bar')?.dataset?.pages;
    if (text && text !== reported) { reported = text; vscode.postMessage({ type: 'bar', icons: JSON.parse(text) }); }
  }
  // What VS Code does itself isn't in the bar's groups: files, searching in them, and audio (the extension's own commands).
  // Files that a page of the app opens, such as a changed file on the Git page, still open in its editor.
  if (document.documentElement.dataset) document.documentElement.dataset.barWithout = 'files search audio';
  document.addEventListener('DOMContentLoaded', () => {
    const bar = document.getElementById('activity-bar');
    if (bar) new MutationObserver(() => { reportBar(); openWanted(); }).observe(bar, { childList: true });
  });

  const electron = { ipcRenderer, contextBridge, webFrame };
  // preload.js is CommonJS, runs right after this script and requires electron once, at its top. That one
  // call removes require, so no later script can get the raw ipcRenderer.
  window.require = (name) => {
    delete window.require;
    if (name === 'electron') return electron;
    throw new Error(`Cannot find module '${name}'`);
  };

  vscode.postMessage({ type: 'ready' });
})();
