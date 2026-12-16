'use strict';
// Text as sound (host/audiomodem.js): the same bytes as audiomodem.py (test/fixtures/audiomodem.json was made
// with it), Reed-Solomon repair, and messages that survive a noisy, echoing, drifting channel.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const am = require('../host/audiomodem');
const fixture = require('./fixtures/audiomodem.json');

// Seeded randomness, so a failure can be replayed.
function rng(seed) {
  let a = seed >>> 0;
  const next = () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  const normal = () => Math.sqrt(-2 * Math.log(1 - next())) * Math.cos(2 * Math.PI * next());
  return { next, normal, int: (lo, hi) => lo + Math.floor(next() * (hi - lo)) };
}

// audiomodem.py's self-test channel: a delay, 80 ppm clock drift, quieter, two echoes, noise.
function channel(x, r, { burst } = {}) {
  const pre = r.int(100, 9000), padded = new Float64Array(pre + x.length + am.SR / 2);
  padded.set(x, pre);
  const n = Math.floor((padded.length - 1) / 1.00008);
  const y = new Float64Array(n);
  for (let i = 0; i < n; i++) { const t = i * 1.00008, k = Math.floor(t), f = t - k; y[i] = 0.3 * (padded[k] * (1 - f) + padded[k + 1] * f); }
  const z = Float64Array.from(y);
  for (const [delay, g] of [[0.003, 0.12], [0.017, 0.06]]) { const k = Math.trunc(delay * am.SR); for (let i = k; i < n; i++) z[i] += (g / 0.3) * y[i - k]; }
  for (let i = 0; i < n; i++) z[i] += 0.08 * r.normal();
  if (burst) for (let i = burst[0]; i < Math.min(n, burst[1]); i++) z[i] = 0.5 * r.normal();
  return z;
}

test('Reed-Solomon codes and packets are byte for byte audiomodem.py\'s (reedsolo)', () => {
  for (const { nsym, msg, enc } of fixture.rs) assert.equal(Buffer.from(am.rsEncode(Buffer.from(msg, 'hex'), nsym)).toString('hex'), enc, `nsym ${nsym}, ${msg.length / 2} bytes`);
  for (const { h: [type, mid, seq, total, length], p, enc } of fixture.packets) {
    assert.equal(am.encodePacket({ type, mid, seq, total, length }, Buffer.from(p, 'hex')).toString('hex'), enc);
  }
});

test('the WAV for a message is the one audiomodem.py\'s encode writes', () => {
  const { text, baud, mid, sha256 } = fixture.wav;
  const wav = am.writeWav(am.encodeMessage(Buffer.from(text), { baud, mid }));
  assert.equal(crypto.createHash('sha256').update(wav).digest('hex'), sha256);
});

test('Reed-Solomon repairs up to nsym/2 damaged bytes, and a CRC catches what it can\'t', () => {
  const r = rng(1);
  for (const nsym of [8, 16]) {
    for (let trial = 0; trial < 200; trial++) {
      const msg = Buffer.from(Array.from({ length: r.int(1, 80) }, () => r.int(0, 256)));
      const block = Buffer.from(am.rsEncode(msg, nsym));
      const errors = r.int(0, nsym / 2 + 1);
      const where = new Set();
      while (where.size < errors) where.add(r.int(0, block.length));
      for (const i of where) block[i] ^= r.int(1, 256);
      assert.deepEqual(Buffer.from(am.rsDecode(block, nsym)), msg, `nsym ${nsym}, ${errors} errors`);
    }
  }
  // More damage than it can repair: repair() gives null, never wrong data.
  const data = Buffer.from('header bytes');
  const crc = Buffer.alloc(4); crc.writeUInt32BE(am.crc32(data));
  for (let trial = 0; trial < 300; trial++) {
    const block = Buffer.from(am.rsEncode(Buffer.concat([data, crc]), 8));
    for (let k = 0; k < 5 + r.int(0, 6); k++) block[r.int(0, block.length)] ^= r.int(1, 256);
    const got = am.repair(8, block);
    assert.ok(got === null || got.equals(data));
  }
});

test('a message survives noise, echoes and clock drift, compressed or not, at several speeds', () => {
  const r = rng(2);
  const text = Buffer.from(`Hello over sound! Accents: café, naïve. Emoji: 🎵🔊. 日本語. ${crypto.randomBytes(100).toString('hex')}`);
  for (const baud of [100, 400]) {
    const got = am.decodeMessage(channel(am.encodeMessage(text, { baud }), r), { baud });
    assert.equal(got.ok, true, got.error);
    assert.deepEqual(got.data, text);
    assert.equal(got.baud, baud);
  }
  const short = Buffer.from('ok');
  assert.deepEqual(am.decodeMessage(channel(am.encodeMessage(short, { baud: 200 }), r)).data, short, 'too short to compress');
});

test('decoding tries the other speeds when the given one finds nothing', () => {
  const got = am.decodeMessage(am.encodeMessage(Buffer.from('fast'), { baud: 400 }), { baud: 50 });
  assert.equal(got.ok, true, got.error);
  assert.equal(got.baud, 400);
});

test('a ruined packet: which are missing; silence: no message', () => {
  const r = rng(3);
  const x = am.encodeMessage(Buffer.from('A message long enough to need more than one data packet, so that one of them can go missing.'), { baud: 400, mid: 7 });
  const at = Math.floor(x.length * 0.6);
  const got = am.decodeMessage(channel(x, r, { burst: [at, at + am.SR] }), { baud: 400 });
  assert.equal(got.ok, false);
  assert.match(got.error, /^Missing packets at 400 baud: [\d, ]+ of \d+$/);
  assert.deepEqual(am.decodeMessage(new Float64Array(am.SR)), { ok: false, error: 'No message start found' });
});

test('a message whose packets all arrive but don\'t match its SHA-256 is not verified', () => {
  const rec = new am.Receiver();
  const { packets } = am.buildMessage(Buffer.from('tamper with me'), 9);
  const [h0, meta] = packets[0];
  const bad = Buffer.from(meta); bad[10] ^= 1;
  assert.equal(rec.handle(h0, bad).type, am.ACK);
  assert.equal(rec.handle(...packets[1]).type, am.FAIL);
  assert.equal(rec.result, null);
  assert.equal(rec.handle({ ...packets[1][0] }, null).type, am.FAIL, 'a damaged repeat of a packet it has: its status');
  assert.equal(new am.Receiver().handle(packets[1][0], null).type, am.NACK, 'a damaged packet it hasn\'t: NACK');
});

// A 16-bit WAV with the given rate and channels (each channel the same signal), plus optional extra chunks.
function wav(x, { rate = am.SR, channels = 1, extensible = false, dataSize, before = Buffer.alloc(0) } = {}) {
  const fmt = Buffer.alloc(extensible ? 40 : 16);
  fmt.writeUInt16LE(extensible ? 0xfffe : 1, 0); fmt.writeUInt16LE(channels, 2); fmt.writeUInt32LE(rate, 4);
  fmt.writeUInt32LE(rate * channels * 2, 8); fmt.writeUInt16LE(channels * 2, 12); fmt.writeUInt16LE(16, 14);
  if (extensible) { fmt.writeUInt16LE(22, 16); fmt.writeUInt16LE(16, 18); fmt.writeUInt16LE(1, 24); }
  const data = Buffer.alloc(x.length * channels * 2);
  for (let i = 0; i < x.length; i++) for (let c = 0; c < channels; c++) data.writeInt16LE(Math.trunc(x[i] * 32767), (i * channels + c) * 2);
  const chunk = (id, body, size = body.length) => { const h = Buffer.alloc(8); h.write(id, 0); h.writeUInt32LE(size, 4); return Buffer.concat([h, body, body.length & 1 ? Buffer.alloc(1) : Buffer.alloc(0)]); };
  const body = Buffer.concat([Buffer.from('WAVE'), before, chunk('fmt ', fmt), chunk('data', data, dataSize ?? data.length)]);
  const riff = Buffer.alloc(8); riff.write('RIFF', 0); riff.writeUInt32LE(body.length, 4);
  return Buffer.concat([riff, body]);
}

test('WAV files: stereo, other sample rates, extensible format, extra chunks and a cut-off recording all decode', () => {
  const text = Buffer.from('from a recording');
  const x = am.encodeMessage(text, { baud: 200 });
  const resampled = (rate) => Float64Array.from({ length: Math.floor(x.length * rate / am.SR) }, (_, i) => x[Math.min(x.length - 1, Math.round(i * am.SR / rate))]);
  for (const [name, file] of [
    ['stereo, LIST chunk', wav(x, { channels: 2, before: Buffer.concat([Buffer.from('LIST'), Buffer.from([3, 0, 0, 0]), Buffer.from('abc'), Buffer.alloc(1)]) })],
    ['extensible', wav(x, { extensible: true })],
    ['data size never written', wav(x, { dataSize: 0 })],
    ['44.1 kHz', wav(resampled(44100), { rate: 44100 })],
  ]) {
    const got = am.decodeMessage(am.readWav(file), { baud: 200 });
    assert.equal(got.ok, true, `${name}: ${got.error}`);
    assert.deepEqual(got.data, text, name);
  }
  assert.throws(() => am.readWav(Buffer.from('not a wav at all')), /Not a WAV file/);
  const float = wav([0]); float.writeUInt16LE(3, 20);
  assert.throws(() => am.readWav(float), /16-bit PCM/);
});

test('no chirp at the first speed: the others aren\'t tried, so a long recording with no message is quick', () => {
  const x = new Float64Array(am.SR * 60);
  const r = rng(4);
  for (let i = 0; i < x.length; i++) x[i] = 0.1 * r.normal();
  const t = Date.now();
  assert.deepEqual(am.decodeMessage(x), { ok: false, error: 'No message start found' });
  assert.ok(Date.now() - t < 4000, `${Date.now() - t} ms for one minute of noise`);
});

test('a speed audiomodem doesn\'t have is taken as 100', () => {
  const got = am.decodeMessage(am.encodeMessage(Buffer.from('any speed'), { baud: 100 }), { baud: 300 });
  assert.equal(got.ok, true, got.error);
  assert.equal(got.baud, 100);
});

test('a packet outside its message (seq past the total, or another total) is ignored, not reassembled', () => {
  const rec = new am.Receiver();
  const { packets } = am.buildMessage(Buffer.from('three packets? no, two'), 11);
  rec.handle(...packets[0]);
  assert.equal(rec.handle({ ...packets[1][0], seq: 5 }, packets[1][1]), null, 'seq past the total');
  assert.equal(rec.handle({ ...packets[1][0], total: 9 }, packets[1][1]), null, 'another total');
  assert.equal(rec.status, null);
  assert.deepEqual(rec.missing(), [1]);
  assert.equal(rec.handle(...packets[1]).type, am.DONE);
});
