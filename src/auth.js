import { scryptSync, randomBytes, timingSafeEqual, createHash } from 'node:crypto';

const SESSION_MS = 30 * 86400_000;
const sha256 = (s) => createHash('sha256').update(s).digest('hex');

export const validPhone = (p) => typeof p === 'string' && /^09\d{9}$/.test(p);
export const validPassword = (p) => typeof p === 'string' && p.length >= 8 && p.length <= 128;

export function hashPassword(pass) {
  const salt = randomBytes(16);
  return `scrypt$${salt.toString('hex')}$${scryptSync(pass, salt, 64).toString('hex')}`;
}

export function verifyPassword(pass, stored) {
  const [, salt, hash] = String(stored).split('$');
  if (!salt || !hash) return false;
  const got = scryptSync(pass, Buffer.from(salt, 'hex'), 64);
  return timingSafeEqual(got, Buffer.from(hash, 'hex'));
}

export function createSession(db, userId) {
  const token = randomBytes(32).toString('base64url');
  db.prepare('INSERT INTO sessions(token_hash, user_id, expires_at) VALUES (?,?,?)').run(sha256(token), userId, Date.now() + SESSION_MS);
  return token;
}

export function userFromToken(db, token) {
  if (!token) return null;
  return db.prepare(`SELECT u.id, u.phone, u.role, u.expires_at FROM sessions s JOIN users u ON u.id = s.user_id
    WHERE s.token_hash = ? AND s.expires_at > ? AND u.banned = 0`).get(sha256(token), Date.now()) ?? null;
}

export const deleteSession = (db, token) => token && db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(sha256(token));

export const isActive = (user) => !!user && (user.role === 'admin' || user.expires_at > Date.now());
