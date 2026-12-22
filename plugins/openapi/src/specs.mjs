// Spec documents → mock servers and breaking-change reports, on API Workbench's modules.
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import specs from 'api-workbench/main/specs.js';
import mock from 'api-workbench/main/mock.js';
import { analyzeSpec } from 'api-workbench/renderer/app/openapi/spec.js';
import { mockRoutes, mockBasePath, statusChoices } from 'api-workbench/renderer/app/openapi/mock.js';
import { diffSpecs, summarizeDiff } from 'api-workbench/renderer/app/openapi/diff.js';

export { statusChoices };
const run = promisify(execFile);
async function git(cwd, ...args) {
  try { return (await run('git', args, { cwd, maxBuffer: 50 * 1024 * 1024, windowsHide: true })).stdout; } catch (err) {
    throw new Error(err.code === 'ENOENT' ? 'git isn\'t installed or isn\'t on PATH' : String(err.stderr || err.message).trim().split('\n')[0]);
  }
}

// ---- mock servers: one per spec file
export const DEFAULTS = { port: 0, delayMs: 0, stateful: true, faults: {} };
export function createMocks(onHit = () => {}) {
  const running = new Map(); // file → { file, title, analysis, url, port, options, overrides }
  const routes = (m) => mockRoutes(m.analysis, m.overrides);
  const get = (file) => { const m = running.get(file); if (!m) throw new Error('This mock server isn\'t running'); return m; };
  return {
    list: () => [...running.values()],
    get: (file) => running.get(file),
    async start(file, options = {}) {
      if (running.has(file)) return running.get(file);
      const { doc, title } = await specs.readSpec(file);
      const m = { file, title, analysis: analyzeSpec(doc), overrides: {}, options: { ...DEFAULTS, ...options } };
      const opts = { id: file, routes: routes(m), basePath: mockBasePath(m.analysis), ...m.options };
      const hit = (h) => onHit(m, h);
      let at;
      try { at = await mock.start(opts, hit); } catch (err) {
        if (err.code !== 'EADDRINUSE') throw err;
        at = await mock.start({ ...opts, port: 0 }, hit); // the port asked for is taken
      }
      running.set(file, Object.assign(m, at));
      return m;
    },
    async stop(file) { running.delete(file); await mock.stop(file); },
    stopAll() { return Promise.all([...running.keys()].map((f) => this.stop(f))); },
    // The spec changed on disk: new answers, same address.
    async reload(file) {
      const m = get(file), { doc, title } = await specs.readSpec(file);
      Object.assign(m, { analysis: analyzeSpec(doc), title });
      mock.update({ id: file, routes: routes(m) });
    },
    // answer: a status, 'empty', 'drop', 'hang' or '' for the usual one
    answer(file, key, answer) { const m = get(file); if (answer) m.overrides[key] = answer; else delete m.overrides[key]; mock.update({ id: file, routes: routes(m) }); },
    configure(file, options) { const m = get(file); Object.assign(m.options, options); mock.update({ id: file, ...options }); },
    reset: (file) => mock.reset(file),
  };
}

// ---- breaking changes since a git revision
export async function specAt(file, ref) {
  const dir = path.dirname(file);
  const sha = (await git(dir, 'rev-parse', '--verify', '--quiet', '--end-of-options', `${ref}^{commit}`).catch(() => { throw new Error(`git doesn't know the revision "${ref}"`); })).trim();
  // Files the spec refers to are read from the same commit.
  const load = async (loc) => {
    if (/^https?:/i.test(loc)) return (await specs.readSpec(loc)).doc;
    const rel = path.relative(dir, loc).split(path.sep).join('/');
    return specs.parseText(await git(dir, 'show', `${sha}:./${rel}`), loc);
  };
  return specs.bundle(await load(file), file, load);
}
export async function changesSince(file, ref) {
  const [before, now] = await Promise.all([specAt(file, ref), specs.readSpec(file)]);
  const changes = diffSpecs(before, now.doc);
  return { title: now.title, ref, changes, counts: summarizeDiff(changes) };
}
export async function revisions(file) {
  const dir = path.dirname(file);
  const [log, refs] = await Promise.all([
    git(dir, 'log', '-n', '30', '--format=%h%x09%s%x09%cr', '--', path.basename(file)),
    git(dir, 'for-each-ref', '--sort=-committerdate', '--count=40', '--format=%(refname:short)%09%(committerdate:relative)', 'refs/heads', 'refs/remotes', 'refs/tags'),
  ]);
  const rows = (s) => s.split('\n').filter(Boolean).map((l) => l.split('\t'));
  return { commits: rows(log).map(([ref, subject, when]) => ({ ref, subject, when })), refs: rows(refs).map(([ref, when]) => ({ ref, when })) };
}

const cell = (s) => String(s).replace(/[\\|`*_<[\]]/g, '\\$&').replace(/\n/g, ' ');
export function report({ title, ref, changes, counts }) {
  const section = (level, name) => {
    const list = changes.filter((c) => c.level === level);
    return list.length ? `## ${name} (${list.length})\n\n| Operation | Where | Change |\n|---|---|---|\n${list.map((c) => `| ${cell(c.op)} | ${cell(c.where)} | ${cell(c.message)} |`).join('\n')}\n\n` : '';
  };
  return `# ${cell(title)}: changes since ${cell(ref)}\n\n${counts.breaking ? `**${counts.breaking} breaking.** An existing client could fail.` : '**Nothing breaking.**'}\n\n`
    + (section('breaking', 'Breaking') + section('warning', 'Warnings') + section('info', 'Other changes') || 'The API is the same.\n');
}

// The line an operation is written on ('GET /pets/{id}' → 0-based), or its path's line, or 0.
export function lineOf(text, key) {
  const [method, ...rest] = key.split(' '), route = rest.join(' '), lines = text.split(/\r?\n/);
  const is = (line, name) => { const m = /^\s*(?:"([^"]+)"|'([^']+)'|([^\s"'#][^:]*?))\s*:(?:\s|$)/.exec(line); return !!m && (m[1] ?? m[2] ?? m[3]) === name; };
  const at = lines.findIndex((l) => is(l, route));
  if (at < 0) return 0;
  const depth = (l) => /^\s*/.exec(l)[0].length, own = depth(lines[at]);
  for (let i = at + 1; i < lines.length; i++) {
    if (lines[i].trim() && depth(lines[i]) <= own) break;
    if (is(lines[i], method.toLowerCase())) return i;
  }
  return at;
}
