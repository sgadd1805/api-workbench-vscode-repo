// A log's errors grouped by cause, and searches over log sources, on API Workbench's modules.
import fs from 'node:fs';
import readline from 'node:readline';
import zlib from 'node:zlib';
import scan from 'api-workbench/main/logscan.js';
import serverlogs from 'api-workbench/main/serverlogs.js';

export const { tailCommand } = serverlogs;

// How a line is read: the same rules as the app's main/logs.js, which doesn't export them.
const LEVEL = /\b(FATAL|ERROR|WARN(?:ING)?|INFO|DEBUG|TRACE)\b/;
const CONTINUATION = /^(\s+at\s|\s*Caused by:|\s*\.\.\. \d+ more|\s*Suppressed:|\t|\s{4,}\S|[a-zA-Z_$][\w$]*(\.[a-zA-Z_$][\w$]*)*\.[\w$]*(Exception|Error|Throwable)\b)/;
export const plainText = (s) => s.replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, '');

// patterns: extra text or /regex/flags whose lines count as errors.
function options({ packages = [], idPattern = '', patterns = [] }) {
  return { packages, idPattern, patterns: patterns.map((p) => { const m = /^\/(.+)\/([imsu]*)$/.exec(p); return { label: p, source: m ? m[1] : p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), flags: m ? m[2] : 'i' }; }) };
}

// lines: an iterable of text, async or not. → main/logscan.js's result; first.at / last.at are 1-based line numbers.
export async function groupErrors(lines, settings = {}) {
  const s = scan.scanner(options(settings));
  let entry = null, n = 0;
  for await (const raw of lines) {
    const text = plainText(raw), cont = !!entry && CONTINUATION.test(text);
    const line = { at: ++n, text, cont, level: cont ? entry[0].level : LEVEL.exec(text)?.[1].replace('WARNING', 'WARN') || '' };
    if (cont) entry.push(line); else { if (entry) s.add(entry); entry = [line]; }
  }
  if (entry) s.add(entry);
  return { ...s.result(), lines: n };
}
export async function* linesOf(file) {
  const raw = fs.createReadStream(file), input = file.endsWith('.gz') ? raw.pipe(zlib.createGunzip()) : raw;
  const failed = new Promise((_r, reject) => { raw.once('error', reject); input.once('error', reject); });
  failed.catch(() => {});
  const it = readline.createInterface({ input, crlfDelay: Infinity })[Symbol.asyncIterator]();
  try { for (;;) { const r = await Promise.race([it.next(), failed]); if (r.done) return; yield r.value; } } finally { raw.destroy(); }
}

export const titleOf = (g) => (g.type ? g.type.split('.').pop() : g.rule || g.level || 'Error');
export const sourceDetail = (s) => ({ ssh: `${s.ssh?.host}: ${s.ssh?.paths}`, kubernetes: s.k8s?.target || s.k8s?.selector, docker: s.docker?.container, file: s.path }[s.type] || '');

export async function searchSources(sources, query, { onId = () => {} } = {}) {
  return Promise.all(sources.map(async (def, i) => {
    const id = `${Date.now()}-${i}`; onId(id);
    try { return { name: def.name, ...await serverlogs.search(id, def, query) }; } catch (err) { return { name: def.name, hits: [], error: err.message }; }
  }));
}
export const cancelSearch = serverlogs.cancel;

export function searchText(results, pattern) {
  return results.map((r) => {
    const head = `=== ${r.name}: ${r.hits.length} match${r.hits.length === 1 ? '' : 'es'} for "${pattern}"${r.truncated ? ' (more left out)' : ''}${r.error ? ` · ${r.error}` : ''}`;
    let file = '';
    return [head, ...r.hits.flatMap((h) => {
      const line = (l, mark) => `${mark}${String(l.line).padStart(7)}  ${plainText(l.text)}`;
      const out = [...(h.file !== file ? ['', `--- ${h.file}`] : []), ...h.before.map((l) => line(l, ' ')), line(h, '>'), ...h.after.map((l) => line(l, ' '))];
      file = h.file; return out;
    })].join('\n');
  }).join('\n\n') + '\n';
}
