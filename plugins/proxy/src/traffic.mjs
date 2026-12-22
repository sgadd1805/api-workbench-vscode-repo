// The proxy, its certificate authority, and recorded exchanges as text, cURL and mock routes.
import proxyModule from 'api-workbench/main/proxy.js';
import proxyca from 'api-workbench/main/proxyca.js';
import mock from 'api-workbench/main/mock.js';
import { toCurl } from 'api-workbench/renderer/app/curl.js';
import { recordedHosts, recordedRoutes } from 'api-workbench/renderer/app/recorded.js';
import { prettyJson } from 'api-workbench/renderer/shared/json.js';

export const { createProxy } = proxyModule;
export { recordedHosts };
const MAX_KEPT = 1000;

export function createTraffic() {
  const list = []; // newest first
  return { list, add(x) { list.unshift(x); if (list.length > MAX_KEPT) list.length = MAX_KEPT; }, clear() { list.length = 0; } };
}

export async function loadCa(dir, { seal, unseal, regenerate }) {
  const ca = await proxyca.loadOrCreateCa(dir, { seal, unseal, regenerate });
  return { ...ca, signer: proxyca.leafSigner(ca), info: proxyca.caInfo(ca.certPem) };
}

const heads = (h) => Object.entries(h || {}).map(([k, v]) => `${k}: ${v}`).join('\n');
const bodyText = (b) => `${prettyJson(b?.body || '')}${b?.truncated ? '\n… (cut off)' : ''}`;
export const exchangeText = (x) => `${x.method} ${x.url}\n${heads(x.requestHeaders)}\n\n${bodyText(x.request)}\n\n${'-'.repeat(60)}\n${x.error ? `Failed: ${x.error}` : `HTTP ${x.status} ${x.statusText || ''} · ${x.time} ms${x.edited ? ' · edited at a breakpoint' : ''}\n${heads(x.responseHeaders)}\n\n${bodyText(x.response)}`}\n`;

export function exchangeCurl(x) {
  if (x.tunnel || x.method === 'CONNECT') throw new Error('This connection wasn\'t decrypted, so there is no request to copy');
  if (x.request.binary || x.request.truncated) throw new Error('The request body is binary or was cut off, so the cURL command would send something else');
  return toCurl({ method: x.method, url: x.url, headers: Object.fromEntries(Object.entries(x.requestHeaders).filter(([k]) => !/^(host|content-length|content-encoding|accept-encoding)$/i.test(k))), body: x.request.body });
}

export async function serveRecorded(exchanges, host, onHit = () => {}) {
  const routes = recordedRoutes(exchanges, { host });
  if (!routes.length) throw new Error(`No responses from ${host} were recorded`);
  const { url } = await mock.start({ id: host, routes }, onHit);
  return { host, url, routes: routes.length, stop: () => mock.stop(host) };
}

// A paused request as editable JSON, and back.
export const pausedText = (p) => JSON.stringify({ method: p.method, url: p.url, headers: p.headers, body: p.body }, null, 2);
export function parsePaused(text) {
  let r; try { r = JSON.parse(text); } catch (err) { throw new Error(`The edited request isn't valid JSON: ${err.message}`); }
  if (typeof r?.method !== 'string' || !/^https?:\/\//i.test(r.url || '')) throw new Error('The edited request needs a method and an http(s) url');
  if (r.body != null && typeof r.body !== 'string') r.body = JSON.stringify(r.body);
  return { method: r.method, url: r.url, headers: Object.fromEntries(Object.entries(r.headers || {}).map(([k, v]) => [k, String(v)])), body: r.body };
}

export function terminalEnv(port, caFile) {
  const url = `http://127.0.0.1:${port}`;
  return { HTTP_PROXY: url, HTTPS_PROXY: url, http_proxy: url, https_proxy: url, NO_PROXY: '', no_proxy: '', NODE_USE_ENV_PROXY: '1', JAVA_TOOL_OPTIONS: `-Dhttp.proxyHost=127.0.0.1 -Dhttp.proxyPort=${port} -Dhttps.proxyHost=127.0.0.1 -Dhttps.proxyPort=${port} -Dhttp.nonProxyHosts=`,
    ...(caFile && { NODE_EXTRA_CA_CERTS: caFile, CURL_CA_BUNDLE: caFile, REQUESTS_CA_BUNDLE: caFile, SSL_CERT_FILE: caFile }) };
}
