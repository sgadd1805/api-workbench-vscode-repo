'use strict';
// "Run query" and "Show SQL" above each Spring @Query of a Java file in VS Code's editor. The app's own main/springcode.js
// finds them, in the text as it is now, also unsaved; the Database page in the app's tab then asks for the values and shows the rows.
// A query that changes data is never run: there the rows that it would change are shown.
const { readQueries } = require('api-workbench/main/springcode.js');

const OPEN = 'apiWorkbench.runQuery';
const WORDS = { read: 'Run query', update: 'Show rows it would change', insert: 'Show rows it would add', delete: 'Show rows it would delete' };
const HAS_QUERY = /@(?:[\w.]+\.)?(Query|NativeQuery)\b/;

// options: { vscode, open({ file, line, text, show }): text is null when the file is saved as it is }
function createQueryLens({ vscode, open }) {
  const provider = {
    provideCodeLenses(document) {
      const source = document.getText();
      if (!HAS_QUERY.test(source)) return [];
      return readQueries(source).flatMap((q) => {
        if (q.does === 'other' || (q.does === 'read' && /named query|no text/.test(q.problem || ''))) return [];
        const range = new vscode.Range(q.top - 1, 0, q.top - 1, 0);
        const lens = (title, tooltip, show) => new vscode.CodeLens(range, { title, tooltip, command: OPEN, arguments: [document.uri, q.line, show] });
        return [
          lens(`$(play) ${WORDS[q.does]}`, q.does === 'read' ? 'Fill in its values and see the rows' : 'It is never run: you see the rows that it is about', ''),
          lens('Show SQL', 'What the database is sent', 'sql'),
        ];
      });
    },
  };
  async function run(uri, line, show) {
    if (!uri?.fsPath) return;
    const document = vscode.workspace.textDocuments.find((d) => d.uri.toString() === uri.toString());
    await open({ file: uri.fsPath, line, text: document?.isDirty ? document.getText() : null, show: show || '' });
  }
  const subscriptions = [
    vscode.languages.registerCodeLensProvider({ language: 'java', scheme: 'file' }, provider),
    vscode.commands.registerCommand(OPEN, run)];
  return { dispose() { for (const s of subscriptions) s.dispose(); } };
}

module.exports = { createQueryLens, OPEN };
