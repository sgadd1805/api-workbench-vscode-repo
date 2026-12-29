// The activity bar's API Workbench view (host/sections.js says what is in it): draws the groups and their pages
// with the app's own drawings, and tells the host what was picked or folded.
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
    const focused = document.activeElement?.dataset.key;
    nav.replaceChildren();
    const row = ({ id, group, title, icon: name, on, open, badge, dot, hint }, within) => {
      const button = add(nav, 'button', `section${group ? ' group' : ''}${within ? ' within' : ''}`);
      button.dataset.key = group ? `group ${group}` : id;
      if (group) { button.dataset.group = group; button.setAttribute('aria-expanded', String(open)); } else button.dataset.id = id;
      button.title = hint;
      if (on && !group) button.setAttribute('aria-current', 'true');
      if (on && group) button.classList.add('has-current');
      if (!within) add(button, 'span', 'fold').innerHTML = group ? icon(open ? 'chevron-down' : 'chevron-right', { size: 12 }) : ''; // the app's own markup, by name
      add(button, 'span', 'drawing').innerHTML = icon(name, { size: within ? 16 : 18 });
      add(button, 'span', 'name', title);
      if (dot && !open) add(button, 'span', 'dot');
      if (badge && !open) add(button, 'span', 'badge', badge); // unfolded, its pages have them
      if (button.dataset.key === focused) button.focus();
    };
    for (const item of items) {
      row(item, false);
      if (item.group && item.open) for (const page of item.pages) row(page, true);
    }
  }

  nav.addEventListener('click', (e) => {
    const button = e.target.closest('.section'); if (!button) return;
    const { id, group } = button.dataset;
    if (group) vscode.postMessage({ type: 'fold', group, open: button.getAttribute('aria-expanded') !== 'true' });
    else vscode.postMessage({ type: 'pick', id });
  });
  nav.addEventListener('keydown', (e) => {
    const all = [...nav.children], i = all.indexOf(document.activeElement), { group } = document.activeElement.dataset;
    // As in VS Code's own trees: right unfolds, left folds, or goes from a page to its group.
    if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
      const open = e.key === 'ArrowRight';
      if (group) vscode.postMessage({ type: 'fold', group, open });
      else if (!open && all[i]?.classList.contains('within')) all.slice(0, i).findLast((x) => x.dataset.group)?.focus();
      return;
    }
    const to = { ArrowDown: i + 1, ArrowUp: i - 1, Home: 0, End: all.length - 1 }[e.key];
    if (to === undefined || !all[to]) return;
    e.preventDefault();
    all[to].focus();
  });
  window.addEventListener('message', async ({ data: m }) => { if (m?.type === 'sections') draw(m.items, (await drawings).icon); });
  vscode.postMessage({ type: 'ready' });
})();
