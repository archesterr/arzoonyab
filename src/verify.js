import { fetchPublic, resolveRedirect } from './http.js';
import { parsePrice } from './text.js';
import { shopPlans } from './installments.js';

// A provider is "accepted" when the shop's own page carries its checkout script, widget or name.
const MARKERS = {
  snapppay: /snapp\s*pay|snapppay|اسنپ[\s‌]*پی/i,
  digipay: /mydigipay|digipay|دیجی[\s‌]*پی/i,
  tara: /tara360|اعتبار[\s‌]*تارا|تارا[\s‌]*(?:۳۶۰|360)/i,
  torobpay: /torobpay|torob\s*pay|ترب[\s‌]*پی/i,
  azkivam: /azkivam|ازکی[\s‌]*وام/i,
  lendo: /lendo\.ir|لندو/i,
};
export const PROVIDERS = Object.keys(MARKERS);
export const pageProviders = (html) => PROVIDERS.filter((k) => MARKERS[k].test(html));

// JSON-LD prices are often "13038000.00": a decimal point there is not a thousands separator.
const num = (v) => (typeof v === 'number' ? v : /^\s*\d+(\.\d+)?\s*$/.test(String(v ?? '')) ? Number(v) : parsePrice(v));

function* nodes(x) {
  if (Array.isArray(x)) for (const i of x) yield* nodes(i);
  else if (x && typeof x === 'object') {
    yield x;
    if (x['@graph']) yield* nodes(x['@graph']);
  }
}

function shippingOf(offer) {
  const rate = [].concat(offer.shippingDetails ?? [])[0]?.shippingRate;
  const value = num(rate?.value);
  return value == null ? null : { value, currency: String(rate.currency ?? '').toUpperCase() };
}

// The product facts a shop publishes for search engines: schema.org JSON-LD first, OpenGraph product tags second.
export function productData(html) {
  for (const m of html.matchAll(/<script[^>]*type\s*=\s*["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)) {
    let json;
    try { json = JSON.parse(m[1].trim()); } catch { continue; }
    for (const n of nodes(json)) {
      if (![].concat(n['@type'] ?? []).includes('Product')) continue;
      for (const o of [].concat(n.offers ?? [])) {
        const price = num(o.price ?? o.lowPrice);
        if (price > 0) return { price, currency: String(o.priceCurrency ?? '').toUpperCase(), availability: String(o.availability ?? ''), shipping: shippingOf(o) };
      }
    }
  }
  const meta = (p) => html.match(new RegExp(`<meta[^>]+(?:property|name)=["']${p}["'][^>]*content=["']([^"']+)`, 'i'))?.[1]
    ?? html.match(new RegExp(`<meta[^>]+content=["']([^"']+)["'][^>]*(?:property|name)=["']${p}["']`, 'i'))?.[1];
  const price = num(meta('product:price:amount') ?? meta('og:price:amount'));
  return price > 0 ? { price, currency: (meta('product:price:currency') ?? '').toUpperCase(), availability: meta('product:availability') ?? '', shipping: null } : null;
}

// Iranian shops publish IRR or toman; when the currency is missing, the listing price tells which one it is.
export function toToman(amount, currency, hint) {
  if (amount == null) return null;
  if (currency === 'IRR') return Math.round(amount / 10);
  if (['IRT', 'TOMAN', 'TMN'].includes(currency)) return Math.round(amount);
  if (!hint) return Math.round(amount);
  return Math.abs(Math.log(amount / 10 / hint)) < Math.abs(Math.log(amount / hint)) ? Math.round(amount / 10) : Math.round(amount);
}

export function stock(availability) {
  if (/OutOfStock|SoldOut|Discontinued|out of stock|ناموجود/i.test(availability)) return false;
  if (/InStock|LimitedAvailability|OnlineOnly|PreOrder|in stock|موجود/i.test(availability)) return true;
  return null;
}

// Checks one offer on the shop's own page and recomputes everything that depends on the price.
// WooCommerce gateway ids carry the provider name (snapppay, WC_Gateway_Digipay, torobpay, azkivam ...).
const GATEWAYS = {
  snapppay: /snapp/i,
  digipay: /digi_?pay|mydigipay/i,
  torobpay: /torob/i,
  tara: /tara/i,
  azkivam: /azki/i,
  lendo: /lendo/i,
};
export const gatewayProviders = (ids) => PROVIDERS.filter((k) => ids.some((g) => GATEWAYS[k].test(g)));

const looksLikeWordPress = (html) => /wp-content|wp-json|woocommerce/i.test(html);

// Checks one offer on the shop's own page and recomputes everything that depends on the price.
// `debug` says where each fact came from; the server only passes it on to admins.
export function createVerifier({ getPlans, isAggregator, fetchFn = fetchPublic, resolveFn = resolveRedirect, gatewayTtlMs = 12 * 3600_000 }) {
  // Gateways a shop enables change rarely (unlike prices), so they're cached per shop.
  const gatewayCache = new Map();

  // The gateways a WooCommerce shop has switched on, from its public Store API cart (read-only, no login).
  async function wooGateways(origin, signal) {
    const hit = gatewayCache.get(origin);
    if (hit && Date.now() - hit.at < gatewayTtlMs) return hit.ids;
    let ids = null;
    try {
      const r = await fetchFn(`${origin}/wp-json/wc/store/v1/cart`, { signal, accept: 'application/json', max: 500_000 });
      const j = JSON.parse(r.body.toString('utf8'));
      if (Array.isArray(j.payment_methods)) ids = j.payment_methods.map(String);
    } catch { /* not WooCommerce, or the Store API is off */ }
    gatewayCache.set(origin, { at: Date.now(), ids });
    return ids;
  }

  return async function verify({ link, price: listed, listPrice, accepted = [] }, signal) {
    let url = link;
    if (link.startsWith('/go?u=')) {
      url = await resolveFn(new URL(link, 'http://x').searchParams.get('u'), isAggregator).catch(() => null);
      if (!url) return { ok: false, reason: 'resolve' };
    }
    let page;
    try {
      page = await fetchFn(url, { signal, accept: 'text/html' });
    } catch (e) {
      return { ok: false, reason: `fetch: ${e.name === 'TimeoutError' ? 'timeout' : e.message}`, url };
    }
    const html = page.body.toString('utf8');
    const data = productData(html);
    let price = toToman(data?.price, data?.currency, listed);
    // a price far from the listing is another variant or a parse miss, not this offer: don't trust it
    if (price && listed && (price > listed * 3 || price < listed / 3)) price = null;
    const shipping = data?.shipping ? toToman(data.shipping.value, data.shipping.currency, null) : null;
    const gateways = looksLikeWordPress(html) ? await wooGateways(new URL(page.url).origin, signal) : null;
    const fromListing = accepted.filter((p) => PROVIDERS.includes(p));
    const fromPage = pageProviders(html);
    const fromCheckout = gateways ? gatewayProviders(gateways) : [];
    const providers = [...new Set([...fromCheckout, ...fromPage, ...fromListing])];
    const base = price ?? listed;
    return {
      ok: true,
      url: page.url,
      priceChecked: price != null,
      price: base,
      inStock: stock(data?.availability ?? ''),
      shipping,
      listPrice: listPrice > base ? listPrice : null,
      discountPct: listPrice > base ? Math.round(((listPrice - base) / listPrice) * 100) : null,
      providers,
      installments: shopPlans(base, getPlans(), providers),
      debug: { price: data ? `${data.price} ${data.currency || '?'}` : 'no product data', gateways, fromCheckout, fromPage, fromListing },
    };
  };
}
