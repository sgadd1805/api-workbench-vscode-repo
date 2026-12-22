// What the plugins share on the VS Code side.
import * as vscode from 'vscode';
import { randomBytes } from 'node:crypto';

export const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
export const plural = (n, one, many = `${one}s`) => `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`;

// Registers commands whose errors are shown rather than lost: { 'prefix.name': fn }.
export function commands(context, map) {
  for (const [id, fn] of Object.entries(map)) {
    context.subscriptions.push(vscode.commands.registerCommand(id, async (...args) => {
      try { return await fn(...args); } catch (err) { vscode.window.showErrorMessage(err.message); }
    }));
  }
}

// Read-only documents held in memory. show(name, text, language) opens one; the newest 50 are kept.
export function virtualDocs(context, scheme) {
  const texts = new Map();
  let n = 0;
  context.subscriptions.push(vscode.workspace.registerTextDocumentContentProvider(scheme, { provideTextDocumentContent: (uri) => texts.get(uri.query) ?? 'This text is no longer in memory.' }));
  const put = (name, text) => {
    const key = String(++n);
    texts.set(key, text);
    if (texts.size > 50) texts.delete(texts.keys().next().value);
    return vscode.Uri.from({ scheme, path: `/${name.replace(/[\\/?#]/g, '_')}`, query: key });
  };
  return {
    put,
    async show(name, text, language, options = { preview: true }) {
      let doc = await vscode.workspace.openTextDocument(put(name, text));
      if (language) doc = await vscode.languages.setTextDocumentLanguage(doc, language).catch(() => doc);
      await vscode.window.showTextDocument(doc, options);
      return doc;
    },
    markdown: (name, text) => vscode.commands.executeCommand('markdown.showPreview', put(name, text)),
  };
}

// A tree view over children(node) → [node], item(node) → TreeItem fields.
export function tree(context, viewId, { children, item }) {
  const changed = new vscode.EventEmitter();
  const view = vscode.window.createTreeView(viewId, { showCollapseAll: true, treeDataProvider: {
    onDidChangeTreeData: changed.event,
    getChildren: children,
    getTreeItem(node) {
      const { label, open, icon, color, ...rest } = item(node);
      const state = open === undefined ? 0 : open ? 2 : 1;
      return Object.assign(new vscode.TreeItem(label, state), icon && { iconPath: new vscode.ThemeIcon(icon, color && new vscode.ThemeColor(color)) }, rest);
    },
  } });
  context.subscriptions.push(view, changed);
  return { view, refresh: () => changed.fire(undefined) };
}

const STYLE = `body{padding:12px 16px;font-family:var(--vscode-font-family);font-size:var(--vscode-font-size);color:var(--vscode-foreground)}
h2{font-size:1.2em;font-weight:600;margin:0 0 6px}h3{font-size:1em;margin:16px 0 6px}
.hint{color:var(--vscode-descriptionForeground)}.err{color:var(--vscode-errorForeground)}.warn{color:var(--vscode-editorWarning-foreground)}
code,pre,.mono{font-family:var(--vscode-editor-font-family);font-size:var(--vscode-editor-font-size)}
pre{white-space:pre-wrap;background:var(--vscode-textCodeBlock-background);padding:8px}
button{background:var(--vscode-button-background);color:var(--vscode-button-foreground);border:0;padding:4px 10px;margin:0 6px 6px 0;cursor:pointer}
button:hover{background:var(--vscode-button-hoverBackground)}
table{border-collapse:collapse}th,td{text-align:left;padding:3px 10px;border-bottom:1px solid var(--vscode-panel-border);vertical-align:top}
th{position:sticky;top:0;background:var(--vscode-editor-background)}`;

// A page for a webview. body is HTML with every value already escaped. A click on [data-send] posts { type, id }.
export function page(body, css = '') {
  const nonce = randomBytes(16).toString('base64');
  return `<!DOCTYPE html><html><head><meta charset="UTF-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-${nonce}'">
<style>${STYLE}${css}</style></head><body>${body}<script nonce="${nonce}">const vs=acquireVsCodeApi();
const send=(e)=>{const t=e.target.closest('[data-send]');if(t)vs.postMessage({type:t.dataset.send,id:t.dataset.id})};
addEventListener('click',send);addEventListener('keydown',(e)=>{if(e.key==='Enter'&&e.target.tagName!=='BUTTON')send(e)});</script></body></html>`;
}

// One webview panel, reused while it's open: show(title, html, onMessage).
export function onePanel(viewType) {
  let panel = null, handler = () => {};
  return { show(title, html, onMessage = () => {}) {
    handler = onMessage;
    if (!panel) {
      panel = vscode.window.createWebviewPanel(viewType, title, { viewColumn: vscode.ViewColumn.Beside, preserveFocus: true }, { enableScripts: true, localResourceRoots: [] });
      panel.webview.onDidReceiveMessage(async (m) => { try { await handler(m); } catch (err) { vscode.window.showErrorMessage(err.message); } });
      panel.onDidDispose(() => { panel = null; });
    }
    panel.title = title;
    panel.webview.html = html;
    panel.reveal(undefined, true);
  }, get open() { return !!panel; } };
}
