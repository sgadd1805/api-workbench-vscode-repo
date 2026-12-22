// Talking to Spring Boot Actuator, read with API Workbench's renderer/app/actuator.js.
import { downHealth } from 'api-workbench/renderer/app/actuator.js';
export { healthRows, envRows, mappingRows, isInternalMapping, loggerRows } from 'api-workbench/renderer/app/actuator.js';

export function cleanBase(text) {
  let u; try { u = new URL(text.trim()); } catch { throw new Error('Enter an address such as http://localhost:8080/actuator'); }
  if (!/^https?:$/.test(u.protocol)) throw new Error('The address must start with http:// or https://');
  if (u.username || u.password) throw new Error('Leave the user and password out of the address: use Set Sign-in');
  return `${u.origin}${u.pathname.replace(/\/+$/, '') || '/actuator'}`;
}

export async function call(base, endpoint, { method = 'GET', body, authorization } = {}) {
  let res;
  try {
    res = await fetch(`${base}/${endpoint}`, { method, signal: AbortSignal.timeout(15000), redirect: 'manual', body: body && JSON.stringify(body),
      headers: { Accept: 'application/json', ...(body && { 'Content-Type': 'application/json' }), ...(authorization && { Authorization: authorization }) } });
  } catch (err) { throw new Error(err.name === 'TimeoutError' ? `${base} didn't answer within 15 seconds` : `Can't reach ${base}: ${err.cause?.code || err.cause?.message || err.message}`); }
  const text = await res.text();
  if (res.status === 204) return null;
  const down = endpoint === 'health' && downHealth(res.status, text);
  if (down) return down;
  if (res.status >= 300) throw new Error(`${base}/${endpoint} answered ${res.status}${res.status === 404 ? `: add ${endpoint.split('/')[0]} to management.endpoints.web.exposure.include` : res.status === 401 || res.status === 403 || res.status < 400 ? ': it needs a sign-in' : ''}`);
  try { return JSON.parse(text); } catch { throw new Error(`${base}/${endpoint} didn't answer with JSON. Is that the Actuator address?`); }
}

// The levels loggers had before they were first changed here, so they can be put back. changed: { name: level | null }
export async function setLevel(base, name, level, before, changed, options) {
  await call(base, `loggers/${encodeURIComponent(name)}`, { ...options, method: 'POST', body: { configuredLevel: level } });
  const next = { ...changed };
  if (!(name in next)) next[name] = before;
  if (next[name] === level) delete next[name];
  return next;
}

// 'com.example.PetController$Inner#list' in the handler → where to look in the sources
export function handlerSource(handler) {
  const m = /^([\w.$]+)#([\w$]+)/.exec(handler); if (!m) return null;
  const parts = m[1].split('$')[0].split('.');
  return { type: parts.at(-1), folder: parts.slice(0, -1).join('/'), method: m[2] };
}
export function methodLine(text, name) {
  const re = new RegExp(`^(?!\\s*(?:\\*|//|return\\b)).*[\\s>]${name.replace(/\$/g, '\\$&')}\\s*\\(`);
  const at = text.split(/\r?\n/).findIndex((l) => re.test(l) && !/[=.]\s*\w*\s*$/.test(l.slice(0, l.indexOf(name))));
  return Math.max(0, at);
}
