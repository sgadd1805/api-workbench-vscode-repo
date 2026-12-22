import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { tmp, git, SPEC } from './helpers.mjs';
import { createMocks, changesSince, revisions, report, lineOf } from '../openapi/src/specs.mjs';

test('a mock answers from the spec, remembers what is stored, fails on demand and follows edits', async (t) => {
  const file = path.join(tmp(t), 'openapi.yaml'); fs.writeFileSync(file, SPEC);
  const hits = [], mocks = createMocks((m, h) => hits.push(`${m.title} ${h.method} ${h.status}`)); t.after(() => mocks.stopAll());
  const m = await mocks.start(file);
  assert.match(m.url, /^http:\/\/127\.0\.0\.1:\d+\/api$/);
  assert.equal(await mocks.start(file), m);
  const post = await fetch(`${m.url}/pets`, { method: 'POST', body: '{"name":"Rex"}' }); assert.equal(post.status, 201);
  const { id } = await post.json();
  assert.equal((await (await fetch(`${m.url}/pets/${id}`)).json()).name, 'Rex');
  mocks.answer(file, 'GET /pets', '503'); assert.equal((await fetch(`${m.url}/pets`)).status, 503);
  mocks.answer(file, 'GET /pets', ''); assert.equal((await fetch(`${m.url}/pets`)).status, 200);
  mocks.configure(file, { faults: { failFirst: 1 } });
  assert.deepEqual([(await fetch(`${m.url}/pets`)).status, (await fetch(`${m.url}/pets`)).status], [503, 200]);
  mocks.configure(file, { faults: {} });
  fs.writeFileSync(file, SPEC.replaceAll('/pets', '/animals')); await mocks.reload(file);
  assert.equal((await fetch(`${m.url}/animals`)).status, 200); assert.equal((await fetch(`${m.url}/pets`)).status, 404);
  assert.ok(hits.includes('Pets POST 201'));
  await mocks.stop(file); await assert.rejects(fetch(m.url));
});
test('a port that is taken falls back to a free one', async (t) => {
  const dir = tmp(t), mocks = createMocks(); t.after(() => mocks.stopAll());
  const [a, b] = ['a.yaml', 'b.yaml'].map((n) => { const f = path.join(dir, n); fs.writeFileSync(f, SPEC); return f; });
  const first = await mocks.start(a), second = await mocks.start(b, { port: first.port });
  assert.notEqual(second.port, first.port);
});
test('changes since a commit, with a referenced file read from that commit', async (t) => {
  const dir = path.join(tmp(t), 'docs'); fs.mkdirSync(dir);
  const file = path.join(dir, 'api.yaml'), pet = path.join(dir, 'pet.yaml');
  const split = SPEC.replace(/\n    Pet: .*\n/, '\n    Pet: { $ref: \'./pet.yaml\' }\n');
  const schema = 'type: object\nrequired: [id]\nproperties:\n  id: { type: integer }\n  name: { type: string }\n';
  fs.writeFileSync(file, split); fs.writeFileSync(pet, schema);
  git(path.dirname(dir), 'init', '-q', '-b', 'main'); git(dir, 'add', '.'); git(dir, 'commit', '-qm', 'first | one');
  assert.equal((await changesSince(file, 'HEAD')).changes.length, 0);
  fs.writeFileSync(pet, schema.replace('  name: { type: string }\n', ''));
  const r = await changesSince(file, 'main');
  assert.ok(r.counts.breaking > 0); assert.match(report(r), /GET \/pets.*Field removed from the response/);
  const revs = await revisions(file);
  assert.equal(revs.commits[0].subject, 'first | one'); assert.equal(revs.refs[0].ref, 'main');
  await assert.rejects(changesSince(file, 'nope'), /doesn't know the revision "nope"/);
  await assert.rejects(changesSince(file, '--output=x'), /doesn't know/);
});
test('an operation is found in YAML and in JSON', () => {
  assert.equal(SPEC.split('\n')[lineOf(SPEC, 'POST /pets')].trim(), 'post:');
  assert.equal(SPEC.split('\n')[lineOf(SPEC, 'DELETE /pets')].trim(), '/pets:');
  const json = JSON.stringify({ paths: { '/a': { get: {} }, '/a/b': { get: {} } } }, null, 2);
  assert.equal(lineOf(json, 'GET /a/b'), 6);
  assert.equal(lineOf(SPEC, 'GET /none'), 0);
});
