import { getJson } from '../http.js';
import { pick, strings } from './util.js';

export const digikala = {
  id: 'digikala',
  label: 'دیجی‌کالا',
  async search(q, signal) {
    const d = await getJson(`https://api.digikala.com/v1/search/?q=${encodeURIComponent(q)}&page=1`, signal);
    return (d.data?.products ?? []).map((p) => {
      const v = Array.isArray(p.default_variant) ? {} : p.default_variant ?? {};
      const rial = v.price?.selling_price;
      const warranty = v.warranty?.title_fa ?? '';
      return {
        title: pick(p, 'title_fa', 'title_en'),
        match: `${p.title_fa ?? ''} ${p.title_en ?? ''}`,
        seller: v.seller?.title ?? 'دیجی‌کالا',
        price: rial ? Math.round(rial / 10) : null, // Digikala API prices are in rial
        listPrice: v.price?.rrp_price ? Math.round(v.price.rrp_price / 10) : null,
        link: p.url?.uri ? `https://www.digikala.com${p.url.uri}` : null,
        text: strings({ warranty, ship: v.shipment_methods }),
        authText: warranty,
        guaranteed: warranty ? true : null,
        // shortcut: assumes DigiPay is offered on every Digikala item; read it per product once the probe shows a field for it.
        bnpl: ['digipay'],
      };
    });
  },
};
