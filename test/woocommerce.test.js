import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { wooShop, toToman, decode, validDomain, wooShops } from '../src/adapters/woocommerce.js';
import { createSearch } from '../src/search.js';
import { openDb } from '../src/db.js';

const realFetch = globalThis.fetch;
after(() => { globalThis.fetch = realFetch; });

test('currency conversion covers Persian WooCommerce codes', () => {
  assert.equal(toToman({ price: '12500000', currency_code: 'IRT', currency_minor_unit: 0 }), 12_500_000);
  assert.equal(toToman({ price: '125000000', currency_code: 'IRR', currency_minor_unit: 0 }), 12_500_000);
  assert.equal(toToman({ price: '12500', currency_code: 'IRHT', currency_minor_unit: 0 }), 12_500_000);
  assert.equal(toToman({ price: '125000', currency_code: 'IRHR', currency_minor_unit: 0 }), 12_500_000);
  assert.equal(toToman({ price: '1250000000', currency_code: 'IRT', currency_minor_unit: 2 }), 12_500_000);
  assert.equal(toToman({ price: '125000000', currency_code: 'XYZ', currency_symbol: 'ریال' }), 12_500_000);
  assert.equal(toToman({ price: '0', currency_code: 'IRT' }), null);
  assert.equal(toToman(undefined), null);
});

test('html in names/descriptions becomes plain text', () => {
  assert.equal(decode('ساعت &#8211; سواچ <b>اصل</b> &amp; گارانتی&nbsp;دار'), 'ساعت – سواچ اصل & گارانتی دار');
  assert.equal(decode('&#x41;&unknown;'), 'A&unknown;');
});

test('domain validation', () => {
  assert.ok(validDomain('shop.example.ir'));
  for (const bad of ['localhost', '127.0.0.1', 'a.ir/x', 'evil.ir:22', 'x', '']) assert.ok(!validDomain(bad), bad);
});

test('adapter parses the Store API and skips unavailable products', async () => {
  let asked;
  globalThis.fetch = async (url) => {
    asked = url;
    return Response.json([
      { name: 'ساعت سواچ MoonSwatch', permalink: 'https://shop.ir/p/1', is_in_stock: true, is_purchasable: true, short_description: '<p>ارسال رایگان</p>', prices: { price: '389000000', currency_code: 'IRR', currency_minor_unit: 0 } },
      { name: 'تخفیف‌دار', permalink: 'https://shop.ir/p/3', prices: { price: '9000', regular_price: '10000', currency_code: 'IRT' } },
      { name: 'ناموجود', permalink: 'https://shop.ir/p/2', is_in_stock: false, prices: { price: '1', currency_code: 'IRT' } },
    ]);
  };
  const items = await wooShop({ domain: 'shop.ir', label: 'شاپ' }).search('moon swatch', AbortSignal.timeout(1000));
  assert.equal(asked, 'https://shop.ir/wp-json/wc/store/v1/products?search=moon%20swatch&per_page=20');
  assert.equal(items.pop().listPrice, 10_000, 'regular_price is the before-discount price');
  assert.deepEqual(items, [{ title: 'ساعت سواچ MoonSwatch', seller: 'شاپ', price: 38_900_000, listPrice: null, link: 'https://shop.ir/p/1', text: 'ارسال رایگان' }]);

  globalThis.fetch = async () => Response.json({ code: 'rest_no_route' });
  await assert.rejects(wooShop({ domain: 'shop.ir', label: 'x' }).search('a', AbortSignal.timeout(1000)), /Store API/);
});

test('shops added to the DB join the very next search', async () => {
  const db = openDb(':memory:');
  globalThis.fetch = async () => Response.json([{ name: 'X M1', permalink: 'https://w.ir/1', prices: { price: '5', currency_code: 'IRT' } }]);
  const search = createSearch({ adapters: () => wooShops(db), getPlans: () => [] });
  assert.equal((await search({ name: 'x', model: 'm1' })).sites.length, 0);
  db.prepare("INSERT INTO shops(domain, label) VALUES ('w.ir', 'W')").run();
  const r = await search({ name: 'x', model: 'm1' });
  assert.deepEqual(r.sites.map((s) => [s.id, s.ok]), [['woo:w.ir', true]]);
  assert.equal(r.results[0].seller, 'W');
});
