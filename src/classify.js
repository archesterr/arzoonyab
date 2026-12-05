import { norm } from './text.js';

// Persian has no \b, so "word" here means: not glued to another Persian/Latin letter.
const w = (src) => new RegExp(`(?:^|[^\\p{L}])(?:${src})(?=$|[^\\p{L}])`, 'u');

// Order matters: "طرح اصلی" / "مشابه اصل" contain "اصل" but mean replica.
const FAKE = w('کپی|فیک|fake|replica|رپلیکا|طرح\\s*اصل[ی]?|مشابه\\s*اصل[ی]?|درجه\\s*(?:یک|1)|high\\s*copy|master\\s*copy|first\\s*copy|های\\s*کپی|aaa');
const ORIGINAL = w('اصل|اصلی|اصالت|اورجینال|اوریجینال|original|genuine');
const NO_GUARANTEE = /بدون\s*(?:گارانتی|ضمانت)|(?:گارانتی|ضمانت)\s*ندارد|no\s*warranty/;
const GUARANTEE = /گارانتی|ضمانت|warranty|guarantee/;

export function authenticity(text) {
  const t = norm(text);
  if (FAKE.test(t)) return 'fake';
  if (ORIGINAL.test(t)) return 'original';
  return 'unknown';
}

export function guarantee(text) {
  const t = norm(text);
  if (NO_GUARANTEE.test(t)) return false;
  if (GUARANTEE.test(t)) return true;
  return null;
}

const PROVIDERS = {
  snapppay: w('اسنپ\\s*پی|snapp\\s*pay|snapppay'),
  digipay: w('دیجی\\s*پی|digi\\s*pay|digipay'),
  tara: w('تارا|tara'),
  azkivam: w('ازکی\\s*وام|azkivam|azki\\s*vam'),
  lendo: w('لندو|lendo'),
  torobpay: w('ترب\\s*پی|torob\\s*pay|torobpay'),
};
const GENERIC = /اقساط|قسطی|installment/;

export const bnplProviders = (text) => {
  const t = norm(text);
  return Object.keys(PROVIDERS).filter((k) => PROVIDERS[k].test(t));
};

export const mentionsInstallments = (text) => GENERIC.test(norm(text));
