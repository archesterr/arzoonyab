import { getJson } from '../http.js';
import { parsePrice } from '../text.js';
import { pick, strings } from './util.js';

// shortcut: assumes Basalam search returns rial; confirm with `npm run probe` and set to 1 if it is toman.
const RIAL_TO_TOMAN = 10;

export const basalam = {
  id: 'basalam',
  label: 'باسلام',
  async search(q, signal) {
    const d = await getJson(`https://search.basalam.com/ai-engine/api/v2.0/product/search?productAds=false&q=${encodeURIComponent(q)}&from=0&size=24`, signal);
    return (d.products ?? []).filter((p) => p.isAvailable !== false).map((p) => {
      const raw = parsePrice(pick(p, 'price', 'primaryPrice'));
      const before = parsePrice(p.primaryPrice);
      const vendor = p.vendor ?? {};
      return {
        title: p.name,
        seller: vendor.name ?? null,
        price: raw ? Math.round(raw / RIAL_TO_TOMAN) : null,
        listPrice: before ? Math.round(before / RIAL_TO_TOMAN) : null,
        link: vendor.identifier ? `https://basalam.com/${vendor.identifier}/product/${p.id}` : `https://basalam.com/p/${p.id}`,
        text: strings({ n: p.name, s: p.shipping, t: p.tags }),
      };
    });
  },
};
