'use strict';
/*
 * Fan-out of game events. In production: Supabase Realtime broadcast via its
 * REST endpoint (channel "phulera", event "game"). Locally (no Supabase) the
 * dev server subscribes to `hub` and relays over its own WebSocket.
 */
const { EventEmitter } = require('events');
const hub = new EventEmitter();
hub.setMaxListeners(0);
const CHANNEL = 'phulera';

function supabaseConfigured() { return !!(process.env.SUPABASE_URL && process.env.SUPABASE_SERVICE_ROLE_KEY); }

async function publish(payload, { fetchImpl } = {}) {
  hub.emit('game', payload);
  if (!supabaseConfigured()) return;
  const url = process.env.SUPABASE_URL.replace(/\/+$/, '') + '/realtime/v1/api/broadcast';
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  try {
    const res = await (fetchImpl || fetch)(url, {
      method: 'POST',
      headers: { apikey: key, Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ messages: [{ topic: CHANNEL, event: 'game', payload, private: false }] }),
    });
    if (!res.ok) console.error('[realtime] broadcast failed', res.status);
  } catch (e) { console.error('[realtime] broadcast error', e.message); }
}

module.exports = { hub, publish, CHANNEL, supabaseConfigured };
