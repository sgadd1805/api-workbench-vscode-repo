'use strict';
// The Session toolbar's login controls in VS Code. The desktop app's login window is an Electron browser
// window whose cookies and network traffic the app reads; VS Code has nothing like it. So Open opens the URL
// in a VS Code tab (Simple Browser, host/browser.js) or the user's own browser, and Use session /
// Investigate, which need that window, say what to do instead.
// Registered after main/login.js and main/claude.js, replacing their handlers for these channels.
const { openLink } = require('./browser');

const OPEN_IN_BROWSER = 'Open in Browser';
const COPY_IN_TAB = 'copy the cookie or token (Developer: Open Webview Developer Tools → Application → Cookies, or a '
  + 'request\'s Authorization header) into the project\'s auth or cookies.';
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
    const where = await openLink(vscode, target.href);
    if (!where) return { ok: false, error: `VS Code didn't open ${target.href}` };
    if (where === 'tab') {
      // Many sign-in pages refuse to be shown inside another page (X-Frame-Options / frame-ancestors), and
      // the tab is one: the user's own browser is the way out.
      Promise.resolve(vscode.window.showInformationMessage(`Opened ${target.host} in a VS Code tab. If it stays blank or sign-in `
        + `doesn't stick, the site won't run inside VS Code: open it in your browser. After you sign in: ${COPY_IN_TAB}`, OPEN_IN_BROWSER))
        .then((choice) => { if (choice === OPEN_IN_BROWSER) return openLink(vscode, target.href, { external: true }); })
        .catch(() => {});
    } else {
      vscode.window.showInformationMessage(`Opened ${target.host} in your browser. After you sign in there: ${COPY_BY_HAND}`);
    }
    return { ok: true, error: null };
  });
  replace('hide-login-window', () => true);
  replace('login-session', () => ({ ok: false, error: NO_SESSION }));
  replace('investigate-browser', () => ({ ok: false, error: NO_INVESTIGATE }));
}

module.exports = { register, NO_SESSION, NO_INVESTIGATE };
