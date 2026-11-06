'use strict';
// The Session toolbar's login controls in VS Code. The desktop app's login window is an Electron browser
// window whose cookies and network traffic the app reads; VS Code has nothing like it. So Open opens the URL
// in the user's own browser, and Use session / Investigate, which need that window, say what to do instead.
// Registered after main/login.js and main/claude.js, replacing their handlers for these channels.

const COPY_BY_HAND = 'Copy the cookie or token from your browser\'s developer tools (Application → Cookies, or a request\'s '
  + 'Authorization header) into the project\'s auth or cookies.';
const NO_SESSION = `Use session can't read your browser's cookies in VS Code. ${COPY_BY_HAND}`;
const NO_INVESTIGATE = 'Investigate needs the desktop app\'s login window, which VS Code doesn\'t have. Use Import → HAR… '
  + 'with a HAR saved from your browser\'s Network panel instead.';

function register(ipc, vscode) {
  const replace = (channel, fn) => { ipc.removeHandler(channel); ipc.handle(channel, fn); };

  replace('open-login-window', async (_e, { url } = {}) => {
    let target;
    try {
      target = new URL(String(url || '').trim());
      if (!/^https?:$/.test(target.protocol)) throw new Error('bad protocol');
    } catch {
      return { ok: false, error: 'Enter a valid http(s) login URL' };
    }
    const opened = await vscode.env.openExternal(vscode.Uri.parse(target.href));
    if (!opened) return { ok: false, error: `VS Code didn't open ${target.href}` };
    vscode.window.showInformationMessage(`Opened ${target.host} in your browser. After you sign in there: ${COPY_BY_HAND}`);
    return { ok: true, error: null };
  });
  replace('hide-login-window', () => true);
  replace('login-session', () => ({ ok: false, error: NO_SESSION }));
  replace('investigate-browser', () => ({ ok: false, error: NO_INVESTIGATE }));
}

module.exports = { register, NO_SESSION, NO_INVESTIGATE };
