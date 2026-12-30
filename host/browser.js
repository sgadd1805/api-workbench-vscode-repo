'use strict';
// Web pages the app opens (links, Session → Login → Open) show in a VS Code tab: the built-in Simple Browser,
// beside the app. Setting apiWorkbench.openLinksIn: "vscode" (default) | "browser" (the default browser).
// Anything that isn't http(s), or a VS Code without Simple Browser, goes to the default browser / app.

const inVsCode = (vscode) => vscode.workspace.getConfiguration?.('apiWorkbench')?.get('openLinksIn', 'vscode') !== 'browser';

// → 'tab' | 'browser' | null (not opened)
async function openLink(vscode, url, { external = false } = {}) {
  const uri = vscode.Uri.parse(String(url));
  if (!external && /^https?$/i.test(uri.scheme) && inVsCode(vscode)) {
    try {
      await vscode.commands.executeCommand('simpleBrowser.api.open', uri, { viewColumn: vscode.ViewColumn.Beside, preserveFocus: false });
      return 'tab';
    } catch { /* no Simple Browser: the default browser instead */ }
  }
  // A web address, or a note in Obsidian, as the text it is: VS Code writes a Uri out with other escapes (+ becomes %2B, = becomes
  // %3D), which breaks a sign-in's and hides the note's path.
  return (await vscode.env.openExternal(/^(https?|obsidian)$/i.test(uri.scheme) ? String(url) : uri)) ? 'browser' : null;
}

module.exports = { openLink };
