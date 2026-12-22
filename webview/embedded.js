// Runs first in the Tools page shown in the main page's side panel (an iframe, webview/bridge.js). VS Code gives its
// theme (--vscode-* variables, vscode-* classes on <body>) to the webview's own page only: copied here, and kept in step.
// Everything else the page needs it takes from the main page's electronAPI (renderer/tools/api.js).
(function () {
  'use strict';
  const from = window.parent.document;
  const ours = (name) => name.startsWith('vscode-');
  function copyTheme() {
    const theirs = from.documentElement.style, mine = document.documentElement.style;
    for (const name of [...mine]) if (name.startsWith('--vscode-') && !theirs.getPropertyValue(name)) mine.removeProperty(name);
    for (const name of theirs) if (name.startsWith('--vscode-')) mine.setProperty(name, theirs.getPropertyValue(name));
    if (!document.body) return;
    document.body.classList.remove(...[...document.body.classList].filter(ours));
    document.body.classList.add(...[...from.body.classList].filter(ours));
  }
  copyTheme();
  document.addEventListener('DOMContentLoaded', copyTheme);
  const observer = new MutationObserver(copyTheme);
  observer.observe(from.documentElement, { attributes: true, attributeFilter: ['style'] });
  observer.observe(from.body, { attributes: true, attributeFilter: ['class'] });
})();
