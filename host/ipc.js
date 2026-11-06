'use strict';
// ipcMain for the extension host. API Workbench's main modules call register(ipc) as they do in Electron;
// a webview's ipcRenderer.invoke / send (webview/bridge.js) arrives here as a message and is answered by the
// same handler. There is no sender check like main/security.js's: only this extension's own webviews,
// which load only API Workbench's bundled pages, can post to it.

function createIpc() {
  const handlers = new Map(); // channel → (event, ...args) → value
  const listeners = new Map(); // channel → [(event, ...args) → void]
  return {
    handle(channel, fn) {
      if (handlers.has(channel)) throw new Error(`Attempted to register a second handler for '${channel}'`);
      handlers.set(channel, fn);
    },
    removeHandler(channel) { handlers.delete(channel); },
    on(channel, fn) { listeners.set(channel, [...(listeners.get(channel) || []), fn]); },
    channels: () => [...handlers.keys()],
    // → the handler's value; throws like Electron's invoke when there is no handler or it throws.
    async invoke(event, channel, args) {
      const fn = handlers.get(channel);
      if (!fn) throw new Error(`Error invoking remote method '${channel}': Error: No handler registered for '${channel}'`);
      try { return await fn(event, ...args); } catch (err) { throw new Error(`Error invoking remote method '${channel}': ${err?.stack?.split('\n')[0] || err}`); }
    },
    send(event, channel, args) { for (const fn of listeners.get(channel) || []) fn(event, ...args); },
  };
}

module.exports = { createIpc };
