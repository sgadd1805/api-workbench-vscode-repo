// Installs the packaged plugins in a fresh VS Code profile and runs suite.cjs inside it.
//   VSCODE=/path/to/code node test/vscode/run.mjs     (on Linux without a display: under xvfb-run)
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { git, SPEC } from '../helpers.mjs';
import { startPostgres } from '../../node_modules/api-workbench/test/fixtures/postgres.mjs';
import { spawn } from 'node:child_process';

const here = path.dirname(fileURLToPath(import.meta.url)), root = path.join(here, '..', '..');
const code = process.env.VSCODE || 'code', shots = process.env.SHOTS || '';
const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'wbv-')));
const work = path.join(dir, 'work'), user = path.join(dir, 'user'), exts = path.join(dir, 'ext');
const flags = [`--user-data-dir=${user}`, `--extensions-dir=${exts}`, ...(process.getuid?.() === 0 ? ['--no-sandbox'] : [])];
const pg = await startPostgres();
let status = 1;
try {
  execFileSync(process.execPath, [path.join(root, 'build.mjs'), '--package'], { cwd: root, stdio: 'inherit' });
  const vsix = fs.readdirSync(path.join(root, 'out')).filter((f) => f.endsWith('.vsix'));
  const cli = path.join(path.dirname(code), 'bin', 'code');
  const install = spawnSync(fs.existsSync(cli) ? cli : code, [...flags, ...vsix.flatMap((f) => ['--install-extension', path.join(root, 'out', f)])], { encoding: 'utf8' });
  if (install.status) throw new Error(install.stdout + install.stderr);

  fs.mkdirSync(path.join(work, 'src/com/example/pets'), { recursive: true });
  fs.writeFileSync(path.join(work, 'openapi.yaml'), SPEC);
  fs.writeFileSync(path.join(work, 'src/com/example/pets/PetController.java'), 'package com.example.pets;\n\nclass PetController {\n  List<Pet> list() { return all; }\n}\n');
  git(work, 'init', '-q', '-b', 'main'); git(work, 'add', '.'); git(work, 'commit', '-qm', 'first');
  fs.writeFileSync(path.join(work, 'app.log'), ['2026-01-02 10:00:00 INFO  c.e.App : started', ...Array.from({ length: 5 }, (_, i) => [`2026-01-02 10:00:0${i} ERROR c.e.Orders : order ${i} failed`, 'java.lang.IllegalStateException: no stock', '\tat com.example.Orders.place(Orders.java:88)']).flat()].join('\n'));
  fs.mkdirSync(path.join(user, 'User'), { recursive: true });
  const { password, id, passwordCommand, caFile, ...connection } = pg.connection;
  fs.writeFileSync(path.join(user, 'User/settings.json'), JSON.stringify({ 'telemetry.telemetryLevel': 'off', 'update.mode': 'none', 'security.workspace.trust.enabled': false, 'workbench.startupEditor': 'none', 'git.openRepositoryInParentFolders': 'never',
    'workbenchTraces.httpPort': 0, 'workbenchTraces.grpcPort': 0, 'workbenchProxy.port': 0, 'workbenchPostgres.connections': [{ ...connection, passwordCommand: 'echo x' }] }));
  const args = [...flags, '--disable-gpu', '--skip-welcome', '--skip-release-notes', '--password-store=basic', `--extensionDevelopmentPath=${path.join(here, 'harness')}`, `--extensionTestsPath=${path.join(here, 'suite.cjs')}`, work];
  // Not spawnSync: the test Postgres answers from this process.
  status = await new Promise((resolve) => {
    const p = spawn(code, args, { stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, SHOTS: shots, DONT_PROMPT_WSL_INSTALL: '1' } });
    const timer = setTimeout(() => { console.log('VS Code took longer than 100 seconds'); p.kill(); }, 100000);
    let seen = '';
    p.stdout.on('data', (d) => { seen += d; process.stdout.write(String(d).split('\n').filter((l) => /^(ok|not ok|#| {2})/.test(l)).map((l) => `${l}\n`).join('')); });
    let err = ''; p.stderr.on('data', (d) => (err += d));
    p.on('close', (c) => { clearTimeout(timer); if (c || !seen.includes('# all passed')) { console.log(err.slice(-3000)); resolve(1); } else resolve(0); });
  });
} finally { await pg.stop(); fs.rmSync(dir, { recursive: true, force: true }); }
process.exit(status);
