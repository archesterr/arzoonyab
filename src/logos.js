import { mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fetchPublic } from './http.js';

// Each provider's own site; we show the icon it publishes in its <head>, fetched from the source, never redrawn.
export const PROVIDER_SITES = {
  snapppay: 'https://snapppay.ir/',
  digipay: 'https://www.mydigipay.com/',
  tara: 'https://tara360.ir/',
  torobpay: 'https://torob.com/',
  azkivam: 'https://azkivam.com/',
  lendo: 'https://lendo.ir/',
};

const FILE = /^[a-z0-9-]+\.(png|ico|svg|jpg|webp|gif)$/;

// Icon URLs a page declares, best first: apple-touch-icon (large PNG), then icons by declared size, then /favicon.ico.
export function iconLinks(html, base) {
  const found = [];
  for (const tag of html.match(/<link\b[^>]*>/gi) ?? []) {
    const attr = (name) => tag.match(new RegExp(`${name}\\s*=\\s*["']([^"']*)["']`, 'i'))?.[1];
    const rel = (attr('rel') ?? '').toLowerCase();
    const href = attr('href');
    if (!href || !/\bicon\b/.test(rel)) continue;
    try {
      const size = Math.max(0, ...(attr('sizes') ?? '').split(/\s+/).map((s) => parseInt(s, 10) || 0));
      found.push({ url: new URL(href, base).href, score: (rel.includes('apple-touch-icon') ? 10_000 : 0) + size });
    } catch { /* malformed href */ }
  }
  found.sort((a, b) => b.score - a.score);
  return [...new Set([...found.map((f) => f.url), new URL('/favicon.ico', base).href])];
}

// Trust bytes, not headers: some sites label icons as text/html or octet-stream.
export function imageExt(buf) {
  const head = buf.subarray(0, 512).toString('latin1');
  if (head.startsWith('\x89PNG')) return 'png';
  if (head.startsWith('\x00\x00\x01\x00')) return 'ico';
  if (head.startsWith('\xff\xd8\xff')) return 'jpg';
  if (head.startsWith('GIF8')) return 'gif';
  if (head.startsWith('RIFF') && head.slice(8, 12) === 'WEBP') return 'webp';
  if (/^\s*(<\?xml[^>]*>\s*)?(<!--[\s\S]*?-->\s*)*<svg[\s>]/i.test(head)) return 'svg';
  return null;
}

export function listLogos(dir) {
  try {
    return Object.fromEntries(readdirSync(dir).filter((f) => FILE.test(f)).map((f) => [f.split('.')[0], `/logos/${f}`]));
  } catch {
    return {};
  }
}

// Downloads icons that aren't cached yet. Safe to call repeatedly; failures are retried on the next call.
export async function fetchLogos(dir, sites = PROVIDER_SITES, fetchFn = fetchPublic) {
  mkdirSync(dir, { recursive: true });
  const have = listLogos(dir);
  await Promise.all(Object.entries(sites).filter(([id]) => !have[id]).map(async ([id, site]) => {
    const why = [];
    for (const base of [site, site.replace('://', '://www.')]) {
      // a homepage that blocks or fails still usually serves the standard icon paths
      const page = await fetchFn(base, { signal: AbortSignal.timeout(10_000), accept: 'text/html' }).catch((e) => { why.push(`${base}: ${e.message}`); return null; });
      const candidates = page ? iconLinks(page.body.toString('utf8'), page.url) : [];
      candidates.push(new URL('/apple-touch-icon.png', base).href, new URL('/favicon.ico', base).href);
      for (const url of [...new Set(candidates)]) {
        const img = await fetchFn(url, { signal: AbortSignal.timeout(10_000), max: 300_000, accept: 'image/*' }).catch(() => null);
        const ext = img && imageExt(img.body);
        if (!ext) continue;
        writeFileSync(join(dir, `${id}.${ext}`), img.body);
        return;
      }
      why.push(`${base}: no usable icon`);
    }
    console.warn(`logo: ${id} not found (${why.join('; ')})`);
  }));
  return listLogos(dir);
}

export const isLogoFile = (name) => FILE.test(name);
