import http from 'node:http';
import { createHmac, randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { readdirSync } from 'node:fs';
import { join, extname, normalize, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { config as defaultConfig } from './config.js';
import { openDb } from './db.js';
import { hashPassword, verifyPassword, createSession, userFromToken, deleteSession, validPhone, validPassword, isActive } from './auth.js';
import { extendUser, setExpiry, setBanned, startPayment, confirmPayment } from './subs.js';
import { createSearch } from './search.js';
import { zarinpal } from './zarinpal.js';
import { adapters } from './adapters/index.js';
import { wooShops } from './adapters/woocommerce.js';
import { resolveRedirect } from './http.js';
import { fetchLogos, listLogos, isLogoFile } from './logos.js';
import { createVerifier } from './verify.js';

const PUBLIC = fileURLToPath(new URL('../public/', import.meta.url));
const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.webmanifest': 'application/manifest+json', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2',
  '.ico': 'image/x-icon', '.jpg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif',
};
const CSP = "default-src 'self'; img-src 'self' data:; script-src 'self'; style-src 'self'; font-src 'self'; connect-src 'self'; manifest-src 'self'; worker-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'";
const DUMMY_HASH = hashPassword('timing-equalizer');

class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

function rateLimiter(max, windowMs) {
  const hits = new Map();
  return (key) => {
    const now = Date.now();
    let h = hits.get(key);
    if (!h || h.reset < now) {
      if (hits.size > 50_000) for (const [k, v] of hits) if (v.reset < now) hits.delete(k);
      hits.set(key, (h = { n: 0, reset: now + windowMs }));
    }
    return ++h.n <= max;
  };
}

async function readJson(req) {
  if (!String(req.headers['content-type']).startsWith('application/json')) throw new HttpError(415, 'json only'); // also blocks form-based CSRF
  let size = 0;
  const chunks = [];
  for await (const c of req) {
    if ((size += c.length) > 16_384) throw new HttpError(413, 'body too large');
    chunks.push(c);
  }
  try { return JSON.parse(Buffer.concat(chunks).toString() || '{}'); } catch { throw new HttpError(400, 'bad json'); }
}

const cookie = (req, name) => (req.headers.cookie ?? '').split(/;\s*/).find((c) => c.startsWith(name + '='))?.slice(name.length + 1);

const isTorob = (host) => host === 'torob.com' || host.endsWith('.torob.com');

// Provider logos the operator dropped into public/bnpl/ (<provider>.svg|png|webp); read once at boot.
export function findLogos(dir = join(PUBLIC, 'bnpl')) {
  try {
    return Object.fromEntries(readdirSync(dir).filter((f) => /^[a-z0-9-]+\.(svg|png|webp)$/.test(f)).map((f) => [f.replace(/\.\w+$/, ''), `/bnpl/${f}`]));
  } catch {
    return {};
  }
}

export function createApp({ db, search, zp, config, logos = {}, logoDir = null, verify = null }) {
  // /api/verify only fetches links this server handed out: each result carries an HMAC of its link.
  const secret = randomBytes(32);
  const sign = (link) => createHmac('sha256', secret).update(link).digest('base64url').slice(0, 22);
  const verifyLimit = rateLimiter(120, 60_000);
  const logoMap = typeof logos === 'function' ? logos : () => logos;
  const loginLimit = rateLimiter(10, 10 * 60_000);
  const searchLimit = rateLimiter(20, 60_000);
  const ipOf = (req) => (config.trustProxy && String(req.headers['x-forwarded-for'] ?? '').split(',')[0].trim()) || req.socket.remoteAddress;

  const send = (res, status, body, headers = {}) => {
    res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...headers });
    res.end(typeof body === 'string' ? body : JSON.stringify(body));
  };
  const sessionCookie = (token, maxAge) =>
    `sid=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${config.cookieSecure ? '; Secure' : ''}`;
  const canSearch = (u) => config.freeMode || isActive(u);
  const me = (u) => ({ phone: u.phone, role: u.role, expiresAt: u.expires_at, active: canSearch(u), free: !!config.freeMode });

  function requireUser(req) {
    const u = userFromToken(db, cookie(req, 'sid'));
    if (!u) throw new HttpError(401, 'لطفاً وارد شوید');
    return u;
  }
  function requireAdmin(req) {
    const u = requireUser(req);
    if (u.role !== 'admin') throw new HttpError(403, 'forbidden');
    return u;
  }

  const routes = {
    'GET /healthz': (req, res) => send(res, 200, { ok: true }),

    'POST /api/register': async (req, res) => {
      const { phone, password } = await readJson(req);
      if (!validPhone(phone)) throw new HttpError(400, 'شماره موبایل معتبر نیست (مثل 09121234567)');
      if (!validPassword(password)) throw new HttpError(400, 'رمز عبور حداقل ۸ کاراکتر');
      if (!loginLimit('reg:' + ipOf(req))) throw new HttpError(429, 'تعداد تلاش زیاد است، کمی بعد امتحان کنید');
      if (db.prepare('SELECT 1 FROM users WHERE phone = ?').get(phone)) throw new HttpError(409, 'این شماره قبلاً ثبت شده');
      const { lastInsertRowid: id } = db.prepare('INSERT INTO users(phone, pass, created_at) VALUES (?,?,?)').run(phone, hashPassword(password), Date.now());
      const token = createSession(db, Number(id));
      send(res, 200, me(userFromToken(db, token)), { 'set-cookie': sessionCookie(token, 30 * 86400) });
    },

    'POST /api/login': async (req, res) => {
      const { phone, password } = await readJson(req);
      if (!loginLimit('login:' + ipOf(req))) throw new HttpError(429, 'تعداد تلاش زیاد است، کمی بعد امتحان کنید');
      const u = validPhone(phone) && typeof password === 'string' ? db.prepare('SELECT * FROM users WHERE phone = ?').get(phone) : null;
      const ok = verifyPassword(String(password ?? ''), u?.pass ?? DUMMY_HASH) && !!u; // same cost whether or not the user exists
      if (!ok) throw new HttpError(401, 'شماره یا رمز عبور اشتباه است');
      if (u.banned) throw new HttpError(403, 'حساب شما مسدود است');
      const token = createSession(db, u.id);
      send(res, 200, me(u), { 'set-cookie': sessionCookie(token, 30 * 86400) });
    },

    'POST /api/logout': (req, res) => {
      deleteSession(db, cookie(req, 'sid'));
      send(res, 200, { ok: true }, { 'set-cookie': sessionCookie('', 0) });
    },

    'GET /api/me': (req, res) => send(res, 200, me(requireUser(req))),

    'GET /api/plans': (req, res) => config.freeMode ? send(res, 200, []) :
      send(res, 200, db.prepare('SELECT id, title, days, price_toman AS price FROM plans WHERE active = 1 ORDER BY days').all()),

    'POST /api/pay': async (req, res) => {
      const user = requireUser(req);
      const { planId } = await readJson(req);
      if (config.freeMode) throw new HttpError(403, 'در دوره آزمایشی خرید اشتراک غیرفعال است');
      if (!zp.configured) throw new HttpError(503, 'درگاه پرداخت هنوز تنظیم نشده');
      const url = await startPayment(db, zp, { user, planId: Number(planId), callbackUrl: `${config.publicUrl}/api/pay/callback` });
      send(res, 200, { url });
    },

    'GET /api/pay/callback': async (req, res, url) => {
      const r = await confirmPayment(db, zp, { authority: url.searchParams.get('Authority') ?? '', status: url.searchParams.get('Status') });
      send(res, 302, '', { location: `/#account?pay=${r === 'ok' ? 'ok' : 'failed'}` });
    },

    'GET /api/search': async (req, res, url) => {
      const user = requireUser(req);
      if (!canSearch(user)) throw new HttpError(402, 'اشتراک شما فعال نیست');
      if (!searchLimit('s:' + user.id)) throw new HttpError(429, 'جستجوها زیاد است، یک دقیقه صبر کنید');
      const p = url.searchParams;
      const name = (p.get('name') ?? '').trim().slice(0, 80);
      const model = (p.get('model') ?? '').trim().slice(0, 80);
      if ((name + model).length < 2) throw new HttpError(400, 'نام یا مدل کالا را وارد کنید');
      const payment = ['any', 'once', 'installment'].includes(p.get('payment')) ? p.get('payment') : 'any';
      const data = await search({ name, model, original: p.get('original') === '1', guaranteed: p.get('guaranteed') === '1', payment });
      const admin = user.role === 'admin';
      for (const r of data.results) {
        // users see shops, not the sites we gathered them from; aggregator links go through /go to the shop itself
        if (isTorob(new URL(r.link).hostname)) r.link = `/go?u=${encodeURIComponent(r.link)}`;
        if (!admin) { delete r.site; delete r.siteLabel; }
        r.sig = sign(r.link);
      }
      send(res, 200, { ...data, sites: admin ? data.sites : undefined, logos: logoMap() });
    },

    // Checks up to 10 offers on the shops' own pages: real price, stock, shipping, accepted installment providers.
    'POST /api/verify': async (req, res) => {
      const user = requireUser(req);
      if (!canSearch(user)) throw new HttpError(402, 'اشتراک شما فعال نیست');
      if (!verify) throw new HttpError(503, 'verification is off');
      const { items } = await readJson(req);
      if (!Array.isArray(items) || !items.length || items.length > 10) throw new HttpError(400, 'bad request');
      if (!verifyLimit('v:' + user.id)) throw new HttpError(429, 'درخواست‌ها زیاد است، یک دقیقه صبر کنید');
      const out = await Promise.all(items.map(async (it) => {
        const link = String(it?.link ?? '');
        if (!it?.sig || sign(link) !== it.sig) return { sig: it?.sig, ok: false };
        const offer = { link, price: Number(it.price) || null, listPrice: Number(it.listPrice) || null, accepted: Array.isArray(it.accepted) ? it.accepted.map(String) : [] };
        try {
          const v = await verify(offer, AbortSignal.timeout(9000));
          if (user.role !== 'admin') { delete v.debug; delete v.reason; }
          return { sig: it.sig, ...v };
        } catch (e) {
          return { sig: it.sig, ok: false, ...(user.role === 'admin' && { reason: e.message }) };
        }
      }));
      send(res, 200, out);
    },

    // Resolves a Torob offer to the shop's own page at click time (lazy: one request per click, not per result).
    'GET /go': async (req, res, url) => {
      requireUser(req);
      let target;
      try { target = new URL(url.searchParams.get('u')); } catch { throw new HttpError(400, 'bad link'); }
      if (target.protocol !== 'https:' || !isTorob(target.hostname)) throw new HttpError(400, 'bad link'); // not an open redirect
      const shop = await resolveRedirect(target.href, isTorob).catch(() => null);
      send(res, 302, '', { location: shop ?? target.href });
    },

    'GET /api/admin/users': (req, res, url) => {
      requireAdmin(req);
      const q = `%${(url.searchParams.get('q') ?? '').replace(/[%_]/g, '')}%`;
      send(res, 200, db.prepare(`SELECT id, phone, role, expires_at AS expiresAt, banned, created_at AS createdAt
        FROM users WHERE phone LIKE ? ORDER BY id DESC LIMIT 200`).all(q));
    },

    'POST /api/admin/user': async (req, res) => {
      const admin = requireAdmin(req);
      const { id, addDays, expireNow, banned } = await readJson(req);
      if (!db.prepare('SELECT 1 FROM users WHERE id = ?').get(Number(id))) throw new HttpError(404, 'user not found');
      if (Number.isInteger(addDays) && addDays !== 0 && Math.abs(addDays) <= 3650) extendUser(db, Number(id), addDays, admin.id, 'admin_extend');
      if (expireNow === true) setExpiry(db, Number(id), Date.now(), admin.id);
      if (typeof banned === 'boolean') setBanned(db, Number(id), banned, admin.id);
      send(res, 200, db.prepare('SELECT id, phone, role, expires_at AS expiresAt, banned FROM users WHERE id = ?').get(Number(id)));
    },
  };

  // Icons downloaded from provider sites are third-party bytes: never let one run as a page on our origin.
  async function serveLogo(res, name) {
    const body = logoDir && isLogoFile(name) ? await readFile(join(logoDir, name)).catch(() => null) : null;
    if (!body) throw new HttpError(404, 'not found');
    res.writeHead(200, {
      'content-type': TYPES[extname(name)], 'cache-control': 'public, max-age=86400',
      'content-security-policy': "default-src 'none'; img-src data:; style-src 'unsafe-inline'; sandbox", // many SVG icons embed a data: image
    });
    res.end(body);
  }

  async function serveStatic(req, res, pathname) {
    let rel;
    try { rel = normalize(decodeURIComponent(pathname === '/' ? '/index.html' : pathname)); } catch { throw new HttpError(400, 'bad path'); }
    const file = join(PUBLIC, rel);
    if (!file.startsWith(PUBLIC)) throw new HttpError(404, 'not found');
    const body = await readFile(file).catch(() => null);
    if (!body) throw new HttpError(404, 'not found');
    res.writeHead(200, { 'content-type': TYPES[extname(file)] ?? 'application/octet-stream', 'cache-control': 'no-cache' });
    res.end(body);
  }

  return http.createServer(async (req, res) => {
    res.setHeader('content-security-policy', CSP);
    res.setHeader('x-content-type-options', 'nosniff');
    res.setHeader('referrer-policy', 'no-referrer');
    res.setHeader('permissions-policy', 'camera=(), microphone=(), geolocation=()');
    if (config.cookieSecure) res.setHeader('strict-transport-security', 'max-age=31536000');
    try {
      const url = new URL(req.url, 'http://x');
      const route = routes[`${req.method} ${url.pathname}`];
      if (route) return await route(req, res, url);
      if (url.pathname.startsWith('/api/')) throw new HttpError(404, 'not found');
      if (url.pathname.startsWith('/logos/')) return await serveLogo(res, url.pathname.slice(7));
      if (req.method !== 'GET' && req.method !== 'HEAD') throw new HttpError(405, 'method not allowed');
      await serveStatic(req, res, url.pathname);
    } catch (e) {
      const status = e.status ?? 500;
      if (status === 500) console.error(e);
      if (!res.headersSent) send(res, status, { error: status === 500 ? 'خطای داخلی' : e.message });
      else res.end();
    }
  });
}

export const bnplPlans = (db) => db.prepare('SELECT * FROM bnpl_plans WHERE enabled = 1').all();

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const config = defaultConfig;
  const db = openDb(config.dbPath);
  const search = createSearch({ adapters: () => [...adapters, ...wooShops(db)], getPlans: () => bnplPlans(db), timeoutMs: config.searchTimeoutMs });
  const logoDir = join(dirname(config.dbPath), 'logos');
  const refreshLogos = () => fetchLogos(logoDir).then((l) => console.log('logos:', Object.keys(l).join(', ') || 'none yet'));
  refreshLogos();
  setInterval(refreshLogos, 6 * 3600_000).unref(); // retries only providers still missing
  const operatorLogos = findLogos(); // files in public/bnpl/ win over downloaded ones
  const verify = createVerifier({ getPlans: () => bnplPlans(db), isAggregator: isTorob });
  const server = createApp({ db, search, zp: zarinpal(config.zarinpal), config, logoDir, verify, logos: () => ({ ...listLogos(logoDir), ...operatorLogos }) });
  server.listen(config.port, () => console.log(`listening on :${config.port}`));
  const stop = () => server.close(() => { db.close(); process.exit(0); });
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);
}
