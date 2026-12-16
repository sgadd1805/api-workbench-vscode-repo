'use strict';
// Text sent as sound, in audiomodem.py's format: its encode and decode (WAV files), in JavaScript so the
// extension needs no Python. Live send / receive (ACKs and retries over speaker and microphone) isn't here.
//   - A message is zlib-compressed when that makes it smaller and split into packets of up to 64 bytes.
//     Packet 0 holds its size and SHA-256, so a decoded message is verified exactly.
//   - Each packet is a chirp (1–4 kHz, marks its start), 16 training bits (level the two tones), then FSK
//     bits: 1800 Hz for 0, 2600 Hz for 1, at 50–400 baud.
//   - The header (type, message id, seq, total, length) and body each carry a CRC-32 and a Reed-Solomon code
//     (GF(256), 0x11d, as Python's reedsolo): up to 4 damaged header bytes and 8 body bytes are repaired.
// Same samples as the Python for the same message and id: a WAV from one decodes in the other.
const crypto = require('crypto');
const zlib = require('zlib');

const SR = 48000;
const F0 = 1800, F1 = 2600;
const PAYLOAD = 64;
const DATA = 1, ACK = 2, NACK = 3, DONE = 4, FAIL = 5;
const THRESHOLD = 0.30; // chirp detection: normalised correlation above this
const LEAD = Math.trunc(0.4 * SR), TAIL = Math.trunc(0.1 * SR), GAP = Math.trunc(0.05 * SR);
const TRAIN = Uint8Array.from({ length: 16 }, (_, i) => (i % 2 === 0 ? 1 : 0));
const HDR_SIZE = 8, META_SIZE = 37; // >BHHHB, >BI32s
const HDR_BYTES = HDR_SIZE + 4 + 8, BODY_EXTRA = 4 + 16;
const BAUDS = [50, 100, 200, 400];
const CHUNK = 4800; // decode feeds the demodulator this many samples at a time, as the Python does

// ---------- GF(256) and Reed-Solomon (reedsolo's RSCodec(nsym): prim 0x11d, generator 2, fcr 0) ----------
const EXP = new Uint8Array(512), LOG = new Uint8Array(256);
{
  let x = 1;
  for (let i = 0; i < 255; i++) { EXP[i] = x; LOG[x] = i; x <<= 1; if (x & 0x100) x ^= 0x11d; }
  for (let i = 255; i < 512; i++) EXP[i] = EXP[i - 255];
}
const mul = (x, y) => (x && y ? EXP[LOG[x] + LOG[y]] : 0);
const div = (x, y) => { if (!y) throw new Error('division by zero'); return x ? EXP[(LOG[x] + 255 - LOG[y]) % 255] : 0; };
const pow = (x, p) => EXP[(((LOG[x] * p) % 255) + 255) % 255];
const inv = (x) => EXP[255 - LOG[x]];
const scale = (p, x) => p.map((c) => mul(c, x));
function add(p, q) {
  const r = new Array(Math.max(p.length, q.length)).fill(0);
  for (let i = 0; i < p.length; i++) r[i + r.length - p.length] = p[i];
  for (let i = 0; i < q.length; i++) r[i + r.length - q.length] ^= q[i];
  return r;
}
function polyMul(p, q) {
  const r = new Array(p.length + q.length - 1).fill(0);
  for (let j = 0; j < q.length; j++) for (let i = 0; i < p.length; i++) r[i + j] ^= mul(p[i], q[j]);
  return r;
}
function evalPoly(p, x) { let y = p[0]; for (let i = 1; i < p.length; i++) y = mul(y, x) ^ p[i]; return y; }

const generators = new Map();
function generator(nsym) {
  if (!generators.has(nsym)) { let g = [1]; for (let i = 0; i < nsym; i++) g = polyMul(g, [1, pow(2, i)]); generators.set(nsym, g); }
  return generators.get(nsym);
}

// msg followed by nsym check bytes.
function rsEncode(msg, nsym) {
  if (msg.length + nsym > 255) throw new Error('Reed-Solomon block too long');
  const gen = generator(nsym);
  const out = new Uint8Array(msg.length + nsym);
  out.set(msg);
  for (let i = 0; i < msg.length; i++) {
    const coef = out[i];
    if (coef) for (let j = 1; j < gen.length; j++) out[i + j] ^= mul(gen[j], coef);
  }
  out.set(msg);
  return out;
}

const syndromes = (msg, nsym) => Array.from({ length: nsym }, (_, i) => evalPoly(msg, pow(2, i)));

// → the message with up to nsym/2 damaged bytes repaired; throws when it can't be.
function rsDecode(block, nsym) {
  if (block.length > 255 || block.length < nsym) throw new Error('Reed-Solomon block of the wrong size');
  const msg = Array.from(block);
  const synd = syndromes(msg, nsym);
  if (synd.every((s) => s === 0)) return Uint8Array.from(msg.slice(0, msg.length - nsym));

  // Berlekamp-Massey: the error locator.
  let loc = [1], old = [1];
  for (let i = 0; i < nsym; i++) {
    let delta = synd[i];
    for (let j = 1; j < loc.length; j++) delta ^= mul(loc[loc.length - 1 - j], synd[i - j]);
    old = [...old, 0];
    if (delta) {
      if (old.length > loc.length) { const next = scale(old, delta); old = scale(loc, inv(delta)); loc = next; }
      loc = add(loc, scale(old, delta));
    }
  }
  while (loc.length && loc[0] === 0) loc.shift();
  const errs = loc.length - 1;
  if (errs * 2 > nsym) throw new Error('Too many errors to correct');

  // Chien search: where they are.
  const rev = [...loc].reverse(), n = msg.length, pos = [];
  for (let i = 0; i < n; i++) if (evalPoly(rev, pow(2, i)) === 0) pos.push(n - 1 - i);
  if (pos.length !== errs) throw new Error('Could not locate the errors');

  // Forney: their values.
  const coefPos = pos.map((p) => n - 1 - p);
  let errLoc = [1];
  for (const c of coefPos) errLoc = polyMul(errLoc, add([1], [pow(2, c), 0]));
  const prod = polyMul([...[0, ...synd]].reverse(), errLoc);
  const evaluator = prod.slice(prod.length - errLoc.length);
  const X = coefPos.map((c) => pow(2, c));
  for (let i = 0; i < X.length; i++) {
    const xInv = inv(X[i]);
    let prime = 1;
    for (let j = 0; j < X.length; j++) if (j !== i) prime = mul(prime, 1 ^ mul(xInv, X[j]));
    if (!prime) throw new Error('Could not find the error magnitude');
    msg[pos[i]] ^= div(mul(X[i], evalPoly(evaluator, xInv)), prime);
  }
  if (syndromes(msg, nsym).some((s) => s !== 0)) throw new Error('Could not correct the message');
  return Uint8Array.from(msg.slice(0, n - nsym));
}

// ---------- packets <-> bytes ----------
const CRC_TABLE = Uint32Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
function crc32(buf) { let c = 0xffffffff; for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; }
const crc = (b) => { const o = Buffer.alloc(4); o.writeUInt32BE(crc32(b)); return o; };

function packHeader(h) {
  const b = Buffer.alloc(HDR_SIZE);
  b[0] = h.type; b.writeUInt16BE(h.mid, 1); b.writeUInt16BE(h.seq, 3); b.writeUInt16BE(h.total, 5); b[7] = h.length;
  return b;
}
const unpackHeader = (b) => ({ type: b[0], mid: b.readUInt16BE(1), seq: b.readUInt16BE(3), total: b.readUInt16BE(5), length: b[7] });

function encodePacket(h, payload = Buffer.alloc(0)) {
  const raw = packHeader(h);
  const head = rsEncode(Buffer.concat([raw, crc(raw)]), 8);
  if (!payload.length) return Buffer.from(head);
  return Buffer.concat([head, rsEncode(Buffer.concat([payload, crc(Buffer.concat([raw, payload]))]), 16)]);
}

// Repairs a block and checks its CRC (over prefix + data). → the data, or null if damaged.
function repair(nsym, block, prefix = Buffer.alloc(0)) {
  let d;
  try { d = Buffer.from(rsDecode(block, nsym)); } catch { return null; }
  const data = d.subarray(0, d.length - 4);
  return crc(Buffer.concat([prefix, data])).equals(d.subarray(d.length - 4)) ? data : null;
}

// → { mid, packets: [[header, payload], …] }. Packet 0 is the metadata: compressed flag, size, SHA-256.
function buildMessage(data, mid = crypto.randomInt(65536)) {
  data = Buffer.from(data);
  const packed = zlib.deflateSync(data, { level: 9 });
  const flag = packed.length < data.length;
  const body = flag ? packed : data;
  const meta = Buffer.alloc(META_SIZE);
  meta[0] = flag ? 1 : 0;
  meta.writeUInt32BE(data.length, 1);
  crypto.createHash('sha256').update(data).digest().copy(meta, 5);
  const parts = [meta];
  for (let i = 0; i < body.length; i += PAYLOAD) parts.push(body.subarray(i, i + PAYLOAD));
  if (parts.length > 65535) throw new Error('The message is too large to send as sound');
  return { mid, packets: parts.map((p, seq) => [{ type: DATA, mid, seq, total: parts.length, length: p.length }, p]) };
}

// ---------- modulation ----------
function fade(x, seconds = 0.002) {
  const n = Math.trunc(seconds * SR);
  for (let k = 0; k < n; k++) {
    const r = 0.5 - 0.5 * Math.cos(Math.PI * k / n);
    x[k] *= r;
    x[x.length - 1 - k] *= r;
  }
  return x;
}

function makeChirp(seconds = 0.1, lo = 1000, hi = 4000) {
  const x = new Float64Array(Math.trunc(seconds * SR));
  for (let k = 0; k < x.length; k++) { const t = k / SR; x[k] = Math.sin(2 * Math.PI * (lo * t + (hi - lo) * t ** 2 / (2 * seconds))); }
  return fade(x);
}
const CHIRP = makeChirp();
const CL = CHIRP.length;
const CHIRP_NORM = Math.sqrt(CHIRP.reduce((s, v) => s + v * v, 0));

class Modem {
  constructor(baud) {
    if (!BAUDS.includes(baud)) throw new Error(`Baud must be one of ${BAUDS.join(', ')}`);
    this.baud = baud;
    const n = this.n = Math.floor(SR / baud);
    // Skip the start of each bit, where echoes of the previous bit are strongest.
    this.w0 = Math.trunc(0.15 * n); this.w1 = Math.trunc(0.95 * n);
    this.ref = [F0, F1].map((f) => {
      const len = this.w1 - this.w0, cos = new Float64Array(len), sin = new Float64Array(len);
      for (let k = 0; k < len; k++) { const a = 2 * Math.PI * ((this.w0 + k) / SR) * f; cos[k] = Math.cos(a); sin[k] = Math.sin(a); }
      return { cos, sin };
    });
  }

  // One packet as sound: silence, chirp, gap, training bits and data bits, silence. → Float32Array
  wave(h, payload) {
    const bytes = encodePacket(h, payload);
    const bits = [...TRAIN];
    for (const b of bytes) for (let i = 7; i >= 0; i--) bits.push((b >> i) & 1);
    const n = this.n, tones = new Float64Array(bits.length * n);
    let phase = 0; // cumulative sum of the frequencies, as integers: exact, as numpy's cumsum
    for (let i = 0; i < bits.length; i++) {
      const f = bits[i] ? F1 : F0;
      for (let k = 0; k < n; k++) { phase += f; tones[i * n + k] = Math.sin(2 * Math.PI * phase / SR); }
    }
    fade(tones);
    const out = new Float32Array(LEAD + CL + GAP + tones.length + TAIL);
    for (let k = 0; k < CL; k++) out[LEAD + k] = 0.6 * CHIRP[k];
    const at = LEAD + CL + GAP;
    for (let k = 0; k < tones.length; k++) out[at + k] = 0.6 * tones[k];
    return out;
  }

  // Each bit's strength at the two tones. → Float64Array [bit0·F0, bit0·F1, bit1·F0, …]
  strengths(x, nbits) {
    const s = new Float64Array(nbits * 2), { n, w0 } = this;
    for (let b = 0; b < nbits; b++) {
      for (let t = 0; t < 2; t++) {
        const { cos, sin } = this.ref[t];
        let re = 0, im = 0;
        const base = b * n + w0;
        for (let k = 0; k < cos.length; k++) { const v = x[base + k]; re += v * cos[k]; im -= v * sin[k]; }
        s[b * 2 + t] = Math.hypot(re, im) || 0;
      }
    }
    return s;
  }
}

// ---------- FFT, for finding chirps ----------
const twiddles = new Map();
function fft(re, im, inverse) {
  const n = re.length;
  if (!twiddles.has(n)) {
    const c = new Float64Array(n / 2), s = new Float64Array(n / 2);
    for (let k = 0; k < n / 2; k++) { c[k] = Math.cos(2 * Math.PI * k / n); s[k] = Math.sin(2 * Math.PI * k / n); }
    twiddles.set(n, { c, s });
  }
  const { c, s } = twiddles.get(n);
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) { [re[i], re[j]] = [re[j], re[i]]; [im[i], im[j]] = [im[j], im[i]]; }
  }
  const sign = inverse ? 1 : -1;
  for (let size = 2; size <= n; size <<= 1) {
    const half = size >> 1, step = n / size;
    for (let start = 0; start < n; start += size) {
      for (let k = 0; k < half; k++) {
        const wr = c[k * step], wi = sign * s[k * step];
        const a = start + k, b = a + half;
        const tr = re[b] * wr - im[b] * wi, ti = re[b] * wi + im[b] * wr;
        re[b] = re[a] - tr; im[b] = im[a] - ti; re[a] += tr; im[a] += ti;
      }
    }
  }
  if (inverse) for (let i = 0; i < n; i++) { re[i] /= n; im[i] /= n; }
}

const chirpSpectra = new Map();
function chirpSpectrum(n) {
  if (!chirpSpectra.has(n)) { const re = new Float64Array(n), im = new Float64Array(n); re.set(CHIRP); fft(re, im, false); chirpSpectra.set(n, { re, im }); }
  return chirpSpectra.get(n);
}

// Push in audio; get back [header, payload] frames. A payload is null when the packet was damaged.
class Demodulator {
  constructor(modem) { this.m = modem; this.buf = new Float64Array(0); this.stage = 'search'; this.hdr = null; this.gain = null; this.chirps = 0; }

  push(x) {
    const next = new Float64Array(this.buf.length + x.length);
    next.set(this.buf); next.set(x, this.buf.length);
    this.buf = next;
    const out = [];
    while (this.step(out)) { /* until it needs more audio */ }
    return out;
  }

  // → where the first chirp in the buffer starts, or null (waiting for more audio, or none there).
  findChirp() {
    const b = this.buf, L = b.length;
    if (L < 2 * CL) return null;
    let n = 1;
    while (n < L) n <<= 1;
    const re = new Float64Array(n), im = new Float64Array(n);
    re.set(b);
    fft(re, im, false);
    for (let k = 0; k < n; k++) { const f = (k <= n / 2 ? k : n - k) * SR / n; if (!(f > 900 && f < 4200)) { re[k] = 0; im[k] = 0; } }
    const C = chirpSpectrum(n);
    const cr = new Float64Array(n), ci = new Float64Array(n);
    for (let k = 0; k < n; k++) { cr[k] = re[k] * C.re[k] + im[k] * C.im[k]; ci[k] = im[k] * C.re[k] - re[k] * C.im[k]; } // X · conj(C)
    fft(re, im, true); // the band-passed signal
    fft(cr, ci, true); // its correlation with the chirp
    const power = new Float64Array(L + 1);
    for (let k = 0; k < L; k++) power[k + 1] = power[k] + re[k] * re[k];
    const count = L - CL + 1, score = new Float64Array(count);
    let first = -1;
    for (let k = 0; k < count; k++) {
      const energy = Math.max(power[k + CL] - power[k], 1e-9);
      score[k] = Math.abs(cr[k]) / (Math.sqrt(energy) * CHIRP_NORM);
      if (first < 0 && score[k] > THRESHOLD) first = k;
    }
    if (first < 0) { this.buf = b.slice(L - 2 * CL); return null; }
    if (L < first + 2 * CL + GAP) return null; // wait until the whole peak is visible
    let best = first;
    for (let k = first; k < Math.min(first + CL, count); k++) if (score[k] > score[best]) best = k;
    return best;
  }

  bytes(s, from, nbits) {
    const out = Buffer.alloc(nbits / 8);
    for (let b = 0; b < nbits; b++) if (s[(from + b) * 2 + 1] / this.gain[1] > s[(from + b) * 2] / this.gain[0]) out[b >> 3] |= 0x80 >> (b & 7);
    return out;
  }

  step(out) {
    const n = this.m.n;
    if (this.stage === 'search') {
      const i = this.findChirp();
      if (i === null) return false;
      this.chirps++;
      this.buf = this.buf.slice(i + CL + GAP);
      this.stage = 'header';
      return true;
    }
    if (this.stage === 'header') {
      const nbits = TRAIN.length + HDR_BYTES * 8;
      if (this.buf.length < nbits * n) return false;
      const s = this.m.strengths(this.buf, nbits);
      let g0 = 0, g1 = 0;
      for (let b = 0; b < TRAIN.length; b++) { if (TRAIN[b]) g1 += s[b * 2 + 1]; else g0 += s[b * 2]; }
      this.gain = [g0 / (TRAIN.length / 2) + 1e-12, g1 / (TRAIN.length / 2) + 1e-12];
      const raw = repair(8, this.bytes(s, TRAIN.length, HDR_BYTES * 8));
      if (!raw) { this.stage = 'search'; return true; }
      this.hdr = unpackHeader(raw);
      this.buf = this.buf.slice(nbits * n);
      if (this.hdr.length) this.stage = 'body';
      else { out.push([this.hdr, Buffer.alloc(0)]); this.stage = 'search'; }
      return true;
    }
    const nbits = (this.hdr.length + BODY_EXTRA) * 8;
    if (this.buf.length < nbits * n) return false;
    const block = this.bytes(this.m.strengths(this.buf, nbits), 0, nbits);
    out.push([this.hdr, repair(16, block, packHeader(this.hdr))]);
    this.buf = this.buf.slice(nbits * n);
    this.stage = 'search';
    return true;
  }
}

// ---------- reassembly and verification ----------
class Receiver {
  constructor() { this.reset(); }
  reset() { this.mid = null; this.total = 0; this.parts = new Map(); this.result = null; this.status = null; }

  // Stores a packet. → the reply header (for a live link), or null for none.
  handle(h, payload) {
    if (h.type !== DATA) return null;
    const reply = (type) => ({ type, mid: h.mid, seq: h.seq, total: h.total, length: 0 });
    const known = h.mid === this.mid;
    if (payload === null && !(known && this.parts.has(h.seq))) return reply(NACK);
    if (!known) {
      if (h.seq !== 0 || payload.length !== META_SIZE) return null;
      this.reset();
      this.mid = h.mid; this.total = h.total;
    }
    // A packet outside the message (seq past its total, or another total) would make reassembly read a part that
    // isn't there.
    if (h.seq >= this.total || h.total !== this.total) return null;
    if (payload !== null && !this.parts.has(h.seq)) this.parts.set(h.seq, Buffer.from(payload));
    if (this.status === null && this.parts.size === this.total) this.finish();
    return reply(this.status || ACK);
  }

  finish() {
    const meta = this.parts.get(0);
    const flag = meta[0], size = meta.readUInt32BE(1), digest = meta.subarray(5, 37);
    let data = Buffer.concat(Array.from({ length: this.total - 1 }, (_, i) => this.parts.get(i + 1)));
    if (flag) {
      // At most size + 1 bytes, so a damaged or hostile size can't make it inflate without end.
      try { data = zlib.inflateSync(data, { maxOutputLength: Math.max(1, Math.min(size + 1, 256 * 1024 * 1024)) }); } catch { data = null; }
    }
    const ok = data !== null && data.length === size && crypto.createHash('sha256').update(data).digest().equals(digest);
    [this.result, this.status] = ok ? [data, DONE] : [null, FAIL];
  }

  missing() { return Array.from({ length: this.total }, (_, i) => i).filter((i) => !this.parts.has(i)); }
}

// ---------- whole messages and WAV files ----------
// → Float32Array: the message's packets one after another, at `baud`.
function encodeMessage(data, { baud = 100, mid } = {}) {
  const modem = new Modem(baud);
  const waves = buildMessage(data, mid).packets.map(([h, p]) => modem.wave(h, p));
  const out = new Float32Array(waves.reduce((s, w) => s + w.length, 0));
  let at = 0;
  for (const w of waves) { out.set(w, at); at += w.length; }
  return out;
}

// → { frames, chirps }: the packets found, and how many chirps (packet starts) were.
function demodulate(modem, x) {
  const d = new Demodulator(modem), frames = [];
  for (let i = 0; i < x.length; i += CHUNK) frames.push(...d.push(x.subarray(i, i + CHUNK)));
  return { frames, chirps: d.chirps };
}

// Decodes samples (48 kHz), trying `baud` first, then the other speeds. A speed that isn't one of BAUDS is
// taken as 100. → { ok: true, data, baud } or { ok: false, error }
function decodeMessage(x, { baud = 100 } = {}) {
  if (!BAUDS.includes(baud)) baud = 100;
  let best = null;
  for (const b of [baud, ...BAUDS.filter((v) => v !== baud)]) {
    const r = new Receiver();
    const { frames, chirps } = demodulate(new Modem(b), x);
    // Finding chirps doesn't depend on the speed: none at the first means none at any.
    if (!chirps) return { ok: false, error: 'No message start found' };
    for (const [h, p] of frames) r.handle(h, p);
    if (r.status === DONE) return { ok: true, data: r.result, baud: b };
    if (r.total && (!best || r.parts.size > best.r.parts.size)) best = { r, baud: b };
  }
  if (!best) return { ok: false, error: 'No message start found' };
  if (best.r.status === FAIL) return { ok: false, error: `All packets arrived at ${best.baud} baud, but the message doesn't match its SHA-256`, baud: best.baud };
  return { ok: false, error: `Missing packets at ${best.baud} baud: ${best.r.missing().join(', ')} of ${best.r.total}`, baud: best.baud };
}

// Mono, 16-bit, 48 kHz, as the Python writes it (same rounding: float32, then toward zero).
function writeWav(x) {
  const out = Buffer.alloc(44 + x.length * 2);
  out.write('RIFF', 0); out.writeUInt32LE(36 + x.length * 2, 4); out.write('WAVE', 8);
  out.write('fmt ', 12); out.writeUInt32LE(16, 16); out.writeUInt16LE(1, 20); out.writeUInt16LE(1, 22);
  out.writeUInt32LE(SR, 24); out.writeUInt32LE(SR * 2, 28); out.writeUInt16LE(2, 32); out.writeUInt16LE(16, 34);
  out.write('data', 36); out.writeUInt32LE(x.length * 2, 40);
  for (let i = 0; i < x.length; i++) out.writeInt16LE(Math.trunc(Math.fround(Math.min(1, Math.max(-1, x[i])) * 32767)), 44 + i * 2);
  return out;
}

// A 16-bit PCM WAV's first channel, as floats at 48 kHz (other rates are resampled). → Float64Array
function readWav(buf) {
  if (buf.length < 12 || buf.toString('latin1', 0, 4) !== 'RIFF' || buf.toString('latin1', 8, 12) !== 'WAVE') throw new Error('Not a WAV file');
  let fmt = null, data = null;
  for (let at = 12; at + 8 <= buf.length;) {
    const id = buf.toString('latin1', at, at + 4);
    let size = buf.readUInt32LE(at + 4);
    const body = at + 8;
    // A recording that was cut off can leave its data size unset: the rest of the file.
    if (id === 'data' && (size === 0 || size === 0xffffffff || body + size > buf.length)) size = buf.length - body;
    if (id === 'fmt ' && size >= 16) {
      let format = buf.readUInt16LE(body);
      if (format === 0xfffe && size >= 26) format = buf.readUInt16LE(body + 24); // WAVE_FORMAT_EXTENSIBLE: its sub-format
      fmt = { format, channels: buf.readUInt16LE(body + 2), rate: buf.readUInt32LE(body + 4), bits: buf.readUInt16LE(body + 14) };
    } else if (id === 'data') data = buf.subarray(body, body + size);
    at = body + size + (size & 1);
  }
  if (!fmt || !data) throw new Error('The WAV file has no audio');
  if (fmt.format !== 1 || fmt.bits !== 16) throw new Error('The WAV must be 16-bit PCM');
  const frames = Math.floor(data.length / (2 * fmt.channels));
  let x = new Float64Array(frames);
  for (let i = 0; i < frames; i++) x[i] = data.readInt16LE(i * 2 * fmt.channels) / 32768;
  if (fmt.rate !== SR) x = resample(x, fmt.rate, SR);
  return x;
}

function resample(x, from, to) {
  const out = new Float64Array(Math.floor((x.length - 1) * to / from) + 1);
  for (let i = 0; i < out.length; i++) {
    const t = i * from / to, k = Math.floor(t), f = t - k;
    out[i] = k + 1 < x.length ? x[k] * (1 - f) + x[k + 1] * f : x[k];
  }
  return out;
}

module.exports = {
  SR, BAUDS, DATA, ACK, NACK, DONE, FAIL,
  rsEncode, rsDecode, crc32, encodePacket, repair, buildMessage,
  Modem, Demodulator, Receiver, encodeMessage, decodeMessage, writeWav, readWav,
};
