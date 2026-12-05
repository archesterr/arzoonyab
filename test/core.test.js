import { test } from 'node:test';
import assert from 'node:assert/strict';
import { norm, parsePrice, parseShipping } from '../src/text.js';
import { authenticity, guarantee, bnplProviders } from '../src/classify.js';
import { installmentPlans } from '../src/installments.js';
import { createSearch, shape } from '../src/search.js';
import { openDb } from '../src/db.js';
import { extendUser, confirmPayment } from '../src/subs.js';
import { hashPassword, verifyPassword } from '../src/auth.js';
import { strings } from '../src/adapters/util.js';

const TERMS = {
  snapppay: { provider: 'snapppay', label: 'اسنپ‌پی', installments: 4, fee_pct: 0, first_at_checkout: 1 },
  digipay: { provider: 'digipay', label: 'دیجی‌پی', installments: null, fee_pct: null, first_at_checkout: 1 },
};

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
  assert.deepEqual(bnplProviders('امکان خرید اقساطی'), ['generic']);
  assert.deepEqual(bnplProviders('ستاره تارانتو'), []);
  assert.equal(strings({ installment: false, a: ['x', { b: 'y' }] }), 'x y');
});

test('installment math never invents unknown fees', () => {
  const [snapp, digi] = installmentPlans(10_000_001, ['snapppay', 'digipay'], TERMS);
  assert.deepEqual([snapp.total, snapp.per, snapp.extra], [10_000_001, 2_500_001, 0]);
  assert.deepEqual([digi.total, digi.per, digi.extra], [null, null, null]);
  const [fee] = installmentPlans(1_000_000, ['x'], { x: { label: 'x', installments: 6, fee_pct: 12, first_at_checkout: 0 } });
  assert.deepEqual([fee.total, fee.per, fee.extra, fee.firstAtCheckout], [1_120_000, 186_667, 120_000, false]);
});

test('shape: relevance, filters, sort, diff vs cheapest cash', () => {
  const items = [
    { site: 's', title: 'ساعت سواچ Moonswatch اورجینال', seller: 'A', price: 30_000_000, link: 'https://a/1', text: 'اسنپ‌پی هزینه ارسال ۱۰۰٫۰۰۰ تومان گارانتی' },
    { site: 's', title: 'ساعت سواچ Moon Swatch طرح اصلی', seller: 'B', price: 5_000_000, link: 'https://b/1', text: 'ارسال رایگان' },
    { site: 's', title: 'بند ساعت', seller: 'C', price: 100, link: 'https://c/1' },
    { site: 's', title: 'ساعت Moonswatch', seller: 'D', price: 0, link: 'https://d/1' },
    { site: 's', title: 'ساعت Moonswatch', seller: 'E', price: 10, link: 'javascript:alert(1)' },
  ];
  const all = shape(items, { model: 'moonswatch' }, TERMS);
  assert.deepEqual(all.results.map((r) => r.seller), ['B', 'A']);
  assert.equal(all.cheapestCash, 30_100_000, 'the replica (B) is not the reference price');
  assert.equal(all.results[1].best, true);
  assert.equal(all.results[1].total, 30_100_000);
  assert.equal(all.results[1].installments[0].vsCheapest, 0);
  assert.equal(shape([items[1]], { model: 'moonswatch' }, TERMS).cheapestCash, 5_000_000, 'falls back when only replicas exist');

  assert.deepEqual(shape(items, { model: 'moonswatch', original: true }, TERMS).results.map((r) => r.seller), ['A']);
  assert.deepEqual(shape(items, { model: 'moonswatch', guaranteed: true }, TERMS).results.map((r) => r.seller), ['A']);
  assert.deepEqual(shape(items, { model: 'moonswatch', payment: 'installment' }, TERMS).results.map((r) => r.seller), ['A']);
  assert.ok(shape(items, { model: 'moonswatch', payment: 'once' }, TERMS).results.every((r) => !r.installments.length));
});

test('search: coalesces identical in-flight queries, survives a dead site', async () => {
  let calls = 0;
  const fast = { id: 'f', label: 'F', search: async () => { calls++; await new Promise((r) => setTimeout(r, 20)); return [{ title: 'x m1', price: 1, link: 'https://f/1' }]; } };
  const dead = { id: 'd', label: 'D', search: (q, signal) => new Promise((_, rej) => signal.addEventListener('abort', () => rej(signal.reason))) };
  const search = createSearch({ adapters: [fast, dead], getTerms: () => TERMS, timeoutMs: 100 });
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
