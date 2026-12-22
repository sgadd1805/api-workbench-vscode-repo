import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { call, cleanBase, setLevel, handlerSource, methodLine, healthRows } from '../actuator/src/client.mjs';

test('addresses are tidied, and ones that can\'t be used refused', () => {
  assert.equal(cleanBase(' http://localhost:8080/ '), 'http://localhost:8080/actuator');
  assert.equal(cleanBase('https://x.test/manage/'), 'https://x.test/manage');
  for (const bad of ['localhost', 'file:///x', 'http://u:p@x.test']) assert.throws(() => cleanBase(bad));
});
test('endpoints are read, a DOWN health included, and log levels put back', async (t) => {
  const posts = [];
  const server = http.createServer((req, res) => {
    let body = ''; req.on('data', (d) => (body += d)).on('end', () => {
      if (req.headers.authorization !== 'Bearer t') { res.writeHead(401); return res.end(); }
      if (req.url === '/actuator/health') { res.writeHead(503); return res.end('{"status":"DOWN","components":{"db":{"status":"DOWN"}}}'); }
      if (req.method === 'POST') { posts.push([req.url, JSON.parse(body).configuredLevel]); res.writeHead(204); return res.end(); }
      if (req.url === '/actuator/away') { res.writeHead(302, { Location: 'http://127.0.0.1:1/' }); return res.end(); }
      res.writeHead(404); res.end();
    });
  }).listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r)); t.after(() => { server.closeAllConnections(); server.close(); });
  const base = `http://127.0.0.1:${server.address().port}/actuator`, o = { authorization: 'Bearer t' };
  assert.equal(healthRows(await call(base, 'health', o))[1].status, 'DOWN');
  await assert.rejects(call(base, 'health'), /needs a sign-in/); await assert.rejects(call(base, 'away', o), /302/);
  await assert.rejects(call(base, 'env', o), /exposure\.include/); await assert.rejects(call('http://127.0.0.1:1/actuator', 'env'), /Can't reach/);
  let changed = await setLevel(base, 'com.a', 'DEBUG', null, {}, o); changed = await setLevel(base, 'com.a', 'TRACE', 'DEBUG', changed, o);
  assert.deepEqual(changed, { 'com.a': null });
  assert.deepEqual(await setLevel(base, 'com.a', null, 'TRACE', changed, o), {});
  assert.deepEqual(posts.map((p) => p[1]), ['DEBUG', 'TRACE', null]);
});
test('a handler leads to its method in the source', () => {
  assert.deepEqual(handlerSource('com.example.Pets$Inner#list(Long)'), { type: 'Pets', folder: 'com/example', method: 'list' });
  assert.equal(handlerSource("Actuator web endpoint 'health'"), null);
  assert.equal(methodLine('class A {\n  // list (x)\n  void b() { var x = list(1); }\n    return list(2);\n  public List<Pet> list(Long id) {', 'list'), 4);
});
