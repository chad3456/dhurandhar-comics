// HTTP API + realtime transport (Supabase Realtime in production, local WebSocket relay in dev).

export class ApiError extends Error { constructor(status, msg) { super(msg); this.status = status; } }

export async function api(path, body, token) {
  const opt = body === undefined
    ? { method: 'GET', headers: token ? { 'x-phulera-token': token } : {} }
    : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) };
  const res = await fetch('/api/' + path, opt);
  let data = {}; try { data = await res.json(); } catch {}
  if (!res.ok) throw new ApiError(res.status, data.error || `request failed (${res.status})`);
  return data;
}

function loadScript(src) {
  return new Promise((resolve, reject) => {
    const s = document.createElement('script'); s.src = src; s.crossOrigin = 'anonymous';
    s.onload = resolve; s.onerror = () => reject(new Error('could not load ' + src)); document.head.appendChild(s);
  });
}

/** Returns { track(meta), status } and calls onGame(payload) / onPresence({key: meta}) / onStatus(str). */
export async function connectRealtime(cfg, { onGame, onPresence, onStatus }) {
  const key = 'v' + Math.random().toString(36).slice(2, 10);
  let lastMeta = null, timer = null;
  if (cfg.realtime === 'supabase') {
    await loadScript('https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.45.4/dist/umd/supabase.min.js');
    const client = window.supabase.createClient(cfg.supabaseUrl, cfg.supabaseAnonKey, { realtime: { params: { eventsPerSecond: 5 } } });
    const ch = client.channel(cfg.channel, { config: { presence: { key }, broadcast: { self: false } } });
    ch.on('broadcast', { event: 'game' }, ({ payload }) => onGame(payload));
    ch.on('presence', { event: 'sync' }, () => {
      const st = ch.presenceState(), out = {};
      for (const [k, metas] of Object.entries(st)) if (metas && metas[0]) out[k] = { key: k, ...metas[0] };
      onPresence(out);
    });
    ch.subscribe(status => {
      onStatus(status);
      if (status === 'SUBSCRIBED') { ch.track(lastMeta || { id: null, x: 0, z: 10 }); onGame(null); }
    });
    return {
      key,
      track(meta) { lastMeta = meta; clearTimeout(timer); timer = setTimeout(() => ch.track(meta), 200); },
    };
  }
  // local relay
  let ws = null, backoff = 500;
  const open = () => {
    ws = new WebSocket((location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host + '/rt');
    ws.onopen = () => { backoff = 500; onStatus('SUBSCRIBED'); ws.send(JSON.stringify({ t: 'track', key, ...(lastMeta || { id: null, x: 0, z: 10 }) })); onGame(null); };
    ws.onmessage = e => {
      let m; try { m = JSON.parse(e.data); } catch { return; }
      if (m.t === 'game') onGame(m.payload);
      else if (m.t === 'presence') onPresence(m.peers || {});
    };
    ws.onclose = () => { onStatus('CLOSED'); setTimeout(open, backoff); backoff = Math.min(10000, backoff * 2); };
  };
  open();
  return {
    key,
    track(meta) {
      lastMeta = meta; clearTimeout(timer);
      timer = setTimeout(() => { if (ws && ws.readyState === 1) ws.send(JSON.stringify({ t: 'track', key, ...meta })); }, 150);
    },
  };
}
