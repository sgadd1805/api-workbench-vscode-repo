import test from 'node:test';
import assert from 'node:assert/strict';
import { startPostgres } from '../node_modules/api-workbench/test/fixtures/postgres.mjs';
import { statements, statementAt, runQuery, testConnection, missingVariable, toCsv, toJson, compareResults } from '../postgres/src/sql.mjs';

test('statements are split outside quotes and comments', () => {
  const sql = `-- one; not here\nSELECT ';' AS a;\n\nSELECT $x$ ; $x$, "b;c" /* ; */ FROM t;\n;\nSELECT 3`;
  assert.deepEqual(statements(sql).map((s) => s.text), [`SELECT ';' AS a`, 'SELECT $x$ ; $x$, "b;c" /* ; */ FROM t', 'SELECT 3']);
  assert.match(statementAt(sql, sql.indexOf(';\n\n') + 1).text, /AS a$/);
  assert.equal(statementAt(sql, sql.length).text, 'SELECT 3');
  assert.equal(statementAt(' -- nothing', 3), null);
});
test('queries run, writes don\'t, and results compare', async (t) => {
  const pg = await startPostgres(); t.after(pg.stop);
  const { connection } = pg, run = (sql, vars) => runQuery({ connection, sql, vars, limit: 100 });
  assert.equal((await testConnection({ connection })).identity.schema, 'aw_test');
  const before = await run('SELECT id, status, note FROM job ORDER BY id');
  assert.ok(before.ok, before.error);
  assert.equal(toCsv(before), 'id,status,note\r\n1,N,a\r\n2,N,""\r\n3,P,\r\n');
  assert.equal(JSON.parse(toJson(before))[2].note, null);
  assert.equal(missingVariable((await run('SELECT {{who}}')).error), 'who');
  assert.equal((await run('SELECT {{who}}::text', { who: "x'; DROP" })).rows[0][0], "x'; DROP");
  for (const sql of ['DELETE FROM job', 'WITH d AS (DELETE FROM job RETURNING 1) SELECT * FROM d', "SELECT nextval('seq')", 'SELECT 1; DELETE FROM job']) assert.equal((await run(sql)).ok, false, sql);
  await pg.admin("UPDATE aw_test.job SET status = 'D' WHERE id = 1; DELETE FROM aw_test.job WHERE id = 3");
  const r = compareResults(before, await run('SELECT id, status, note FROM job ORDER BY id'), ['id']);
  assert.deepEqual([r.counts.changed, r.counts.removed, r.changed[0].cells[0].after], [1, 1, 'D']);
  assert.throws(() => compareResults(before, before, ['status']), /More than one row/);
  assert.throws(() => compareResults({ ...before, truncated: true }, before, ['id']), /cut off/);
});
test('two columns of the same name both survive as JSON', () => assert.deepEqual(JSON.parse(toJson({ columns: ['a', 'a'], rows: [['1', '2']] })), [{ a: '1', a_2: '2' }]));
