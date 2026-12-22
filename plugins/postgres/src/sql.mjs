// Finding statements in SQL text, running them read-only (API Workbench's main/db.js) and handling results.
import db from 'api-workbench/main/db.js';
import snapshots from 'api-workbench/main/dbsnapshots.js';

export const { runQuery, testConnection, cancel } = db;

// Quoted text, dollar quotes and comments, whose semicolons don't end a statement.
const SKIP = /[eE]'(?:\\[\s\S]|''|[^'\\])*'|'(?:''|[^'])*'|"(?:""|[^"])*"|\$([A-Za-z_]\w*)?\$[\s\S]*?\$\1\$|--[^\n]*|\/\*[\s\S]*?\*\//g;
// → [{ start, end, text }] without the semicolons; pieces that are only comments or blanks are left out.
export function statements(sql) {
  const masked = sql.replace(SKIP, (m) => (/^(--|\/\*)/.test(m) ? ' ' : 'x').repeat(m.length));
  const out = []; let from = 0;
  for (const end of [...[...masked].flatMap((c, i) => (c === ';' ? [i] : [])), sql.length]) {
    const code = masked.slice(from, end);
    if (code.trim()) { const start = from + /^\s*/.exec(code)[0].length; out.push({ start, end, text: sql.slice(start, end).trimEnd() }); }
    from = end + 1;
  }
  return out;
}
// The statement the cursor is in or just behind.
export const statementAt = (sql, offset) => { const all = statements(sql); return all.find((s) => offset <= s.end + 1) || all.at(-1) || null; };

export const missingVariable = (error) => /^Variable \{\{(.+?)\}\} has no value/.exec(error || '')?.[1] || null;

const csvCell = (v) => (v === null ? '' : v === '' || /[",\r\n]/.test(v) || /^\s|\s$/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
export const toCsv = ({ columns, rows }) => [columns, ...rows].map((r) => r.map(csvCell).join(',')).join('\r\n') + '\r\n';
// Two columns can have the same name: the second becomes name_2.
export function toJson({ columns, rows }) {
  const names = [];
  for (const c of columns) { let name = c; for (let i = 2; names.includes(name); i++) name = `${c}_${i}`; names.push(name); }
  return JSON.stringify(rows.map((r) => Object.fromEntries(r.map((v, i) => [names[i], v]))), null, 2);
}

// What a kept result and a new one differ in, by key columns. A cut-off result is refused, as it would look fine.
export function compareResults(before, after, keys) {
  if (before.truncated || after.truncated) throw new Error('One of the results was cut off, so comparing them could hide changes. Narrow the query or raise the row limit');
  const r = snapshots.compareQuery({ keys }, before, after);
  if (r.status === 'error') throw new Error(r.error);
  return r;
}
