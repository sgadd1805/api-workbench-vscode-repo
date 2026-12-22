import test from 'node:test';
import assert from 'node:assert/strict';
import { TRANSFORMS, SNIPPETS, jwtReport, timestampForms, looksLikeTimestamp, jsonPath, compareJson, curlToCode, digest } from '../devtools/src/transforms.mjs';
const run = (id, s) => TRANSFORMS[id][1](s);

test('Base64 and URL text go both ways, and bad input is refused', () => {
  assert.equal(run('base64Decode', run('base64Encode', 'héllo ✓')), 'héllo ✓');
  assert.equal(run('base64UrlEncode', '??>>'), 'Pz8-Pg');
  assert.equal(run('base64Decode', 'Pz8-Pg'), '??>>');
  assert.equal(run('base64Decode', 'aGVs\nbG8='), 'hello');
  assert.throws(() => run('base64Decode', '/////w=='), /binary/);
  assert.throws(() => run('base64Decode', '%%%'), /isn't valid Base64/);
  assert.equal(run('urlDecode', run('urlEncode', 'a b&c=é')), 'a b&c=é');
  assert.throws(() => run('urlDecode', '%E0%A4%A'), /isn't valid URL/);
});
test('JSON: format, minify, sort, escape, and where it is wrong', () => {
  assert.equal(run('jsonMinify', '{ "b": 1,\n "a": [1, 2] }'), '{"b":1,"a":[1,2]}');
  assert.equal(run('jsonSortKeys', '{"b":1,"a":2}'), '{\n  "a": 2,\n  "b": 1\n}');
  assert.throws(() => run('jsonFormat', '{\n "a" 1}'), /line 2, column 6/);
  assert.equal(run('jsonUnescape', run('jsonEscape', 'a "b"\n')), 'a "b"\n');
});
test('XML is formatted with its declaration and comments kept; bad XML is refused', () => {
  assert.equal(run('xmlFormat', '<?xml version="1.0"?><!-- c --><a x="1&amp;2"><b>t</b><c/></a>'), '<?xml version="1.0"?>\n<!-- c -->\n<a x="1&amp;2">\n  <b>t</b>\n  <c/>\n</a>');
  for (const bad of ['<a><b></a>', '<a>', 'plain']) assert.throws(() => run('xmlFormat', bad), /isn't valid XML/, bad);
  assert.equal(globalThis.DOMParser, undefined);
});
test('JWT, timestamps, hashes', async () => {
  const part = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const r = jwtReport(`Bearer ${part({ alg: 'HS256' })}.${part({ sub: 'ann', exp: 1700000000 })}.x`, 1700000060000);
  assert.match(r.status, /^Expired 1 minute ago/); assert.equal(r.payload.sub, 'ann');
  assert.match(jwtReport(`${part({})}.${part({ exp: 1e300 })}.x`).times.exp, /not a valid/);
  assert.throws(() => jwtReport('nope'), /Not a JWT/);
  assert.equal(timestampForms('1700000000')[0][1], '2023-11-14T22:13:20.000Z');
  assert.throws(() => timestampForms('soon'), /isn't a date/);
  assert.deepEqual(['1700000000', '1700000000000', '1234', '9999999999'].map(looksLikeTimestamp), [true, true, false, false]);
  assert.equal((await digest('SHA-256', 'a')).hex, 'ca978112ca1bbdcafac231b39a23dc4da786eff8147c4e72b9807785afee48bb');
});
test('JSONPath, comparing and cURL', () => {
  assert.deepEqual(jsonPath('{"items":[{"id":1,"p":5},{"id":2,"p":20}]}', '$.items[?(@.p < 10)].id'), { count: 1, text: '1' });
  assert.deepEqual(compareJson('{"a":1,"b":2}', '{"b":3,"c":4}'), ['- $.a: 1', '~ $.b: 2 → 3', '+ $.c: 4']);
  assert.throws(() => compareJson('{}', 'x'), /clipboard isn't valid JSON/);
  const curl = `curl -u ann:pw -H 'Content-Type: application/json' -d '{"a":true}' https://x.test/y`;
  const py = curlToCode(curl, 'python');
  assert.match(py, /"POST"/); assert.match(py, /"a": True/); assert.match(py, /Basic YW5uOnB3/);
  for (const [id] of SNIPPETS) assert.ok(curlToCode(curl, id).includes('https://x.test/y'), id);
  assert.match(curlToCode('curl --data-binary @a.bin https://x.test', 'fetch'), /readFileSync\("a\.bin"\)/);
  assert.throws(() => curlToCode('wget x', 'fetch'), /cURL/);
});
