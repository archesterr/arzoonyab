import { test } from 'node:test';
import assert from 'node:assert/strict';
import { norm, parsePrice, parseShipping, persian } from '../src/text.js';
import { authenticity, guarantee, bnplProviders, mentionsInstallments } from '../src/classify.js';
import { installmentPlans } from '../src/installments.js';
import { createSearch, shape } from '../src/search.js';
import { openDb } from '../src/db.js';
import { extendUser, confirmPayment } from '../src/subs.js';
import { hashPassword, verifyPassword } from '../src/auth.js';
import { strings } from '../src/adapters/util.js';
import { resolveRedirect } from '../src/http.js';

// The real seeds: tests run against what users will see.
const PLANS = openDb(':memory:').prepare('SELECT * FROM bnpl_plans WHERE enabled = 1').all();

test('persian text', () => {
  assert.equal(norm('آیفون ۱۳ كيس'), 'آیفون 13 کیس');
  assert.equal(parsePrice('۳۵٬۹۹۹٬۰۰۰ تومان'), 35999000);
  assert.equal(parsePrice('۲٫۹۰۰٫۰۰۰'), 2900000);
  assert.equal(parsePrice(''), null);
  assert.equal(parseShipping('هزینه ارسال ۱۵۰٫۰۰۰ تومان'), 150000);
  assert.equal(parseShipping('هزینه ارسال 1,500,000 ریال'), 150000);
  assert.equal(parseShipping('ارسال رایگان'), 0);
  assert.equal(parseShipping('هزینه ارسال اعلام نشده'), null);
});

test('original / fake / guarantee / installment detection', () => {
  assert.equal(authenticity('ساعت سواچ مون‌سواچ اورجینال'), 'original');
  assert.equal(authenticity('ساعت طرح اصلی امگا سواچ'), 'fake');
  assert.equal(authenticity('ساعت سواچ high copy'), 'fake');
  assert.equal(authenticity('ساعت سواچ مدل SO33'), 'unknown');
  assert.equal(authenticity('سوپر کپی'), 'fake');
  assert.equal(guarantee('گارانتی ۱۸ ماهه'), true);
  assert.equal(guarantee('بدون گارانتی'), false);
  assert.equal(guarantee('موجود'), null);
  assert.deepEqual(bnplProviders('خرید با اسنپ‌پی و دیجی پی'), ['snapppay', 'digipay']);
  assert.deepEqual(bnplProviders('پرداخت با ترب‌پی یا تارا'), ['tara', 'torobpay']);
  assert.deepEqual(bnplProviders('امکان خرید اقساطی'), []);
  assert.ok(mentionsInstallments('امکان خرید اقساطی'));
  assert.deepEqual(bnplProviders('ستاره تارانتو'), []);
  assert.equal(strings({ installment: false, a: ['x', { b: 'y' }] }), 'x y');
});

test('installment math: every provider listed, unknown fees never guessed', () => {
  const rows = installmentPlans(10_000_001, PLANS, ['digipay']);
  const by = Object.fromEntries(rows.map((r) => [r.id, r]));
  assert.deepEqual(Object.keys(by).sort(), ['azkivam', 'digipay-12', 'digipay-4', 'lendo', 'snapppay-4', 'tara-2', 'torobpay']);
  assert.deepEqual(rows.slice(0, 2).map((r) => r.provider), ['digipay', 'digipay'], 'plans the seller accepts come first');
  assert.ok(rows.filter((r) => r.provider === 'digipay').every((r) => r.accepted));
  assert.deepEqual([by['snapppay-4'].total, by['snapppay-4'].per, by['snapppay-4'].extra, by['snapppay-4'].extraPct], [10_000_001, 2_500_001, 0, 0]);
  assert.deepEqual([by['tara-2'].per, by['tara-2'].firstAtCheckout], [5_000_001, false]);
  assert.deepEqual([by['digipay-4'].total, by['digipay-4'].per, by['digipay-4'].extra], [null, null, null], 'fee quoted at checkout');
  assert.deepEqual([by.torobpay.total, by.torobpay.per, by.torobpay.extra], [10_000_001, null, 0], '0% fee, installment count unknown');
  // 23% a year over 12 months, amortized: about 12.5% more than cash
  const loan = installmentPlans(12_000_000, PLANS).find((r) => r.id === 'digipay-12');
  assert.ok(loan.extraPct > 12 && loan.extraPct < 13, String(loan.extraPct));
  assert.equal(loan.per * 12 - loan.total < 12, true);
  // APR math cross-check: 0% APR returns the price, flat fee adds exactly the percentage
  assert.equal(installmentPlans(1_000_000, [{ id: 'z', provider: 'z', label: 'z', installments: 6, kind: 'apr', rate_min: 0 }])[0].total, 1_000_000);
  assert.equal(installmentPlans(1_000_000, [{ id: 'f', provider: 'f', label: 'f', installments: 4, kind: 'fee', rate_min: 5, rate_max: 8 }])[0].extraMax, 80_000);
});

test('display text is standard Persian', () => {
  assert.equal(persian('  ساعت  مچي ٣ تايي  كلاسيك ـ  '), 'ساعت مچی ۳ تایی کلاسیک');
});

test('shape: relevance, filters, sort, diff vs cheapest cash', () => {
  const items = [
    { site: 's', title: 'ساعت سواچ Moonswatch اورجینال', seller: 'A', price: 30_000_000, link: 'https://a/1', text: 'اسنپ‌پی هزینه ارسال ۱۰۰٫۰۰۰ تومان گارانتی' },
    { site: 's', title: 'ساعت سواچ Moon Swatch طرح اصلی', seller: 'B', price: 5_000_000, link: 'https://b/1', text: 'ارسال رایگان' },
    { site: 's', title: 'بند ساعت', seller: 'C', price: 100, link: 'https://c/1' },
    { site: 's', title: 'ساعت Moonswatch', seller: 'D', price: 0, link: 'https://d/1' },
    { site: 's', title: 'ساعت Moonswatch', seller: 'E', price: 10, link: 'javascript:alert(1)' },
  ];
  const all = shape(items, { model: 'moonswatch' }, PLANS);
  assert.deepEqual(all.results.map((r) => r.seller), ['B', 'A']);
  assert.equal(all.cheapestCash, 30_100_000, 'the replica (B) is not the reference price');
  assert.equal(all.results[1].best, true);
  assert.equal(all.results[1].total, 30_100_000);
  const snapp = all.results[1].installments.find((p) => p.id === 'snapppay-4');
  assert.deepEqual([snapp.accepted, snapp.vsCheapest], [true, 0]);
  assert.equal(all.results[0].sellerInstallments, false);
  assert.equal(shape([items[1]], { model: 'moonswatch' }, PLANS).cheapestCash, 5_000_000, 'falls back when only replicas exist');

  assert.deepEqual(shape(items, { model: 'moonswatch', original: true }, PLANS).results.map((r) => r.seller), ['A']);
  assert.deepEqual(shape(items, { model: 'moonswatch', guaranteed: true }, PLANS).results.map((r) => r.seller), ['A']);
  assert.deepEqual(shape(items, { model: 'moonswatch', payment: 'installment' }, PLANS).results.map((r) => r.seller), ['A']);
  assert.ok(shape(items, { model: 'moonswatch', payment: 'once' }, PLANS).results.every((r) => !r.installments.length));
});

test('search: coalesces identical in-flight queries, survives a dead site', async () => {
  let calls = 0;
  const fast = { id: 'f', label: 'F', search: async () => { calls++; await new Promise((r) => setTimeout(r, 20)); return [{ title: 'x m1', price: 1, link: 'https://f/1' }]; } };
  const dead = { id: 'd', label: 'D', search: (q, signal) => new Promise((_, rej) => signal.addEventListener('abort', () => rej(signal.reason))) };
  const search = createSearch({ adapters: [fast, dead], getPlans: () => PLANS, timeoutMs: 100 });
  const [a, b] = await Promise.all([search({ name: 'x', model: 'm1' }), search({ name: 'x', model: 'm1' })]);
  assert.equal(calls, 1);
  assert.equal(a.results.length, 1);
  assert.deepEqual(a.sites.map((s) => [s.id, s.ok, s.error]), [['f', true, undefined], ['d', false, 'timeout']]);
  assert.equal(b.results.length, 1);
  await search({ name: 'x', model: 'm1' });
  assert.equal(calls, 2, 'no stale cache after the first search finished');
});

test('passwords', () => {
  const h = hashPassword('correct horse');
  assert.ok(verifyPassword('correct horse', h));
  assert.ok(!verifyPassword('wrong', h));
});

test('subscription extend + payment callback is idempotent', async () => {
  const db = openDb(':memory:');
  const uid = Number(db.prepare('INSERT INTO users(phone, pass, created_at) VALUES (?,?,?)').run('09120000000', 'x', Date.now()).lastInsertRowid);
  const e1 = extendUser(db, uid, 30);
  assert.ok(Math.abs(e1 - (Date.now() + 30 * 86400_000)) < 1000);
  const e2 = extendUser(db, uid, 10);
  assert.equal(e2 - e1, 10 * 86400_000, 'stacks on top of remaining time');

  db.prepare('INSERT INTO payments(user_id, plan_id, amount_toman, days, authority, created_at) VALUES (?,?,?,?,?,?)').run(uid, 1, 99000, 30, 'A1', Date.now());
  const seen = [];
  const zp = { verify: async (x) => { seen.push(x); return { ok: true, refId: 123 }; } };
  assert.equal(await confirmPayment(db, zp, { authority: 'A1', status: 'OK' }), 'ok');
  assert.equal(await confirmPayment(db, zp, { authority: 'A1', status: 'OK' }), 'ok');
  assert.deepEqual(seen, [{ amountRial: 990000, authority: 'A1' }], 'verified once, with the amount from our DB');
  assert.equal(db.prepare('SELECT expires_at FROM users WHERE id = ?').get(uid).expires_at - e2, 30 * 86400_000, 'extended once');

  db.prepare('INSERT INTO payments(user_id, plan_id, amount_toman, days, authority, created_at) VALUES (?,?,?,?,?,?)').run(uid, 1, 99000, 30, 'A2', Date.now());
  assert.equal(await confirmPayment(db, zp, { authority: 'A2', status: 'NOK' }), 'failed');
  assert.equal(await confirmPayment(db, zp, { authority: 'nope', status: 'OK' }), 'notfound');
});

test('discount only from a real before-price', () => {
  const items = [
    { title: 'x m', price: 900, listPrice: 1000, link: 'https://a/1' },
    { title: 'x m', price: 900, listPrice: 800, link: 'https://a/2' },
    { title: 'x m', price: 900, link: 'https://a/3' },
  ];
  const r = shape(items, { model: 'm' }, PLANS).results;
  assert.deepEqual(r.map((x) => [x.listPrice, x.discountPct]), [[1000, 10], [null, null], [null, null]]);
});

test('aggregator redirects resolve to the shop, never to another aggregator page', async () => {
  const isTorob = (h) => h.endsWith('torob.com');
  const hops = { 'https://torob.com/r/1': '/r/2', 'https://torob.com/r/2': 'https://shop.ir/p/9', 'https://torob.com/x': null };
  const fake = async (u) => ({ headers: new Headers(hops[u] ? { location: hops[u] } : {}) });
  assert.equal(await resolveRedirect('https://torob.com/r/1', isTorob, fake), 'https://shop.ir/p/9');
  assert.equal(await resolveRedirect('https://torob.com/x', isTorob, fake), null, 'no Location: give up');
  assert.equal(await resolveRedirect('https://torob.com/r/1', isTorob, async () => ({ headers: new Headers({ location: 'javascript:alert(1)' }) })), null);
});
