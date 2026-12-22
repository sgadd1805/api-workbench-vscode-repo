// Runs inside VS Code: each plugin's main path, through its commands.
const vscode = require('vscode');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const run = (id, ...args) => vscode.commands.executeCommand(id, ...args);
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, what) => { for (let i = 0; i < 100; i++) { const v = await fn(); if (v) return v; await wait(50); } throw new Error(`Timed out: ${what}`); };
const file = (n) => vscode.Uri.file(path.join(vscode.workspace.workspaceFolders[0].uri.fsPath, n));
const listen = (fn) => new Promise((r) => { const s = http.createServer(fn).listen(0, '127.0.0.1', () => r(s)); });
const shot = async (name) => { if (!process.env.SHOTS) return; await wait(900); execFileSync('import', ['-window', 'root', path.join(process.env.SHOTS, `${name}.png`)]); };
const PLUGINS = ['devtools', 'openapi', 'logs', 'postgres', 'traces', 'actuator', 'proxy'];

const tests = {
  async 'every plugin activates and registers all its commands'() {
    const manifests = PLUGINS.map((p) => vscode.extensions.getExtension(`sgadd1805.workbench-${p}`));
    for (const e of manifests) await e.activate();
    const known = new Set(await vscode.commands.getCommands(true));
    for (const e of manifests) for (const c of e.packageJSON.contributes.commands) assert.ok(known.has(c.command), c.command);
  },
  async 'devtools: transforms each selection, and hovers'() {
    const doc = await vscode.workspace.openTextDocument({ content: 'one\ntwo\n1700000000\n' }), e = await vscode.window.showTextDocument(doc);
    e.selections = [new vscode.Selection(0, 0, 0, 3), new vscode.Selection(1, 0, 1, 3)];
    await run('workbenchDevtools.base64Encode');
    assert.equal(doc.getText(), 'b25l\ndHdv\n1700000000\n');
    const hovers = await run('vscode.executeHoverProvider', doc.uri, new vscode.Position(2, 3));
    assert.match(hovers.map((h) => h.contents.map((c) => c.value).join()).join(), /2023-11-14/);
    await run('workbench.action.revertAndCloseActiveEditor');
  },
  async 'openapi: serves the spec, follows a save, reports breaking changes'() {
    const url = await run('workbenchOpenapi.startMock', file('openapi.yaml'));
    assert.equal((await fetch(`${url}/pets`)).status, 200);
    const doc = await vscode.workspace.openTextDocument(file('openapi.yaml')), e = await vscode.window.showTextDocument(doc);
    const at = doc.getText().indexOf(', tag: { type: string }');
    await e.edit((b) => { b.delete(new vscode.Range(doc.positionAt(at), doc.positionAt(at + 23))); b.insert(new vscode.Position(4, 0), '  /new:\n    get: { responses: { \'204\': { description: none } } }\n'); });
    await doc.save();
    await until(async () => (await fetch(`${url}/new`)).status === 204, 'the mock to reload');
    const counts = await run('workbenchOpenapi.checkChanges', file('openapi.yaml'), 'HEAD');
    assert.ok(counts.breaking > 0);
    const found = vscode.languages.getDiagnostics(doc.uri).filter((d) => d.source === 'Workbench OpenAPI');
    assert.ok(found.some((d) => /tag: Field removed/.test(d.message) && doc.lineAt(d.range.start.line).text.trim() === 'get:'));
    await run('workbench.view.extension.workbenchOpenapi'); await shot('openapi');
    await run('workbenchOpenapi.stopMock'); await run('workbench.action.closeAllEditors');
  },
  async 'logs: groups errors and goes to the line'() {
    const r = await run('workbenchLogs.groupErrors', file('app.log'));
    assert.deepEqual([r.total, r.groups[0].count, r.groups[0].where], [1, 5, 'com.example.Orders.place']);
    await run('workbenchLogs.goToLine', r.groups[0].last.at);
    assert.match(vscode.window.activeTextEditor.document.lineAt(vscode.window.activeTextEditor.selection.active).text, /order 4 failed/);
    await shot('logs'); await run('workbench.action.closeAllEditors');
  },
  async 'postgres: runs the statement at the cursor, and compares'() {
    const doc = await vscode.workspace.openTextDocument({ language: 'sql', content: 'SELECT 1;\n\nSELECT id, status, note, amount FROM job ORDER BY id;\n' }), e = await vscode.window.showTextDocument(doc);
    const [c] = vscode.workspace.getConfiguration('workbenchPostgres').get('connections');
    await run('workbenchPostgres.select', c);
    e.selection = new vscode.Selection(2, 8, 2, 8);
    const r = await run('workbenchPostgres.run');
    assert.equal(r.rows.length, 3);
    await run('workbenchPostgres.keepResult'); await shot('postgres');
    assert.equal((await run('workbenchPostgres.compareWithKept', ['id'])).same, 3);
    await run('workbench.action.closeAllEditors');
  },
  async 'traces: receives a trace and draws it'() {
    const { http: port } = await run('workbenchTraces.start'), id = 'a'.repeat(32), t0 = BigInt(Date.now()) * 1000000n;
    const span = (n, parent, name, from, to, more) => ({ traceId: id, spanId: String(n).repeat(16), ...(parent && { parentSpanId: String(parent).repeat(16) }), name, kind: parent ? 3 : 2, startTimeUnixNano: String(t0 + BigInt(from) * 1000000n), endTimeUnixNano: String(t0 + BigInt(to) * 1000000n), ...more });
    const body = { resourceSpans: [{ resource: { attributes: [{ key: 'service.name', value: { stringValue: 'orders' } }] }, scopeSpans: [{ spans: [span(1, 0, 'POST /orders', 0, 240), span(2, 1, 'SELECT', 20, 90, { attributes: [{ key: 'db.system', value: { stringValue: 'postgresql' } }, { key: 'db.statement', value: { stringValue: 'SELECT * FROM stock WHERE sku = ?' } }] }), span(3, 1, 'POST', 100, 230, { status: { code: 2, message: 'timeout' }, attributes: [{ key: 'http.request.method', value: { stringValue: 'POST' } }, { key: 'url.full', value: { stringValue: 'http://payments/charge' } }] })] }] }] };
    assert.equal((await fetch(`http://127.0.0.1:${port}/v1/traces`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })).status, 200);
    await run('workbenchTraces.open', id);
    await until(() => vscode.window.tabGroups.all.some((g) => g.tabs.some((t) => t.label === 'Trace')), 'the trace to open');
    await run('workbench.view.extension.workbenchTraces'); await shot('traces');
    await run('workbenchTraces.stop'); await run('workbench.action.closeAllEditors');
  },
  async 'actuator: shows an app and opens a handler'() {
    const root = path.join(__dirname, '../../node_modules/api-workbench/test/fixtures/actuator.mjs'), data = await import(root);
    const seen = new Set();
    const app = await listen((q, s) => { const k = q.url.split('/').pop(); seen.add(k); s.end(JSON.stringify(data[k] || {})); });
    const base = `http://127.0.0.1:${app.address().port}/actuator`;
    await vscode.workspace.getConfiguration('workbenchActuator').update('apps', [base], vscode.ConfigurationTarget.Global);
    await run('workbench.view.extension.workbenchActuator');
    await until(() => seen.has('health'), 'the health check'); await shot('actuator');
    await run('workbenchActuator.goToHandler', { base, mapping: { handler: 'com.example.pets.PetController#list()' } });
    assert.match(vscode.window.activeTextEditor.document.lineAt(vscode.window.activeTextEditor.selection.active).text, /list\(\)/);
    await run('workbenchActuator.environment', { base });
    assert.match(vscode.window.activeTextEditor.document.getText(), /overridden above\) server\.port=9090/);
    app.closeAllConnections(); app.close(); await run('workbench.action.closeAllEditors');
  },
  async 'proxy: records a request made through it'() {
    const app = await listen((q, s) => { s.setHeader('Content-Type', 'application/json'); s.end('{"id":7}'); }), port = await run('workbenchProxy.start');
    const url = `http://127.0.0.1:${app.address().port}/pets/7`;
    await new Promise((resolve, reject) => http.get({ host: '127.0.0.1', port, path: url }, (r) => r.resume().on('end', resolve)).on('error', reject));
    await run('workbench.view.extension.workbenchProxy'); await wait(400); await shot('proxy');
    await run('workbenchProxy.stop'); app.closeAllConnections(); app.close();
  },
};

exports.run = async () => {
  let failed = 0;
  for (const [name, fn] of Object.entries(tests)) {
    let timer;
    try { await Promise.race([fn(), new Promise((_r, reject) => { timer = setTimeout(() => reject(new Error('took longer than 20 seconds')), 20000); })]); console.log(`ok ${name}`); } catch (err) { failed++; console.log(`not ok ${name}\n  ${String(err.stack).split('\n').slice(0, 6).join('\n  ')}`); } finally { clearTimeout(timer); }
  }
  console.log(failed ? `# ${failed} failed` : '# all passed');
  if (failed) throw new Error(`${failed} failed`);
};
