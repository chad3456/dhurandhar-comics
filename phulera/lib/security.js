'use strict';
/*
 * Anti-bot primitives: stateless HMAC-signed proof-of-work challenges and
 * HMAC-signed session tokens. Single-use of challenges is enforced by the store.
 */
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const num = (v, d) => (v !== undefined && v !== '' && !isNaN(+v) ? +v : d);
const SEC = {
  POW_BITS: num(process.env.POW_BITS, 18),
  POW_TTL_MS: 5 * 60 * 1000,
  MIN_FORM_MS: num(process.env.MIN_FORM_MS, 3000),
};

let cachedSecret = null;
function secret() {
  if (cachedSecret) return cachedSecret;
  if (process.env.POW_SECRET && process.env.POW_SECRET.length >= 16) return (cachedSecret = process.env.POW_SECRET);
  if (process.env.VERCEL) throw new Error('POW_SECRET env var (>=16 chars) is required in production');
  // Local dev: generate once and keep it next to the local state so tokens survive restarts.
  const dir = path.join(__dirname, '..', 'server', 'data');
  const f = path.join(dir, 'dev-secret');
  try { cachedSecret = fs.readFileSync(f, 'utf8').trim(); } catch {}
  if (!cachedSecret || cachedSecret.length < 16) {
    cachedSecret = crypto.randomBytes(32).toString('hex');
    try { fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(f, cachedSecret, { mode: 0o600 }); } catch {}
  }
  return cachedSecret;
}
const hmac = (s) => crypto.createHmac('sha256', secret()).update(s).digest('hex');
const safeEq = (a, b) => typeof a === 'string' && typeof b === 'string' && a.length === b.length && crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));
const ipKey = ip => hmac('ip|' + ip).slice(0, 20); // never store raw IPs

function leadingZeroBits(buf) {
  let n = 0;
  for (const b of buf) { if (b === 0) { n += 8; continue; } n += Math.clz32(b) - 24; break; }
  return n;
}
function powOk(challenge, nonce, bits) {
  return leadingZeroBits(crypto.createHash('sha256').update(challenge + nonce).digest()) >= bits;
}

/** challenge = <issuedAt base36>.<random>.<sig>; signature binds it to the caller's IP. Short so
 *  challenge+nonce stays inside a single SHA-256 block (fast client solving). */
function issueChallenge(ip, now = Date.now()) {
  const body = now.toString(36) + '.' + crypto.randomBytes(4).toString('hex');
  const sig = hmac('ch|' + body + '|' + ipKey(ip)).slice(0, 16);
  return { challenge: body + '.' + sig, bits: SEC.POW_BITS, minFormMs: SEC.MIN_FORM_MS, expiresAt: now + SEC.POW_TTL_MS };
}

/** Throws Error(message) on any failure. Returns { id, expiresAt } for single-use bookkeeping. */
function verifyChallenge(challenge, nonce, ip, now = Date.now()) {
  const bad = (m = 'verification failed') => { const e = new Error(m); e.status = 403; throw e; };
  if (typeof challenge !== 'string' || challenge.length > 40 || typeof nonce !== 'string' || !/^\d{1,12}$/.test(nonce)) bad();
  const parts = challenge.split('.');
  if (parts.length !== 3) bad();
  const [ts, rnd, sig] = parts;
  if (!safeEq(sig, hmac('ch|' + ts + '.' + rnd + '|' + ipKey(ip)).slice(0, 16))) bad();
  const issued = parseInt(ts, 36);
  if (!Number.isFinite(issued)) bad();
  if (now - issued > SEC.POW_TTL_MS) bad('verification expired — please retry');
  if (now - issued < SEC.MIN_FORM_MS) bad('that was too fast to be human — please retry');
  if (!powOk(challenge, nonce, SEC.POW_BITS)) bad();
  return { id: challenge, expiresAt: issued + SEC.POW_TTL_MS };
}

function signToken(citizenId) { return citizenId + '.' + hmac('tok|' + citizenId).slice(0, 32); }
function verifyToken(token) {
  if (typeof token !== 'string' || token.length > 80) return null;
  const i = token.lastIndexOf('.');
  if (i < 1) return null;
  const cid = token.slice(0, i);
  if (!/^[0-9a-f]{8,24}$/.test(cid)) return null;
  return safeEq(token.slice(i + 1), hmac('tok|' + cid).slice(0, 32)) ? cid : null;
}

module.exports = { SEC, issueChallenge, verifyChallenge, signToken, verifyToken, ipKey, powOk, leadingZeroBits };
