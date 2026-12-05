// First non-empty field among several candidate names: upstream schemas drift, so adapters try a few.
export const pick = (o, ...keys) => keys.map((k) => o?.[k]).find((v) => v != null && v !== '');

export const absUrl = (u, origin) => (!u ? null : /^https?:\/\//.test(u) ? u : origin + (u.startsWith('/') ? u : '/' + u));

// All string values of an object, keys excluded (so a key named "installment": false never matches).
export function strings(o, out = []) {
  if (typeof o === 'string') out.push(o);
  else if (o && typeof o === 'object') for (const v of Object.values(o)) strings(v, out);
  return out.join(' ');
}
