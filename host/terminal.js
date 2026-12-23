'use strict';
// The app's terminal in VS Code. The desktop app's shells (main/terminal.js) need node-pty, a native package built per
// system, and VS Code has a terminal already. So each shell the app starts opens in VS Code's Terminal panel, with the
// folder and the environment's variables the app asks for, and what the app types (Project commands, "Insert request as
// curl") is typed there. The app's own pane only says where the shell is.
// Registered instead of main/terminal.js's handlers; that module still runs command lines for tasks and logs.
const fs = require('fs');
const os = require('os');
const path = require('path');

// → { command, args } of a shell to type in. Without the app's prompt changes, which only its own terminal reads.
function shellFor(id, upstream, win = process.platform === 'win32') {
  const [command, args] = upstream.interactiveShell(id);
  if (!win) return { command, args };
  return { command, args: id === 'gitbash' ? args : id === 'powershell' || id === 'pwsh' ? ['-NoLogo'] : [] };
}

// The environment's variables that can be one, never replacing one that's there, such as PATH.
const extraEnv = (env = {}, base = process.env) => Object.fromEntries(Object.entries(env || {})
  .filter(([k]) => /^[A-Za-z_]\w*$/.test(k) && !(k in base)).map(([k, v]) => [k, String(v)]));

const isFolder = (p) => { try { return !!p && fs.statSync(p).isDirectory(); } catch { return false; } };

// → { dispose() }
function register(ipc, vscode, upstream = require('api-workbench/main/terminal.js')) {
  const open = new Map(); // the page's id → { terminal, shell, cwd, sender, used, typed (a whole line), running, at }
  // Two ids can share one: the page's Terminal tab starts a shell of its own just before the one a command is run in.
  let left = [];          // terminals of a page that was reloaded or closed: they are the user's, and are used again
  const all = () => [...new Set([...open.values(), ...left])];
  const SAME_MOMENT = 2000; // ms
  const tell = (s, channel, msg) => { for (const [id, x] of [...open]) if (x === s && !s.sender.isDestroyed()) s.sender.send(channel, { id, ...msg }); };
  const subscriptions = [];

  // VS Code says which command runs where its shell integration works (VS Code 1.93 or later, and most shells).
  const { onDidStartTerminalShellExecution: onStart, onDidEndTerminalShellExecution: onEnd } = vscode.window;
  const running = (terminal, program) => {
    const s = all().find((x) => x.terminal === terminal); if (!s) return;
    s.running = program;
    tell(s, 'term-data', { data: '' }); // the page asks how the shell is when it hears from it
  };
  if (onStart && onEnd) {
    subscriptions.push(onStart((e) => running(e.terminal, String(e.execution?.commandLine?.value || '').trim().split(/\s+/)[0] || 'a command')));
    subscriptions.push(onEnd((e) => running(e.terminal, '')));
  }
  subscriptions.push(vscode.window.onDidCloseTerminal((terminal) => {
    left = left.filter((x) => x.terminal !== terminal);
    const s = [...open.values()].find((x) => x.terminal === terminal); if (!s) return;
    tell(s, 'term-exit', { code: terminal.exitStatus?.code || 0, signal: 0 });
    for (const [id, x] of open) if (x === s) open.delete(id);
  }));

  // What a shell is running, '' for nothing. When VS Code can't say, one that was typed into counts as busy, so the
  // app's next command goes to a new terminal and never into a program that is waiting for input.
  const program = (s) => s.running || (s.typed && !s.terminal.shellIntegration ? 'a command' : '');
  const folder = (s) => s.terminal.shellIntegration?.cwd?.fsPath || s.cwd;

  function start(sender, { id, shell, cwd, env }) {
    if (open.has(id)) throw new Error('This terminal is already running');
    const dir = isFolder(cwd) ? cwd : os.homedir();
    const fits = (x) => x.shell === shell && folder(x) === dir && !program(x);
    let s = left.find(fits) || [...open.values()].find((x) => fits(x) && !x.used && x.sender === sender && Date.now() - x.at < SAME_MOMENT);
    if (s) { left = left.filter((x) => x !== s); s.sender = sender; } else {
      const { command, args } = shellFor(shell, upstream);
      // isTransient: VS Code would otherwise save the terminal, variables included, to bring it back after a restart.
      const terminal = vscode.window.createTerminal({ name: `API Workbench: ${path.basename(dir) || dir}`, cwd: dir, shellPath: command, shellArgs: args, env: extraEnv(env), isTransient: true });
      s = { terminal, shell, cwd: dir, sender, used: false, typed: false, running: '', at: Date.now() };
    }
    open.set(id, s);
    s.terminal.show(true);
    // After the answer, when the page listens for this shell.
    setTimeout(() => tell(s, 'term-data', { data: `This shell is in VS Code's Terminal panel: "${s.terminal.name}".\r\nCommands the app runs are typed there.\r\n` }));
    return { cwd: dir, pid: 0 };
  }

  const guard = (fn) => async (e, args) => { try { return { ok: true, ...fn(args || {}, e) }; } catch (err) { return { ok: false, error: err.message }; } };
  // Asked once by each page that opens: the shells of the one before it stay in VS Code.
  // platform: neither Windows nor macOS, whose shells the page follows by what they print, which it doesn't see here.
  ipc.handle('term-shells', () => { left = all(); open.clear(); return { shells: upstream.listShells(), home: os.homedir(), platform: 'vscode' }; });
  ipc.handle('term-start', guard((args, e) => start(e.sender, args)));
  ipc.handle('term-state', guard(({ id }) => { const s = open.get(id); return s ? { cwd: folder(s), program: program(s) } : { gone: true }; }));
  ipc.on('term-input', (_e, { id, text }) => {
    const s = open.get(id); if (!s) return;
    s.used = true;
    if (/[\r\n]/.test(text)) { s.typed = true; s.terminal.show(true); }
    s.terminal.sendText(text, false);
  });
  ipc.on('term-kill', (_e, id) => { const s = open.get(id); if (!s) return; open.delete(id); if (!all().includes(s)) s.terminal.dispose(); });
  ipc.handle('term-open-external', (_e, cwd) => openOutside(vscode, cwd));
  // 'term-size', 'term-drawn' and 'term-focus' are about the app's own drawing: nothing to do.
  return { dispose() { for (const x of subscriptions) x?.dispose?.(); } };
}

// "Open the system's terminal here"
async function openOutside(vscode, cwd) {
  try {
    await vscode.commands.executeCommand('openInTerminal', vscode.Uri.file(isFolder(cwd) ? cwd : os.homedir()));
    return { ok: true };
  } catch (err) { return { ok: false, error: err.message }; }
}

module.exports = { register, shellFor, extraEnv };
