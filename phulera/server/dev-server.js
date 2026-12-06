'use strict';
/*
 * Local server: serves public/, mounts the same api/*.js handlers Vercel runs,
 * and (when Supabase is not configured) provides real-time fan-out + presence
 * over a WebSocket at /rt. No accounts needed: `npm run dev`.
 */
const http = require('http');
const fs = require('fs');
const path = require('path');
const { WebSocketServer } = require('ws');
const { hub } = require('../lib/realtime');
const { clientIp } = require('../lib/service');
const { getStore } = require('../lib/store');

const PORT = Number(process.env.PORT) || 3000;
const PUBLIC = path.join(__dirname, '..', 'public');
const API = path.join(__dirname, '..', 'api');
const handlers = {};
for (const f of fs.readdirSync(API)) if (f.endsWith('.js')) handlers[f.slice(0, -3)] = require(path.join(API, f));

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.png': 'image/png', '.svg': 'image/svg+xml', '.ico': 'image/x-icon' };

const server = http.createServer((req, res) => {
  let p;
  try { p = decodeURIComponent(new URL(req.url, 'http://x').pathname); } catch { res.writeHead(400); return res.end(); }
  const m = /^\/api\/([a-z]+)$/.exec(p);
  if (m) {
    const h = handlers[m[1]];
    if (!h) { res.writeHead(404); return res.end('{"error":"not found"}'); }
    return h(req, res);
  }
  if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405); return res.end(); }
  if (p === '/') p = '/index.html';
  const file = path.normalize(path.join(PUBLIC, p));
  if (!file.startsWith(PUBLIC + path.sep)) { res.writeHead(403); return res.end(); }
  fs.readFile(file, (err, buf) => {
    if (err) { res.writeHead(404, { 'content-type': 'text/plain' }); return res.end('not found'); }
    res.writeHead(200, { 'content-type': MIME[path.extname(file)] || 'application/octet-stream', 'x-content-type-options': 'nosniff', 'cache-control': 'no-cache' });
    res.end(req.method === 'HEAD' ? undefined : buf);
  });
});

// ---------------------------------------------------------------- local realtime relay (/rt)
const MAX_SOCKETS_PER_IP = 8, BUCKET = 20, REFILL = 8, MAX_STRIKES = 30;
const perIp = new Map();
const peers = new Map(); // ws -> presence
const wss = new WebSocketServer({ noServer: true, maxPayload: 4096 });

function originOk(req) {
  const o = req.headers.origin; if (!o) return false;
  let u; try { u = new URL(o); } catch { return false; }
  return ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname) || u.host === req.headers.host;
}
server.on('upgrade', (req, socket, head) => {
  const ip = clientIp(req);
  const deny = c => { socket.write(`HTTP/1.1 ${c}\r\nConnection: close\r\n\r\n`); socket.destroy(); };
  if (new URL(req.url, 'http://x').pathname !== '/rt') return deny('404 Not Found');
  if (!originOk(req)) return deny('403 Forbidden');
  if ((perIp.get(ip) || 0) >= MAX_SOCKETS_PER_IP) return deny('429 Too Many Connections');
  wss.handleUpgrade(req, socket, head, ws => { ws.ip = ip; wss.emit('connection', ws); });
});
const sendAll = s => { for (const ws of wss.clients) if (ws.readyState === 1) ws.send(s); };
let presenceTimer = null;
function presenceChanged() {
  if (presenceTimer) return;
  presenceTimer = setTimeout(() => { presenceTimer = null; sendAll(JSON.stringify({ t: 'presence', peers: Object.fromEntries([...peers.values()].map(p => [p.key, p])) })); }, 150);
}
wss.on('connection', ws => {
  perIp.set(ws.ip, (perIp.get(ws.ip) || 0) + 1);
  ws.tokens = BUCKET; ws.last = Date.now(); ws.strikes = 0;
  ws.on('message', (raw, bin) => {
    const t = Date.now();
    ws.tokens = Math.min(BUCKET, ws.tokens + (t - ws.last) / 1000 * REFILL); ws.last = t;
    if (ws.tokens < 1 || bin) { if (++ws.strikes > MAX_STRIKES) ws.close(1008, 'abuse'); return; }
    ws.tokens--;
    let m; try { m = JSON.parse(raw); } catch { ws.strikes += 2; return; }
    if (m && m.t === 'track' && typeof m.key === 'string' && m.key.length <= 40) {
      const num = v => (typeof v === 'number' && isFinite(v) ? Math.max(-60, Math.min(60, v)) : 0);
      peers.set(ws, { key: m.key, id: typeof m.id === 'string' ? m.id.slice(0, 24) : null, x: num(m.x), z: num(m.z) });
      presenceChanged();
    }
  });
  ws.on('close', () => { perIp.set(ws.ip, Math.max(0, perIp.get(ws.ip) - 1)); peers.delete(ws); presenceChanged(); });
  ws.on('error', () => {});
  presenceChanged();
});
hub.on('game', payload => sendAll(JSON.stringify({ t: 'game', payload })));

server.listen(PORT, () => console.log(`[phulera] local village at http://localhost:${PORT} (store: ${getStore().kind})`));
const bye = () => { const s = getStore(); if (s.flush) s.flush(); process.exit(0); };
process.on('SIGINT', bye); process.on('SIGTERM', bye);
