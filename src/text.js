// Persian text helpers: digits, Arabic letter variants, ZWNJ.
export function norm(s) {
  return String(s ?? '')
    .replace(/[۰-۹]/g, (d) => d.charCodeAt(0) - 0x06f0)
    .replace(/[٠-٩]/g, (d) => d.charCodeAt(0) - 0x0660)
    .replace(/[يى]/g, 'ی')
    .replace(/ك/g, 'ک')
    .replace(/[‌‎‏]/g, ' ')
    .toLowerCase();
}

// For text shown to users: upstream shops mix Arabic letters/digits into Persian titles.
export const persian = (s) => String(s ?? '')
  .replace(/[يى]/g, 'ی')
  .replace(/ك/g, 'ک')
  .replace(/[٠-٩]/g, (d) => '۰۱۲۳۴۵۶۷۸۹'[d.charCodeAt(0) - 0x0660])
  .replace(/ـ/g, '')
  .replace(/\s+/g, ' ')
  .trim();

export const tokens = (s) => norm(s).split(/[^\p{L}\p{N}]+/u).filter(Boolean);

// Prices are whole tomans/rials, so every separator (, . ٫ ٬) is a thousands separator.
export function parsePrice(v) {
  if (typeof v === 'number') return Number.isFinite(v) && v > 0 ? Math.round(v) : null;
  const m = norm(v).replace(/[,.٫٬]/g, '').match(/\d+/);
  return m ? +m[0] : null;
}

// "ارسال رایگان" -> 0, "هزینه ارسال ۱۵۰٫۰۰۰ تومان" -> 150000, otherwise null (unknown).
export function parseShipping(text) {
  const t = norm(text);
  if (/ارسال\s*رایگان|free\s*shipping/.test(t)) return 0;
  const m = t.match(/هزینه\s*(?:ی\s*)?ارسال\s*:?\s*([\d.,٫٬]+)\s*(ریال|تومان)?/);
  if (!m) return null;
  const n = parsePrice(m[1]);
  return n == null ? null : m[2] === 'ریال' ? Math.round(n / 10) : n;
}
