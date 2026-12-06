import { api, connectRealtime } from './net.js';
import { World, LANDMARKS } from './world.js';
import { panels, esc, leaderOf, fmtLeft } from './ui.js';

const $ = s => document.querySelector(s);
const TOKEN_KEY = 'phulera.token';
const store = {
  get(k) { try { return localStorage.getItem(k); } catch { return null; } },
  set(k, v) { try { v === null ? localStorage.removeItem(k) : localStorage.setItem(k, v); } catch {} },
};

let G = null;           // public game state
let me = null;          // my citizen view
let token = store.get(TOKEN_KEY);
let tab = 'me';
let clockSkew = 0;      // serverTime - Date.now()
let presence = {};
let rt = null;
let myPos = { x: 0, z: 12 };
const now = () => Date.now() + clockSkew;

const world = new World($('#world'), $('#labels'));

// ---------------------------------------------------------------- toasts / feed
let toastT = null;
function toast(msg, err = false) {
  const t = $('#toast'); t.textContent = msg; t.className = 'show' + (err ? ' err' : '');
  clearTimeout(toastT); toastT = setTimeout(() => (t.className = ''), 3200);
}
const seenFeed = new Set();
function pushFeed(ev) {
  if (seenFeed.has(ev.id)) return; seenFeed.add(ev.id);
  const li = document.createElement('li');
  const time = document.createElement('time'); time.textContent = new Date(ev.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  li.appendChild(time); li.appendChild(document.createTextNode(ev.text)); // textContent: never HTML
  const list = $('#feed-list'); list.prepend(li);
  while (list.children.length > 60) list.lastChild.remove();
}

// ---------------------------------------------------------------- state sync
async function refresh() {
  try {
    const r = await api('state', undefined, token);
    clockSkew = r.state.serverTime - Date.now();
    G = r.state;
    if (token && !r.me) { token = null; store.set(TOKEN_KEY, null); me = null; showJoin(); } else if (r.me) setMe(r.me);
    G.feed.forEach(pushFeed);
    renderAll();
  } catch (e) { toast(e.message, true); }
}
function applyDelta(p) {
  if (!p) { refresh(); return; } // (re)connected: resync
  if (!G) return;
  Object.assign(G, p.parts || {});
  if (p.serverTime) clockSkew = p.serverTime - Date.now();
  (p.events || []).forEach(pushFeed);
  if (me && p.parts && (p.parts.election || p.parts.citizens)) { /* my derived fields may change */ scheduleMeRefresh(); }
  renderAll();
}
let meT = null;
function scheduleMeRefresh() { clearTimeout(meT); meT = setTimeout(refresh, 600 + Math.random() * 600); }
function setMe(m) {
  me = m; me.fetchedAt = now();
  $('#panel').classList.remove('hidden'); $('#influence-pill').classList.remove('hidden');
}
function influenceNow() {
  if (!me || !G) return 0;
  const gained = Math.floor((now() - me.influenceAt) / G.config.influenceRegenMs);
  return Math.min(G.config.influenceMax, me.influence + Math.max(0, gained));
}

// Lazy ticking: when a server-side deadline passes, ask the server; it advances timers deterministically.
let lastDeadlineCheck = 0;
setInterval(() => {
  if (!G) return;
  const t = now();
  const deadlines = Object.values(G.protests).filter(p => p.status === 'active').map(p => p.endsAt);
  if (G.election) deadlines.push(G.election.phaseEndsAt);
  if (deadlines.some(d => d <= t && d > lastDeadlineCheck - 5000) && t - lastDeadlineCheck > 2500) {
    lastDeadlineCheck = t; setTimeout(refresh, 300 + Math.random() * 1200);
  }
  updateHud(); updateLive();
}, 1000);
function updateLive() {
  const t = now();
  document.querySelectorAll('#panel-body [data-until]').forEach(el => { el.textContent = fmtLeft(+el.dataset.until - t); });
  document.querySelectorAll('#panel-body [data-live=influence]').forEach(el => { el.textContent = influenceNow(); });
  if (panelDirty) renderPanel(false);
}
setInterval(refresh, 60000);

// ---------------------------------------------------------------- rendering
function updateHud() {
  if (!G) return;
  const inst = G.institutions;
  $('#approval').textContent = inst.approval; $('#fund').textContent = inst.fund;
  if (me) $('#influence').textContent = influenceNow();
  const e = G.election, ep = $('#election-pill');
  if (e) { ep.classList.remove('hidden'); ep.textContent = `🗳️ ${e.phase.toUpperCase()} ${fmtLeft(e.phaseEndsAt - now())}`; } else ep.classList.add('hidden');
  const tod = world.timeOfDay || 0, mins = Math.floor(((tod * 24 + 6) % 24) * 60);
  $('#clock').textContent = `${tod < 0.5 ? '☀️' : '🌙'} ${String(Math.floor(mins / 60)).padStart(2, '0')}:${String(mins % 60).padStart(2, '0')}`;
}
let panelDirty = true;
function renderPanel(force = true) {
  if (!G) return;
  const body = $('#panel-body');
  const active = document.activeElement;
  if (body.contains(active) && ['INPUT', 'TEXTAREA', 'SELECT'].includes(active.tagName)) { panelDirty = true; return; } // don't clobber typing
  const open = [...body.querySelectorAll('details')].map(d => d.open);
  const scroll = body.scrollTop;
  const view = me ? { ...me, influence: influenceNow() } : null;
  body.innerHTML = panels[tab](G, view, now());
  body.querySelectorAll('details').forEach((d, i) => { if (open[i] !== undefined) d.open = open[i]; });
  body.scrollTop = scroll; panelDirty = false;
}
function renderWorld() {
  const colors = {};
  for (let w = 1; w <= 6; w++) { const l = leaderOf(G, w); if (l) colors[w] = G.parties[l].color; }
  world.setWardColors(colors);
  world.setProtests(G.protests, G.issues);
  world.setCampaigns(G.campaigns, G.parties, now());
  world.setElection(G.election);
  renderAvatars();
}
function renderAvatars() {
  if (!G) return;
  const list = [], ids = new Set();
  for (const p of Object.values(presence)) {
    if (!p.id || !G.citizens[p.id] || ids.has(p.id)) continue; ids.add(p.id);
    const c = G.citizens[p.id], mine = me && p.id === me.id;
    list.push({ key: p.id, id: p.id, x: mine ? myPos.x : p.x, z: mine ? myPos.z : p.z, name: c.name, color: c.color, me: mine });
  }
  if (me && !ids.has(me.id)) list.push({ key: me.id, id: me.id, x: myPos.x, z: myPos.z, name: me.name, color: G.citizens[me.id] && G.citizens[me.id].color, me: true });
  world.setAvatars(list);
  $('#online-count').textContent = Math.max(ids.size, me ? 1 : 0);
  $('#online-pill').title = `${ids.size} citizens online · ${Object.keys(presence).length} people watching`;
}
function renderAll() { updateHud(); renderPanel(false); renderWorld(); }

// ---------------------------------------------------------------- actions
async function act(type, payload = {}) {
  if (!token) { toast('Join Phulera first', true); return; }
  try {
    const r = await api('action', { token, type, payload });
    if (r.me) setMe(r.me);
    renderPanel(true); updateHud();
    return r.result;
  } catch (e) {
    if (e.status === 401) { token = null; store.set(TOKEN_KEY, null); me = null; showJoin(); }
    toast(e.message, true);
  }
}
$('#tabs').addEventListener('click', e => {
  const b = e.target.closest('button[data-tab]'); if (!b) return;
  openTab(b.dataset.tab);
});
function openTab(t) {
  tab = t; document.querySelectorAll('#tabs button').forEach(x => x.classList.toggle('active', x.dataset.tab === t));
  $('#panel').classList.remove('hidden');
  $('#panel-body').scrollTop = 0; renderPanel(true);
}
$('#panel-body').addEventListener('click', async e => {
  const b = e.target.closest('button[data-act]'); if (!b) return;
  const a = b.dataset.act;
  if (a === 'show_join') { showJoin(); return; }
  if (a === 'logout') { if (confirm('Forget your Phulera identity on this browser?')) { store.set(TOKEN_KEY, null); location.reload(); } return; }
  const payload = {};
  if (a === 'party_join') payload.partyId = b.dataset.id;
  if (a === 'issue_upvote') payload.issueId = b.dataset.id;
  if (a === 'protest_join') payload.protestId = b.dataset.id;
  if (a === 'nominate') payload.office = b.dataset.office;
  b.disabled = true; await act(a, payload); b.disabled = false;
  if (a === 'protest_join') { const p = G.protests[payload.protestId]; if (p) walkToLocation(p.location); }
});
$('#panel-body').addEventListener('submit', async e => {
  e.preventDefault();
  const f = e.target, kind = f.dataset.form, d = Object.fromEntries(new FormData(f).entries());
  let payload;
  switch (kind) {
    case 'party_create': payload = { name: d.name, symbol: d.symbol, color: d.color, ideology: d.ideology }; break;
    case 'manifesto': payload = { planks: Object.fromEntries(G.config.issueCats.map(k => [k, (d[k] || '').trim()])) }; break;
    case 'issue_raise': payload = { title: d.title, category: d.category, ward: +d.ward }; break;
    case 'campaign': payload = { ward: +d.ward, issueId: d.issueId }; break;
    case 'outreach': payload = d.target ? { targetId: d.target } : { ward: +d.ward }; break;
    case 'protest_launch': payload = { issueId: d.issueId, location: d.location, slogan: d.slogan || undefined }; break;
    case 'vote': payload = { pradhan: d.pradhan || null, ward: d.ward || null }; break;
    case 'allocate': payload = { issueId: d.issueId, amount: +d.amount }; break;
    default: return;
  }
  const btn = f.querySelector('button[type=submit]'); if (btn) btn.disabled = true;
  document.activeElement && document.activeElement.blur();
  const res = await act(kind, payload);
  if (btn) btn.disabled = false;
  if (res !== undefined) { toast('Done ✔'); if (kind === 'protest_launch') walkToLocation(payload.location); renderPanel(true); }
});

// ---------------------------------------------------------------- world interaction
world.onPick = data => {
  if (data.landmark) openTab(LANDMARKS[data.landmark].panel);
  else if (data.ward) openTab('campaigns');
};
world.onGround = (x, z) => { if (!me) return; moveTo(x, z); };
function moveTo(x, z) { myPos = { x, z }; if (rt) rt.track({ id: me ? me.id : null, x, z }); renderAvatars(); }
function walkToLocation(loc) { const l = LANDMARKS[loc]; if (l) moveTo(l.x + (Math.random() * 4 - 2), l.z + 8 + Math.random() * 2); }

// ---------------------------------------------------------------- join flow with proof-of-work
let pow = null; // { challenge, nonce, issuedAt, minFormMs, done }
let worker = null;
const formOpenedAt = Date.now();
async function startPow() {
  $('#pow-label').textContent = "Verifying you're human…"; $('#pow-bar').style.width = '0%';
  try {
    const ch = await api('challenge', {});
    pow = { challenge: ch.challenge, bits: ch.bits, minFormMs: ch.minFormMs, issuedAt: Date.now(), done: false };
    if (worker) worker.terminate();
    worker = new Worker('js/pow-worker.js');
    const myPow = pow;
    worker.onmessage = e => {
      if (pow !== myPow) return;
      if (e.data.progress !== undefined) $('#pow-bar').style.width = (e.data.progress * 100).toFixed(0) + '%';
      if (e.data.done) {
        pow.nonce = e.data.nonce; pow.done = true; $('#pow-bar').style.width = '100%';
        $('#pow-label').textContent = `✔ Verified (${(e.data.tries / 1000).toFixed(0)}k hashes in ${(e.data.ms / 1000).toFixed(1)}s)`;
        if (pendingJoin) submitJoin();
      }
    };
    worker.postMessage({ challenge: ch.challenge, bits: ch.bits });
  } catch (e) { $('#pow-label').textContent = 'Verification unavailable: ' + e.message; }
}
let pendingJoin = false;
$('#join-form').addEventListener('submit', e => { e.preventDefault(); submitJoin(); });
async function submitJoin() {
  const err = $('#join-err'); err.textContent = '';
  const name = $('#join-name').value.trim(), ward = +$('#join-ward').value;
  if (name.length < 2) { err.textContent = 'Please enter your name (2–24 characters).'; return; }
  if (Date.now() - formOpenedAt < 2500) { err.textContent = 'Take a moment to look around first 🙂'; return; }
  if (!pow || !pow.done) { pendingJoin = true; $('#join-btn').textContent = 'VERIFYING…'; return; }
  pendingJoin = false;
  const wait = pow.minFormMs - (Date.now() - pow.issuedAt);
  if (wait > 0) await new Promise(r => setTimeout(r, wait + 100));
  $('#join-btn').disabled = true; $('#join-btn').textContent = 'ENTERING…';
  try {
    const r = await api('join', { name, ward, challenge: pow.challenge, nonce: pow.nonce, website: $('#join-website').value });
    token = r.token; store.set(TOKEN_KEY, token); setMe(r.me);
    hideJoin(); toast(`Swagat hai, ${r.me.name}! 🙏`);
    myPos = { x: (ward - 3.5) * 6, z: 12 + Math.random() * 3 }; moveTo(myPos.x, myPos.z);
    await refresh();
  } catch (e) {
    err.textContent = e.message; startPow();
  } finally { $('#join-btn').disabled = false; $('#join-btn').textContent = 'ENTER PHULERA'; }
}
function showJoin() { $('#join').classList.remove('hidden'); if (!pow) startPow(); }
function hideJoin() { $('#join').classList.add('hidden'); if (worker) worker.terminate(); }
$('#spectate').addEventListener('click', () => { hideJoin(); $('#panel').classList.remove('hidden'); toast('Watching as a guest — open the 🧑 tab to join anytime.'); });

// ---------------------------------------------------------------- boot
(async function boot() {
  let cfg;
  try { cfg = await api('config'); } catch { cfg = { realtime: 'local', channel: 'phulera' }; }
  await refresh();
  if (me) { hideJoin(); myPos = { x: (me.ward - 3.5) * 6, z: 12 }; } else showJoin();
  try {
    rt = await connectRealtime(cfg, {
      onGame: applyDelta,
      onPresence: p => { presence = p; renderAvatars(); },
      onStatus: s => { $('#online-pill').classList.toggle('offline', s !== 'SUBSCRIBED'); },
    });
    rt.track({ id: me ? me.id : null, x: myPos.x, z: myPos.z });
  } catch (e) { toast('Live updates unavailable: ' + e.message, true); }
})();
window.__phulera = { get state() { return G; }, get me() { return me; }, esc };
