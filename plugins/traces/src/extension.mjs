// Workbench Traces: a local OpenTelemetry receiver (the app's main/otel.js) with its traces in VS Code.
import * as vscode from 'vscode';
import otel from 'api-workbench/main/otel.js';
import { commands, tree, onePanel, page, esc } from '../../shared/vs.mjs';
import { traceHtml, CSS } from './waterfall.mjs';

export const environment = (port) => ({ OTEL_EXPORTER_OTLP_ENDPOINT: `http://localhost:${port}`, OTEL_EXPORTER_OTLP_PROTOCOL: 'http/protobuf', OTEL_TRACES_EXPORTER: 'otlp', OTEL_METRICS_EXPORTER: 'none', OTEL_LOGS_EXPORTER: 'none' });

export function activate(context) {
  const panel = onePanel('workbenchTraces.trace');
  let ports = null, shown = null, selected = null, timer = null;
  const view = tree(context, 'workbenchTraces.traces', {
    children: (n) => (n ? [] : otel.recent(200)),
    item: (t) => ({ label: t.root || '(no name)', description: `${t.service} · ${t.spans} span${t.spans === 1 ? '' : 's'} · ${new Date(t.start).toLocaleTimeString()}`, tooltip: t.id, icon: t.errors ? 'error' : 'pulse', color: t.errors ? 'errorForeground' : undefined, contextValue: 'trace',
      command: { command: 'workbenchTraces.open', title: 'Open Trace', arguments: [t] } }),
  });
  function draw() {
    const spans = otel.trace(shown);
    if (spans.length) panel.show('Trace', page(traceHtml(spans, selected, esc), CSS), ({ type, id }) => { if (type === 'span') { selected = id; draw(); } });
  }
  function state() {
    vscode.commands.executeCommand('setContext', 'workbenchTraces.running', !!ports);
    view.view.message = ports ? `Listening on localhost:${ports.http}${ports.grpc ? ` (HTTP) and ${ports.grpc} (gRPC)` : ' (HTTP)'}` : undefined;
  }
  // Spans of one trace come in bursts: redraw at most four times a second.
  otel.setListener((ids) => {
    if (ids.includes(shown) && panel.open) draw.wanted = true;
    timer ||= setTimeout(() => { timer = null; view.refresh(); if (draw.wanted) { draw.wanted = false; if (panel.open) draw(); } }, 250);
  });
  async function start() {
    if (ports) return ports;
    const c = vscode.workspace.getConfiguration('workbenchTraces');
    try { ports = { ...await otel.start({ httpPort: c.get('httpPort', 4318), grpcPort: c.get('grpcPort', 4317) }) }; } catch (err) {
      await otel.stop();
      throw err.code === 'EADDRINUSE' ? new Error(`Port ${err.port} is in use: another collector is running, or change workbenchTraces.httpPort`) : err;
    }
    if (ports.grpcError) vscode.window.showWarningMessage(`Traces come in over HTTP only: ${ports.grpcError}`);
    state(); return ports;
  }

  commands(context, {
    'workbenchTraces.start': start,
    async 'workbenchTraces.stop'() { await otel.stop(); ports = null; state(); },
    async 'workbenchTraces.terminal'() { const p = await start(); vscode.window.createTerminal({ name: 'Traced', env: environment(p.http), iconPath: new vscode.ThemeIcon('pulse') }).show(); },
    async 'workbenchTraces.copyEnvironment'() { const p = await start(); await vscode.env.clipboard.writeText(Object.entries(environment(p.http)).map(([k, v]) => `${k}=${v}`).join('\n') + '\n'); vscode.window.showInformationMessage('Settings copied. Give them to the app, with OTEL_SERVICE_NAME as its name.'); },
    async 'workbenchTraces.open'(t) {
      const id = typeof t === 'string' ? t : t?.id || (await vscode.window.showInputBox({ prompt: 'Trace id (32 hex digits), or a traceparent header' }))?.match(/[0-9a-f]{32}/i)?.[0];
      if (!id) return;
      if (!otel.trace(id).length) throw new Error('No spans of this trace have come in');
      shown = id.toLowerCase(); selected = null; draw();
    },
    'workbenchTraces.clear': () => { otel.clearAll(); view.refresh(); },
  });
  state();
}
export const deactivate = () => otel.stop();
