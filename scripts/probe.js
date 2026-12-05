// Run on the Iran server: shows raw upstream JSON next to what each adapter parsed from it,
// so field-name drift is a one-line fix in src/adapters/*.js.
//   npm run probe -- "swatch moonswatch"
import { adapters } from '../src/adapters/index.js';

const q = process.argv.slice(2).join(' ') || 'iphone 13';
const realFetch = globalThis.fetch;
globalThis.fetch = async (url, opts) => {
  const res = await realFetch(url, opts);
  const body = await res.clone().text();
  console.log(`\n--- ${res.status} ${url}\n${body.slice(0, 1500)}${body.length > 1500 ? ' …' : ''}`);
  return res;
};

for (const a of adapters) {
  console.log(`\n========== ${a.id} ==========`);
  try {
    const items = await a.search(q, AbortSignal.timeout(15000));
    console.log(`\n>>> ${a.id}: ${items.length} items parsed; first 3:`);
    console.dir(items.slice(0, 3), { depth: 3 });
  } catch (e) {
    console.log(`>>> ${a.id} FAILED: ${e.message}`);
  }
}
