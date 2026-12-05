import { audit } from './db.js';

const DAY = 86400_000;

// Extends from now if expired, from current expiry if still active. Negative days shorten.
export function extendUser(db, userId, days, actorId = null, reason = 'extend') {
  const u = db.prepare('SELECT expires_at FROM users WHERE id = ?').get(userId);
  if (!u) throw new Error('user not found');
  const expires = Math.max(Date.now(), u.expires_at) + days * DAY;
  db.prepare('UPDATE users SET expires_at = ? WHERE id = ?').run(expires, userId);
  audit(db, actorId, userId, reason, { days, expires_at: expires });
  return expires;
}

export function setExpiry(db, userId, expiresAt, actorId = null) {
  db.prepare('UPDATE users SET expires_at = ? WHERE id = ?').run(expiresAt, userId);
  audit(db, actorId, userId, 'set_expiry', { expires_at: expiresAt });
}

export function setBanned(db, userId, banned, actorId = null) {
  db.prepare('UPDATE users SET banned = ? WHERE id = ?').run(banned ? 1 : 0, userId);
  if (banned) db.prepare('DELETE FROM sessions WHERE user_id = ?').run(userId);
  audit(db, actorId, userId, banned ? 'ban' : 'unban');
}

export async function startPayment(db, zp, { user, planId, callbackUrl }) {
  const plan = db.prepare('SELECT * FROM plans WHERE id = ? AND active = 1').get(planId);
  if (!plan) throw Object.assign(new Error('plan not found'), { status: 404 });
  const authority = await zp.request({
    amountRial: plan.price_toman * 10,
    description: plan.title,
    callbackUrl,
    mobile: user.phone,
  });
  db.prepare('INSERT INTO payments(user_id, plan_id, amount_toman, days, authority, created_at) VALUES (?,?,?,?,?,?)')
    .run(user.id, plan.id, plan.price_toman, plan.days, authority, Date.now());
  return zp.startUrl(authority);
}

// Gateway callback. Amount comes from our DB, never from the query string. Safe to call twice.
export async function confirmPayment(db, zp, { authority, status }) {
  const p = db.prepare('SELECT * FROM payments WHERE authority = ?').get(authority);
  if (!p) return 'notfound';
  if (p.status === 'paid') return 'ok';
  if (p.status !== 'pending') return 'failed';
  const fail = () => { db.prepare("UPDATE payments SET status = 'failed' WHERE id = ? AND status = 'pending'").run(p.id); return 'failed'; };
  if (status !== 'OK') return fail();
  const r = await zp.verify({ amountRial: p.amount_toman * 10, authority });
  if (!r.ok) return fail();
  db.exec('BEGIN IMMEDIATE');
  try {
    const upd = db.prepare("UPDATE payments SET status = 'paid', ref_id = ?, paid_at = ? WHERE id = ? AND status = 'pending'")
      .run(String(r.refId), Date.now(), p.id);
    if (upd.changes === 1) extendUser(db, p.user_id, p.days, null, 'payment');
    db.exec('COMMIT');
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
  return 'ok';
}
