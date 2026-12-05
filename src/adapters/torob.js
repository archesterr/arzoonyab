import { getJson } from '../http.js';
import { parsePrice } from '../text.js';
import { pick, absUrl, strings } from './util.js';

// Torob aggregates thousands of shops: one search, then the per-seller list for the top products.
const API = 'https://api.torob.com/v4';
const TOP = 6;

export const torob = {
  id: 'torob',
  label: 'ترب',
  async search(q, signal) {
    const s = await getJson(`${API}/base-product/search/?q=${encodeURIComponent(q)}&page=0&size=24&sort=popularity&source=next_desktop`, signal);
    const bases = (s.results ?? []).filter((b) => b.random_key).slice(0, TOP);
    const out = [];
    await Promise.all(bases.map(async (b) => {
      const baseTitle = [b.name1, b.name2].filter(Boolean).join(' ');
      try {
        const d = await getJson(`${API}/base-product/details-log-click/?prk=${encodeURIComponent(b.random_key)}&source=next_desktop`, signal);
        const offers = d.products_info?.result ?? [];
        for (const o of offers) {
          const name = pick(o, 'name1', 'name', 'title', 'product_name') ?? baseTitle;
          out.push({
            title: name,
            match: `${baseTitle} ${name}`,
            seller: pick(o, 'shop_name', 'shop_name2', 'shop_title') ?? o.shop?.name ?? null,
            price: parsePrice(pick(o, 'price')) ?? parsePrice(o.price_text),
            listPrice: parsePrice(pick(o, 'price_before_discount', 'old_price', 'original_price')),
            link: absUrl(pick(o, 'page_url', 'more_info_url', 'url'), 'https://torob.com'),
            text: strings(o),
            raw: o, // for `cli.js diagnose` only; shape() never copies it to users
          });
        }
        if (offers.length) return;
      } catch {
        // per-seller list failed or timed out: fall back to the summary row below
      }
      out.push({
        title: baseTitle,
        seller: b.shop_text ?? null,
        price: parsePrice(b.price) ?? parsePrice(b.price_text),
        link: absUrl(b.web_client_absolute_url, 'https://torob.com'),
        text: strings({ s: b.stock_status, t: b.shop_text }),
      });
    }));
    return out;
  },
};
