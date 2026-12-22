import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { tmp } from './helpers.mjs';
import { groupErrors, linesOf, searchSources, searchText, titleOf } from '../logs/src/scan.mjs';

export const LOG = ['2026-01-02 10:00:00 INFO  c.e.App : started',
  ...[41, 42].flatMap((id) => [`2026-01-02 10:00:${id} ERROR c.e.Orders : order ${id} failed`, 'java.lang.IllegalStateException: no stock for 7', '\tat org.springframework.Foo.bar(Foo.java:1)', '\tat com.example.Orders.place(Orders.java:88)']),
  '2026-01-02 10:01:00 ERROR c.e.Mail : timeout after 30 ms', '2026-01-02 10:01:01 INFO  c.e.App : PAYMENT_LOST'].join('\n');
test('errors are grouped by cause and point at their lines', async () => {
  const r = await groupErrors(LOG.split('\n'), { idPattern: 'order (\\d+)', patterns: ['payment_lost'] });
  assert.equal(r.total, 3); assert.equal(r.lines, 11);
  const [g] = r.groups;
  assert.equal(titleOf(g), 'IllegalStateException');
  assert.deepEqual([g.count, g.where, g.first.at, g.last.at, g.ids], [2, 'com.example.Orders.place', 2, 6, ['41', '42']]);
  await assert.rejects(groupErrors(['x'], { idPattern: '(' }), /record id pattern/);
});
test('a file is read plain or compressed; a missing or damaged one is an error', async (t) => {
  const dir = tmp(t), file = path.join(dir, 'a.log'), gz = path.join(dir, 'a.log.gz'), bad = path.join(dir, 'b.log.gz');
  fs.writeFileSync(file, LOG); fs.writeFileSync(gz, zlib.gzipSync(LOG)); fs.writeFileSync(bad, 'not gzip');
  for (const f of [file, gz]) assert.equal((await groupErrors(linesOf(f))).total, 2);
  await assert.rejects(groupErrors(linesOf(path.join(dir, 'none.log'))), /ENOENT/);
  await assert.rejects(groupErrors(linesOf(bad)), /header/);
  const res = await searchSources([{ name: 'here', type: 'file', path: path.join(dir, 'a.*') }, { name: 'bad', type: 'ssh', ssh: { host: '-oProxyCommand=x', paths: '/a' } }], { pattern: 'ORDER 42', ignoreCase: true, context: 1 });
  assert.equal(res[0].hits.length, 2); assert.match(res[1].error, /can't start with/);
  assert.match(searchText(res, 'ORDER 42'), />\s+6 {2}.*order 42 failed/);
});
