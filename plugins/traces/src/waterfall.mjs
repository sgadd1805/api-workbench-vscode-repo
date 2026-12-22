// One trace as HTML: the app's Trace tab for VS Code's colours.
import { treeOrder, spanLabel } from 'api-workbench/renderer/app/views/trace.js';

export const ms = (n) => (n >= 1000 ? `${(n / 1000).toFixed(2)} s` : `${n < 10 ? n.toFixed(1) : Math.round(n)} ms`);
const COLORS = ['blue', 'purple', 'green', 'orange', 'yellow', 'red'];
export const CSS = `.row{display:grid;grid-template-columns:minmax(220px,45%) 1fr 70px;gap:8px;align-items:center;padding:2px 4px;cursor:pointer}
.row:hover{background:var(--vscode-list-hoverBackground)}.row.sel{background:var(--vscode-list-inactiveSelectionBackground)}.row:focus{outline:1px solid var(--vscode-focusBorder)}
.name{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.track{position:relative;height:10px}.bar{position:absolute;height:10px;min-width:2px;border-radius:2px}.time{text-align:right}
.tag{font-size:.8em;border:1px solid var(--vscode-panel-border);padding:0 4px;margin-right:4px}`;

export function traceHtml(spans, selected, esc) {
  const t0 = Math.min(...spans.map((s) => s.start)), total = Math.max(Math.max(...spans.map((s) => s.end)) - t0, 0.001);
  const services = [...new Set(spans.map((s) => s.service))], color = (s) => `var(--vscode-charts-${COLORS[services.indexOf(s) % COLORS.length]})`;
  const errors = spans.filter((s) => s.status.code === 'error').length, sel = spans.find((s) => s.spanId === selected);
  const value = (v) => esc(typeof v === 'object' ? JSON.stringify(v) : v);
  return `<h2>${esc(treeOrder(spans)[0]?.span.name)}</h2><p>${spans.length} span${spans.length === 1 ? '' : 's'} · ${ms(total)} · ${services.map((s) => `<span style="color:${color(s)}">■</span> ${esc(s)}`).join(' ')}${errors ? ` · <span class="err">${errors} failed</span>` : ''}</p>
    ${treeOrder(spans).map(({ span: s, depth }) => {
      const label = spanLabel(s), bad = s.status.code === 'error';
      return `<div class="row${s.spanId === selected ? ' sel' : ''}" tabindex="0" data-send="span" data-id="${esc(s.spanId)}" title="${esc(`${s.service}: ${s.name}`)}">
        <div class="name${bad ? ' err' : ''}" style="padding-left:${Math.min(depth, 20) * 14}px">${label ? `<span class="tag">${label.tag}</span>` : ''}${esc(label?.tag === 'DB' ? label.text : s.name)}${bad ? ' ✗' : ''}</div>
        <div class="track"><span class="bar" style="left:${((s.start - t0) / total) * 99}%;width:${(s.ms / total) * 99}%;background:${bad ? 'var(--vscode-errorForeground)' : color(s.service)}"></span></div><div class="time">${ms(s.ms)}</div></div>`;
    }).join('')}
    ${sel ? `<h3>${esc(sel.name)}</h3><p class="hint">${esc(sel.service)} · ${esc(sel.kind)} · ${ms(sel.ms)}</p>${sel.status.message ? `<p class="err">${esc(sel.status.message)}</p>` : ''}
      <table>${Object.entries(sel.attributes).map(([k, v]) => `<tr><td class="mono">${esc(k)}</td><td class="mono">${value(v)}</td></tr>`).join('')}</table>
      ${sel.events.map((e) => `<h3>${esc(e.name)} <span class="hint">at ${ms(e.at - t0)}</span></h3>${e.attributes['exception.stacktrace'] ? `<pre>${esc(e.attributes['exception.stacktrace'])}</pre>` : `<table>${Object.entries(e.attributes).map(([k, v]) => `<tr><td class="mono">${esc(k)}</td><td class="mono">${value(v)}</td></tr>`).join('')}</table>`}`).join('')}` : '<p class="hint">Click a span for its attributes.</p>'}`;
}
