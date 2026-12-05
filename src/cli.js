// Ops from the server shell:  npm run cli -- <command> [args]
import { config } from './config.js';
import { openDb, audit } from './db.js';
import { extendUser, setExpiry, setBanned } from './subs.js';
import { wooShop, validDomain } from './adapters/woocommerce.js';
import { createVerifier } from './verify.js';
import { adapters } from './adapters/index.js';
import { wooShops } from './adapters/woocommerce.js';

const db = openDb(config.dbPath);
const [cmd, ...args] = process.argv.slice(2);
const userId = (phone) => db.prepare('SELECT id FROM users WHERE phone = ?').get(phone)?.id ?? die(`no user ${phone}`);
const num = (v) => (v === '-' || v == null ? null : Number(v));
function die(msg) { console.error(msg); process.exit(1); }
const isTorob = (h) => h === 'torob.com' || h.endsWith('.torob.com');
const plansNow = () => db.prepare('SELECT * FROM bnpl_plans WHERE enabled = 1').all();
const fmt = (ms) => (ms ? new Date(ms).toLocaleString('fa-IR', { timeZone: 'Asia/Tehran' }) : '-');

const commands = {
  'make-admin': ([phone]) => { db.prepare("UPDATE users SET role = 'admin' WHERE id = ?").run(userId(phone)); audit(db, null, userId(phone), 'make_admin'); },
  extend: ([phone, days]) => console.log('expires', fmt(extendUser(db, userId(phone), Number(days), null, 'cli_extend'))),
  expire: ([phone]) => setExpiry(db, userId(phone), Date.now()),
  ban: ([phone]) => setBanned(db, userId(phone), true),
  unban: ([phone]) => setBanned(db, userId(phone), false),
  users: () => console.table(db.prepare('SELECT id, phone, role, banned, expires_at FROM users ORDER BY id').all().map((u) => ({ ...u, expires_at: fmt(u.expires_at) }))),
  payments: () => console.table(db.prepare('SELECT p.id, u.phone, p.amount_toman, p.status, p.ref_id, p.created_at FROM payments p JOIN users u ON u.id = p.user_id ORDER BY p.id DESC LIMIT 50').all().map((p) => ({ ...p, created_at: fmt(p.created_at) }))),
  plans: () => console.table(db.prepare('SELECT * FROM plans').all()),
  // plan-set <id|new> <title> <days> <price_toman> [active 0/1]
  'plan-set': ([id, title, days, price, active = '1']) => {
    if (id === 'new') db.prepare('INSERT INTO plans(title, days, price_toman, active) VALUES (?,?,?,?)').run(title, +days, +price, +active);
    else db.prepare('UPDATE plans SET title = ?, days = ?, price_toman = ?, active = ? WHERE id = ?').run(title, +days, +price, +active, +id);
  },
  bnpl: () => console.table(db.prepare('SELECT * FROM bnpl_plans').all()),
  shops: () => console.table(db.prepare('SELECT * FROM shops').all()),
  // diagnose <name> [model]: raw data from every source plus the shop check on the first offers; paste the output for debugging
  diagnose: async ([name, ...model]) => {
    const q = `${name ?? ''} ${model.join(' ')}`.trim();
    if (!q) die('usage: diagnose <name> [model]');
    const verify = createVerifier({ getPlans: plansNow, isAggregator: isTorob });
    const samples = [];
    for (const a of [...adapters, ...wooShops(db)]) {
      try {
        const items = await a.search(q, AbortSignal.timeout(20000));
        console.log(`\n== ${a.id}: ${items.length} items`);
        if (items[0]) console.log(JSON.stringify({ ...items[0], raw: undefined, text: items[0].text?.slice(0, 200) }), '\nraw:', JSON.stringify(items[0].raw ?? null).slice(0, 2000));
        samples.push(...items.slice(0, 2));
      } catch (e) {
        console.log(`\n== ${a.id}: FAILED ${e.message}`);
      }
    }
    for (const it of samples) {
      console.log(`\n-- ${it.seller ?? '?'}: ${it.link}`);
      if (isTorob(new URL(it.link).hostname)) {
        const r = await fetch(it.link, { redirect: 'manual', headers: { 'user-agent': 'Mozilla/5.0' }, signal: AbortSignal.timeout(15000) }).catch((e) => ({ error: e.message }));
        const body = r.text ? (await r.text()).replace(/\s+/g, ' ').slice(0, 400) : '';
        console.log('   torob answers:', JSON.stringify({ status: r.status, error: r.error, type: r.headers?.get('content-type'), location: r.headers?.get('location'), body }));
      }
      const link = isTorob(new URL(it.link).hostname) ? `/go?u=${encodeURIComponent(it.link)}` : it.link;
      const v = await verify({ link, price: it.price }, AbortSignal.timeout(20000)).catch((e) => ({ ok: false, reason: e.message }));
      console.log('   check:', JSON.stringify({ ok: v.ok, reason: v.reason, url: v.url, price: v.price, priceChecked: v.priceChecked, providers: v.providers, debug: v.debug }));
    }
  },
  // inspect <shop or torob url> [listing price in toman]: runs the same shop-page check users get, with its reasons
  inspect: async ([url, price]) => {
    if (!/^https?:\/\//.test(url ?? '')) die('usage: inspect <url> [price_toman]');
    const verify = createVerifier({ getPlans: plansNow, isAggregator: isTorob });
    const link = isTorob(new URL(url).hostname) ? `/go?u=${encodeURIComponent(url)}` : url;
    const v = await verify({ link, price: Number(price) || null }, AbortSignal.timeout(20000));
    console.dir({ ...v, installments: v.installments?.map((p) => `${p.label}: ${p.installments} x ${p.per} (total ${p.total})`) }, { depth: 4 });
  },
  // shop-add <domain> <label>: only added if the shop really answers the WooCommerce Store API
  'shop-add': async ([domain, ...label]) => {
    domain = String(domain ?? '').toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, '');
    if (!validDomain(domain) || !label.length) die('usage: shop-add <domain> <label>');
    try {
      const items = await wooShop({ domain, label: label.join(' ') }).search('', AbortSignal.timeout(15000));
      console.log(`ok: ${domain} answered with ${items.length} products, e.g.`, items[0]?.title ?? '-', items[0]?.price ?? '');
    } catch (e) {
      die(`${domain} does not answer the WooCommerce Store API (${e.message}); not added`);
    }
    db.prepare('INSERT OR REPLACE INTO shops(domain, label, enabled) VALUES (?,?,1)').run(domain, label.join(' '));
  },
  'shop-rm': ([domain]) => console.log(db.prepare('DELETE FROM shops WHERE domain = ?').run(domain).changes ? 'removed' : 'not found'),
  // consistent online copy, safe while the app is running (no sqlite3 binary in the image)
  backup: ([path = `/data/backup-${new Date().toISOString().slice(0, 10)}.db`]) => {
    db.exec(`VACUUM INTO '${path.replaceAll("'", "''")}'`);
    console.log('backup written to', path);
  },
  // bnpl-set <id> <provider> <label> <installments|-> <fee|apr> <rate_min|-> [rate_max|-] [first_at_checkout 0/1]
  'bnpl-set': ([id, provider, label, n, kind, min, max = min, first = '1']) => {
    if (!id || !provider || !label || !['fee', 'apr'].includes(kind)) die('usage: bnpl-set <id> <provider> <label> <installments|-> <fee|apr> <rate_min|-> [rate_max|-] [first_at_checkout 0/1]');
    db.prepare('INSERT OR REPLACE INTO bnpl_plans(id, provider, label, installments, kind, rate_min, rate_max, first_at_checkout) VALUES (?,?,?,?,?,?,?,?)')
      .run(id, provider, label, num(n), kind, num(min), num(max), +first);
  },
  'bnpl-note': ([id, ...text]) => db.prepare('UPDATE bnpl_plans SET note = ? WHERE id = ?').run(text.join(' ') || null, id),
  'bnpl-off': ([id]) => db.prepare('UPDATE bnpl_plans SET enabled = 0 WHERE id = ?').run(id),
  'bnpl-on': ([id]) => db.prepare('UPDATE bnpl_plans SET enabled = 1 WHERE id = ?').run(id),
};

if (!commands[cmd]) die(`commands: ${Object.keys(commands).join(', ')}`);
await commands[cmd](args);
db.close();
