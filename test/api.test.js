import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../src/db.js';
import { createApp, bnplPlans } from '../src/server.js';
import { createSearch } from '../src/search.js';

let server, base, db;
const fakeSite = { id: 'fake', label: 'Fake', search: async () => [
  { title: 'Swatch Moonswatch', seller: 'S', price: 1000, link: 'https://s/1', text: 'اسنپ پی' },
  { title: 'Swatch Moonswatch', seller: 'T', price: 2000, link: 'https://torob.com/p/abc/' },
] };

before(async () => {
  db = openDb(':memory:');
  const search = createSearch({ adapters: [fakeSite], getPlans: () => bnplPlans(db) });
  server = createApp({ db, search, zp: { configured: false }, config: { cookieSecure: false, trustProxy: false, publicUrl: 'http://x' } });
  await new Promise((r) => server.listen(0, r));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => server.close());

const call = (path, { body, sid, method } = {}) =>
  fetch(base + path, {
    method: method ?? (body ? 'POST' : 'GET'),
    headers: { ...(body && { 'content-type': 'application/json' }), ...(sid && { cookie: `sid=${sid}` }) },
    body: body && JSON.stringify(body),
    redirect: 'manual',
  });
const sidOf = (res) => res.headers.get('set-cookie')?.match(/sid=([^;]*)/)?.[1];

test('register, subscription gate, admin extend, search', async () => {
  let r = await call('/api/register', { body: { phone: '09120000001', password: 'password123' } });
  assert.equal(r.status, 200);
  const sid = sidOf(r);
  assert.equal((await r.json()).active, false);

  assert.equal((await call('/api/register', { body: { phone: '09120000001', password: 'password123' } })).status, 409);
  assert.equal((await call('/api/register', { body: { phone: '123', password: 'password123' } })).status, 400);
  assert.equal((await call('/api/login', { body: { phone: '09120000001', password: 'nope-nope' } })).status, 401);
  assert.equal((await call('/api/search?name=swatch&model=moonswatch', { sid })).status, 402, 'no subscription, no search');
  assert.equal((await call('/api/search?name=swatch&model=moonswatch')).status, 401);
  assert.equal((await call('/api/admin/users', { sid })).status, 403, 'users cannot reach admin');

  // second account becomes admin (as `npm run cli -- make-admin` does) and extends the first
  r = await call('/api/register', { body: { phone: '09120000002', password: 'password123' } });
  const adminSid = sidOf(r);
  db.prepare("UPDATE users SET role = 'admin' WHERE phone = '09120000002'").run();
  const users = await (await call('/api/admin/users?q=0001', { sid: adminSid })).json();
  assert.equal(users.length, 1);
  r = await call('/api/admin/user', { sid: adminSid, body: { id: users[0].id, addDays: 30 } });
  assert.ok((await r.json()).expiresAt > Date.now() + 29 * 86400_000);

  r = await call('/api/search?name=swatch&model=moonswatch&payment=installment', { sid });
  assert.equal(r.status, 200);
  const data = await r.json();
  assert.equal(data.results[0].installments[0].provider, 'snapppay', 'the plan the seller accepts is first');
  assert.equal(data.results[0].installments[0].per, 250);
  assert.deepEqual(data.results[0].installments.map((p) => p.id), ['snapppay-4'], 'only plans this seller accepts');
  assert.deepEqual(data.results[0].providers, ['snapppay'], 'accepted providers travel with the offer for their icons');
  assert.match(data.results[0].sig, /^[\w-]{22}$/);
  assert.equal(data.sites, undefined, 'users never see which sites we searched');
  assert.equal(data.results[0].siteLabel, undefined);
  const all = await (await call('/api/search?name=swatch&model=moonswatch', { sid })).json();
  assert.equal(all.results[1].link, '/go?u=' + encodeURIComponent('https://torob.com/p/abc/'), 'aggregator links go via /go');
  assert.equal((await call('/go?u=' + encodeURIComponent('https://evil.example/x'), { sid })).status, 400, '/go is not an open redirect');
  assert.equal((await call('/go?u=' + encodeURIComponent('https://torob.com/p/abc/'))).status, 401, '/go needs a login');

  // admin expires and bans: sessions die immediately
  await call('/api/admin/user', { sid: adminSid, body: { id: users[0].id, expireNow: true } });
  assert.equal((await call('/api/search?name=swatch&model=moonswatch', { sid })).status, 402);
  await call('/api/admin/user', { sid: adminSid, body: { id: users[0].id, banned: true } });
  assert.equal((await call('/api/me', { sid })).status, 401);
  assert.equal((await call('/api/login', { body: { phone: '09120000001', password: 'password123' } })).status, 403);
});

test('csrf / input guards and security headers', async () => {
  const r = await fetch(base + '/api/login', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: 'phone=1' });
  assert.equal(r.status, 415);
  const home = await call('/');
  assert.equal(home.status, 200);
  assert.match(home.headers.get('content-security-policy'), /script-src 'self'/);
  assert.equal((await call('/..%2f..%2fpackage.json')).status, 404);
  assert.equal((await call('/api/pay', { body: { planId: 1 }, sid: 'bogus' })).status, 401);
});

test('FREE_MODE: any logged-in user searches, payments and plans are off', async () => {
  const fdb = openDb(':memory:');
  const search = createSearch({ adapters: [fakeSite], getPlans: () => bnplPlans(fdb) });
  const free = createApp({ db: fdb, search, zp: { configured: true }, config: { cookieSecure: false, trustProxy: false, publicUrl: 'http://x', freeMode: true } });
  await new Promise((r) => free.listen(0, r));
  const url = `http://127.0.0.1:${free.address().port}`;
  try {
    const r = await fetch(url + '/api/register', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ phone: '09120000009', password: 'password123' }) });
    assert.deepEqual([(await r.clone().json()).active, (await r.json()).free], [true, true]);
    const sid = `sid=${sidOf(r)}`;
    assert.equal((await fetch(url + '/api/search?name=swatch&model=moonswatch', { headers: { cookie: sid } })).status, 200);
    assert.equal((await fetch(url + '/api/search?name=swatch&model=moonswatch')).status, 401, 'login still required');
    assert.deepEqual(await (await fetch(url + '/api/plans')).json(), []);
    assert.equal((await fetch(url + '/api/pay', { method: 'POST', headers: { 'content-type': 'application/json', cookie: sid }, body: '{"planId":1}' })).status, 403);
  } finally {
    free.close();
  }
});

test('verify only fetches links this server signed; logos are served sandboxed', async () => {
  const { mkdtempSync, writeFileSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const vdb = openDb(':memory:');
  const logoDir = mkdtempSync(join(tmpdir(), 'lg-'));
  writeFileSync(join(logoDir, 'snapppay.png'), Buffer.from('\x89PNG\r\n\x1a\n', 'latin1'));
  const seen = [];
  const app = createApp({
    db: vdb, search: createSearch({ adapters: [fakeSite], getPlans: () => bnplPlans(vdb) }), zp: { configured: false },
    config: { cookieSecure: false, publicUrl: 'http://x', freeMode: true }, logoDir, logos: { snapppay: '/logos/snapppay.png' },
    verify: async (offer) => { seen.push(offer.link); return { ok: true, price: 900, priceChecked: true, installments: [], debug: { gateways: ['x'] } }; },
  });
  await new Promise((r) => app.listen(0, r));
  const url = `http://127.0.0.1:${app.address().port}`;
  const post = (path, body, sid) => fetch(url + path, { method: 'POST', headers: { 'content-type': 'application/json', ...(sid && { cookie: sid }) }, body: JSON.stringify(body) });
  try {
    const sid = `sid=${sidOf(await post('/api/register', { phone: '09120000077', password: 'password123' }))}`;
    const data = await (await fetch(url + '/api/search?name=swatch&model=moonswatch', { headers: { cookie: sid } })).json();
    assert.deepEqual(data.logos, { snapppay: '/logos/snapppay.png' });
    const r = data.results[0];
    const out = await (await post('/api/verify', { items: [
      { link: r.link, sig: r.sig, price: r.price },
      { link: 'http://169.254.169.254/latest/meta-data', sig: r.sig },
    ] }, sid)).json();
    assert.deepEqual(out.map((o) => o.ok), [true, false]);
    assert.equal(out[0].debug, undefined, 'diagnostics are for admins only');
    assert.deepEqual(seen, [r.link], 'the unsigned link was never fetched');
    assert.equal((await post('/api/verify', { items: Array(11).fill({}) }, sid)).status, 400);

    const logo = await fetch(url + '/logos/snapppay.png');
    assert.equal(logo.headers.get('content-type'), 'image/png');
    assert.match(logo.headers.get('content-security-policy'), /sandbox/);
    assert.match(logo.headers.get('content-security-policy'), /img-src data:/, 'SVG icons with embedded data: images must render');
    assert.equal((await fetch(url + '/logos/..%2f..%2fetc%2fpasswd')).status, 404);
  } finally {
    app.close();
  }
});
