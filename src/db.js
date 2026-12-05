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
-- Installment providers. NULL installments/fee_pct = unknown terms: shown as available, no math.
-- Extra WooCommerce shops searched through the generic Store API adapter.
CREATE TABLE IF NOT EXISTS shops(
  domain TEXT PRIMARY KEY,
  label TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1
);
CREATE TABLE IF NOT EXISTS bnpl(
  provider TEXT PRIMARY KEY,
  label TEXT NOT NULL,
  installments INTEGER,
  fee_pct REAL,
  first_at_checkout INTEGER NOT NULL DEFAULT 1
);
`;

export function openDb(path) {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  db.exec(SCHEMA);
  if (!db.prepare('SELECT count(*) n FROM plans').get().n) {
    db.prepare('INSERT INTO plans(title, days, price_toman) VALUES (?,?,?)').run('اشتراک یک‌ماهه', 30, 99000);
  }
  const seed = db.prepare('INSERT OR IGNORE INTO bnpl(provider, label, installments, fee_pct, first_at_checkout) VALUES (?,?,?,?,?)');
  // SnappPay 4-installment plan is advertised as no interest / no fee for the buyer.
  seed.run('snapppay', 'اسنپ‌پی', 4, 0, 1);
  // Terms below vary by merchant/plan: set real values with `npm run cli -- bnpl-set ...`.
  seed.run('digipay', 'دیجی‌پی', null, null, 1);
  seed.run('tara', 'تارا', null, null, 1);
  seed.run('azkivam', 'ازکی‌وام', null, null, 1);
  seed.run('lendo', 'لندو', null, null, 1);
  seed.run('generic', 'اقساطی (سایر)', null, null, 1);
  return db;
}

export const audit = (db, actorId, userId, action, detail) =>
  db.prepare('INSERT INTO audit(actor_id, user_id, action, detail, at) VALUES (?,?,?,?,?)')
    .run(actorId ?? null, userId ?? null, action, detail == null ? null : JSON.stringify(detail), Date.now());
