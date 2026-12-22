import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import tls from 'node:tls';
import path from 'node:path';
import { tmp } from './helpers.mjs';
import { createProxy, createTraffic, loadCa, exchangeText, exchangeCurl, serveRecorded, parsePaused, pausedText } from '../proxy/src/traffic.mjs';

const listen = (s) => new Promise((r) => s.listen(0, '127.0.0.1', () => r(s.address().port)));
const send = (port, url, { method = 'GET', body } = {}) => new Promise((resolve, reject) => {
  const req = http.request({ host: '127.0.0.1', port, method, path: url, headers: { host: new URL(url).host } }, (res) => { let s = ''; res.on('data', (d) => (s += d)).on('end', () => resolve({ status: res.statusCode, body: s })); });
  req.on('error', reject); req.end(body);
});
const until = async (fn) => { for (let i = 0; i < 200; i++) { if (fn()) return; await new Promise((r) => setTimeout(r, 10)); } throw new Error('timed out'); };

test('requests are recorded, edited at a breakpoint, and served again', async (t) => {
  const app = http.createServer((req, res) => { let s = ''; req.on('data', (d) => (s += d)).on('end', () => { res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify({ path: req.url, got: s })); }); });
  const port = await listen(app); t.after(() => { app.closeAllConnections(); app.close(); });
  const traffic = createTraffic(), paused = [];
  const proxy = createProxy({ port: 0, breakpoints: ['POST /orders'], onExchange: (x) => traffic.add(x), onPause: (p) => paused.push(p) });
  const at = await proxy.listen(); t.after(() => proxy.close());
  assert.equal((await send(at, `http://127.0.0.1:${port}/pets/7`)).status, 200);
  const waiting = send(at, `http://127.0.0.1:${port}/orders`, { method: 'POST', body: 'one' });
  await until(() => paused.length);
  const edited = JSON.parse(pausedText(paused[0])); edited.body = { n: 2 };
  proxy.resume(paused[0].id, { action: 'forward', request: parsePaused(JSON.stringify(edited)) });
  assert.equal(JSON.parse((await waiting).body).got, '{"n":2}');
  await until(() => traffic.list.length === 2);
  assert.match(exchangeText(traffic.list[0]), /edited at a breakpoint/);
  assert.match(exchangeCurl(traffic.list[0]), /^curl -X POST .*--data-raw '\{"n":2\}'$/s);
  assert.throws(() => parsePaused('{'), /valid JSON/); assert.throws(() => parsePaused('{"method":"GET","url":"file:///x"}'), /http/);
  const m = await serveRecorded(traffic.list, `127.0.0.1:${port}`); t.after(m.stop);
  assert.deepEqual(await (await fetch(`${m.url}/pets/99`)).json(), { path: '/pets/7', got: '' });
  await assert.rejects(serveRecorded(traffic.list, 'other'), /No responses/);
});
test('HTTPS is read with the local authority, whose key is stored sealed', async (t) => {
  const dir = path.join(tmp(t), 'ca'), seal = (s) => Buffer.from(s).toString('hex'), unseal = (s) => Buffer.from(s, 'hex').toString();
  const ca = await loadCa(dir, { seal, unseal });
  assert.ok(!fs.readFileSync(path.join(dir, 'ca.key'), 'utf8').includes('PRIVATE KEY'));
  assert.equal((await loadCa(dir, { seal, unseal })).certPem, ca.certPem);
  const leaf = ca.signer.contextFor('localhost');
  const app = https.createServer({ SNICallback: (_n, cb) => cb(null, leaf) }, (_q, res) => res.end('secret')); const port = await listen(app); t.after(() => { app.closeAllConnections(); app.close(); });
  const traffic = createTraffic(), proxy = createProxy({ port: 0, decryptHttps: true, signer: ca.signer, caPem: ca.certPem, insecureUpstream: true, onExchange: (x) => traffic.add(x) });
  const at = await proxy.listen(); t.after(() => proxy.close());
  const body = await new Promise((resolve, reject) => {
    http.request({ host: '127.0.0.1', port: at, method: 'CONNECT', path: `localhost:${port}` }).on('connect', (_r, socket) => {
      const s = tls.connect({ socket, servername: 'localhost', ca: ca.certPem }, () => s.write(`GET /x HTTP/1.1\r\nHost: localhost:${port}\r\nConnection: close\r\n\r\n`));
      let out = ''; s.on('data', (d) => (out += d)).on('end', () => resolve(out)).on('error', reject);
    }).on('error', reject).end();
  });
  assert.match(body, /secret/);
  await until(() => traffic.list.length); assert.equal(traffic.list[0].url, `https://localhost:${port}/x`);
});
