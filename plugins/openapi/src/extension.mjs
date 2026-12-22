// Workbench OpenAPI: a mock server from a spec file, and what changed in it since a git revision.
import * as vscode from 'vscode';
import path from 'node:path';
import { commands, virtualDocs, tree, plural } from '../../shared/vs.mjs';
import { createMocks, changesSince, revisions, report, lineOf, statusChoices } from './specs.mjs';

let mocks = null;
const SPECIAL = [['empty', 'Usual status, empty body'], ['drop', 'Connection dropped'], ['hang', 'Never answers']];

export function activate(context) {
  const docs = virtualDocs(context, 'workbench-openapi');
  const out = vscode.window.createOutputChannel('Workbench Mock Server', { log: true });
  const problems = vscode.languages.createDiagnosticCollection('workbench-openapi');
  context.subscriptions.push(out, problems);
  mocks = createMocks((m, h) => out.info(`${m.title}: ${h.method} ${h.url} → ${h.status} (${h.ms} ms)${h.note ? ` · ${h.note}` : ''}`));

  const view = tree(context, 'workbenchOpenapi.mocks', {
    children: (n) => (!n ? mocks.list().map((m) => ({ mock: m })) : n.op ? [] : n.mock.analysis.operations.map((op) => ({ mock: n.mock, op }))),
    item({ mock: m, op }) {
      if (!op) return { label: m.title, description: `:${m.port}${m.options.delayMs || Object.keys(m.options.faults).length ? ' · faults on' : ''}`, tooltip: `${m.url}\n${m.file}`, icon: 'server-process', color: 'testing.iconPassed', open: true, contextValue: 'mock' };
      const forced = m.overrides[op.key];
      return { label: op.key, description: forced ? `answers ${forced}` : op.summary, icon: forced ? 'warning' : 'symbol-method', contextValue: 'operation',
        command: { command: 'workbenchOpenapi.setAnswer', title: 'Choose Answer', arguments: [{ mock: m, op }] } };
    },
  });
  const refresh = () => { view.refresh(); vscode.commands.executeCommand('setContext', 'workbenchOpenapi.running', mocks.list().length > 0); };

  async function specFile(uri) {
    const from = uri instanceof vscode.Uri ? uri : vscode.window.activeTextEditor?.document.uri;
    if (from?.scheme === 'file' && /\.(ya?ml|json)$/i.test(from.fsPath)) return from.fsPath;
    return (await vscode.window.showOpenDialog({ title: 'Choose an OpenAPI or Swagger file', filters: { 'OpenAPI / Swagger': ['yaml', 'yml', 'json'] } }))?.[0]?.fsPath;
  }
  async function mockOf(node) {
    if (node?.mock) return node.mock;
    const list = mocks.list();
    if (!list.length) throw new Error('No mock server is running');
    return list.length === 1 ? list[0] : (await vscode.window.showQuickPick(list.map((m) => ({ label: m.title, description: m.url, m })), { placeHolder: 'Which mock server?' }))?.m;
  }
  async function askNumber(prompt, value, max) {
    const v = await vscode.window.showInputBox({ prompt, value: String(value), validateInput: (s) => (/^\d+$/.test(s) && +s <= max ? '' : `A whole number from 0 to ${max}`) });
    return v === undefined ? undefined : Number(v);
  }

  async function check(file, ref) {
    const result = await changesSince(file, ref);
    const doc = await vscode.workspace.openTextDocument(file), text = doc.getText();
    problems.set(doc.uri, result.changes.filter((c) => c.level !== 'info').map((c) => Object.assign(
      new vscode.Diagnostic(doc.lineAt(Math.min(lineOf(text, c.op), doc.lineCount - 1)).range, `${c.op}${c.where ? `, ${c.where}` : ''}: ${c.message} (since ${ref})`,
        c.level === 'breaking' ? vscode.DiagnosticSeverity.Error : vscode.DiagnosticSeverity.Warning), { source: 'Workbench OpenAPI' })));
    await docs.markdown(`${path.basename(file)} since ${ref}.md`, report(result));
    return result;
  }

  commands(context, {
    async 'workbenchOpenapi.startMock'(uri) {
      const file = await specFile(uri); if (!file) return;
      const c = vscode.workspace.getConfiguration('workbenchOpenapi');
      const m = await mocks.start(file, { port: c.get('port', 0), stateful: c.get('stateful', true) });
      refresh();
      vscode.window.showInformationMessage(`Mock of ${m.title} at ${m.url}`, 'Copy Address', 'Show Requests').then((a) => (a === 'Copy Address' ? vscode.env.clipboard.writeText(m.url) : a && out.show(true)));
      return m.url;
    },
    async 'workbenchOpenapi.stopMock'(node) { const m = await mockOf(node); if (m) { await mocks.stop(m.file); refresh(); } },
    async 'workbenchOpenapi.copyUrl'(node) { const m = await mockOf(node); if (m) await vscode.env.clipboard.writeText(m.url); },
    'workbenchOpenapi.showRequests': () => out.show(true),
    async 'workbenchOpenapi.resetData'(node) { const m = await mockOf(node); if (m) { mocks.reset(m.file); vscode.window.showInformationMessage(`${m.title}: stored data cleared`); } },
    async 'workbenchOpenapi.setAnswer'(node) {
      if (!node?.op) throw new Error('Pick an operation in the Mock Servers view');
      const p = await vscode.window.showQuickPick([{ label: 'As usual', id: '' }, ...statusChoices(node.op).map((s) => ({ label: s, id: s, description: node.op.responses?.[s]?.description })), ...SPECIAL.map(([id, label]) => ({ label, id }))], { placeHolder: `What ${node.op.key} answers` });
      if (p) { mocks.answer(node.mock.file, node.op.key, p.id); refresh(); }
    },
    async 'workbenchOpenapi.setFaults'(node) {
      const m = await mockOf(node); if (!m) return;
      const p = await vscode.window.showQuickPick([
        { label: 'No faults', id: 'none' }, { label: 'Fail some requests with 503…', id: 'rate' }, { label: 'Fail the first calls to each endpoint, then succeed…', id: 'first' },
        { label: 'Slow every answer down…', id: 'delay' }], { placeHolder: 'Test how your client copes' });
      if (!p) return;
      if (p.id === 'none') mocks.configure(m.file, { faults: {}, delayMs: 0 });
      else {
        const n = await askNumber({ rate: 'Percent of requests that fail', first: 'How many calls fail first', delay: 'Milliseconds to wait' }[p.id], { rate: 20, first: 2, delay: 1000 }[p.id], { rate: 100, first: 1000, delay: 600000 }[p.id]);
        if (n === undefined) return;
        mocks.configure(m.file, p.id === 'delay' ? { delayMs: n } : { faults: p.id === 'rate' ? { errorRate: n } : { failFirst: n } });
      }
      refresh();
    },
    async 'workbenchOpenapi.checkChanges'(uri, ref) {
      const file = await specFile(uri); if (!file) return;
      if (typeof ref !== 'string') {
        const { commits, refs } = await revisions(file);
        ref = (await vscode.window.showQuickPick([{ label: 'HEAD', description: 'the last commit' }, ...refs.map((r) => ({ label: r.ref, description: r.when })),
          { label: 'Commits that changed this file', kind: vscode.QuickPickItemKind.Separator }, ...commits.map((c) => ({ label: c.ref, description: `${c.subject} · ${c.when}` }))],
        { placeHolder: 'Compare the file with', matchOnDescription: true }))?.label;
        if (!ref) return;
      }
      const { counts } = await check(file, ref);
      vscode.window.setStatusBarMessage(`$(git-compare) ${plural(counts.breaking, 'breaking change')} since ${ref}`, 8000);
      return counts;
    },
    'workbenchOpenapi.clearProblems': () => problems.clear(),
  });

  // Saving the spec changes what its mock answers. A spec being edited can be broken for a while: the old answers stay.
  context.subscriptions.push(vscode.workspace.onDidSaveTextDocument(async (doc) => {
    if (!mocks.get(doc.uri.fsPath)) return;
    try { await mocks.reload(doc.uri.fsPath); refresh(); out.info(`${path.basename(doc.uri.fsPath)} reloaded`); } catch (err) { out.warn(`${path.basename(doc.uri.fsPath)} not reloaded: ${err.message}`); }
  }));
}
export const deactivate = () => mocks?.stopAll();
