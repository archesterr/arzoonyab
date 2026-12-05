const $ = (s, root = document) => root.querySelector(s);
// Persian digits with the comma grouping Iranian shops use (۳۸,۹۰۰,۰۰۰): reads right in every font
const fa = (n) => Number(n).toLocaleString('fa-IR').replace(/٬/g, ',');
const faDate = (ms) => new Date(ms).toLocaleDateString('fa-IR', { year: 'numeric', month: 'long', day: 'numeric' });
const toLatinDigits = (s) => String(s).replace(/[۰-۹]/g, (d) => '۰۱۲۳۴۵۶۷۸۹'.indexOf(d)).replace(/[٠-٩]/g, (d) => '٠١٢٣٤٥٦٧٨٩'.indexOf(d));
const DAY = 86400_000;
// form.name is the form's own name attribute, so fields go through .elements
const field = (form, n) => form.elements.namedItem(n);
let me = null;

// DOM builder: data goes in as text nodes only, never as HTML.
function el(tag, attrs = {}, ...kids) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k.startsWith('on')) n.addEventListener(k.slice(2), v);
    else if (k === 'class') n.className = v;
    else n.setAttribute(k, v === true ? '' : v);
  }
  for (const k of kids.flat(Infinity)) if (k != null && k !== false) n.append(k instanceof Node ? k : String(k));
  return n;
}

async function api(path, body) {
  const res = await fetch(path, body ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : {});
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(data.error || 'اتصال به سرور برقرار نشد. دوباره امتحان کن.'), { status: res.status });
  return data;
}

let toastTimer;
function toast(msg) {
  const t = $('#toast');
  t.textContent = msg;
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (t.hidden = true), 2600);
}

/* routing */
function route() {
  const [view, query = ''] = location.hash.slice(1).split('?');
  let target = !me ? 'auth' : ['search', 'account', 'admin'].includes(view) ? view : 'search';
  if (target === 'admin' && me.role !== 'admin') target = 'search';
  for (const s of document.querySelectorAll('main > section')) s.hidden = s.id !== `view-${target}`;
  $('#tabs').hidden = !me;
  $('[data-view=admin]').hidden = me?.role !== 'admin';
  for (const a of document.querySelectorAll('.tabs a')) {
    if (a.dataset.view === target) a.setAttribute('aria-current', 'page');
    else a.removeAttribute('aria-current');
  }
  if (target === 'account') showAccount(new URLSearchParams(query).get('pay'));
  if (target === 'admin') loadUsers();
  window.scrollTo(0, 0);
}

/* auth */
const authForm = $('#auth-form');
authForm.addEventListener('change', (e) => {
  if (e.target.name !== 'mode') return;
  const register = e.target.value === 'register';
  $('#auth-submit').textContent = register ? 'ساخت حساب' : 'ورود';
  field(authForm, 'password').autocomplete = register ? 'new-password' : 'current-password';
  $('#auth-error').textContent = '';
});
$('#show-pass').addEventListener('click', (e) => {
  const show = field(authForm, 'password').type === 'password';
  field(authForm, 'password').type = show ? 'text' : 'password';
  e.target.textContent = show ? 'پنهان' : 'نمایش';
  e.target.setAttribute('aria-pressed', String(show));
});
authForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  const f = new FormData(authForm);
  const btn = $('#auth-submit');
  btn.disabled = true;
  $('#auth-error').textContent = '';
  try {
    me = await api(`/api/${f.get('mode')}`, { phone: toLatinDigits(f.get('phone')).trim(), password: f.get('password') });
    location.hash = me.active ? '#search' : '#account';
    route();
  } catch (err) {
    $('#auth-error').textContent = err.message;
  } finally {
    btn.disabled = false;
  }
});

$('#logout').addEventListener('click', async () => {
  await api('/api/logout', {}).catch(() => {});
  me = null;
  location.hash = '';
  route();
});

/* search */
const searchForm = $('#search-form');
const PAGE = 20;
const EXAMPLES = [['دسته پلی‌استیشن ۵', 'سونی'], ['گوشی آیفون ۱۵', '128'], ['ساعت سواچ', 'MoonSwatch']];
let view = null; // { data, sort, pay, shown }

field(searchForm, 'name').addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !field(searchForm, 'model').value) { e.preventDefault(); field(searchForm, 'model').focus(); }
});

function idle() {
  $('#search-out').replaceChildren(el('div', { class: 'start' },
    el('p', {}, 'اسم کالا را بنویس؛ قیمت همه فروشگاه‌ها، تخفیف‌ها و هزینه خرید قسطی را کنار هم می‌بینی.'),
    el('div', { class: 'examples' }, 'مثلاً:', EXAMPLES.map(([n, m]) => el('button', {
      type: 'button', class: 'ex',
      onclick: () => { field(searchForm, 'name').value = n; field(searchForm, 'model').value = m; searchForm.requestSubmit(); },
    }, `${n} ${m}`)))));
}

searchForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  const f = new FormData(searchForm);
  const q = new URLSearchParams({ name: f.get('name').trim(), model: f.get('model').trim() });
  const out = $('#search-out');
  const btn = $('button[type=submit]', searchForm);
  btn.disabled = true;
  document.activeElement?.blur(); // closes the phone keyboard so results are visible
  out.replaceChildren(el('div', { class: 'skeleton', 'aria-label': 'در حال گشتن فروشگاه‌ها' },
    el('div', { class: 'sk-bar' }), el('div', { class: 'card' }), el('div', { class: 'card' }), el('div', { class: 'card' })));
  try {
    view = { data: await api(`/api/search?${q}`), sort: 'cheap', pay: 'any', shown: PAGE };
    draw();
  } catch (err) {
    out.replaceChildren(el('div', { class: 'empty' }, el('strong', {}, err.message),
      err.status === 402 && el('a', { href: '#account' }, 'خرید اشتراک')));
  } finally {
    btn.disabled = false;
  }
});

const shipText = (s) => (s === 0 ? 'ارسال رایگان' : s > 0 ? `ارسال ${fa(s)}` : null);
const linkOut = (href, text, cls) => el('a', { href, target: '_blank', rel: 'noopener noreferrer', class: cls }, text);

// Sorting and the cash/installment filter run here, on results already fetched: instant, no new search.
const SORTS = {
  cheap: { label: 'ارزان‌ترین', cmp: (a, b) => a.total - b.total },
  discount: { label: 'بیشترین تخفیف', cmp: (a, b) => (b.discountPct ?? -1) - (a.discountPct ?? -1) || a.total - b.total },
  expensive: { label: 'گران‌ترین', cmp: (a, b) => b.total - a.total },
};

function visible() {
  const list = view.data.results.filter((r) => !r.out && (view.pay !== 'installment' || r.providers.length));
  // replicas aren't the same product: always after genuine offers, whatever the sort
  const fake = (r) => r.authenticity === 'fake';
  return list.sort((a, b) => fake(a) - fake(b) || SORTS[view.sort].cmp(a, b));
}

function draw() {
  const out = $('#search-out');
  const { data } = view;
  const down = (data.sites ?? []).filter((s) => !s.ok); // sites only reach admins
  const time = new Date(data.fetchedAt).toLocaleTimeString('fa-IR', { hour: '2-digit', minute: '2-digit' });
  const list = visible();

  if (!data.results.length) {
    return out.replaceChildren(el('div', { class: 'empty' },
      el('strong', {}, 'چیزی پیدا نشد'),
      'برند یا مدل را کوتاه‌تر بنویس، مثلاً فقط «سونی».',
      down.length > 0 && el('small', {}, `(برای مدیر) جواب نداد: ${down.map((s) => s.label).join('، ')}`)));
  }

  const stores = new Set(list.map((r) => r.seller)).size;
  const real = list.some((r) => r.authenticity !== 'fake') ? list.filter((r) => r.authenticity !== 'fake') : list;
  const totals = real.map((r) => r.total);
  const cheapest = Math.min(...totals);
  const bestOffer = real.find((r) => r.total === cheapest);
  for (const r of list) {
    r.best = r === bestOffer;
    for (const p of r.installments) p.vsCheapest = p.total + (r.shipping ?? 0) - cheapest;
  }
  const maxDiscount = Math.max(0, ...real.map((r) => r.discountPct ?? 0));
  const value = { // amounts in toman; the unit is left out so the value fits a phone-width tab
    cheap: real.length ? fa(cheapest) : '—',
    discount: maxDiscount ? `تا ${fa(maxDiscount)}٪` : 'تخفیفی نیست',
    expensive: real.length ? fa(Math.max(...totals)) : '—',
  };
  const tab = (key) => el('button', {
    type: 'button', class: 'sort', 'aria-pressed': String(view.sort === key),
    onclick: () => { view.sort = key; view.shown = PAGE; draw(); },
  }, el('span', {}, SORTS[key].label), el('b', {}, value[key]));
  const pay = (key, label) => el('label', {},
    el('input', { type: 'radio', name: 'pay', value: key, checked: view.pay === key, onchange: () => { view.pay = key; view.shown = PAGE; draw(); } }),
    el('span', {}, label));

  view.progress = el('span', { class: 'checking', role: 'status' });
  out.replaceChildren(...[
    el('div', { class: 'sortbar', role: 'group', 'aria-label': 'مرتب‌سازی' }, tab('cheap'), tab('discount'), tab('expensive')),
    el('div', { class: 'toolbar' },
      el('p', { class: 'meta' },
        `${fa(list.length)} پیشنهاد از ${fa(stores)} فروشگاه، قیمت‌های ساعت ${time} `, view.progress,
        down.length > 0 && el('span', { class: 'down' }, ` (برای مدیر: ${down.map((s) => s.label).join('، ')} جواب نداد)`)),
      el('div', { class: 'segmented small', role: 'radiogroup', 'aria-label': 'نوع خرید' },
        pay('any', 'همه'), pay('once', 'نقدی'), pay('installment', 'قسطی'))),
    list.length
      ? el('ol', { class: 'offers' }, list.slice(0, view.shown).map(offer))
      : el('div', { class: 'empty' }, el('strong', {}, 'در این نتایج فروشنده‌ای با خرید قسطی پیدا نشد'), 'برای دیدن همه، «همه» را بزن.'),
    list.length > view.shown && el('button', {
      type: 'button', class: 'ghost more', onclick: () => { view.shown += PAGE; draw(); },
    }, `${fa(Math.min(PAGE, list.length - view.shown))} پیشنهاد دیگر (${fa(list.length - view.shown)} مانده)`),
  ].filter(Boolean)); // replaceChildren would print a literal "false" for skipped items
  checkShown();
}

// Every offer on screen is checked on the shop's own page: real price, stock, shipping, accepted installment providers.
async function checkShown() {
  const current = view;
  const todo = visible().slice(0, view.shown).filter((r) => !r.check);
  if (!todo.length) return;
  for (const r of todo) r.check = 'pending';
  let done = 0;
  const tick = () => { current.progress.textContent = done < todo.length ? `(بررسی در سایت فروشگاه‌ها: ${fa(done)} از ${fa(todo.length)})` : ''; };
  // admins: how many checks failed and why, so a broken source is visible at a glance
  const adminSummary = () => {
    if (me?.role !== 'admin') return '';
    const failed = todo.filter((r) => r.check === 'failed');
    const why = {};
    for (const r of failed) why[r.debug?.reason ?? '?'] = (why[r.debug?.reason ?? '?'] ?? 0) + 1;
    return ` [مدیر: ${todo.length - failed.length} بررسی شد، ${failed.length} ناموفق${failed.length ? ` (${Object.entries(why).map(([k, n]) => `${k}: ${n}`).join('، ')})` : ''}]`;
  };
  tick();
  const batches = [];
  for (let i = 0; i < todo.length; i += 10) batches.push(todo.slice(i, i + 10));
  await Promise.all(batches.map(async (batch) => {
    const items = batch.map((r) => ({ link: r.link, sig: r.sig, price: r.price, listPrice: r.listPrice, accepted: r.providers }));
    const res = await api('/api/verify', { items }).catch(() => []);
    batch.forEach((r, i) => applyCheck(r, res[i]));
    done += batch.length;
    if (view === current) tick();
  }));
  if (view === current) {
    draw(); // re-sort once, on checked prices
    view.progress.textContent = adminSummary();
  }
}

function applyCheck(r, v) {
  r.debug = v?.debug ?? (v?.reason ? { reason: v.reason } : null); // only admins receive these
  if (!v?.ok) { r.check = 'failed'; return; }
  r.check = 'done';
  r.link = v.url; // straight to the product page on the shop
  if (v.inStock === false) r.out = true;
  r.priceChecked = v.priceChecked;
  r.changed = v.priceChecked && v.price !== r.price;
  r.price = v.price;
  if (v.shipping != null) r.shipping = v.shipping;
  r.total = r.price + (r.shipping ?? 0);
  r.listPrice = v.listPrice;
  r.discountPct = v.discountPct;
  r.providers = v.providers;
  r.installments = v.installments;
}

function offer(r) {
  const ship = shipText(r.shipping);
  return el('li', { class: `offer${r.best && view.sort === 'cheap' ? ' best' : ''}${r.check === 'pending' ? ' pending' : ''}` },
    el('div', { class: 'body' },
      el('div', { class: 'where' }, el('b', {}, r.seller ?? 'فروشگاه')),
      el('h3', {}, linkOut(r.link, r.title)),
      el('div', { class: 'tags' },
        r.priceChecked && el('span', { class: 'tag ok' }, r.changed ? 'قیمت از سایت فروشگاه به‌روز شد' : 'قیمت در سایت فروشگاه تأیید شد'),
        r.discountPct > 0 && el('span', { class: 'tag off' }, `${fa(r.discountPct)}٪ تخفیف`),
        r.best && el('span', { class: 'tag gold' }, 'کمترین قیمت'),
        r.authenticity === 'original' && el('span', { class: 'tag' }, 'اصل'),
        r.authenticity === 'fake' && el('span', { class: 'tag bad' }, 'کپی / غیراصل'),
        r.guaranteed === true && el('span', { class: 'tag' }, 'گارانتی دارد'),
        r.guaranteed === false && el('span', { class: 'tag bad' }, 'بدون گارانتی'),
        ship && el('span', { class: 'tag plain' }, ship))),
    el('div', { class: 'buy' },
      r.listPrice && el('s', {}, fa(r.listPrice)),
      el('b', {}, fa(r.price)),
      el('small', {}, 'تومان'),
      linkOut(r.link, 'خرید', 'btn')),
    view.pay !== 'once' && r.providers.length > 0 && installments(r),
    me?.role === 'admin' && r.debug && el('div', { class: 'dbg', dir: 'ltr' }, r.debug.reason
      ? `check failed: ${r.debug.reason}`
      : `price: ${r.debug.price} | checkout gateways: ${r.debug.gateways?.join(', ') ?? '-'} | page: ${r.debug.fromPage.join(', ') || '-'} | listing: ${r.debug.fromListing.join(', ') || '-'}`),
  );
}

// Provider mark: the provider's own icon (downloaded from its site), a coloured letter until it arrives.
const MARK = { snapppay: 'S', digipay: 'D', tara: 'T', torobpay: 'TP', azkivam: 'A', lendo: 'L' };
const NAME = { snapppay: 'اسنپ‌پی', digipay: 'دیجی‌پی', tara: 'تارا', torobpay: 'ترب‌پی', azkivam: 'ازکی‌وام', lendo: 'لندو' };
function badge(provider) {
  const logo = view?.data.logos?.[provider];
  return el('span', { class: `bp bp-${provider}${logo ? ' logo' : ''}`, title: NAME[provider] ?? provider },
    logo ? el('img', { src: logo, alt: NAME[provider] ?? provider, width: 24, height: 24 }) : MARK[provider] ?? provider[0]);
}
const pct = (n) => `${fa(n)}٪`;
const range = (a, b, f) => (b != null && b !== a ? `${f(a)} تا ${f(b)}` : f(a));

// Shown when the seller is confirmed to accept a provider. Full numbers only for plans whose every term is known.
const chips = (providers) => el('span', { class: 'pchips' }, providers.map((p) => el('span', { class: 'pchip' }, badge(p), NAME[p] ?? p)));
function installments(r) {
  if (!r.installments.length) return el('div', { class: 'inst plain' }, el('div', { class: 'row-line' }, el('span', {}, 'خرید قسطی با'), chips(r.providers)));
  const best = [...r.installments].sort((a, b) => a.extra - b.extra)[0];
  const line = best.extra === 0 && !best.extraMax
    ? `قسطی بدون افزایش قیمت با ${best.label}`
    : `قسطی از ${fa(best.extra)} تومان بیشتر (${pct(best.extraPct)}) با ${best.label}`;
  return el('details', { class: 'inst' },
    el('summary', {}, el('span', { class: 'sum' }, el('b', {}, line), chips(r.providers))),
    el('ul', {}, r.installments.map(plan)));
}

function plan(p) {
  return el('li', {},
    el('div', { class: 'head' }, badge(p.provider), el('b', {}, p.label)),
    el('div', {}, `${fa(p.installments)} قسط ${range(p.per, p.perMax, fa)} تومانی`, p.firstAtCheckout ? '، قسط اول موقع خرید' : ''),
    el('div', {}, p.extra === 0 && !p.extraMax
      ? el('span', { class: 'same' }, 'بدون افزایش قیمت')
      : [el('span', { class: 'more' }, `${range(p.extra, p.extraMax, fa)} تومان بیشتر از نقد (${range(p.extraPct, p.extraPctMax, pct)})`),
         `، جمع ${range(p.total, p.totalMax, fa)} تومان`]),
    p.vsCheapest > 0 && el('div', { class: 'muted' }, `${fa(p.vsCheapest)} تومان بیشتر از ارزون‌ترین خرید نقدی`),
    p.note && el('div', { class: 'muted' }, p.note));
}

/* account */
async function showAccount(pay) {
  const msg = $('#pay-msg');
  msg.hidden = !pay;
  msg.className = `banner${pay === 'ok' ? '' : ' bad'}`;
  msg.textContent = pay === 'ok' ? 'پرداخت موفق بود و اشتراکت تمدید شد.' : 'پرداخت انجام نشد. اگر پولی کم شده، تا ۷۲ ساعت به حسابت برمی‌گردد.';
  me = await api('/api/me').catch(() => me);
  const left = Math.max(0, Math.ceil((me.expiresAt - Date.now()) / DAY));
  $('#plans-title').hidden = me.free;
  $('#sub-card').replaceChildren(...(me.free
    ? [el('div', { class: 'days' }, 'رایگان'), el('p', {}, 'دوره آزمایشی است و فعلاً جستجو برای همه رایگان است.')]
    : me.role === 'admin'
    ? [el('div', { class: 'days' }, 'مدیر'), el('p', {}, 'دسترسی بدون محدودیت')]
    : me.active
      ? [el('div', { class: 'days' }, fa(left), el('small', {}, 'روز مانده')),
         el('p', {}, `اشتراک تا ${faDate(me.expiresAt)} فعال است`),
         el('div', { class: 'meter', role: 'presentation' }, el('i', { class: 'fill' }))]
      : [el('div', { class: 'days' }, 'بدون اشتراک'), el('p', {}, 'برای جستجو یکی از طرح‌های زیر را بخر.')]));
  const fill = $('#sub-card .fill');
  if (fill) fill.style.width = `${Math.min(100, (left / 30) * 100)}%`; // CSSOM, allowed under the strict CSP
  const plans = await api('/api/plans').catch(() => []);
  $('#plans').replaceChildren(...plans.map((p) => el('div', { class: 'card plan' },
    el('div', {}, el('b', {}, p.title), el('p', {}, `${fa(p.days)} روز، ${fa(p.price)} تومان`)),
    el('button', { class: 'primary', onclick: (e) => buy(p.id, e.currentTarget) }, me.active ? 'تمدید' : 'خرید'))));
}

async function buy(planId, btn) {
  btn.disabled = true;
  try {
    location.href = (await api('/api/pay', { planId })).url;
  } catch (err) {
    toast(err.message);
    btn.disabled = false;
  }
}

/* admin */
$('#admin-search').addEventListener('submit', (e) => { e.preventDefault(); loadUsers(); });

async function loadUsers() {
  const q = toLatinDigits(new FormData($('#admin-search')).get('q') ?? '');
  try {
    const users = await api(`/api/admin/users?q=${encodeURIComponent(q)}`);
    $('#users').replaceChildren(...(users.length ? users.map(userCard) : [el('li', { class: 'empty' }, 'کاربری با این شماره نیست')]));
  } catch (err) {
    toast(err.message);
  }
}

function userCard(u) {
  const active = u.role === 'admin' || u.expiresAt > Date.now();
  const days = el('input', { type: 'number', inputmode: 'numeric', value: 30, min: -3650, max: 3650, 'aria-label': `تعداد روز برای ${u.phone}` });
  const act = (body, done) => async () => {
    try {
      await api('/api/admin/user', { id: u.id, ...body });
      toast(done);
      loadUsers();
    } catch (e) {
      toast(e.message);
    }
  };
  return el('li', { class: 'card user' },
    el('div', { class: 'head' },
      el('span', { class: 'phone' }, u.phone),
      el('span', { class: `pill${u.banned || !active ? ' off' : ''}` }, u.role === 'admin' ? 'مدیر' : u.banned ? 'مسدود' : active ? 'فعال' : 'منقضی')),
    el('div', { class: 'when' }, u.role === 'admin' ? 'دسترسی کامل' : u.expiresAt ? `اعتبار تا ${faDate(u.expiresAt)}` : 'هنوز اشتراک نخریده'),
    el('div', { class: 'acts' },
      days,
      el('button', { class: 'ghost', onclick: () => act({ addDays: Math.trunc(+toLatinDigits(days.value)) }, 'روزها اعمال شد')() }, 'افزودن روز'),
      el('button', { class: 'ghost', onclick: act({ expireNow: true }, 'اشتراک منقضی شد') }, 'منقضی کن'),
      el('button', { class: 'ghost danger', onclick: act({ banned: !u.banned }, u.banned ? 'مسدودی برداشته شد' : 'کاربر مسدود شد') }, u.banned ? 'رفع مسدودی' : 'مسدود کن')));
}

/* boot */
window.addEventListener('hashchange', route);
me = await api('/api/me').catch(() => null);
idle();
route();
if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js');
