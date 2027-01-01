'use strict';
// host/querylens.js: the links above each @Query of a Java file, and what picking one opens in the app's tab.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createQueryLens, OPEN } = require('../host/querylens');
const { startBackend } = require('../host/backend');
const { createFakeVscode, memorySecrets } = require('./fake-vscode');

const CODE = `package shop;
public interface OrderRepository extends JpaRepository<Order, Long> {
  @Query("select o from Order o where o.status = :status")
  List<Order> withStatus(@Param("status") String status);

  @Modifying
  @Query("delete from Order o where o.status = :status")
  int clear(@Param("status") String status);

  @Query(value = "call tidy_up()", nativeQuery = true)
  void tidy();
}
`;

function lens(documents = []) {
  const fake = createFakeVscode(), { vscode } = fake, commands = new Map(), opened = []; let found;
  vscode.Range = class { constructor(line) { this.line = line; } };
  vscode.CodeLens = class { constructor(range, command) { Object.assign(this, { range, command }); } };
  vscode.languages = { registerCodeLensProvider: (selector, provider) => { found = { selector, provider }; return { dispose() {} }; } };
  vscode.commands.registerCommand = (id, fn) => { commands.set(id, fn); return { dispose() {} }; };
  vscode.workspace.textDocuments = documents;
  createQueryLens({ vscode, open: async (q) => opened.push(q) });
  return { ...fake, ...found, opened, pick: (l) => commands.get(OPEN)(...l.command.arguments) };
}
const document = (fake, text, isDirty = false) => ({ uri: fake.vscode.Uri.file('/code/OrderRepository.java'), isDirty, getText: () => text });

test('each query gets its links, above its annotations; one the app never runs gets none', () => {
  const l = lens(), links = l.provider.provideCodeLenses(document(l, CODE));
  assert.deepEqual(l.selector, { language: 'java', scheme: 'file' });
  assert.deepEqual(links.map((x) => [x.range.line, x.command.title]), [[2, '$(play) Run query'], [2, 'Show SQL'], [5, '$(play) Show rows it would delete'], [5, 'Show SQL']]);
  assert.deepEqual(l.provider.provideCodeLenses(document(l, 'class Order {}')), []);
});

test('what is picked is opened as the editor has it: its text only when it isn\'t saved', async () => {
  const docs = [], l = lens(docs), doc = document(l, CODE); docs.push(doc);
  const links = l.provider.provideCodeLenses(doc);
  await l.pick(links[0]); doc.isDirty = true; await l.pick(links[3]);
  assert.deepEqual(l.opened, [{ file: path.resolve('/code/OrderRepository.java'), line: 3, text: null, show: '' }, { file: path.resolve('/code/OrderRepository.java'), line: 7, text: CODE, show: 'sql' }]);
});

test('the app\'s tab opens beside the file; one that is in sight stays where it is', async () => {
  const fake = createFakeVscode(), dir = fs.mkdtempSync(path.join(os.tmpdir(), 'awv-query-'));
  const backend = await startBackend(fake.vscode, { userDataDir: dir, secrets: memorySecrets(), extensionPath: path.join(__dirname, '..') });
  try {
    const query = { file: '/code/A.java', line: 3, text: null, show: '' }; backend.openQuery(query);
    const [panel] = fake.panels; assert.equal(panel.showOptions.viewColumn, fake.vscode.ViewColumn.Beside);
    panel.send({ type: 'ready' }); assert.deepEqual(panel.posted.find((m) => m.type === 'query'), { type: 'query', query });
    const columns = []; panel.reveal = (column) => columns.push(column);
    backend.openQuery(query); panel.visible = false; backend.openQuery(query);
    assert.deepEqual([columns, fake.panels.length], [[undefined, fake.vscode.ViewColumn.Beside], 1]);
  } finally { await backend.stop(); fs.rmSync(dir, { recursive: true, force: true }); }
});
