import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';
const MAX_PER_HOST = 4; // politeness: across all users, never more than this many open requests per site
const hosts = new Map();

function slot(host) {
  let h = hosts.get(host);
  if (!h) hosts.set(host, (h = { active: 0, queue: [] }));
  return h;
}

async function limited(host, fn) {
  const h = slot(host);
  if (h.active >= MAX_PER_HOST) await new Promise((r) => h.queue.push(r));
  h.active++;
  try {
    return await fn();
  } finally {
    h.active--;
    h.queue.shift()?.();
  }
}

export function getJson(url, signal, headers = {}) {
  return limited(new URL(url).host, async () => {
    const res = await fetch(url, { signal, headers: { 'user-agent': UA, accept: 'application/json', 'accept-language': 'fa-IR,fa;q=0.9', ...headers } });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return res.json();
  });
}

// A redirect written into the page itself: <meta http-equiv="refresh" content="0;url=..."> or location.href/replace(...).
export function pageRedirect(html) {
  const meta = html.match(/<meta[^>]+http-equiv=["']?refresh["']?[^>]*content=["'][^"']*?url=([^"'>\s]+)/i)
    ?? html.match(/<meta[^>]+content=["'][^"']*?url=([^"'>\s]+)["'][^>]*http-equiv=["']?refresh/i);
  const js = html.match(/(?:window\.|document\.)?location(?:\.href)?\s*=\s*["']([^"']+)["']|location\.(?:replace|assign)\(\s*["']([^"']+)["']/);
  const raw = meta?.[1] ?? js?.[1] ?? js?.[2];
  return raw ? raw.replace(/&amp;/g, '&').replace(/\\\//g, '/') : null;
}

// First http(s) URL in a JSON answer that points outside the aggregator: the shop's own page.
export function externalUrl(json, isHop) {
  if (typeof json === 'string') {
    try { const u = new URL(json); return /^https?:$/.test(u.protocol) && !isHop(u.hostname) ? u.href : null; } catch { return null; }
  }
  if (json && typeof json === 'object') for (const v of Object.values(json)) { const found = externalUrl(v, isHop); if (found) return found; }
  return null;
}

// Aggregator links (e.g. Torob) bounce through their own redirect pages. Follow hops only while they stay on
// those hosts and return the first URL outside them: the shop's own page. null when it can't be resolved.
export async function resolveRedirect(url, isHop, fetchFn = fetch) {
  let u = new URL(url);
  for (let i = 0; i < 4 && isHop(u.hostname); i++) {
    const res = await fetchFn(u.href, { redirect: 'manual', headers: { 'user-agent': UA }, signal: AbortSignal.timeout(5000) });
    let loc = res.headers.get('location');
    const type = res.ok && !loc ? res.headers.get('content-type') ?? '' : '';
    if (/html/i.test(type)) loc = pageRedirect((await res.text()).slice(0, 500_000));
    else if (/json/i.test(type)) loc = externalUrl(await res.json().catch(() => null), isHop);
    if (!loc) return null;
    u = new URL(loc, u);
  }
  return isHop(u.hostname) || !/^https?:$/.test(u.protocol) ? null : u.href;
}

// Upstream data (search results, shop pages) decides which URLs we fetch, so nothing inside our own network.
export function privateIp(ip) {
  const v = ip.toLowerCase();
  if (v.startsWith('::ffff:')) return privateIp(v.slice(7));
  if (v.includes(':')) return v === '::1' || v === '::' || /^f[cd]/.test(v) || /^fe[89ab]/.test(v);
  const [a, b] = v.split('.').map(Number);
  return a === 0 || a === 10 || a === 127 || a >= 224 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31)
    || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127);
}

async function assertPublic(u, lookupFn) {
  if (!/^https?:$/.test(u.protocol)) throw new Error('blocked scheme');
  if (u.port && u.port !== '80' && u.port !== '443') throw new Error('blocked port');
  const host = u.hostname.replace(/^\[|\]$/g, '');
  const ips = isIP(host) ? [host] : (await lookupFn(host, { all: true })).map((a) => a.address);
  // shortcut: checks DNS then connects (a rebinding race is possible); pin the resolved IP with a custom agent if this ever matters
  if (!ips.length || ips.some(privateIp)) throw new Error('blocked address');
}

async function readCapped(res, max) {
  const reader = res.body?.getReader();
  if (!reader) return Buffer.alloc(0);
  const chunks = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return Buffer.concat(chunks);
    if ((size += value.length) > max) { await reader.cancel(); throw new Error('response too large'); }
    chunks.push(value);
  }
}

// GET a public URL taken from untrusted data: every redirect hop re-checked, body size capped.
export async function fetchPublic(url, { signal, max = 2_000_000, accept = '*/*', lookupFn = lookup } = {}) {
  let u = new URL(url);
  for (let hop = 0; hop < 5; hop++) {
    await assertPublic(u, lookupFn);
    const res = await limited(u.host, () => fetch(u.href, { signal, redirect: 'manual', headers: { 'user-agent': UA, accept, 'accept-language': 'fa-IR,fa;q=0.9' } }));
    const loc = res.status >= 300 && res.status < 400 && res.headers.get('location');
    if (loc) { await res.body?.cancel(); u = new URL(loc, u); continue; }
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return { url: u.href, type: res.headers.get('content-type') ?? '', body: await readCapped(res, max) };
  }
  throw new Error('too many redirects');
}
