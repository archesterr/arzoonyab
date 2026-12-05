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
field(searchForm, 'name').addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !field(searchForm, 'model').value) { e.preventDefault(); field(searchForm, 'model').focus(); }
});
searchForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  const f = new FormData(searchForm);
  const q = new URLSearchParams({ name: f.get('name').trim(), model: f.get('model').trim(), payment: f.get('payment') });
  if (f.get('original')) q.set('original', '1');
  if (f.get('guaranteed')) q.set('guaranteed', '1');
  const out = $('#search-out');
  const btn = $('button[type=submit]', searchForm);
  btn.disabled = true;
  btn.textContent = 'در حال گشتن…';
  document.activeElement?.blur(); // closes the phone keyboard so results are visible
  out.replaceChildren(el('div', { class: 'skeleton', 'aria-label': 'در حال جستجو' }, el('div', { class: 'card' }), el('div', { class: 'card' }), el('div', { class: 'card' })));
  try {
    renderResults(await api(`/api/search?${q}`));
  } catch (err) {
    out.replaceChildren(el('div', { class: 'empty' }, el('strong', {}, err.message),
      err.status === 402 && el('a', { href: '#account' }, 'خرید اشتراک')));
  } finally {
    btn.disabled = false;
    btn.textContent = 'بگرد';
  }
});

const AUTH = { original: ['اصل', ''], fake: ['کپی / غیراصل', 'bad'], unknown: ['اصالت نامشخص', 'plain'] };
const shipText = (s) => (s == null ? 'ارسال: نامشخص' : s === 0 ? 'ارسال رایگان' : `ارسال ${fa(s)}`);
const linkOut = (href, text) => el('a', { href, target: '_blank', rel: 'noopener noreferrer' }, text);

function renderResults(data) {
  const out = $('#search-out');
  const down = data.sites.filter((s) => !s.ok);
  // a chip per site stops being readable once many WooCommerce shops are added
  const sites = el('ul', { class: 'sites', 'aria-label': 'وضعیت سایت‌ها' },
    data.sites.length <= 6
      ? data.sites.map((s) => el('li', { class: s.ok ? '' : 'down' }, s.ok ? `${s.label} ${fa(s.count)}` : `${s.label} جواب نداد`))
      : [el('li', {}, `${fa(data.sites.length - down.length)} از ${fa(data.sites.length)} سایت جواب داد`),
         down.length > 0 && el('li', { class: 'down' }, `جواب نداد: ${down.map((s) => s.label).join('، ')}`)]);
  if (!data.results.length) {
    return out.replaceChildren(el('div', { class: 'empty' },
      el('strong', {}, 'چیزی پیدا نشد'),
      'مدل را کوتاه‌تر بنویس (مثلاً فقط MoonSwatch) یا فیلترها را بردار.'), sites);
  }
  const best = data.results.find((r) => r.best);
  const time = new Date(data.fetchedAt).toLocaleTimeString('fa-IR', { hour: '2-digit', minute: '2-digit' });
  out.replaceChildren(
    el('div', { class: 'card best' },
      el('div', { class: 'label' }, 'ارزون‌ترین خرید نقدی (کالای غیرکپی)'),
      el('div', { class: 'amount' }, el('span', {}, fa(best.total)), el('small', {}, 'تومان')),
      el('div', { class: 'meta' },
        el('span', {}, `${best.seller ?? best.siteLabel}، ${shipText(best.shipping)}`),
        linkOut(best.link, 'خرید از این فروشنده'))),
    sites,
    el('ol', { class: 'offers', 'aria-label': `${fa(data.results.length)} پیشنهاد، قیمت‌های ساعت ${time}` }, data.results.map(offer)),
  );
}

function offer(r) {
  const [authLabel, authClass] = AUTH[r.authenticity];
  return el('li', { class: 'card offer' },
    el('div', { class: 'where' }, r.seller ? `${r.seller} در ${r.siteLabel}` : r.siteLabel),
    el('h3', {}, r.title),
    el('div', { class: 'price' }, el('b', {}, fa(r.price)), el('small', {}, 'تومان')),
    el('div', { class: 'tags' },
      el('span', { class: `tag ${authClass}` }, authLabel),
      r.guaranteed === true && el('span', { class: 'tag' }, 'گارانتی دارد'),
      r.guaranteed === false && el('span', { class: 'tag bad' }, 'بدون گارانتی'),
      r.sellerInstallments && el('span', { class: 'tag' }, 'قسطی می‌فروشد')),
    r.installments.length > 0 && installments(r),
    el('div', { class: 'foot' },
      el('small', { class: 'where' }, shipText(r.shipping), r.shipping > 0 ? `، جمع ${fa(r.total)}` : ''),
      linkOut(r.link, 'دیدن در فروشگاه')),
  );
}

// Small letter marks, not the providers' logos (those are their trademarks).
const MARK = { snapppay: 'S', digipay: 'D', tara: 'T', torobpay: 'TP', azkivam: 'A', lendo: 'L' };
const badge = (p) => el('span', { class: `bp bp-${p.provider}${p.accepted ? '' : ' dim'}`, 'aria-hidden': 'true' }, MARK[p.provider] ?? p.label[0]);
const pct = (n) => `${fa(n)}٪`;

// One line that answers "does the price change if I pay in installments, and by how much?"
function headline(r) {
  const known = r.installments.filter((p) => p.extra != null);
  const pool = known.some((p) => p.accepted) ? known.filter((p) => p.accepted) : known;
  const best = pool.sort((a, b) => a.extra - b.extra)[0];
  if (!best) return 'شرایط اقساط را ببین';
  if (best.extra === 0 && !best.extraMax) return `قسطی بدون افزایش قیمت با ${best.label}`;
  return `قسطی دست‌کم ${fa(best.extra)} تومان گران‌تر (${pct(best.extraPct)}) با ${best.label}`;
}

function installments(r) {
  const accepted = r.installments.filter((p) => p.accepted);
  return el('details', { class: 'inst' },
    el('summary', {},
      el('span', { class: 'marks' }, r.installments.filter((p, i, a) => a.findIndex((q) => q.provider === p.provider) === i).map(badge)),
      el('span', {}, headline(r))),
    el('p', { class: 'hint' }, accepted.length
      ? `این فروشنده ${accepted.map((p) => p.label).filter((v, i, a) => a.indexOf(v) === i).join('، ')} را می‌پذیرد. بقیه را قبل از خرید از فروشنده بپرس.`
      : r.sellerInstallments
        ? 'این فروشنده قسطی می‌فروشد ولی روشش را اعلام نکرده. قبل از خرید بپرس.'
        : 'این فروشنده چیزی درباره قسطی اعلام نکرده. اگر بپذیرد، هزینه‌ها این‌طور است:'),
    el('ul', {}, r.installments.map((p) => plan(p))));
}

function plan(p) {
  const range = (a, b, f) => (b != null && b !== a ? `${f(a)} تا ${f(b)}` : f(a));
  const count = p.per ? `${fa(p.installments)} قسط ${range(p.per, p.perMax, fa)} تومانی`
    : p.installments ? `${fa(p.installments)} قسط` : 'تعداد قسط را خودش تعیین می‌کند';
  const change = p.extra == null
    ? el('span', { class: 'muted' }, 'کارمزد موقع پرداخت اعلام می‌شود')
    : p.extra === 0 && !p.extraMax
      ? el('span', { class: 'same' }, 'قیمت تغییر نمی‌کند')
      : el('span', { class: 'more' }, `${range(p.extra, p.extraMax, fa)} تومان گران‌تر (${range(p.extraPct, p.extraPctMax, pct)})`);
  return el('li', { class: p.accepted ? 'yes' : '' },
    el('div', { class: 'head' }, badge(p), el('b', {}, p.label), p.accepted && el('span', { class: 'ok' }, 'این فروشنده می‌پذیرد')),
    el('div', {}, count, p.firstAtCheckout ? '، قسط اول موقع خرید' : ''),
    el('div', {}, 'تغییر قیمت: ', change, p.total != null && p.extra > 0 ? `، جمع ${range(p.total, p.totalMax, fa)}` : ''),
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
route();
if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js');
