// Workbench Logs: errors grouped by cause, and log sources on servers, in Kubernetes and Docker.
import * as vscode from 'vscode';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { commands, virtualDocs, tree, plural } from '../../shared/vs.mjs';
import { groupErrors, linesOf, plainText, titleOf, tailCommand, sourceDetail, searchSources, cancelSearch, searchText } from './scan.mjs';

const MAX_KEPT = 20000;
const following = new Map(); // source name → { proc, out, lines, partial }

export function activate(context) {
  const docs = virtualDocs(context, 'workbench-logs');
  const config = () => vscode.workspace.getConfiguration('workbenchLogs');
  const sources = () => config().get('sources', []).filter((s) => s?.name && s.type);
  let result = null; // { uri, name, groups, … }

  // ---- errors by cause
  const errors = tree(context, 'workbenchLogs.errors', {
    children: (n) => {
      if (!n) return result?.groups.map((g) => ({ g })) || [];
      if (!n.g) return [];
      const { g } = n, at = (label, line) => ({ text: label, line, icon: 'arrow-right' });
      return [...(g.where ? [{ text: g.where, detail: g.source, icon: 'symbol-method' }] : []), ...g.messages.map((m) => ({ text: m || '(no message)', icon: 'comment' })),
        at(`First: line ${g.first.at}${g.first.stamp ? ` · ${g.first.stamp}` : ''}`, g.first.at), ...(g.count > 1 ? [at(`Last: line ${g.last.at}${g.last.stamp ? ` · ${g.last.stamp}` : ''}`, g.last.at)] : []),
        ...(g.idCount ? [{ text: `Records: ${g.ids.slice(0, 10).join(', ')}${g.idCount > 10 ? ` and ${g.idCount - 10} more` : ''}`, icon: 'key' }] : [])];
    },
    item: (n) => (n.g ? { label: `${n.g.count.toLocaleString('en-US')}× ${titleOf(n.g)}`, description: n.g.where, tooltip: n.g.example.slice(0, 15).join('\n'), icon: 'error', color: 'errorForeground', open: false }
      : { label: n.text, description: n.detail, tooltip: n.text, icon: n.icon, ...(n.line && { command: { command: 'workbenchLogs.goToLine', title: 'Go to Line', arguments: [n.line] } }) }),
  });
  async function group(uri) {
    // A file VS Code hasn't changed is read from disk, so logs too large for the editor work as well.
    const doc = vscode.workspace.textDocuments.find((d) => d.uri.toString() === uri.toString());
    const lines = uri.scheme === 'file' && !doc?.isDirty ? linesOf(uri.fsPath) : (doc || await vscode.workspace.openTextDocument(uri)).getText().split(/\r?\n/);
    const c = config();
    const r = await vscode.window.withProgress({ location: { viewId: 'workbenchLogs.errors' } }, () => groupErrors(lines, { packages: c.get('packages', []), idPattern: c.get('idPattern', ''), patterns: c.get('patterns', []) }));
    result = { ...r, uri, name: path.basename(uri.path) };
    errors.refresh();
    errors.view.description = result.name;
    errors.view.message = r.total ? `${plural(r.matched, 'error')}, ${plural(r.total, 'cause')}, in ${plural(r.lines, 'line')}` : `No errors in ${plural(r.lines, 'line')}`;
    await vscode.commands.executeCommand('workbenchLogs.errors.focus');
    return r;
  }

  // ---- sources
  const list = tree(context, 'workbenchLogs.sources', {
    children: (n) => (n ? [] : sources()),
    item: (s) => ({ label: s.name, description: sourceDetail(s), icon: following.has(s.name) ? 'sync~spin' : { ssh: 'remote', kubernetes: 'cloud', docker: 'package' }[s.type] || 'file', contextValue: following.has(s.name) ? 'following' : s.type }),
  });
  const pickSource = async (node, from = sources()) => {
    if (node?.name) return node;
    if (!from.length) throw new Error('Add a log source first');
    return (await vscode.window.showQuickPick(from.map((s) => ({ label: s.name, description: sourceDetail(s), s })), { placeHolder: 'Which log source?' }))?.s;
  };
  function stop(name) { const f = following.get(name); if (f) { following.delete(name); f.proc.kill('SIGTERM'); list.refresh(); } }
  function follow(def) {
    if (following.has(def.name)) return following.get(def.name).out.show(true);
    const cmd = tailCommand(def, { lines: 500 });
    const out = vscode.window.createOutputChannel(`Log: ${def.name}`, 'log');
    const proc = spawn(cmd.exe, cmd.args, { windowsHide: true });
    const f = { proc, out, lines: [], partial: '' };
    following.set(def.name, f);
    const add = (chunk) => {
      const parts = (f.partial + plainText(chunk)).split(/\r?\n/);
      f.partial = parts.pop();
      if (!parts.length) return;
      f.lines.push(...parts); if (f.lines.length > MAX_KEPT) f.lines.splice(0, f.lines.length - MAX_KEPT);
      out.append(parts.join('\n') + '\n');
    };
    proc.stdout.setEncoding('utf8').on('data', add); proc.stderr.setEncoding('utf8').on('data', add);
    const ended = (why) => { out.appendLine(`--- ${why}`); if (following.get(def.name) === f) { following.delete(def.name); list.refresh(); } };
    proc.on('error', (err) => ended(err.code === 'ENOENT' ? `${cmd.exe} isn't installed or isn't on PATH` : err.message));
    proc.on('close', (code) => ended(`${cmd.display} ended${code ? ` with code ${code}` : ''}`));
    context.subscriptions.push(out);
    out.show(true); list.refresh();
  }

  commands(context, {
    async 'workbenchLogs.groupErrors'(uri) {
      const from = uri instanceof vscode.Uri ? uri : vscode.window.activeTextEditor?.document.uri;
      if (!from) throw new Error('Open a log file first, or right-click one in the Explorer');
      return group(from);
    },
    async 'workbenchLogs.goToLine'(line) {
      if (!result) return;
      if (result.uri.path.endsWith('.gz')) throw new Error('Lines in a compressed log can\'t be opened: unpack it first');
      const e = await vscode.window.showTextDocument(result.uri, { preview: true }), pos = new vscode.Position(line - 1, 0);
      e.selection = new vscode.Selection(pos, pos); e.revealRange(new vscode.Range(pos, pos), vscode.TextEditorRevealType.InCenter);
    },
    async 'workbenchLogs.follow'(node) {
      const s = await pickSource(node); if (!s) return;
      if (s.type === 'file') { await vscode.window.showTextDocument(vscode.Uri.file(s.path)); return; }
      follow(s);
    },
    async 'workbenchLogs.stop'(node) { const s = await pickSource(node, sources().filter((x) => following.has(x.name))); if (s) stop(s.name); },
    async 'workbenchLogs.groupFollowed'(node) {
      const s = await pickSource(node, sources().filter((x) => following.has(x.name))); if (!s) return;
      const doc = await docs.show(`${s.name}.log`, following.get(s.name)?.lines.join('\n') || '', 'log');
      await group(doc.uri);
    },
    async 'workbenchLogs.search'(node) {
      const from = node?.name ? [node] : sources();
      if (!from.length) throw new Error('Add a log source first');
      const text = await vscode.window.showInputBox({ prompt: `Search ${from.length === 1 ? from[0].name : `${from.length} log sources`}`, placeHolder: 'Text, or /regular expression/', ignoreFocusOut: true });
      if (!text) return;
      const re = /^\/(.+)\/(i?)$/.exec(text);
      const q = { pattern: re ? re[1] : text, regex: !!re, ignoreCase: re ? !!re[2] : true, context: config().get('searchContext', 2), since: config().get('searchSince', '1h') };
      const ids = [];
      const results = await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: `Searching for ${text}`, cancellable: true }, (_p, token) => {
        token.onCancellationRequested(() => ids.forEach(cancelSearch));
        return searchSources(from, q, { onId: (id) => ids.push(id) });
      });
      await docs.show(`Search ${text}.log`, searchText(results, text), 'log');
    },
    async 'workbenchLogs.addSource'() {
      const type = (await vscode.window.showQuickPick([{ label: 'Server (SSH)', id: 'ssh' }, { label: 'Kubernetes', id: 'kubernetes' }, { label: 'Docker container', id: 'docker' }, { label: 'File on this computer', id: 'file' }], { placeHolder: 'Where is the log?' }))?.id;
      if (!type) return;
      const ask = (prompt, placeHolder) => vscode.window.showInputBox({ prompt, placeHolder, ignoreFocusOut: true });
      const s = { type };
      if (type === 'ssh') { const host = await ask('Host, or an alias from ~/.ssh/config', 'app-server-1'), paths = host && await ask('Log file on the server (* works)', '/var/log/app/*.log'); if (!paths) return; s.ssh = { host, paths }; s.name = host; }
      if (type === 'kubernetes') { const target = await ask('Deployment or pod', 'deploy/orders'); if (!target) return; const namespace = await ask('Namespace (empty: the current one)'); if (namespace === undefined) return; s.k8s = { target, ...(namespace && { namespace }) }; s.name = target; }
      if (type === 'docker') { const container = await ask('Container name or id'); if (!container) return; s.docker = { container }; s.name = container; }
      if (type === 'file') { const f = (await vscode.window.showOpenDialog({ title: 'Choose a log file' }))?.[0]; if (!f) return; s.path = f.fsPath; s.name = path.basename(f.fsPath); }
      const all = sources(), base = s.name;
      for (let i = 2; all.some((x) => x.name === s.name); i++) s.name = `${base} (${i})`;
      await config().update('sources', [...all, s], vscode.ConfigurationTarget.Global);
    },
  });
  context.subscriptions.push(vscode.workspace.onDidChangeConfiguration((e) => { if (e.affectsConfiguration('workbenchLogs.sources')) list.refresh(); }));
}
export function deactivate() { for (const { proc } of following.values()) proc.kill('SIGTERM'); }
