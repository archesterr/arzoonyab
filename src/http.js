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

// Aggregator links (e.g. Torob) bounce through their own redirect pages. Follow hops only while they stay on
// those hosts and return the first URL outside them: the shop's own page. null when it can't be resolved.
export async function resolveRedirect(url, isHop, fetchFn = fetch) {
  let u = new URL(url);
  for (let i = 0; i < 4 && isHop(u.hostname); i++) {
    const res = await fetchFn(u.href, { redirect: 'manual', headers: { 'user-agent': UA }, signal: AbortSignal.timeout(5000) });
    const loc = res.headers.get('location');
    if (!loc) return null;
    u = new URL(loc, u);
  }
  return isHop(u.hostname) || !/^https?:$/.test(u.protocol) ? null : u.href;
}
