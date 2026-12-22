// Workbench Dev Tools: API Workbench's Tools window as commands on the selected text, and hovers.
import * as vscode from 'vscode';
import { DYNAMIC_VARS, dynamicValue } from 'api-workbench/renderer/shared/dynvars.js';
import { commands, virtualDocs } from '../../shared/vs.mjs';
import { TRANSFORMS, SNIPPETS, digest, jwtReport, timestampForms, looksLikeTimestamp, jsonPath, compareJson, curlToCode } from './transforms.mjs';

const editorNow = () => { const e = vscode.window.activeTextEditor; if (!e) throw new Error('Open a file or an untitled editor first'); return e; };
// The selections, or the whole document when nothing is selected.
function rangesOf(editor) {
  const picked = editor.selections.filter((s) => !s.isEmpty);
  return picked.length ? picked : [editor.document.validateRange(new vscode.Range(0, 0, editor.document.lineCount, 0))];
}
const textNow = () => { const e = editorNow(); return e.document.getText(rangesOf(e)[0]); };
async function replace(editor, fn) {
  const { version } = editor.document, ranges = rangesOf(editor);
  const texts = await Promise.all(ranges.map((r) => fn(editor.document.getText(r))));
  if (editor.document.version !== version) throw new Error('The text changed meanwhile, so nothing was replaced');
  if (!await editor.edit((b) => ranges.forEach((r, i) => b.replace(r, texts[i])))) throw new Error('This editor is read-only');
}

export function activate(context) {
  const docs = virtualDocs(context, 'workbench-devtools');
  const pick = (items, placeHolder) => vscode.window.showQuickPick(items, { placeHolder });
  const report = (text) => docs.show('jwt.json', JSON.stringify(jwtReport(text), null, 2), 'json', { viewColumn: vscode.ViewColumn.Beside, preview: true });

  commands(context, {
    ...Object.fromEntries(Object.entries(TRANSFORMS).map(([id, [, fn]]) => [`workbenchDevtools.${id}`, () => replace(editorNow(), fn)])),
    async 'workbenchDevtools.transform'() {
      const editor = editorNow();
      const p = await pick(Object.entries(TRANSFORMS).map(([id, [label]]) => ({ label, id })), 'What to do with the selected text (or the whole file)');
      if (p) await replace(editor, TRANSFORMS[p.id][1]);
    },
    'workbenchDevtools.decodeJwt': () => report(textNow()),
    async 'workbenchDevtools.hash'() {
      const text = textNow();
      const algo = await pick(['SHA-256', 'SHA-512', 'SHA-1', 'MD5', 'HMAC-SHA-256', 'HMAC-SHA-512', 'HMAC-SHA-1'].map((label) => ({ label })), 'Hash the selected text with');
      if (!algo) return;
      const hmac = algo.label.startsWith('HMAC-');
      const key = hmac ? await vscode.window.showInputBox({ prompt: 'HMAC key', password: true, ignoreFocusOut: true }) : '';
      if (hmac && !key) return;
      const out = await digest(algo.label.replace('HMAC-', ''), text, key);
      const form = await pick([{ label: out.hex, description: 'hex' }, { label: out.base64, description: 'Base64' }], 'Choose one to copy it');
      if (form) await vscode.env.clipboard.writeText(form.label);
    },
    async 'workbenchDevtools.convertTimestamp'() {
      const editor = editorNow(), sel = editor.selection.isEmpty ? editor.document.getWordRangeAtPosition(editor.selection.active, /[\w:.+-]+/) : editor.selection;
      if (!sel) throw new Error('Select a date or a Unix timestamp');
      const { version } = editor.document;
      const p = await pick(timestampForms(editor.document.getText(sel)).map(([description, label]) => ({ label, description })), 'Replace it with');
      if (!p) return;
      if (editor.document.version !== version) throw new Error('The text changed meanwhile, so nothing was replaced');
      await editor.edit((b) => b.replace(sel, p.label));
    },
    async 'workbenchDevtools.insertValue'() {
      const editor = editorNow();
      const p = await pick(DYNAMIC_VARS.map((v) => ({ label: v.name.slice(1), description: v.description, name: v.name })), 'Insert a generated value (a different one at each cursor)');
      if (p) await editor.edit((b) => { for (const s of editor.selections) b.replace(s, dynamicValue(p.name)); });
    },
    async 'workbenchDevtools.jsonPath'() {
      const text = textNow();
      const path = await vscode.window.showInputBox({ prompt: 'JSONPath', value: '$.', placeHolder: '$.items[?(@.price < 10)].id', ignoreFocusOut: true });
      if (!path) return;
      const { count, text: out } = jsonPath(text, path);
      if (!count) return vscode.window.showInformationMessage(`Nothing matches ${path}`);
      await docs.show('result.json', out, 'json', { viewColumn: vscode.ViewColumn.Beside, preview: true });
    },
    async 'workbenchDevtools.compareJson'() {
      const lines = compareJson(textNow(), await vscode.env.clipboard.readText());
      if (!lines.length) return vscode.window.showInformationMessage('Same JSON: no field differs (key order ignored)');
      await docs.show('json-changes.diff', lines.join('\n') + '\n', 'diff', { viewColumn: vscode.ViewColumn.Beside, preview: true });
    },
    async 'workbenchDevtools.curlToCode'() {
      const text = textNow();
      const p = await pick(SNIPPETS.filter(([id]) => id !== 'curl').map(([id, label]) => ({ label, id })), 'Turn the cURL command into');
      if (!p) return;
      const language = { python: 'python', csharp: 'csharp', fetch: 'javascript', axios: 'javascript' }[p.id] || 'java';
      await vscode.window.showTextDocument(await vscode.workspace.openTextDocument({ language, content: curlToCode(text, p.id) }), vscode.ViewColumn.Beside);
    },
  });

  context.subscriptions.push(vscode.languages.registerHoverProvider({ scheme: '*' }, { provideHover(doc, pos) {
    if (!vscode.workspace.getConfiguration('workbenchDevtools').get('hovers', true)) return;
    const jwt = doc.getWordRangeAtPosition(pos, /\beyJ[\w-]+\.[\w-]+\.[\w-]*/);
    if (jwt) {
      let r; try { r = jwtReport(doc.getText(jwt)); } catch { return; }
      return new vscode.Hover(new vscode.MarkdownString('**JWT** · ').appendText(r.status).appendCodeblock(JSON.stringify(r.payload, null, 2), 'json'), jwt);
    }
    const num = doc.getWordRangeAtPosition(pos, /\b\d{10}(?:\d{3})?\b/), text = num && doc.getText(num);
    if (text && looksLikeTimestamp(text)) { const f = Object.fromEntries(timestampForms(text)); return new vscode.Hover(`${f['ISO 8601']} · ${f.Relative}`, num); }
  } }));
}
export function deactivate() {}
