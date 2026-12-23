'use strict';
// Just enough of the vscode API for host/ to run under node:test. Webview panels record their HTML and the
// messages the host posts; page(n).send(message) plays a message from that page's bridge.
const path = require('path');

function createFakeVscode() {
  const panels = [];
  const calls = { openExternal: [], commands: [], errors: [], status: [], statusItems: [], clipboard: [] };
  const answers = { open: null, save: null, info: undefined, error: undefined, input: undefined, editor: null }; // what the next open / save dialog returns (fsPath or null), and the button info / error messages answer with
  const config = {}; // apiWorkbench.* settings: config.openLinksIn = 'browser' …
  const failingCommands = new Set(); // commands that reject, as when their extension isn't there

  const Uri = {
    file: (p) => ({ scheme: 'file', fsPath: path.resolve(p), toString: () => `file://${path.resolve(p)}` }),
    parse: (s) => ({ scheme: s.split(':')[0], fsPath: s, toString: () => s }),
  };

  function createWebviewPanel(viewType, title, showOptions, options) {
    const received = [], posted = [], disposeFns = [];
    let html = '';
    const panel = {
      viewType, title, showOptions, options, posted, loads: 0, visible: true, disposed: false,
      webview: {
        cspSource: 'https://file+.vscode-resource.vscode-cdn.net',
        // As VS Code's: setting the HTML it already has does nothing. panel.loads counts the times it loaded.
        get html() { return html; },
        set html(value) { if (value !== html) { html = value; panel.loads++; } },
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

  // Terminals: what was typed (sent) and shown; close() plays the user closing it, events.start / end shell integration.
  const terminals = [], closeFns = [], startFns = [], endFns = [];
  const on = (list) => (fn) => { list.push(fn); return { dispose() { list.splice(list.indexOf(fn), 1); } }; };
  const fire = (list, e) => { for (const fn of [...list]) fn(e); };
  function createTerminal(options) {
    const t = { name: options.name, options, sent: '', shown: 0, disposed: false, exitStatus: undefined, sendText: (text, enter = true) => { t.sent += text + (enter ? '\n' : ''); }, show() { t.shown++; }, dispose() { t.close(); },
      close(code) { if (t.disposed) return; t.disposed = true; t.exitStatus = { code }; fire(closeFns, t); },
      starts: (command) => fire(startFns, { terminal: t, execution: { commandLine: { value: command } } }), ends: () => fire(endFns, { terminal: t }) };
    terminals.push(t);
    return t;
  }

  let invokeId = 0;
  const vscode = {
    Uri,
    ViewColumn: { Active: -1, Beside: -2 },
    StatusBarAlignment: { Left: 1, Right: 2 },
    ProgressLocation: { Notification: 15 },
    ThemeColor: class ThemeColor { constructor(id) { this.id = id; } },
    window: {
      createWebviewPanel, createTerminal, onDidCloseTerminal: on(closeFns), onDidStartTerminalShellExecution: on(startFns), onDidEndTerminalShellExecution: on(endFns),
      showOpenDialog: async (opts) => { calls.lastOpen = opts; return answers.open ? [Uri.file(answers.open)] : undefined; },
      showSaveDialog: async (opts) => { calls.lastSave = opts; return answers.save ? Uri.file(answers.save) : undefined; },
      showErrorMessage: async (m) => { calls.errors.push(m); return answers.error; },
      showInformationMessage: async (m) => { calls.info = [...(calls.info || []), m]; return answers.info; },
      createStatusBarItem: (alignment, priority) => {
        const item = { alignment, priority, text: '', shown: false, disposed: false, show() { item.shown = true; }, hide() { item.shown = false; }, dispose() { item.disposed = true; } };
        calls.statusItems.push(item);
        return item;
      },
      // answers.warning: the button a modal warning answers with (undefined = Cancel)
      showWarningMessage: async (m, ...rest) => { calls.warnings = [...(calls.warnings || []), { message: m, rest }]; return rest[0]?.modal ? answers.warning : undefined; },
      setStatusBarMessage: (m) => { calls.status.push(m); return { dispose() {} }; },
      // calls.tokens: each progress's cancellation token; token.cancel() plays the user clicking Cancel.
      withProgress: async (options, task) => {
        calls.progress = [...(calls.progress || []), options.title];
        const fns = [];
        const token = { isCancellationRequested: false, cancellable: !!options.cancellable, onCancellationRequested: (fn) => { fns.push(fn); return { dispose() {} }; }, cancel() { token.isCancellationRequested = true; for (const fn of fns) fn(); } };
        calls.tokens = [...(calls.tokens || []), token];
        return task({ report() {} }, token);
      },
      showInputBox: async (opts) => { calls.lastInput = opts; return answers.input; },
      // answers.editor: { text, selection: [start, end] } for the active editor, or null for none
      get activeTextEditor() {
        const e = answers.editor;
        if (!e) return undefined;
        const [start, end] = e.selection || [0, 0];
        return { selection: { start, end, isEmpty: start === end }, document: { getText: (sel) => (sel ? e.text.slice(sel.start, sel.end) : e.text) } };
      },
      showTextDocument: async (doc, opts) => { calls.shown = [...(calls.shown || []), { doc, opts }]; return {}; },
    },
    env: {
      openExternal: async (uri) => { calls.openExternal.push(uri.toString()); return true; },
      clipboard: { writeText: async (t) => { calls.clipboard.push(t); } },
    },
    commands: {
      executeCommand: async (...a) => {
        calls.commands.push(a);
        if (failingCommands.has(a[0])) throw new Error(`command '${a[0]}' not found`);
      },
    },
    workspace: {
      workspaceFolders: undefined,
      fs: { delete: async (uri, opts) => { calls.deleted = [...(calls.deleted || []), { path: uri.fsPath, ...opts }]; } },
      openTextDocument: async (init) => ({ ...init, uri: Uri.parse('untitled:Untitled-1') }),
      getConfiguration: (section) => ({ get: (k, d) => (section === 'apiWorkbench' && k in config ? config[k] : d) }),
    },
  };
  // Invokes a channel from a page the way its bridge does. → the host's result message
  const invoke = async (panel, channel, ...args) => { const id = ++invokeId; panel.send({ type: 'invoke', id, channel, args }); return panel.result(id); };
  return { vscode, panels, terminals, calls, answers, config, failingCommands, invoke };
}

function memorySecrets() {
  const m = new Map();
  return { get: async (k) => m.get(k), store: async (k, v) => { m.set(k, v); }, delete: async (k) => { m.delete(k); }, map: m };
}

module.exports = { createFakeVscode, memorySecrets };
