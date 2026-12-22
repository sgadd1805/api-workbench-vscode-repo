// Workbench Proxy: what other apps send and get back, recorded; paused and edited at breakpoints; served again.
import * as vscode from 'vscode';
import path from 'node:path';
import { randomBytes, createCipheriv, createDecipheriv } from 'node:crypto';
import { commands, tree, virtualDocs, plural } from '../../shared/vs.mjs';
import { createProxy, createTraffic, loadCa, exchangeText, exchangeCurl, recordedHosts, serveRecorded, pausedText, parsePaused, terminalEnv } from './traffic.mjs';

let proxy = null; // { server, port, caFile }
const mocks = new Map(); // host → serveRecorded's result

export function activate(context) {
  const docs = virtualDocs(context, 'workbench-proxy');
  const traffic = createTraffic(), paused = new Map(), edits = new Map(); // edits: document uri → paused id
  const config = () => vscode.workspace.getConfiguration('workbenchProxy');
  let timer = null;

  const view = tree(context, 'workbenchProxy.traffic', {
    children: (n) => (n ? [] : [...[...paused.values()].map((p) => ({ paused: p })), ...[...mocks.values()].map((mock) => ({ mock })), ...traffic.list]),
    item(x) {
      if (x.paused) return { label: `${x.paused.method} ${x.paused.url}`, description: 'paused', icon: 'debug-pause', color: 'charts.yellow', contextValue: 'paused' };
      if (x.mock) return { label: `Recorded ${x.mock.host}`, description: `${x.mock.url} · ${plural(x.mock.routes, 'route')}`, icon: 'server-process', contextValue: 'mock' };
      const bad = x.error || x.status >= 400;
      return { label: `${x.method} ${x.url}`, description: x.error ? 'failed' : `${x.status} · ${x.time} ms`, tooltip: x.error || x.url, icon: x.tunnel ? 'lock' : bad ? 'error' : 'arrow-swap', color: bad ? 'errorForeground' : undefined, contextValue: x.tunnel ? 'tunnel' : 'exchange',
        command: { command: 'workbenchProxy.open', title: 'Open', arguments: [x] } };
    },
  });
  const refresh = () => { timer ||= setTimeout(() => { timer = null; view.refresh(); }, 200); };
  function state() {
    vscode.commands.executeCommand('setContext', 'workbenchProxy.running', !!proxy);
    view.view.message = proxy ? `Proxy on 127.0.0.1:${proxy.port}${proxy.caFile ? ', decrypting HTTPS' : ''}` : undefined;
    refresh();
  }

  // The certificate authority's key is encrypted with a key kept in VS Code's secret storage.
  async function ca(regenerate = false) {
    const id = 'ca-key';
    let hex = await context.secrets.get(id);
    if (!hex) { hex = randomBytes(32).toString('hex'); await context.secrets.store(id, hex); }
    const key = Buffer.from(hex, 'hex');
    return loadCa(path.join(context.globalStorageUri.fsPath, 'ca'), { regenerate,
      seal(pem) { const iv = randomBytes(12), c = createCipheriv('aes-256-gcm', key, iv), body = Buffer.concat([c.update(pem), c.final()]); return Buffer.concat([iv, c.getAuthTag(), body]).toString('base64'); },
      unseal(text) { const b = Buffer.from(text, 'base64'), d = createDecipheriv('aes-256-gcm', key, b.subarray(0, 12), { authTagLength: 16 }); d.setAuthTag(b.subarray(12, 28)); return Buffer.concat([d.update(b.subarray(28)), d.final()]).toString(); } });
  }
  async function start() {
    if (proxy) return proxy;
    const c = config(), decryptHttps = c.get('decryptHttps', false), auth = decryptHttps ? await ca() : null, port = c.get('port', 8899);
    const server = createProxy({ port, host: '127.0.0.1', decryptHttps, signer: auth?.signer, caPem: auth?.certPem, breakpoints: c.get('breakpoints', []),
      onExchange: (x) => { traffic.add(x); refresh(); },
      onPause: (p) => { paused.set(p.id, p); refresh(); vscode.window.showInformationMessage(`Paused: ${p.method} ${p.url}`, 'Forward', 'Edit', 'Drop').then((a) => a && paused.has(p.id) && vscode.commands.executeCommand(`workbenchProxy.${a.toLowerCase()}`, { paused: p })); } });
    try { proxy = { server, port: await server.listen(), caFile: auth?.certFile }; } catch (err) { throw err.code === 'EADDRINUSE' ? new Error(`Port ${port} is in use: change workbenchProxy.port`) : err; }
    state(); return proxy;
  }
  async function stop() { const p = proxy; proxy = null; await p?.server.close(); paused.clear(); state(); }
  function resume(id, decision) {
    if (!proxy?.server.resume(id, decision)) throw new Error('This request is no longer waiting');
    paused.delete(id); refresh();
  }
  const need = (node, key) => { const x = key ? node?.[key] : node; if (!x) throw new Error('Pick an item in the Traffic view'); return x; };

  commands(context, {
    'workbenchProxy.start': async () => (await start()).port,
    'workbenchProxy.stop': stop,
    async 'workbenchProxy.terminal'() { const p = await start(); vscode.window.createTerminal({ name: 'Through proxy', env: terminalEnv(p.port, p.caFile), iconPath: new vscode.ThemeIcon('arrow-swap') }).show(); },
    'workbenchProxy.open': (x) => docs.show(`${need(x).method} ${new URL(x.url).pathname}.http`, exchangeText(x), 'http'),
    'workbenchProxy.copyCurl': async (x) => vscode.env.clipboard.writeText(exchangeCurl(need(x))),
    'workbenchProxy.clear': () => { traffic.clear(); refresh(); },
    'workbenchProxy.forward': (n) => resume(need(n, 'paused').id, { action: 'forward' }),
    'workbenchProxy.drop': (n) => resume(need(n, 'paused').id, { action: 'drop' }),
    async 'workbenchProxy.edit'(n) {
      const p = need(n, 'paused');
      if (p.body === null) throw new Error('The body is binary, so this request can\'t be edited here');
      const doc = await vscode.workspace.openTextDocument({ language: 'json', content: pausedText(p) });
      edits.set(doc.uri.toString(), p.id);
      await vscode.window.showTextDocument(doc);
      vscode.window.showInformationMessage('Edit the request, then send it on.', 'Send Edited Request').then((a) => a && vscode.commands.executeCommand('workbenchProxy.forwardEdited', doc.uri));
    },
    async 'workbenchProxy.forwardEdited'(uri) {
      const key = (uri instanceof vscode.Uri ? uri : vscode.window.activeTextEditor?.document.uri)?.toString(), id = edits.get(key);
      const doc = vscode.workspace.textDocuments.find((d) => d.uri.toString() === key);
      if (!id || !doc) throw new Error('This isn\'t a paused request being edited');
      resume(id, { action: 'forward', request: parsePaused(doc.getText()) }); edits.delete(key);
    },
    async 'workbenchProxy.serveRecorded'() {
      const hosts = recordedHosts(traffic.list);
      if (!hosts.length) throw new Error('Nothing has been recorded yet');
      const p = await vscode.window.showQuickPick(hosts.map((h) => ({ label: h.host, description: plural(h.count, 'exchange') })), { placeHolder: 'Serve the recorded responses of' });
      if (!p) return;
      const m = await serveRecorded(traffic.list, p.label);
      mocks.set(p.label, m); refresh();
      if (await vscode.window.showInformationMessage(`${m.host} is served at ${m.url} (${plural(m.routes, 'route')})`, 'Copy Address')) await vscode.env.clipboard.writeText(m.url);
    },
    async 'workbenchProxy.stopMock'(n) { const m = need(n, 'mock'); mocks.delete(m.host); await m.stop(); refresh(); },
    async 'workbenchProxy.copyMockUrl'(n) { await vscode.env.clipboard.writeText(need(n, 'mock').url); },
    async 'workbenchProxy.exportCa'() {
      const c = await ca(), uri = await vscode.window.showSaveDialog({ defaultUri: vscode.Uri.file('workbench-proxy-ca.crt'), filters: { Certificate: ['crt', 'pem'] } });
      if (uri) await vscode.workspace.fs.writeFile(uri, Buffer.from(c.certPem));
    },
  });
  context.subscriptions.push(vscode.workspace.onDidChangeConfiguration(async (e) => {
    if (!proxy) return;
    if (e.affectsConfiguration('workbenchProxy.breakpoints')) proxy.server.update({ breakpoints: config().get('breakpoints', []) });
    if ((e.affectsConfiguration('workbenchProxy.decryptHttps') || e.affectsConfiguration('workbenchProxy.port'))
      && await vscode.window.showInformationMessage('Restart the proxy to use the new setting.', 'Restart')) { await stop(); await start().catch((err) => vscode.window.showErrorMessage(err.message)); }
  }));
  state();
}
export async function deactivate() { await proxy?.server.close(); for (const m of mocks.values()) await m.stop(); }
