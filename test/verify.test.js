import { test } from 'node:test';
import assert from 'node:assert/strict';
import { productData, toToman, stock, pageProviders, createVerifier, gatewayProviders } from '../src/verify.js';
import { openDb } from '../src/db.js';

const PLANS = openDb(':memory:').prepare('SELECT * FROM bnpl_plans WHERE enabled = 1').all();
const ld = (o) => `<script type="application/ld+json">${JSON.stringify(o)}</script>`;

test('reads price, currency, stock and shipping from schema.org data', () => {
  const html = '<html>' + ld({ '@context': 'https://schema.org', '@graph': [{ '@type': 'WebPage' }, {
    '@type': 'Product', name: 'DualSense',
    offers: { '@type': 'Offer', price: '130380000.00', priceCurrency: 'IRR', availability: 'https://schema.org/InStock',
      shippingDetails: { shippingRate: { value: 850000, currency: 'IRR' } } },
  }] }) + '</html>';
  assert.deepEqual(productData(html), { price: 130380000, currency: 'IRR', availability: 'https://schema.org/InStock', shipping: { value: 850000, currency: 'IRR' } });
  assert.equal(productData('<script type="application/ld+json">{broken</script>'), null);
  const og = '<meta property="product:price:amount" content="13038000"><meta content="IRT" property="product:price:currency">';
  assert.deepEqual(productData(og), { price: 13038000, currency: 'IRT', availability: '', shipping: null });
});

test('currency: explicit codes, else the one closest to the listing price', () => {
  assert.equal(toToman(130380000, 'IRR'), 13038000);
  assert.equal(toToman(13038000, 'IRT'), 13038000);
  assert.equal(toToman(130380000, '', 13000000), 13038000, 'missing currency, rial-sized number');
  assert.equal(toToman(13038000, '', 13000000), 13038000, 'missing currency, toman-sized number');
  assert.deepEqual([stock('https://schema.org/OutOfStock'), stock('http://schema.org/InStock'), stock('')], [false, true, null]);
});

test('installment providers are detected from the shop page itself', () => {
  assert.deepEqual(pageProviders('<script src="https://cdn.snapppay.ir/widget.js"></script> پرداخت با ترب‌پی'), ['snapppay', 'torobpay']);
  assert.deepEqual(pageProviders('<p>ستاره تارانتو</p>'), [], 'tara needs its own name, not a substring');
});

test('verifier: resolves aggregator links, checks the price, recomputes plans', async () => {
  const pages = {
    'https://shop.ir/p/1': ld({ '@type': 'Product', offers: { price: 125000000, priceCurrency: 'IRR', availability: 'InStock' } }) + '<img src="snapppay-badge.png">',
    'https://shop.ir/p/2': ld({ '@type': 'Product', offers: { price: 990000000, priceCurrency: 'IRR' } }),
    'https://shop.ir/p/3': ld({ '@type': 'Product', offers: { price: 13000000, priceCurrency: 'IRT', availability: 'OutOfStock' } }),
  };
  const fetchFn = async (url) => ({ url, body: Buffer.from(pages[url] ?? '') });
  const verify = createVerifier({ getPlans: () => PLANS, isAggregator: (h) => h === 'torob.com', fetchFn, resolveFn: async () => 'https://shop.ir/p/1' });

  const a = await verify({ link: '/go?u=' + encodeURIComponent('https://torob.com/p/x/'), price: 13038000, listPrice: 15000000 });
  assert.deepEqual([a.url, a.priceChecked, a.price, a.inStock, a.discountPct], ['https://shop.ir/p/1', true, 12500000, true, 17]);
  assert.deepEqual(a.installments.map((p) => [p.id, p.per]), [['snapppay-4', 3125000]], 'plan from the page, on the checked price');

  const b = await verify({ link: 'https://shop.ir/p/2', price: 13038000 });
  assert.deepEqual([b.priceChecked, b.price], [false, 13038000], '7x the listing is another variant: keep the listing price');

  const c = await verify({ link: 'https://shop.ir/p/3', price: 13038000 });
  assert.equal(c.inStock, false);
});

test('WooCommerce checkout gateways reveal every installment provider, cached per shop', async () => {
  assert.deepEqual(gatewayProviders(['bacs', 'WC_Gateway_SnappPay', 'digipay_bnpl', 'torobpay', 'azkivam_gateway', 'zarinpal']), ['snapppay', 'digipay', 'torobpay', 'azkivam']);
  let cartCalls = 0;
  const fetchFn = async (url) => {
    if (url.endsWith('/wp-json/wc/store/v1/cart')) { cartCalls++; return { url, body: Buffer.from(JSON.stringify({ items: [], payment_methods: ['zarinpal', 'snapppay', 'WC_Digipay'] })) }; }
    return { url, body: Buffer.from('<link href="/wp-content/x.css">' + ld({ '@type': 'Product', offers: { price: 10000000, priceCurrency: 'IRT' } })) };
  };
  const verify = createVerifier({ getPlans: () => PLANS, isAggregator: () => false, fetchFn });
  const v = await verify({ link: 'https://woo.ir/product/a', price: 10000000 });
  assert.deepEqual(v.providers, ['snapppay', 'digipay']);
  assert.deepEqual(v.installments.map((p) => p.id), ['snapppay-4'], 'digipay is accepted (icon) but its fee is unknown (no numbers)');
  assert.deepEqual(v.debug.gateways, ['zarinpal', 'snapppay', 'WC_Digipay']);
  await verify({ link: 'https://woo.ir/product/b', price: 10000000 });
  assert.equal(cartCalls, 1, 'gateways cached per shop');
});

test('failed checks say why (for admins)', async () => {
  const verify = createVerifier({ getPlans: () => PLANS, isAggregator: () => true, resolveFn: async () => null,
    fetchFn: async () => { throw new Error('HTTP 403'); } });
  assert.deepEqual(await verify({ link: '/go?u=' + encodeURIComponent('https://torob.com/p/x/') }), { ok: false, reason: 'resolve' });
  assert.deepEqual(await verify({ link: 'https://shop.ir/p' }), { ok: false, reason: 'fetch: HTTP 403', url: 'https://shop.ir/p' });
});
