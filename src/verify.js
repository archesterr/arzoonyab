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
export function createVerifier({ getPlans, isAggregator, fetchFn = fetchPublic, resolveFn = resolveRedirect }) {
  return async function verify({ link, price: listed, listPrice, accepted = [] }, signal) {
    let url = link;
    if (link.startsWith('/go?u=')) {
      url = await resolveFn(new URL(link, 'http://x').searchParams.get('u'), isAggregator);
      if (!url) return { ok: false };
    }
    const page = await fetchFn(url, { signal, accept: 'text/html' });
    const html = page.body.toString('utf8');
    const data = productData(html);
    let price = toToman(data?.price, data?.currency, listed);
    // a price far from the listing is another variant or a parse miss, not this offer: don't trust it
    if (price && listed && (price > listed * 3 || price < listed / 3)) price = null;
    const shipping = data?.shipping ? toToman(data.shipping.value, data.shipping.currency, null) : null;
    const providers = [...new Set([...accepted.filter((p) => PROVIDERS.includes(p)), ...pageProviders(html)])];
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
    };
  };
}
