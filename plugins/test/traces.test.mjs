import test from 'node:test';
import assert from 'node:assert/strict';
import otel from 'api-workbench/main/otel.js';
import { traceHtml } from '../traces/src/waterfall.mjs';
const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');

export const EXPORT = { resourceSpans: [{ resource: { attributes: [{ key: 'service.name', value: { stringValue: 'shop' } }] }, scopeSpans: [{ spans: [
  { traceId: 'a'.repeat(32), spanId: 'b'.repeat(16), name: 'GET /orders', kind: 2, startTimeUnixNano: '1700000000000000000', endTimeUnixNano: '1700000000200000000' },
  { traceId: 'a'.repeat(32), spanId: 'c'.repeat(16), parentSpanId: 'b'.repeat(16), name: 'q', kind: 3, startTimeUnixNano: '1700000000050000000', endTimeUnixNano: '1700000000150000000', status: { code: 2, message: '<b>boom' },
    attributes: [{ key: 'db.system', value: { stringValue: 'postgresql' } }, { key: 'db.statement', value: { stringValue: 'SELECT <x>' } }] }] }] }] };
test('spans sent to the receiver come out as an escaped waterfall', async (t) => {
  const ports = await otel.start({ httpPort: 0, grpcPort: 0 }); t.after(() => otel.stop());
  assert.ok(ports.grpc > 0, ports.grpcError);
  const res = await fetch(`http://127.0.0.1:${ports.http}/v1/traces`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(EXPORT) });
  assert.equal(res.status, 200);
  const html = traceHtml(otel.trace('A'.repeat(32)), 'c'.repeat(16), esc);
  assert.match(html, /2 spans · 200 ms/); assert.match(html, /1 failed/); assert.match(html, /postgresql: SELECT &lt;x>/); assert.match(html, /&lt;b>boom/);
  assert.ok(!html.includes('<x>'));
});
