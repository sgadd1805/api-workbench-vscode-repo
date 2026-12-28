// The activity bar's API Workbench view (host/sections.js says what is in it): draws the icons with the app's own
// drawings and tells the host which was picked.
(function () {
  'use strict';
  const vscode = acquireVsCodeApi();
  const nav = document.getElementById('sections');
  const drawings = import(document.currentScript.dataset.icons);
  import(document.currentScript.dataset.doubleShift).then((m) => m.wireDoubleShift(() => vscode.postMessage({ type: 'search' })));

  const add = (parent, tag, className, text = '') => {
    const el = document.createElement(tag);
    el.className = className; el.textContent = text;
    parent.append(el);
    return el;
  };

  function draw(items, icon) {
    const focused = document.activeElement?.dataset.id;
    nav.replaceChildren();
    for (const { id, title, icon: name, on, badge, dot, hint } of items) {
      const button = add(nav, 'button', 'section');
      button.dataset.id = id;
      button.title = hint;
      if (on) button.setAttribute('aria-current', 'true');
      add(button, 'span', 'drawing').innerHTML = icon(name, { size: 20 }); // the app's own markup, by name
      add(button, 'span', 'name', title);
      if (dot) add(button, 'span', 'dot');
      if (badge) add(button, 'span', 'badge', badge);
      if (id === focused) button.focus();
    }
  }

  nav.addEventListener('click', (e) => {
    const id = e.target.closest('.section')?.dataset.id;
    if (id) vscode.postMessage({ type: 'pick', id });
  });
  nav.addEventListener('keydown', (e) => {
    const all = [...nav.children], i = all.indexOf(document.activeElement);
    const to = { ArrowDown: i + 1, ArrowUp: i - 1, Home: 0, End: all.length - 1 }[e.key];
    if (to === undefined || !all[to]) return;
    e.preventDefault();
    all[to].focus();
  });
  window.addEventListener('message', async ({ data: m }) => { if (m?.type === 'sections') draw(m.items, (await drawings).icon); });
  vscode.postMessage({ type: 'ready' });
})();
