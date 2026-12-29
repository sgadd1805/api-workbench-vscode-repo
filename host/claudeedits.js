'use strict';
// What Claude Code did to files, read from the sessions it saves on this computer: <config folder>/projects/<project>/<session>.jsonl,
// and <session>/subagents/ for what its subagents did. Only read, never sent anywhere. The format is internal to Claude Code and
// changes between its versions, so whatever isn't recognised is passed over. Files changed by a command Claude ran aren't named there.
const fs = require('fs');
const path = require('path');
const { createSessions, folderOf } = require('api-workbench/main/sessions');

const CHUNK = 1024 * 1024;
const TOOLS = new Set(['Edit', 'MultiEdit', 'Write', 'NotebookEdit']);

const parse = (line) => { try { const x = JSON.parse(line); return x && typeof x === 'object' ? x : null; } catch { return null; } };
const blocksOf = (x) => (Array.isArray(x.message?.content) ? x.message.content.filter((b) => b && typeof b === 'object') : []);
const saidCreated = (b) => /^File created successfully/.test(typeof b.content === 'string' ? b.content : b.content?.[0]?.text || '');

// Whether a path is a folder or in it. paths: the platform's rules (Windows ignores case).
function isIn(folder, file, paths = path) {
  const rel = paths.relative(folder, file);
  return rel !== '..' && !rel.startsWith(`..${paths.sep}`) && !paths.isAbsolute(rel);
}

// One session file being followed: read on from where it was read to, as Claude Code only adds to it.
const fresh = () => ({ read: 0, asked: new Map(), edits: [] });

// One line → onto t.edits: { file, created, at, line: { from, length } where the text before the edit is, or null }
function take(t, buffer, from) {
  if (!buffer.includes('"tool_use"') && !buffer.includes('"tool_result"')) return;
  const x = parse(buffer.toString('utf8')); if (!x) return;
  for (const b of blocksOf(x)) {
    if (x.type === 'assistant' && b.type === 'tool_use' && TOOLS.has(b.name)) {
      const file = b.input?.file_path || b.input?.notebook_path;
      if (typeof file === 'string' && path.isAbsolute(file)) t.asked.set(b.id, file);
    } else if (x.type === 'user' && b.type === 'tool_result' && t.asked.has(b.tool_use_id)) {
      const file = path.normalize(t.asked.get(b.tool_use_id)), r = x.toolUseResult; t.asked.delete(b.tool_use_id);
      if (b.is_error) continue; // refused, or it didn't work
      t.edits.push({ file, created: r?.type === 'create' || saidCreated(b), at: Date.parse(x.timestamp) || 0, line: typeof r?.originalFile === 'string' ? { from, length: buffer.length } : null });
    }
  }
}

async function readOn(file, t) {
  const fh = await fs.promises.open(file, 'r');
  try {
    if ((await fh.stat()).size < t.read) Object.assign(t, fresh()); // written anew
    let rest = [], start = t.read, at = t.read; // rest: the pieces of a line that isn't complete yet
    for (;;) {
      const chunk = Buffer.allocUnsafe(CHUNK), { bytesRead } = await fh.read(chunk, 0, CHUNK, at); if (!bytesRead) break;
      at += bytesRead;
      let from = 0;
      for (let end; (end = chunk.subarray(0, bytesRead).indexOf(10, from)) >= 0; from = end + 1) {
        const line = Buffer.concat([...rest, chunk.subarray(from, end)]); rest = [];
        take(t, line, start); start += line.length + 1;
      }
      if (from < bytesRead) rest.push(chunk.subarray(from, bytesRead));
    }
    t.read = start;
  } finally { await fh.close(); }
}

// options: { folder() → where Claude Code keeps its projects }
function createClaudeEdits({ folder = folderOf } = {}) {
  const list = createSessions({ folder }), followed = new Map(); // file → { stamp, …fresh() }

  async function editsIn(file) {
    try {
      const st = await fs.promises.stat(file), stamp = `${st.size}:${st.mtimeMs}`; let t = followed.get(file);
      if (!t) followed.set(file, t = fresh());
      if (t.stamp !== stamp) { await readOn(file, t); t.stamp = stamp; }
      return t.edits;
    } catch { return []; } // deleted meanwhile, or not readable
  }

  return {
    // The sessions that changed files and were started in one of these folders or around it (every one if there are none), newest first
    // → [{ id, title, at, files: [{ file, created, at, before: where the text before is, or null }] }]
    async read(folders) {
      const r = await list('list'); if (!r.ok) throw new Error(r.error);
      const out = [];
      for (const s of r.sessions) {
        const inside = !folders.length || (s.cwd && folders.some((f) => isIn(f, s.cwd)));
        if (!inside && !(s.cwd && folders.some((f) => isIn(s.cwd, f)))) continue;
        const own = path.join(r.folder, s.project, `${s.id}.jsonl`), subagents = path.join(r.folder, s.project, s.id, 'subagents');
        const theirs = (await fs.promises.readdir(subagents, { recursive: true }).catch(() => [])).filter((f) => f.endsWith('.jsonl')).map((f) => path.join(subagents, f));
        const edits = [];
        for (const session of [own, ...theirs]) for (const e of await editsIn(session)) edits.push({ ...e, session });
        const files = new Map();
        for (const e of edits.sort((a, b) => a.at - b.at)) {
          if (!inside && !folders.some((f) => isIn(f, e.file))) continue; // started above them: only what is theirs
          const key = process.platform === 'win32' ? e.file.toLowerCase() : e.file, f = files.get(key);
          // The first edit says how the file began; one a subagent made doesn't keep the text, so nothing later stands in for it.
          if (f) f.at = e.at; else files.set(key, { file: e.file, created: e.created, at: e.at, before: e.line && { session: e.session, ...e.line } });
        }
        if (files.size) out.push({ id: s.id, title: s.title, at: s.at, files: [...files.values()].sort((a, b) => (a.file < b.file ? -1 : 1)) });
      }
      return out;
    },
    // The text a file had before Claude's first edit of it in a session. before: as in read()
    async textBefore({ session, from, length }) {
      const fh = await fs.promises.open(session, 'r');
      try {
        const line = Buffer.alloc(length); await fh.read(line, 0, length, from);
        const text = parse(line.toString('utf8'))?.toolUseResult?.originalFile;
        if (typeof text !== 'string') throw new Error('Claude Code no longer has the text from before');
        return text;
      } finally { await fh.close(); }
    },
  };
}

module.exports = { createClaudeEdits, isIn };
