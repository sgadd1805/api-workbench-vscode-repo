// Text → text, on API Workbench's Tools (renderer/tools). Each throws a readable error when the text doesn't fit.
import { DOMParser, Node, onErrorStopParsing } from '@xmldom/xmldom';
import { b64enc, b64dec, decodeJwt } from 'api-workbench/renderer/tools/lib/codec.js';
import { STRING_OPS } from 'api-workbench/renderer/tools/lib/strings.js';
import { formatXml } from 'api-workbench/renderer/tools/lib/xml.js';
import { relTime, parseTimestamp } from 'api-workbench/renderer/tools/lib/time.js';
import { jsonError } from 'api-workbench/renderer/tools/tabs/json.js';
import { jwtStatus } from 'api-workbench/renderer/tools/tabs/jwt.js';
import { digest } from 'api-workbench/renderer/tools/tabs/hash.js';
import { sortedJson, jsonChanges } from 'api-workbench/renderer/shared/diff.js';
import { query } from 'api-workbench/renderer/app/jsonpath.js';
import { parseCurl } from 'api-workbench/renderer/app/curl.js';
import { SNIPPETS, snippet } from 'api-workbench/renderer/app/snippets.js';

export { SNIPPETS, digest, jsonChanges };

export function parseJson(text, what = 'The text') {
  const err = jsonError(text);
  if (err) throw new Error(`${what} isn't valid JSON${err.line ? ` (line ${err.line}, column ${err.col})` : ''}: ${err.message}`);
  return JSON.parse(text);
}

const urlSafe = (s) => s.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
function base64Decode(text) {
  const t = text.trim();
  let out;
  try { out = b64dec(t); } catch { throw new Error('The text isn\'t valid Base64'); }
  // Bytes that aren't UTF-8 text come back as replacement characters: say so instead of writing garbage.
  if (urlSafe(b64enc(out)) !== urlSafe(t.replace(/\s+/g, '')).replace(/=+$/, '')) throw new Error('The Base64 decodes to binary data, not text');
  return out;
}

// formatXml uses the browser's DOMParser: here it gets one that reads the same way, only while it runs.
function xmlFormat(text) {
  const before = { DOMParser: globalThis.DOMParser, Node: globalThis.Node };
  globalThis.DOMParser = class { parseFromString(s, type) { return new DOMParser({ onError: onErrorStopParsing }).parseFromString(s, type); } };
  globalThis.Node = Node;
  try {
    const out = formatXml(text.trim());
    if (!out) throw new Error('The text isn\'t valid XML');
    // xmldom also lists the <?xml …?> line as a node, which browsers don't.
    const lines = out.split('\n');
    return (/^<\?xml/.test(lines[0]) && /^<\?xml\s/.test(lines[1] || '') ? lines.slice(1) : lines).join('\n');
  } finally { Object.assign(globalThis, before); }
}

const op = (id) => STRING_OPS.find(([k]) => k === id)[2];
export const TRANSFORMS = {
  base64Encode: ['Base64 Encode', b64enc],
  base64UrlEncode: ['Base64 Encode (URL-safe)', (s) => urlSafe(b64enc(s))],
  base64Decode: ['Base64 Decode', base64Decode],
  urlEncode: ['URL Encode', encodeURIComponent],
  urlDecode: ['URL Decode', (s) => { try { return decodeURIComponent(s); } catch { throw new Error('The text isn\'t valid URL encoding'); } }],
  jsonFormat: ['Format JSON', (s) => JSON.stringify(parseJson(s), null, 2)],
  jsonMinify: ['Minify JSON', (s) => JSON.stringify(parseJson(s))],
  jsonSortKeys: ['Sort JSON Keys', (s) => { parseJson(s); return sortedJson(s); }],
  jsonEscape: ['Escape as JSON String', op('escape-json')],
  jsonUnescape: ['Unescape JSON String', op('unescape-json')],
  xmlFormat: ['Format XML', xmlFormat],
  removeBlankLines: ['Remove Blank Lines', op('remove-blank')],
  reverseLines: ['Reverse Lines', op('reverse-lines')],
  dedupLines: ['Remove Duplicate Lines', op('dedup-lines')],
};

export function jwtReport(token, now = Date.now()) {
  const jwt = decodeJwt(token.trim().replace(/^Bearer\s+/i, ''));
  if (!jwt) throw new Error('Not a JWT: expected three base64url parts separated by dots, with a JSON header and payload');
  const times = Object.fromEntries(['iat', 'nbf', 'exp'].filter((k) => typeof jwt.payload[k] === 'number')
    .map((k) => { const d = new Date(jwt.payload[k] * 1000); return [k, isNaN(d) ? 'not a valid time' : `${d.toISOString()} (${relTime(d, now)})`]; }));
  return { status: jwtStatus(jwt.payload, now).text, note: 'The signature isn\'t checked', times, header: jwt.header, payload: jwt.payload };
}

export function timestampForms(text, now = Date.now()) {
  const d = parseTimestamp(text.trim());
  if (!text.trim() || isNaN(d)) throw new Error('The text isn\'t a date or a Unix timestamp');
  return [['ISO 8601', d.toISOString()], ['Unix seconds', String(Math.floor(d / 1000))], ['Unix milliseconds', String(+d)], ['UTC', d.toUTCString()], ['Local', d.toLocaleString()], ['Relative', relTime(d, now)]];
}
// 10 or 13 digits between 2001 and 2100: what a hover treats as a timestamp.
export const looksLikeTimestamp = (s) => /^(\d{10}|\d{13})$/.test(s) && +parseTimestamp(s) >= 978307200000 && +parseTimestamp(s) < 4102444800000;

export function jsonPath(text, path) { const out = query(parseJson(text), path); return { count: out.length, text: JSON.stringify(out.length === 1 ? out[0] : out, null, 2) }; }

export function compareJson(a, b) {
  const list = jsonChanges(parseJson(a, 'The selected text'), parseJson(b, 'The clipboard'));
  return list.map((c) => ({ changed: `~ ${c.path}: ${c.a} → ${c.b}`, type: `~ ${c.path}: ${c.a} → ${c.b} (type changed)`, added: `+ ${c.path}: ${c.b}`, removed: `- ${c.path}: ${c.a}` })[c.kind]);
}

export function curlToCode(command, language) {
  if (!/^\s*curl\s/.test(command)) throw new Error('Select a cURL command, starting with "curl"');
  const r = parseCurl(command);
  if (!r.url) throw new Error('The cURL command has no URL');
  const headers = Object.fromEntries(r.headers.map((h) => [h.k, h.v]));
  if (r.auth.type === 'basic') headers.Authorization = `Basic ${b64enc(`${r.auth.user}:${r.auth.pass}`)}`;
  const wire = { method: r.method, url: r.url, headers };
  if (r.body.type === 'multipart') wire.bodyParts = r.body.form.map((p) => (p.file ? { name: p.k, file: p.v, contentType: p.type } : { name: p.k, value: p.v }));
  else if (r.body.type === 'binary') wire.bodyFile = r.body.file;
  else if (r.body.text) wire.body = r.body.text;
  return snippet(language, wire);
}
