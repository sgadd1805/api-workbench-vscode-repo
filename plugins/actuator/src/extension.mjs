// Workbench Actuator: health, endpoints, environment and log levels of running Spring Boot apps.
import * as vscode from 'vscode';
import { commands, tree, virtualDocs, plural } from '../../shared/vs.mjs';
import { call, cleanBase, setLevel, healthRows, envRows, mappingRows, isInternalMapping, loggerRows, handlerSource, methodLine } from './client.mjs';

export function activate(context) {
  const docs = virtualDocs(context, 'workbench-actuator');
  const config = () => vscode.workspace.getConfiguration('workbenchActuator');
  // Addresses that can't be used are left out here; Add App says what's wrong with one.
  const apps = () => config().get('apps', []).flatMap((url) => { try { return [cleanBase(url)]; } catch { return []; } });
  const secret = (base) => `authorization:${new URL(base).origin}`;
  const options = async (base) => ({ authorization: await context.secrets.get(secret(base)) });
  const get = async (base, endpoint) => call(base, endpoint, await options(base));
  const changedOf = (base) => context.workspaceState.get(`changed:${base}`, {});

  const healthIcon = (s) => (s === 'UP' ? ['pass', 'testing.iconPassed'] : s === 'UNKNOWN' ? ['question'] : ['error', 'errorForeground']);
  const view = tree(context, 'workbenchActuator.apps', {
    async children(n) {
      if (!n) return apps().map((base) => ({ base, kind: 'app' }));
      const { base } = n;
      try {
        if (n.kind === 'app') {
          const rows = healthRows(await get(base, 'health'));
          return [{ base, kind: 'health', row: rows[0], rows }, { base, kind: 'mappings' }, { base, kind: 'loggers' }, { base, kind: 'env' }];
        }
        if (n.kind === 'health') return n.rows.slice(1).map((row) => ({ base, kind: 'component', row }));
        if (n.kind === 'mappings') return mappingRows(await get(base, 'mappings')).filter((m) => !isInternalMapping(m)).map((mapping) => ({ base, kind: 'mapping', mapping }));
        if (n.kind === 'loggers') {
          const { rows } = loggerRows(await get(base, 'loggers')), changed = changedOf(base);
          return rows.filter((r) => r.configured || r.name in changed).map((logger) => ({ base, kind: 'logger', logger, changed: logger.name in changed }));
        }
      } catch (err) { return [{ kind: 'error', text: err.message }]; }
      return [];
    },
    item(n) {
      if (n.kind === 'error') return { label: n.text, tooltip: n.text, icon: 'warning' };
      if (n.kind === 'app') return { label: n.base.replace(/^https?:\/\//, '').replace(/\/actuator$/, ''), tooltip: n.base, icon: 'server', open: true, contextValue: 'app' };
      if (n.row) { const [icon, color] = healthIcon(n.row.status); return { label: n.kind === 'health' ? 'Health' : `${'  '.repeat(n.row.depth - 1)}${n.row.name}`, description: n.row.status, tooltip: n.row.details ? JSON.stringify(n.row.details, null, 2) : undefined, icon, color, open: n.kind === 'health' && n.rows.length > 1 ? n.row.status !== 'UP' : undefined }; }
      if (n.kind === 'mappings') return { label: 'Endpoints', icon: 'symbol-interface', open: false };
      if (n.kind === 'loggers') return { label: 'Log levels', icon: 'output', open: false, contextValue: 'loggers' };
      if (n.kind === 'env') return { label: 'Environment', icon: 'settings-gear', command: { command: 'workbenchActuator.environment', title: 'Show Environment', arguments: [n] } };
      if (n.kind === 'mapping') return { label: `${n.mapping.anyMethod ? 'ANY' : n.mapping.methods.join(', ')} ${n.mapping.path}`, description: n.mapping.controller, tooltip: n.mapping.handler, icon: 'symbol-method', contextValue: 'mapping', command: { command: 'workbenchActuator.goToHandler', title: 'Go to Handler', arguments: [n] } };
      return { label: n.logger.name, description: `${n.logger.configured || n.logger.effective}${n.changed ? ' (changed here)' : ''}`, icon: n.changed ? 'edit' : 'output', contextValue: 'logger', command: { command: 'workbenchActuator.setLogLevel', title: 'Set Log Level', arguments: [n] } };
    },
  });

  async function appOf(node) {
    if (node?.base) return node.base;
    const list = apps();
    if (!list.length) throw new Error('Add an app first');
    return list.length === 1 ? list[0] : vscode.window.showQuickPick(list, { placeHolder: 'Which app?' });
  }

  commands(context, {
    async 'workbenchActuator.addApp'() {
      const text = await vscode.window.showInputBox({ prompt: 'Actuator address', value: 'http://localhost:8080/actuator', ignoreFocusOut: true });
      if (!text) return;
      const base = cleanBase(text);
      const at = vscode.workspace.workspaceFolders ? vscode.ConfigurationTarget.Workspace : vscode.ConfigurationTarget.Global;
      if (!apps().includes(base)) await config().update('apps', [...apps(), base], at);
    },
    async 'workbenchActuator.removeApp'(node) {
      const base = await appOf(node); if (!base) return;
      const s = config().inspect('apps'), at = s.workspaceValue ? vscode.ConfigurationTarget.Workspace : vscode.ConfigurationTarget.Global;
      await config().update('apps', apps().filter((a) => a !== base), at);
    },
    'workbenchActuator.refresh': () => view.refresh(),
    async 'workbenchActuator.signIn'(node) {
      const base = await appOf(node); if (!base) return;
      const kind = await vscode.window.showQuickPick(['User and password', 'Bearer token', 'None'], { placeHolder: `Sign-in for ${new URL(base).origin}` });
      if (!kind) return;
      if (kind === 'None') await context.secrets.delete(secret(base));
      else {
        const user = kind === 'Bearer token' ? '' : await vscode.window.showInputBox({ prompt: 'User', ignoreFocusOut: true });
        if (user === undefined) return;
        const value = await vscode.window.showInputBox({ prompt: user ? 'Password' : 'Token', password: true, ignoreFocusOut: true });
        if (!value) return;
        await context.secrets.store(secret(base), kind === 'Bearer token' ? `Bearer ${value}` : `Basic ${Buffer.from(`${user}:${value}`).toString('base64')}`);
      }
      view.refresh();
    },
    async 'workbenchActuator.setLogLevel'(node) {
      const base = await appOf(node); if (!base) return;
      const { levels, rows } = loggerRows(await get(base, 'loggers'));
      let name = node?.logger?.name;
      if (!name) {
        const other = { label: '$(edit) Another package or class…' };
        const p = await vscode.window.showQuickPick([other, ...rows.map((r) => ({ label: r.name, description: r.effective }))], { placeHolder: 'Which logger?' });
        if (!p) return;
        name = p === other ? await vscode.window.showInputBox({ prompt: 'Package or class', placeHolder: 'com.example.payments' }) : p.label;
        if (!name) return;
      }
      const before = rows.find((r) => r.name === name)?.configured ?? null;
      const p = await vscode.window.showQuickPick([...levels.map((l) => ({ label: l, level: l, description: l === before ? 'now' : '' })), { label: 'Inherit from its parent', level: null }], { placeHolder: `Level for ${name}` });
      if (!p) return;
      await context.workspaceState.update(`changed:${base}`, await setLevel(base, name, p.level, before, changedOf(base), await options(base)));
      view.refresh();
    },
    async 'workbenchActuator.resetLogLevels'(node) {
      const base = await appOf(node); if (!base) return;
      let changed = changedOf(base); const names = Object.keys(changed);
      if (!names.length) return vscode.window.showInformationMessage('No log level was changed from here');
      try { for (const n of names) changed = await setLevel(base, n, changed[n], null, changed, await options(base)); } finally { await context.workspaceState.update(`changed:${base}`, changed); view.refresh(); }
      vscode.window.showInformationMessage(`${plural(names.length, 'log level')} put back`);
    },
    async 'workbenchActuator.environment'(node) {
      const base = await appOf(node); if (!base) return;
      const rows = envRows(await get(base, 'env')); let source = null;
      await docs.show(`${new URL(base).host} environment.properties`, rows.map((r) => {
        const head = r.source === source ? '' : `${source === null ? '' : '\n'}# ${r.source}\n`; source = r.source;
        return `${head}${r.overridden ? '# (overridden above) ' : ''}${r.name}=${r.value.replace(/\r?\n/g, '\\n')}`;
      }).join('\n') + '\n', 'properties');
    },
    async 'workbenchActuator.goToHandler'(node) {
      const at = handlerSource(node?.mapping?.handler || '');
      if (!at) throw new Error('This endpoint has no controller method');
      const files = await vscode.workspace.findFiles(`**/${at.type}.{java,kt,groovy}`, '**/{build,target,node_modules}/**', 20);
      const file = files.find((f) => f.path.includes(`/${at.folder}/`)) || files[0];
      if (!file) throw new Error(`${at.type} isn't in the open folder`);
      const e = await vscode.window.showTextDocument(file), pos = new vscode.Position(methodLine(e.document.getText(), at.method), 0);
      e.selection = new vscode.Selection(pos, pos); e.revealRange(new vscode.Range(pos, pos), vscode.TextEditorRevealType.InCenter);
    },
    async 'workbenchActuator.copyUrl'(node) { if (node?.mapping) await vscode.env.clipboard.writeText(node.base.replace(/\/actuator$/, '') + node.mapping.path); },
  });
  context.subscriptions.push(vscode.workspace.onDidChangeConfiguration((e) => { if (e.affectsConfiguration('workbenchActuator')) view.refresh(); }));
}
export function deactivate() {}
