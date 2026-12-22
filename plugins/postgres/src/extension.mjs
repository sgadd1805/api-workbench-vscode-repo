// Workbench Postgres: SQL from the editor against a database it can't change.
import * as vscode from 'vscode';
import { commands, tree, onePanel, page, esc, plural } from '../../shared/vs.mjs';
import { runQuery, testConnection, cancel, statementAt, missingVariable, toCsv, toJson, compareResults } from './sql.mjs';

const secretOf = (c) => `password:${c.user}@${c.host}:${c.port || 5432}/${c.database}`;
let seq = 0;

export function activate(context) {
  const config = () => vscode.workspace.getConfiguration('workbenchPostgres');
  const connections = () => config().get('connections', []).filter((c) => c?.name);
  const panel = onePanel('workbenchPostgres.result');
  let activeName = context.workspaceState.get('connection'), last = null, kept = null;
  const active = () => connections().find((c) => c.name === activeName);

  const status = vscode.window.createStatusBarItem('workbenchPostgres.connection', vscode.StatusBarAlignment.Right, 90);
  status.command = 'workbenchPostgres.select'; status.name = 'Postgres Connection';
  context.subscriptions.push(status);
  const view = tree(context, 'workbenchPostgres.connections', {
    children: (n) => (n ? [] : connections()),
    item: (c) => ({ label: c.name, description: `${c.database} on ${c.host}`, icon: 'database', color: c.name === activeName ? 'testing.iconPassed' : undefined, contextValue: 'connection', tooltip: `${c.user}@${c.host}:${c.port || 5432}/${c.database}, schema ${c.schema}`,
      command: { command: 'workbenchPostgres.select', title: 'Use', arguments: [c] } }),
  });
  function refresh() {
    view.refresh();
    const sql = vscode.window.activeTextEditor?.document.languageId === 'sql';
    status.text = `$(database) ${active()?.name || 'Choose database'}`; status.tooltip = 'The database read-only queries run on';
    if (sql && connections().length) status.show(); else status.hide();
  }
  async function use(c) { activeName = c.name; await context.workspaceState.update('connection', c.name); refresh(); }
  async function choose(node) {
    if (node?.name) return node;
    if (!connections().length) { await vscode.commands.executeCommand('workbenchPostgres.addConnection'); return active(); }
    return (await vscode.window.showQuickPick(connections().map((c) => ({ label: c.name, description: `${c.database} on ${c.host}`, c })), { placeHolder: 'Which database?' }))?.c;
  }
  async function askPassword(c) {
    const password = await vscode.window.showInputBox({ prompt: `Password of ${c.user} on ${c.host}`, password: true, ignoreFocusOut: true });
    if (password !== undefined) await context.secrets.store(secretOf(c), password);
    return password;
  }
  async function withPassword(c) {
    if (c.passwordCommand) return c;
    const password = await context.secrets.get(secretOf(c)) ?? await askPassword(c);
    return password === undefined ? null : { ...c, password };
  }

  async function run(sql) {
    let c = active() || await choose(); if (!c) return;
    if (c.name !== activeName) await use(c);
    const name = c.name;
    c = await withPassword(c); if (!c) return;
    const vars = { ...config().get('variables', {}) }, id = `q${++seq}`;
    for (;;) {
      const r = await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: `Querying ${name}`, cancellable: true }, (_p, token) => {
        token.onCancellationRequested(() => cancel(id));
        return runQuery({ id, connection: c, sql, vars, limit: config().get('rowLimit', 500) });
      });
      const missing = !r.ok && missingVariable(r.error);
      if (missing) { const v = await vscode.window.showInputBox({ prompt: `Value of {{${missing}}}`, ignoreFocusOut: true }); if (v === undefined) return; vars[missing] = v; continue; }
      if (!r.ok) throw new Error(r.error);
      last = { ...r, sql, connection: name };
      show(); return { columns: r.columns, rows: r.rows };
    }
  }

  const cell = (v) => (v === null ? '<td class="hint">NULL</td>' : `<td class="mono">${esc(v.length > 2000 ? `${v.slice(0, 2000)}…` : v)}</td>`);
  const table = (columns, rows) => `<table><tr>${columns.map((c) => `<th>${esc(c)}</th>`).join('')}</tr>${rows.map((r) => `<tr>${r.map(cell).join('')}</tr>`).join('')}</table>`;
  function show() {
    const r = last, button = (type, label) => `<button data-send="${type}">${label}</button>`;
    panel.show('Query Result', page(`<h2>${plural(r.rows.length, 'row')}${r.truncated ? ' (more left out)' : ''}</h2>
      <p class="hint">${esc(r.connection)} · ${esc(r.identity.database)}.${esc(r.identity.schema)} · ${r.ms} ms · read-only${r.identity.canWrite ? ' · <span class="warn">this login could write elsewhere: one with read-only rights is safer</span>' : ''}</p>
      <p>${button('csv', 'Save as CSV')}${button('json', 'Open as JSON')}${button('keep', 'Keep to Compare')}${kept ? button('compare', 'Compare With Kept') : ''}</p>${table(r.columns, r.rows)}`), message);
  }
  const message = ({ type }) => vscode.commands.executeCommand({ csv: 'workbenchPostgres.saveCsv', json: 'workbenchPostgres.openJson', keep: 'workbenchPostgres.keepResult', compare: 'workbenchPostgres.compareWithKept' }[type]);
  const result = () => { if (!last) throw new Error('Run a query first'); return last; };

  commands(context, {
    async 'workbenchPostgres.run'() {
      const e = vscode.window.activeTextEditor; if (!e) throw new Error('Open a SQL file first');
      const sql = e.selection.isEmpty ? statementAt(e.document.getText(), e.document.offsetAt(e.selection.active))?.text : e.document.getText(e.selection);
      if (!sql) throw new Error('There is no statement here');
      return run(sql);
    },
    async 'workbenchPostgres.select'(node) { const c = await choose(node); if (c) await use(c); },
    async 'workbenchPostgres.addConnection'() {
      const ask = (prompt, value = '') => vscode.window.showInputBox({ prompt, value, ignoreFocusOut: true, validateInput: (s) => (s.trim() ? '' : 'Needed') });
      const c = {};
      for (const [key, prompt, value] of [['host', 'Host', 'localhost'], ['port', 'Port', '5432'], ['database', 'Database'], ['schema', 'Schema', 'public'], ['user', 'User']]) {
        const v = await ask(prompt, value); if (v === undefined) return; c[key] = key === 'port' ? Number(v) || 5432 : v.trim();
      }
      const local = /^(localhost|127\.0\.0\.1|::1)$/.test(c.host);
      c.tls = (await vscode.window.showQuickPick([{ label: 'Encrypted, certificate checked', id: 'verify' }, { label: 'Not encrypted', id: 'off', description: 'usual for a database on this computer' }, { label: 'Encrypted, certificate not checked', id: 'no-verify' }].sort((a, b) => (local ? (b.id === 'off') - (a.id === 'off') : 0)), { placeHolder: 'Connection', ignoreFocusOut: true }))?.id;
      if (!c.tls) return;
      c.name = (await ask('Name it', `${c.database} (${c.host})`))?.trim(); if (!c.name) return;
      if (connections().some((x) => x.name === c.name)) throw new Error(`There is already a connection called ${c.name}`);
      if (await askPassword(c) === undefined) return;
      await config().update('connections', [...connections(), c], vscode.ConfigurationTarget.Global);
      await use(c);
    },
    async 'workbenchPostgres.setPassword'(node) { const c = await choose(node); if (c) await askPassword(c); },
    async 'workbenchPostgres.test'(node) {
      let c = await choose(node); if (!c) return;
      const { name } = c; c = await withPassword(c); if (!c) return;
      const r = await testConnection({ connection: c, id: `t${++seq}` });
      if (!r.ok) throw new Error(`${name}: ${r.error}`);
      vscode.window.showInformationMessage(`${name}: Postgres ${r.identity.version}, ${r.identity.database}.${r.identity.schema} as ${r.identity.user}`);
    },
    async 'workbenchPostgres.saveCsv'() {
      const csv = toCsv(result()), uri = await vscode.window.showSaveDialog({ filters: { CSV: ['csv'] } });
      if (uri) await vscode.workspace.fs.writeFile(uri, Buffer.from(csv));
    },
    'workbenchPostgres.openJson': async () => { await vscode.window.showTextDocument(await vscode.workspace.openTextDocument({ language: 'json', content: toJson(result()) })); },
    'workbenchPostgres.keepResult': () => { kept = result(); show(); vscode.window.setStatusBarMessage('$(pin) Result kept. Run the query again later, then Compare With Kept', 6000); },
    async 'workbenchPostgres.compareWithKept'(keys) {
      const now = result();
      if (!kept) throw new Error('Keep a result first');
      keys = Array.isArray(keys) ? keys : (await vscode.window.showQuickPick(now.columns.map((label) => ({ label })), { canPickMany: true, placeHolder: 'Columns that identify a row' }))?.map((x) => x.label);
      if (!keys?.length) return;
      const r = compareResults(kept, now, keys), n = r.counts;
      const more = (list, count) => (count > list.length ? `<p class="hint">and ${count - list.length} more</p>` : '');
      const part = (title, list, count) => (count ? `<h3>${title} (${count})</h3>${table(r.columns, list)}${more(list, count)}` : '');
      panel.show('Comparison', page(`<h2>${r.status === 'same' ? 'Nothing changed' : r.status === 'nothing' ? 'Neither result has rows' : `${n.added} added, ${n.removed} removed, ${n.changed} changed`}</h2>
        <p class="hint">${plural(n.same, 'row')} the same · by ${esc(keys.join(', '))}${kept.sql !== now.sql ? ' · <span class="warn">the two results are from different queries</span>' : ''}${kept.connection !== now.connection ? ` · <span class="warn">from ${esc(kept.connection)}, then ${esc(now.connection)}</span>` : ''}</p>
        ${n.changed ? `<h3>Changed (${n.changed})</h3>${table([keys.join(', '), 'Column', 'Kept', 'Now'], r.changed.flatMap((c) => c.cells.map((x) => [c.key.join(', '), x.column, x.before, x.after])))}${more(r.changed, n.changed)}` : ''}
        ${part('Added', r.added, n.added)}${part('Removed', r.removed, n.removed)}`));
      return n;
    },
  });
  context.subscriptions.push(vscode.window.onDidChangeActiveTextEditor(refresh), vscode.workspace.onDidChangeConfiguration((e) => { if (e.affectsConfiguration('workbenchPostgres')) refresh(); }));
  refresh();
}
export function deactivate() {}
