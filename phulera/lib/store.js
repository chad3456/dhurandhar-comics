'use strict';
/*
 * Storage adapter.
 *  - SupabaseStore: Postgres via Supabase's REST API (plain fetch, no SDK).
 *    One jsonb row in `game_state` with a `version` column for optimistic
 *    concurrency; `rate_limits` (atomic RPC) and `used_challenges` tables.
 *  - MemoryStore: in-process, persisted to server/data/state.json (local dev).
 *
 * transact(store, fn) loads state, runs fn on a clone, and writes back only if
 * fn reports a change; on a version conflict it reloads and retries.
 */
const fs = require('fs');
const path = require('path');
const { freshState } = require('./game');

const clone = o => JSON.parse(JSON.stringify(o));
const sleep = ms => new Promise(r => setTimeout(r, ms));

class ConflictError extends Error { constructor() { super('state is busy — please retry'); this.status = 503; } }

class MemoryStore {
  constructor({ file = null } = {}) {
    this.kind = 'memory';
    this.file = file; this.version = 0; this.state = null;
    this.rates = new Map(); this.used = new Map(); this.saveTimer = null;
    if (file) {
      try { const d = JSON.parse(fs.readFileSync(file, 'utf8')); this.state = d.state; this.version = d.version || 1; } catch {}
    }
  }
  async read() { if (!this.state) { this.state = freshState(); this.version = 1; } return { state: clone(this.state), version: this.version }; }
  async write(state, version) {
    if (version !== this.version) return false;
    this.state = clone(state); this.version++;
    this.persist();
    return true;
  }
  persist() {
    if (!this.file || this.saveTimer) return;
    this.saveTimer = setTimeout(() => this.flush(), 500);
  }
  flush() {
    clearTimeout(this.saveTimer); this.saveTimer = null;
    if (!this.file || !this.state) return;
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      fs.writeFileSync(this.file + '.tmp', JSON.stringify({ version: this.version, state: this.state }));
      fs.renameSync(this.file + '.tmp', this.file);
    } catch (e) { console.error('[store] save failed', e.message); }
  }
  async hit(key, windowMs, now = Date.now()) {
    let r = this.rates.get(key);
    if (!r || now - r.start >= windowMs) { r = { start: now, count: 0 }; this.rates.set(key, r); }
    r.count++;
    if (this.rates.size > 20000) for (const [k, v] of this.rates) if (now - v.start > 3600e3) this.rates.delete(k);
    return r.count;
  }
  async useChallenge(id, expiresAt, now = Date.now()) {
    for (const [k, exp] of this.used) if (exp < now) this.used.delete(k);
    if (this.used.has(id)) return false;
    this.used.set(id, expiresAt); return true;
  }
}

class SupabaseStore {
  constructor({ url, serviceKey, fetchImpl }) {
    this.kind = 'supabase';
    this.url = url.replace(/\/+$/, '');
    this.key = serviceKey;
    this.fetch = fetchImpl || globalThis.fetch;
  }
  headers(extra = {}) { return { apikey: this.key, Authorization: `Bearer ${this.key}`, 'Content-Type': 'application/json', ...extra }; }
  async req(method, p, body, extra) {
    const res = await this.fetch(`${this.url}/rest/v1/${p}`, { method, headers: this.headers(extra), body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await res.text();
    let data = null; try { data = text ? JSON.parse(text) : null; } catch { data = text; }
    return { status: res.status, ok: res.ok, data };
  }
  async read() {
    const r = await this.req('GET', 'game_state?id=eq.1&select=state,version');
    if (!r.ok) throw new Error(`store read failed (${r.status})`);
    if (!Array.isArray(r.data) || !r.data.length) {
      await this.req('POST', 'game_state', { id: 1, state: null, version: 0 }, { Prefer: 'resolution=ignore-duplicates,return=minimal' });
      return { state: freshState(), version: 0 };
    }
    const row = r.data[0];
    return { state: row.state && row.state.citizens ? row.state : freshState(), version: row.version };
  }
  async write(state, version) {
    const r = await this.req('PATCH', `game_state?id=eq.1&version=eq.${Number(version)}`, { state, version: version + 1, updated_at: new Date().toISOString() }, { Prefer: 'return=representation' });
    if (!r.ok) throw new Error(`store write failed (${r.status})`);
    return Array.isArray(r.data) && r.data.length === 1; // 0 rows => someone else won the race
  }
  async hit(key, windowMs) {
    const r = await this.req('POST', 'rpc/phulera_rate_hit', { p_key: key, p_window_seconds: Math.ceil(windowMs / 1000) });
    if (!r.ok) throw new Error(`rate limit check failed (${r.status})`);
    return Number(r.data);
  }
  async useChallenge(id, expiresAt) {
    if (Math.random() < 0.05) this.req('DELETE', `used_challenges?expires_at=lt.${encodeURIComponent(new Date().toISOString())}`).catch(() => {});
    const r = await this.req('POST', 'used_challenges', { id, expires_at: new Date(expiresAt).toISOString() }, { Prefer: 'return=minimal' });
    if (r.status === 409) return false;
    if (!r.ok) throw new Error(`challenge bookkeeping failed (${r.status})`);
    return true;
  }
}

/** fn(draft) -> { changed: boolean, ...anything }. Throws from fn abort without writing. */
async function transact(store, fn, { retries = 6 } = {}) {
  for (let attempt = 0; attempt <= retries; attempt++) {
    const { state, version } = await store.read();
    const out = fn(state) || {};
    if (!out.changed) return { ...out, state };
    if (await store.write(state, version)) return { ...out, state };
    await sleep(Math.min(400, 15 * 2 ** attempt) + Math.floor(Math.random() * 25));
  }
  throw new ConflictError();
}

let singleton = null;
function getStore() {
  if (singleton) return singleton;
  const { SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY } = process.env;
  if (SUPABASE_URL && SUPABASE_SERVICE_ROLE_KEY) singleton = new SupabaseStore({ url: SUPABASE_URL, serviceKey: SUPABASE_SERVICE_ROLE_KEY });
  else {
    if (process.env.VERCEL) console.warn('[store] Supabase not configured: using ephemeral in-memory state');
    singleton = new MemoryStore({ file: process.env.VERCEL ? null : path.join(__dirname, '..', 'server', 'data', 'state.json') });
  }
  return singleton;
}

module.exports = { MemoryStore, SupabaseStore, transact, getStore, ConflictError };
