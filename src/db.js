import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

// Subscription state is just users.expires_at (epoch ms). Payments + audit keep the history.
const SCHEMA = `
PRAGMA journal_mode=WAL;
PRAGMA foreign_keys=ON;
PRAGMA busy_timeout=5000;
CREATE TABLE IF NOT EXISTS users(
  id INTEGER PRIMARY KEY,
  phone TEXT UNIQUE NOT NULL,
  pass TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'user',
  expires_at INTEGER NOT NULL DEFAULT 0,
  banned INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS sessions(
  token_hash TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS plans(
  id INTEGER PRIMARY KEY,
  title TEXT NOT NULL,
  days INTEGER NOT NULL,
  price_toman INTEGER NOT NULL,
  active INTEGER NOT NULL DEFAULT 1
);
CREATE TABLE IF NOT EXISTS payments(
  id INTEGER PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id),
  plan_id INTEGER NOT NULL REFERENCES plans(id),
  amount_toman INTEGER NOT NULL,
  days INTEGER NOT NULL,
  authority TEXT UNIQUE,
  ref_id TEXT,
  status TEXT NOT NULL DEFAULT 'pending',
  created_at INTEGER NOT NULL,
  paid_at INTEGER
);
CREATE TABLE IF NOT EXISTS audit(
  id INTEGER PRIMARY KEY,
  actor_id INTEGER,
  user_id INTEGER,
  action TEXT NOT NULL,
  detail TEXT,
  at INTEGER NOT NULL
);
-- Extra WooCommerce shops searched through the generic Store API adapter.
CREATE TABLE IF NOT EXISTS shops(
  domain TEXT PRIMARY KEY,
  label TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1
);
-- Installment plans shown for every result. kind 'fee' = flat markup %, 'apr' = yearly loan rate %.
-- NULL rates = terms unknown (listed without math). Edit with: cli.js bnpl-set
DROP TABLE IF EXISTS bnpl;
CREATE TABLE IF NOT EXISTS bnpl_plans(
  id TEXT PRIMARY KEY,
  provider TEXT NOT NULL,
  label TEXT NOT NULL,
  installments INTEGER,
  kind TEXT NOT NULL DEFAULT 'fee' CHECK (kind IN ('fee', 'apr')),
  rate_min REAL,
  rate_max REAL,
  first_at_checkout INTEGER NOT NULL DEFAULT 1,
  enabled INTEGER NOT NULL DEFAULT 1,
  note TEXT
);
`;

export function openDb(path) {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  db.exec(SCHEMA);
  if (!db.prepare('SELECT count(*) n FROM plans').get().n) {
    db.prepare('INSERT INTO plans(title, days, price_toman) VALUES (?,?,?)').run('اشتراک یک‌ماهه', 30, 99000);
  }
  // Defaults from public comparisons (Dec 2026). NULL rate = provider quotes it at checkout: listed, no math.
  // Providers change terms often: keep them current with `cli.js bnpl-set` / `bnpl-note`.
  const seed = db.prepare('INSERT OR IGNORE INTO bnpl_plans(id, provider, label, installments, kind, rate_min, rate_max, first_at_checkout, note) VALUES (?,?,?,?,?,?,?,?,?)');
  seed.run('snapppay-4', 'snapppay', 'اسنپ‌پی ۴ قسطه', 4, 'fee', 0, 0, 1, null);
  seed.run('digipay-4', 'digipay', 'دیجی‌پی ۴ قسطه', 4, 'fee', null, null, 1, 'قسط اول ۲۵٪ موقع خرید؛ کارمزد را دیجی‌پی موقع پرداخت اعلام می‌کند');
  seed.run('digipay-12', 'digipay', 'دیجی‌پی ۱۲ ماهه', 12, 'apr', 23, 23, 0, 'وام اعتباری با سود ۲۳٪؛ حق اشتراک جداگانه هم دارد');
  seed.run('tara-2', 'tara', 'تارا ۲ قسطه', 2, 'fee', 0, 0, 0, 'قسط اول یک ماه بعد از خرید');
  seed.run('torobpay', 'torobpay', 'ترب‌پی', null, 'fee', 0, 0, 1, 'بدون کارمزد برای کسی که اقساط را سر وقت بدهد');
  seed.run('azkivam', 'azkivam', 'ازکی‌وام', null, 'fee', 0, 0, 0, 'بدون کارمزد؛ ولی ممکن است فروشگاه قیمت قسطی را بالاتر بگذارد');
  seed.run('lendo', 'lendo', 'لندو', null, 'fee', null, null, 0, 'شرایط را لندو موقع خرید اعلام می‌کند');
  return db;
}

export const audit = (db, actorId, userId, action, detail) =>
  db.prepare('INSERT INTO audit(actor_id, user_id, action, detail, at) VALUES (?,?,?,?,?)')
    .run(actorId ?? null, userId ?? null, action, detail == null ? null : JSON.stringify(detail), Date.now());
