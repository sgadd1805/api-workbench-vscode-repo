'use strict';
// Just enough of the vscode API for host/ to run under node:test. Webview panels record their HTML and the
// messages the host posts; page(n).send(message) plays a message from that page's bridge.
const path = require('path');

function createFakeVscode() {
  const panels = [];
  const calls = { openExternal: [], commands: [], errors: [], status: [] };
  const answers = { open: null, save: null }; // what the next open / save dialog returns (fsPath or null)
  const config = {}; // apiWorkbench.* settings: config.openLinksIn = 'browser' …
  const failingCommands = new Set(); // commands that reject, as when their extension isn't there

  const Uri = {
    file: (p) => ({ scheme: 'file', fsPath: path.resolve(p), toString: () => `file://${path.resolve(p)}` }),
    parse: (s) => ({ scheme: s.split(':')[0], fsPath: s, toString: () => s }),
  };

  function createWebviewPanel(viewType, title, showOptions, options) {
    const received = [], posted = [], disposeFns = [];
    const panel = {
      viewType, title, showOptions, options, posted, visible: true, disposed: false,
      webview: {
        cspSource: 'https://file+.vscode-resource.vscode-cdn.net',
        html: '',
        asWebviewUri: (uri) => ({ toString: () => `https://file+.vscode-resource.vscode-cdn.net${uri.fsPath}` }),
        postMessage: async (m) => { posted.push(JSON.parse(JSON.stringify(m))); return true; },
        onDidReceiveMessage: (fn) => { received.push(fn); return { dispose() {} }; },
      },
      reveal() { panel.revealed = (panel.revealed || 0) + 1; },
      onDidDispose: (fn) => { disposeFns.push(fn); return { dispose() {} }; },
      dispose() { if (panel.disposed) return; panel.disposed = true; for (const fn of disposeFns) fn(); },
      send: (m) => { for (const fn of received) fn(JSON.parse(JSON.stringify(m))); },
      // The result message for an invoke this page made, once the host has answered.
      async result(id, { timeout = 5000 } = {}) {
        const until = Date.now() + timeout;
        for (;;) {
          const r = posted.find((x) => x.type === 'result' && x.id === id);
          if (r) return r;
          if (Date.now() > until) throw new Error(`No result for invoke ${id}`);
          await new Promise((res) => setTimeout(res, 10));
        }
      },
    };
    panels.push(panel);
    return panel;
  }

  let invokeId = 0;
  const vscode = {
    Uri,
    ViewColumn: { Active: -1, Beside: -2 },
    window: {
      createWebviewPanel,
      showOpenDialog: async (opts) => { calls.lastOpen = opts; return answers.open ? [Uri.file(answers.open)] : undefined; },
      showSaveDialog: async (opts) => { calls.lastSave = opts; return answers.save ? Uri.file(answers.save) : undefined; },
      showErrorMessage: (m) => { calls.errors.push(m); },
      showInformationMessage: async (m) => { calls.info = [...(calls.info || []), m]; return undefined; },
      // answers.warning: the button a modal warning answers with (undefined = Cancel)
      showWarningMessage: async (m, ...rest) => { calls.warnings = [...(calls.warnings || []), { message: m, rest }]; return rest[0]?.modal ? answers.warning : undefined; },
      setStatusBarMessage: (m) => { calls.status.push(m); return { dispose() {} }; },
    },
    env: { openExternal: async (uri) => { calls.openExternal.push(uri.toString()); return true; } },
    commands: {
      executeCommand: async (...a) => {
        calls.commands.push(a);
        if (failingCommands.has(a[0])) throw new Error(`command '${a[0]}' not found`);
      },
    },
    workspace: {
      workspaceFolders: undefined,
      getConfiguration: (section) => ({ get: (k, d) => (section === 'apiWorkbench' && k in config ? config[k] : d) }),
    },
  };
  // Invokes a channel from a page the way its bridge does. → the host's result message
  const invoke = async (panel, channel, ...args) => { const id = ++invokeId; panel.send({ type: 'invoke', id, channel, args }); return panel.result(id); };
  return { vscode, panels, calls, answers, config, failingCommands, invoke };
}

function memorySecrets() {
  const m = new Map();
  return { get: async (k) => m.get(k), store: async (k, v) => { m.set(k, v); }, delete: async (k) => { m.delete(k); }, map: m };
}

module.exports = { createFakeVscode, memorySecrets };
