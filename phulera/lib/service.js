'use strict';
/*
 * Request pipeline shared by the Vercel functions (api/*.js) and the local dev
 * server: IP extraction, body limits, rate limits, lazy ticking, transactions,
 * broadcast. Every request runs tick(state, now) first, so timers (protests,
 * election phases) advance deterministically without background loops.
 */
const crypto = require('crypto');
const game = require('./game');
const sec = require('./security');
const { getStore, transact } = require('./store');
const { publish, supabaseConfigured } = require('./realtime');

const MAX_BODY = 4096;
const LIMITS = {
  challenge: [40, 3600e3], join: [10, 3600e3], actionIp: [120, 60e3], actionCitizen: [45, 60e3], state: [240, 60e3],
};

class HttpError extends Error { constructor(status, msg) { super(msg); this.status = status; } }

function clientIp(req) {
  const h = req.headers || {};
  if (process.env.VERCEL || process.env.TRUST_PROXY === '1') {
    const xff = h['x-forwarded-for'];
    if (typeof xff === 'string' && xff) return xff.split(',')[0].trim();
    if (typeof h['x-real-ip'] === 'string') return h['x-real-ip'];
  }
  return (req.socket && req.socket.remoteAddress) || 'unknown';
}

function checkOrigin(req) {
  const origin = req.headers.origin;
  if (!origin) return; // non-browser callers still face PoW + rate limits
  let u; try { u = new URL(origin); } catch { throw new HttpError(403, 'bad origin'); }
  const allowed = (process.env.ALLOWED_ORIGINS || '').split(',').map(s => s.trim()).filter(Boolean);
  if (allowed.includes(origin) || ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname)) return;
  const host = String(req.headers['x-forwarded-host'] || req.headers.host || '').toLowerCase();
  if (u.host.toLowerCase() !== host) throw new HttpError(403, 'cross-origin request refused');
}

async function readBody(req) {
  const len = Number(req.headers['content-length'] || 0);
  if (len > MAX_BODY) throw new HttpError(413, 'request too large');
  if (req.body !== undefined && req.body !== null) { // Vercel pre-parses JSON
    if (typeof req.body === 'string') { if (req.body.length > MAX_BODY) throw new HttpError(413, 'request too large'); return parse(req.body); }
    if (Buffer.isBuffer(req.body)) return parse(req.body.toString('utf8'));
    if (JSON.stringify(req.body).length > MAX_BODY) throw new HttpError(413, 'request too large');
    return req.body;
  }
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on('data', c => { size += c.length; if (size > MAX_BODY) { reject(new HttpError(413, 'request too large')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => { try { resolve(parse(Buffer.concat(chunks).toString('utf8'))); } catch (e) { reject(e); } });
    req.on('error', reject);
  });
}
function parse(s) { if (!s) return {}; try { const o = JSON.parse(s); if (!o || typeof o !== 'object' || Array.isArray(o)) throw 0; return o; } catch { throw new HttpError(400, 'bad JSON'); } }

async function limit(key, [max, windowMs]) {
  const n = await getStore().hit(key, windowMs);
  if (n > max) throw new HttpError(429, 'rate limited — slow down');
}

const ctx = () => ({ now: Date.now(), rand: n => crypto.randomInt(n), id: () => crypto.randomBytes(6).toString('hex') });

function broadcastResult(state, events, dirty, now) {
  if (!events.length && !dirty.length) return Promise.resolve();
  return publish({ events, parts: game.publicParts(state, dirty, now), serverTime: now });
}

// ---------------------------------------------------------------- endpoints
async function challenge(req) {
  checkOrigin(req);
  const ip = clientIp(req);
  await limit('ch:' + sec.ipKey(ip), LIMITS.challenge);
  return sec.issueChallenge(ip);
}

async function join(req) {
  checkOrigin(req);
  const ip = clientIp(req);
  const body = await readBody(req);
  await limit('jn:' + sec.ipKey(ip), LIMITS.join);
  if (body.website) throw new HttpError(403, 'verification failed'); // honeypot
  let ch;
  try { ch = sec.verifyChallenge(body.challenge, body.nonce, ip); } catch (e) { throw new HttpError(e.status || 403, e.message); }
  if (!(await getStore().useChallenge(ch.id, ch.expiresAt))) throw new HttpError(403, 'verification already used — please retry');
  const c = ctx();
  const out = await transact(getStore(), S => {
    const t = game.tick(S, c);
    const r = game.createCitizen(S, { name: body.name, ward: body.ward }, c);
    return { changed: true, citizen: r.citizen, events: [...t.events, ...r.events], dirty: [...new Set([...t.dirty, ...r.dirty])] };
  });
  await broadcastResult(out.state, out.events, out.dirty, c.now);
  return { token: sec.signToken(out.citizen.id), me: game.meView(out.state, out.citizen.id, c.now) };
}

async function action(req) {
  checkOrigin(req);
  const ip = clientIp(req);
  const body = await readBody(req);
  const cid = sec.verifyToken(body.token);
  if (!cid) throw new HttpError(401, 'invalid session — please join again');
  await limit('ai:' + sec.ipKey(ip), LIMITS.actionIp);
  await limit('ac:' + cid, LIMITS.actionCitizen);
  const c = ctx();
  const out = await transact(getStore(), S => {
    const t = game.tick(S, c);
    if (!S.citizens[cid]) throw new HttpError(401, 'unknown citizen — please join again');
    const r = game.apply(S, cid, body.type, body.payload, c);
    return { changed: true, result: r.result, events: [...t.events, ...r.events], dirty: [...new Set([...t.dirty, ...r.dirty])] };
  });
  await broadcastResult(out.state, out.events, out.dirty, c.now);
  return { ok: true, result: out.result, me: game.meView(out.state, cid, c.now) };
}

async function state(req) {
  const ip = clientIp(req);
  await limit('st:' + sec.ipKey(ip), LIMITS.state);
  const c = ctx();
  const out = await transact(getStore(), S => {
    const t = game.tick(S, c);
    return { changed: t.events.length > 0 || t.dirty.length > 0, events: t.events, dirty: t.dirty };
  });
  if (out.changed) await broadcastResult(out.state, out.events, out.dirty, c.now);
  const token = req.headers['x-phulera-token'];
  const cid = token ? sec.verifyToken(String(token)) : null;
  return { state: game.snapshot(out.state, c.now), me: cid ? game.meView(out.state, cid, c.now) : null };
}

function config() {
  const sb = supabaseConfigured() && process.env.SUPABASE_ANON_KEY;
  return {
    realtime: sb ? 'supabase' : 'local',
    supabaseUrl: sb ? process.env.SUPABASE_URL : null,
    supabaseAnonKey: sb ? process.env.SUPABASE_ANON_KEY : null, // anon key is public by design; tables have RLS, no anon policies
    channel: 'phulera',
    powBits: sec.SEC.POW_BITS,
  };
}

/** Wrap an endpoint as a Node/Vercel (req, res) handler. */
function handler(fn, { methods = ['POST'] } = {}) {
  return async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    try {
      if (!methods.includes(req.method)) throw new HttpError(405, 'method not allowed');
      const data = await fn(req);
      res.statusCode = 200; res.end(JSON.stringify(data));
    } catch (e) {
      const status = e instanceof game.GameError ? 400 : (e.status || 500);
      if (status >= 500) console.error('[api]', e);
      res.statusCode = status;
      res.end(JSON.stringify({ error: status >= 500 && !e.status ? 'server error' : e.message }));
    }
  };
}

module.exports = { challenge, join, action, state, config, handler, clientIp, HttpError, LIMITS };
