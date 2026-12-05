import { getJson } from '../http.js';

// Any WordPress + WooCommerce shop exposes the public Store API: one adapter, many shops.
// Shops are added at runtime with `cli.js shop-add <domain> <label>`.

export const validDomain = (d) => typeof d === 'string' && /^(?=.{4,253}$)([a-z0-9-]+\.)+[a-z]{2,}$/.test(d);

// Persian WooCommerce adds IRT (toman), IRHT (thousand toman), IRHR (thousand rial) next to IRR.
const TO_TOMAN = { IRT: 1, IRR: 0.1, IRHT: 1000, IRHR: 100 };

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
export const decode = (s) => String(s ?? '')
  .replace(/<[^>]*>/g, ' ')
  .replace(/&(#x[\da-f]+|#\d+|\w+);/gi, (m, e) =>
    e[0] === '#' ? String.fromCodePoint(e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : +e.slice(1)) : ENTITIES[e.toLowerCase()] ?? m)
  .replace(/\s+/g, ' ')
  .trim();

export function toToman(prices = {}) {
  const raw = Number(prices.price) / 10 ** (prices.currency_minor_unit ?? 0);
  if (!(raw > 0)) return null;
  const code = String(prices.currency_code ?? '').toUpperCase();
  // shortcut: an unknown code is read from the symbol (ریال/تومان) and otherwise assumed toman; add codes here if a shop shows wrong prices
  const rate = TO_TOMAN[code] ?? (/ریال/.test(prices.currency_symbol ?? '') ? 0.1 : 1);
  return Math.round(raw * rate);
}

export function wooShop({ domain, label }) {
  return {
    id: `woo:${domain}`,
    label,
    async search(q, signal) {
      const list = await getJson(`https://${domain}/wp-json/wc/store/v1/products?search=${encodeURIComponent(q)}&per_page=20`, signal);
      if (!Array.isArray(list)) throw new Error('not a WooCommerce Store API response');
      return list.filter((p) => p.is_purchasable !== false && p.is_in_stock !== false).map((p) => ({
        title: decode(p.name),
        seller: label,
        price: toToman(p.prices),
        listPrice: toToman({ ...p.prices, price: p.prices?.regular_price }),
        link: p.permalink,
        text: decode(p.short_description),
      }));
    },
  };
}

export const wooShops = (db) =>
  db.prepare('SELECT domain, label FROM shops WHERE enabled = 1 ORDER BY domain').all().map(wooShop);
