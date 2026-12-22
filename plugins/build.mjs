// Builds each plugin into <plugin>/dist/extension.js: one file holding the plugin, the API Workbench modules it
// uses (the api-workbench package, pinned in package.json) and their dependencies. Nothing is copied by hand.
//   node build.mjs [plugin …] [--package]     --package also writes out/<name>-<version>.vsix
import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const here = path.dirname(fileURLToPath(import.meta.url));
export const PLUGINS = ['devtools', 'openapi', 'logs', 'postgres', 'traces', 'actuator', 'proxy'];

// The app's main modules talk to its windows and to Electron only from register(), which plugins don't call.
const noElectron = {
  name: 'no-electron',
  setup(b) {
    b.onResolve({ filter: /^electron$/ }, () => ({ path: 'electron', namespace: 'stub' }));
    b.onResolve({ filter: /^\.\/windows$/ }, (a) => (a.importer.includes(`api-workbench${path.sep}main`) ? { path: 'windows', namespace: 'stub' } : null));
    b.onLoad({ filter: /.*/, namespace: 'stub' }, (a) => ({ contents: a.path === 'windows' ? 'module.exports = { windows: {}, alive: () => null, broadcast() {} };' : 'module.exports = {};' }));
  },
};

const buildPlugin = (name) => build({
  entryPoints: [path.join(here, name, 'src/extension.mjs')], outfile: path.join(here, name, 'dist/extension.js'),
  bundle: true, platform: 'node', format: 'cjs', target: 'node20', minify: true, keepNames: true, legalComments: 'linked',
  external: ['vscode', 'pg-native', 'node-pty'], plugins: [noElectron], logLevel: 'warning',
});

async function packagePlugin(name) {
  const stage = path.join(here, 'out', 'stage', name), src = path.join(here, name);
  fs.rmSync(stage, { recursive: true, force: true });
  fs.mkdirSync(stage, { recursive: true });
  for (const f of ['package.json', 'README.md', 'CHANGELOG.md', 'media', 'dist'].filter((x) => fs.existsSync(path.join(src, x)))) fs.cpSync(path.join(src, f), path.join(stage, f), { recursive: true });
  fs.copyFileSync(path.join(here, '..', 'LICENSE'), path.join(stage, 'LICENSE'));
  fs.mkdirSync(path.join(stage, 'media'), { recursive: true });
  fs.copyFileSync(path.join(here, '..', 'media', 'icon.png'), path.join(stage, 'media', 'icon.png'));
  const { name: id, version } = JSON.parse(fs.readFileSync(path.join(stage, 'package.json'), 'utf8'));
  const out = path.join(here, 'out', `${id}-${version}.vsix`);
  await promisify(execFile)(process.execPath, [path.join(here, 'node_modules/@vscode/vsce/vsce'), 'package', '--no-dependencies', '--out', out], { cwd: stage });
  return out;
}

const args = process.argv.slice(2), only = args.filter((a) => !a.startsWith('--'));
const names = only.length ? only : PLUGINS;
await Promise.all(names.map(buildPlugin));
if (args.includes('--package')) for (const f of await Promise.all(names.map(packagePlugin))) console.log(path.relative(process.cwd(), f), `${Math.round(fs.statSync(f).size / 1024)} KB`);
