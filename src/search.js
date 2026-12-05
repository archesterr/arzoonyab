import { norm, tokens, parseShipping, persian } from './text.js';
import { authenticity, guarantee, bnplProviders, mentionsInstallments } from './classify.js';
import { shopPlans } from './installments.js';

// adapters: an array, or a function returning one (so shops added at runtime join the next search).
// Adapter contract: { id, label, search(query, signal) -> Promise<Item[]> }
// Item: { title, seller, price (toman), listPrice? (toman, before discount), link, text?, match?, authText?, shipping?, guaranteed?, bnpl?: string[] }
//   text: extra seller text scanned for shipping/guarantee/installments; match: text used for the model check;
//   authText: extra text for original/fake (kept narrow on purpose: seller boilerplate says "اصل" everywhere).
export function createSearch({ adapters, getPlans, timeoutMs = 7000 }) {
  // No result cache (prices move every minute). Only identical searches already in flight are shared.
  const inflight = new Map();

  async function gather(query) {
    // Own timer instead of AbortSignal.timeout(): that one is unref'd and may never fire on an idle loop.
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(new DOMException('search deadline', 'TimeoutError')), timeoutMs);
    const list = typeof adapters === 'function' ? adapters() : adapters;
    const settled = await Promise.allSettled(list.map((a) => a.search(query, ac.signal)));
    clearTimeout(timer);
    const sites = [];
    const items = [];
    settled.forEach((r, i) => {
      const { id, label } = list[i];
      if (r.status === 'fulfilled') {
        sites.push({ id, label, ok: true, count: r.value.length });
        for (const it of r.value) items.push({ ...it, site: id, siteLabel: label });
      } else {
        sites.push({ id, label, ok: false, error: r.reason?.name === 'TimeoutError' ? 'timeout' : 'error' });
      }
    });
    return { sites, items };
  }

  return async function search({ name, model, original = false, guaranteed = false, payment = 'any' }) {
    const query = `${name} ${model}`.trim();
    const key = norm(query);
    let p = inflight.get(key);
    if (!p) {
      p = gather(query).finally(() => inflight.delete(key));
      inflight.set(key, p);
    }
    const { sites, items } = await p;
    return { query, fetchedAt: Date.now(), sites, ...shape(items, { model, original, guaranteed, payment }, getPlans()) };
  };
}

export function shape(items, { model, original, guaranteed, payment }, plans) {
  const need = tokens(model);
  const seen = new Set();
  let results = [];
  for (const it of items) {
    if (!(it.price > 0) || !/^https?:\/\//.test(it.link ?? '')) continue;
    const title = norm(it.match ?? it.title);
    const flat = title.replace(/\s+/g, '');
    // Model tokens must all appear in the title ("fullmoon" also matches "Full Moon").
    if (need.some((t) => !title.includes(t) && !flat.includes(t))) continue;
    const dedupe = `${it.link}|${it.price}`;
    if (seen.has(dedupe)) continue;
    seen.add(dedupe);

    const text = `${it.title} ${it.text ?? ''}`;
    const shipping = it.shipping ?? parseShipping(text);
    const accepted = [...new Set([...(it.bnpl ?? []), ...bnplProviders(text)])];
    results.push({
      site: it.site,
      siteLabel: it.siteLabel,
      title: persian(it.title),
      seller: it.seller ? persian(it.seller) : null,
      link: it.link,
      price: it.price,
      // discount only when the shop's own "before" price is higher; anything else is noise or a parse error
      listPrice: it.listPrice > it.price ? it.listPrice : null,
      discountPct: it.listPrice > it.price ? Math.round(((it.listPrice - it.price) / it.listPrice) * 100) : null,
      shipping,
      total: it.price + (shipping ?? 0),
      authenticity: authenticity(it.title + ' ' + (it.authText ?? '')),
      guaranteed: it.guaranteed ?? guarantee(text),
      sellerInstallments: accepted.length > 0 || mentionsInstallments(text),
      providers: accepted,
      installments: shopPlans(it.price, plans, accepted),
    });
  }

  if (original) results = results.filter((r) => r.authenticity !== 'fake');
  if (guaranteed) results = results.filter((r) => r.guaranteed === true);
  if (payment === 'installment') results = results.filter((r) => r.installments.length);
  if (payment === 'once') for (const r of results) r.installments = [];
  results.sort((a, b) => a.total - b.total);

  // "Diff with non-installment": compare each installment total against the cheapest one-time total.
  // Replicas are excluded from that reference so an original is never measured against a fake.
  const best = results.find((r) => r.authenticity !== 'fake') ?? results[0];
  if (best) best.best = true;
  const cheapestCash = best?.total ?? null;
  for (const r of results) {
    for (const p of r.installments) p.vsCheapest = p.total == null ? null : p.total + (r.shipping ?? 0) - cheapestCash;
  }
  return { cheapestCash, results };
}
