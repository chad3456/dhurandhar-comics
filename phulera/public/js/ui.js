// Panel renderers. EVERY user-provided string goes through esc() before reaching innerHTML.

export const esc = s => String(s ?? '').replace(/[&<>"'`]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;', '`': '&#96;' }[c]));
const CAT_LABEL = { water: '💧 Water', roads: '🛣️ Roads', electricity: '⚡ Electricity', schools: '📚 Schools', health: '🏥 Health', jobs: '🛠️ Jobs', women_safety: '🛡️ Women\'s safety', farming: '🌾 Farming' };
const LOC_LABEL = { panchayat: 'Panchayat Bhawan', watertank: 'Paani Tanki', temple: 'Mandir', school: 'School', chai: 'Chai Tapri', tubewell: 'Tube Well', fields: 'Khet', banyan: 'Bargad' };
export const catLabel = c => CAT_LABEL[c] || c;
export const locLabel = l => LOC_LABEL[l] || l;
const PHASE_LABEL = { nominations: 'NOMINATE', campaigning: 'CAMPAIGN', polling: 'POLLING', results: 'RESULTS' };

export const cd = (ts, now) => `<span data-until="${Number(ts)}">${fmtLeft(ts - now)}</span>`;
export function fmtLeft(ms) { ms = Math.max(0, ms); const s = Math.ceil(ms / 1000); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; }
const cname = (G, id) => (G.citizens[id] ? G.citizens[id].name : '—');
const partyTag = (G, pid) => { const p = G.parties[pid]; return p ? `<span class="swatch" style="background:${esc(p.color)}"></span>${esc(p.symbol)} ${esc(p.name)}` : '<span class="meta">independent</span>'; };
const opts = (list, sel, label = x => x) => list.map(([v, t]) => `<option value="${esc(v)}"${String(v) === String(sel) ? ' selected' : ''}>${esc(label(t))}</option>`).join('');
const openIssues = G => Object.values(G.issues).filter(i => i.status !== 'resolved').sort((a, b) => b.votes.length - a.votes.length);
const issueOpts = G => openIssues(G).map(i => [i.id, `${i.title} (${i.votes.length}👍)`]);
const needJoin = me => (me ? '' : '<p class="empty">You are watching as a guest.</p><button data-act="show_join">BECOME A CITIZEN</button>');

export function supportBars(G, ward) {
  const sup = G.support[ward] || {}; const tot = Object.values(sup).reduce((a, b) => a + b, 0);
  if (!tot) return '<div class="stack"></div>';
  return '<div class="stack">' + Object.entries(sup).filter(([pid]) => G.parties[pid]).sort((a, b) => b[1] - a[1]).map(([pid, v]) =>
    `<span title="${esc(G.parties[pid].name)}: ${Math.round(v / tot * 100)}%" style="width:${(v / tot * 100).toFixed(1)}%;background:${esc(G.parties[pid].color)}"></span>`).join('') + '</div>';
}

export const panels = {
  me(G, me, now) {
    if (!me) return `<h2>MY CITIZEN</h2>${needJoin(me)}`;
    const office = officeOf(G, me.id);
    const ready = me.outreachReadyAt > now ? cd(me.outreachReadyAt, now) : 'ready';
    return `<h2>🧑 ${esc(me.name)}</h2>
      <div class="kv">
        <span>Ward</span><b>${me.ward}</b>
        <span>Party</span><b>${partyTag(G, me.partyId)}</b>
        <span>Office</span><b>${office ? esc(office) : '—'}</b>
        <span>Influence</span><b>⚡ <span data-live="influence">${me.influence}</span> / ${G.config.influenceMax}</b>
        <span>Outreach</span><b>${ready}</b>
        <span>Voted</span><b>${G.election ? (me.hasVoted ? 'yes ✅' : 'not yet') : '—'}</b>
      </div>
      <div class="bar" style="margin-top:8px"><i style="width:${me.influence / G.config.influenceMax * 100}%"></i></div>
      <p class="meta">Influence regenerates 1 point every ${G.config.influenceRegenMs / 1000}s. Costs — issue ${G.config.cost.issue}, campaign ${G.config.cost.campaign}, outreach ${G.config.cost.outreach}, protest ${G.config.cost.protest}, new party ${G.config.cost.party}.</p>
      ${me.canvassedBy.length ? `<h3>PARTIES THAT KNOCKED ON YOUR DOOR</h3>${me.canvassedBy.map(p => `<div>${partyTag(G, p)}</div>`).join('')}` : ''}
      <h3>WARD ${me.ward} SUPPORT</h3>${supportBars(G, me.ward)}
      <p class="meta">Click the ground to walk around Phulera. Everyone sees you live.</p>
      <button class="link" data-act="logout">Leave this browser (forget identity)</button>`;
  },

  parties(G, me) {
    const list = Object.values(G.parties).sort((a, b) => b.members.length - a.members.length);
    const mine = me && G.parties[me.partyId];
    const taken = new Set(list.map(p => p.symbol));
    let html = `<h2>🚩 PARTIES & MANIFESTOS</h2>${needJoin(me)}`;
    if (me && !me.partyId) html += `<details ${list.length ? '' : 'open'}><summary>Found a new party (⚡${G.config.cost.party})</summary>
      <form data-form="party_create">
        <label>Party name <input name="name" maxlength="40" required placeholder="e.g. Phulera Vikas Morcha"></label>
        <div class="row"><label>Symbol <select name="symbol">${opts(G.config.symbols.filter(s => !taken.has(s)).map(s => [s, s]), '')}</select></label>
        <label>Colour <input type="color" name="color" value="#d9572b"></label></div>
        <label>Ideology <input name="ideology" maxlength="120" required placeholder="Paani, sadak, aur izzat"></label>
        <button type="submit">FOUND PARTY</button>
      </form></details>`;
    if (mine && mine.presidentId === me.id) {
      html += `<details><summary>📜 ${mine.manifestoAt ? 'Revise' : 'Launch'} manifesto</summary><form data-form="manifesto">
        ${G.config.issueCats.map(k => `<label>${esc(catLabel(k))}<textarea name="${k}" maxlength="200" placeholder="Our promise on ${esc(catLabel(k))}…">${esc(mine.manifesto[k] || '')}</textarea></label>`).join('')}
        <button type="submit">PUBLISH MANIFESTO</button></form></details>`;
    }
    if (!list.length) html += '<p class="empty">No parties yet. Phulera awaits its first political movement.</p>';
    for (const p of list) {
      const planks = Object.entries(p.manifesto || {});
      html += `<div class="card-row">
        <div class="title"><span class="swatch" style="background:${esc(p.color)}"></span>${esc(p.symbol)} ${esc(p.name)}</div>
        <div class="meta">“${esc(p.ideology)}” · President: ${esc(cname(G, p.presidentId))} · ${p.members.length} member${p.members.length === 1 ? '' : 's'}</div>
        ${planks.length ? `<details><summary>Manifesto (${planks.length})</summary>${planks.map(([k, v]) => `<div><b>${esc(catLabel(k))}:</b> ${esc(v)}</div>`).join('')}</details>` : '<div class="meta">No manifesto yet.</div>'}
        ${me && !me.partyId ? `<button data-act="party_join" data-id="${esc(p.id)}">JOIN</button>` : ''}
        ${me && me.partyId === p.id ? `<button class="secondary" data-act="party_leave">LEAVE</button>` : ''}
      </div>`;
    }
    return html;
  },

  issues(G, me) {
    const list = Object.values(G.issues).sort((a, b) => (a.status === 'resolved') - (b.status === 'resolved') || b.votes.length - a.votes.length);
    let html = `<h2>📣 VILLAGE ISSUES</h2>${needJoin(me)}`;
    if (me) html += `<form data-form="issue_raise">
      <label>What's wrong in Phulera? <input name="title" maxlength="90" required placeholder="Tanki ka paani ganda aa raha hai"></label>
      <div class="row"><label>Category <select name="category">${opts(G.config.issueCats.map(c => [c, catLabel(c)]), 'water')}</select></label>
      <label>Ward <select name="ward">${opts([[0, 'Whole village'], ...[1, 2, 3, 4, 5, 6].map(w => [w, 'Ward ' + w])], 0)}</select></label></div>
      <button type="submit">RAISE ISSUE (⚡${G.config.cost.issue})</button></form>`;
    if (!list.length) html += '<p class="empty">No issues raised yet.</p>';
    for (const i of list) {
      html += `<div class="card-row"><div class="title">${esc(i.title)}</div>
        <div class="meta"><span class="badge ${esc(i.status)}">${esc(i.status)}</span>${esc(catLabel(i.category))} · ${i.ward ? 'ward ' + i.ward : 'village'} · by ${esc(cname(G, i.by))} · ₹${i.funded}k/${G.config.issueCost}k funded</div>
        <div class="row"><span>👍 ${i.votes.length}</span>
        ${me && i.status !== 'resolved' && !i.votes.includes(me.id) ? `<button data-act="issue_upvote" data-id="${esc(i.id)}">BACK IT</button>` : ''}</div></div>`;
    }
    return html;
  },

  campaigns(G, me, now) {
    let html = `<h2>🚪 CAMPAIGNS & OUTREACH</h2>${needJoin(me)}`;
    const iss = issueOpts(G);
    if (me && !me.partyId) html += '<p class="empty">Join or found a party to campaign and canvass.</p>';
    if (me && me.partyId) {
      html += `<h3>LAUNCH A WARD CAMPAIGN (⚡${G.config.cost.campaign})</h3>` + (iss.length ? `<form data-form="campaign">
        <div class="row"><label>Ward <select name="ward">${opts([1, 2, 3, 4, 5, 6].map(w => [w, 'Ward ' + w]), me.ward)}</select></label></div>
        <label>On issue <select name="issueId">${opts(iss, '')}</select></label>
        <button type="submit">🚩 LAUNCH CAMPAIGN</button>
        <p class="meta">+10 support, +5 if your manifesto covers the issue, +5 during election campaigning.</p></form>` : '<p class="empty">Raise an issue first.</p>');
      const others = Object.values(G.citizens).filter(c => c.id !== me.id).sort((a, b) => a.name.localeCompare(b.name));
      const ready = me.outreachReadyAt <= now;
      html += `<h3>DOOR-TO-DOOR (⚡${G.config.cost.outreach}) ${ready ? '' : '· cooldown ' + cd(me.outreachReadyAt, now)}</h3>
        <form data-form="outreach"><div class="row">
        <label>Visit <select name="target">${opts([['', '— a whole ward —'], ...others.map(c => [c.id, `${c.name} (ward ${c.ward})`])], '')}</select></label>
        <label>Ward <select name="ward">${opts([1, 2, 3, 4, 5, 6].map(w => [w, 'Ward ' + w]), me.ward)}</select></label></div>
        <button type="submit">🚪 KNOCK</button></form>`;
    }
    const active = Object.values(G.campaigns).filter(c => c.endsAt > now).sort((a, b) => b.startedAt - a.startedAt);
    html += '<h3>ACTIVE CAMPAIGNS</h3>' + (active.length ? active.map(c => `<div class="card-row">${partyTag(G, c.partyId)} in <b>ward ${c.ward}</b><div class="meta">on “${esc(G.issues[c.issueId] ? G.issues[c.issueId].title : '—')}” · +${c.boost} · ${cd(c.endsAt, now)} left</div></div>`).join('') : '<p class="empty">No campaigns running.</p>');
    html += '<h3>SUPPORT BY WARD</h3>' + [1, 2, 3, 4, 5, 6].map(w => `<div class="meta">Ward ${w} ${leaderOf(G, w) ? '· led by ' + partyTag(G, leaderOf(G, w)) : ''}</div>${supportBars(G, w)}`).join('');
    return html;
  },

  protests(G, me, now) {
    let html = `<h2>✊ PROTESTS</h2>${needJoin(me)}<p class="meta">A protest needs ${G.config.protestMin}+ people before its ${Math.round(G.config.protestMs / 1000)}s timer ends to escalate the issue and dent the incumbent's approval.</p>`;
    const iss = issueOpts(G);
    if (me) html += iss.length ? `<form data-form="protest_launch">
      <label>Issue <select name="issueId">${opts(iss, '')}</select></label>
      <div class="row"><label>Where <select name="location">${opts(G.config.locations.map(l => [l, locLabel(l)]), 'panchayat')}</select></label></div>
      <label>Slogan <input name="slogan" maxlength="60" placeholder="Hamari maangein poori karo!"></label>
      <button type="submit">✊ START PROTEST (⚡${G.config.cost.protest})</button></form>` : '<p class="empty">Raise an issue first, then protest about it.</p>';
    const list = Object.values(G.protests).sort((a, b) => (b.status === 'active') - (a.status === 'active') || b.startedAt - a.startedAt);
    for (const p of list) {
      const i = G.issues[p.issueId];
      const pct = Math.min(100, p.participants.length / G.config.protestMin * 100);
      html += `<div class="card-row"><div class="title">“${esc(p.slogan)}”</div>
        <div class="meta"><span class="badge ${p.status === 'active' ? 'active' : p.status === 'succeeded' ? 'escalated' : ''}">${esc(p.status)}</span>at ${esc(locLabel(p.location))} · ${esc(i ? i.title : '')} · led by ${esc(cname(G, p.by))}</div>
        <div class="bar"><i style="width:${pct}%"></i></div>
        <div class="row"><span>${p.participants.length} protester${p.participants.length === 1 ? '' : 's'}${p.status === 'active' ? ' · ' + cd(p.endsAt, now) : ''}</span>
        ${me && p.status === 'active' && !p.participants.includes(me.id) ? `<button data-act="protest_join" data-id="${esc(p.id)}">JOIN</button>` : ''}</div></div>`;
    }
    if (!list.length) html += '<p class="empty">No protests yet.</p>';
    return html;
  },

  elections(G, me, now) {
    const e = G.election, inst = G.institutions;
    let html = `<h2>🗳️ PANCHAYAT ELECTIONS</h2>${needJoin(me)}`;
    if (!e) {
      html += `<p>No election is underway.</p>`;
      if (me && inst.ec.members.includes(me.id)) html += `<button data-act="election_call">ANNOUNCE ELECTION</button><p class="meta">As an Election Commission member, you may call an election.</p>`;
      else html += `<p class="meta">Only the Election Commission (${inst.ec.members.length ? inst.ec.members.map(m => esc(cname(G, m))).join(', ') : 'not yet formed — needs 3 citizens'}) can call one.</p>`;
    } else {
      const idx = ['nominations', 'campaigning', 'polling', 'results'].indexOf(e.phase);
      html += `<div class="meta">Election #${e.n} · called by ${esc(cname(G, e.calledBy))}</div>
        <div class="phase-track">${['nominations', 'campaigning', 'polling', 'results'].map((p, i) => `<span class="${i === idx ? 'on' : i < idx ? 'done' : ''}">${PHASE_LABEL[p]}</span>`).join('')}</div>
        <div class="countdown">${PHASE_LABEL[e.phase]} · ${cd(e.phaseEndsAt, now)}</div>
        <div class="meta">${e.votedCount} ballots cast</div>`;
      if (me && e.phase === 'nominations' && !inst.ec.members.includes(me.id) && !Object.values(e.candidates).some(l => l.includes(me.id)))
        html += `<div class="row"><button data-act="nominate" data-office="pradhan">STAND FOR PRADHAN</button><button class="secondary" data-act="nominate" data-office="ward">STAND FOR WARD ${me.ward}</button></div>`;
      if (me && e.phase === 'polling') {
        if (me.hasVoted) html += '<p><b>✅ You have voted.</b> Your ballot is secret — only the tally is kept.</p>';
        else html += `<form data-form="vote"><label>Pradhan <select name="pradhan">${opts([['', '— abstain —'], ...e.candidates.pradhan.map(c => [c, cname(G, c)])], '')}</select></label>
          <label>Ward ${me.ward} Member <select name="ward">${opts([['', '— abstain —'], ...(e.candidates[me.ward] || []).map(c => [c, cname(G, c)])], '')}</select></label>
          <button type="submit">CAST SECRET BALLOT</button></form>`;
      }
      html += '<h3>CANDIDATES</h3>';
      for (const key of ['pradhan', '1', '2', '3', '4', '5', '6']) {
        const list = e.candidates[key] || []; if (!list.length) continue;
        html += `<div class="card-row"><b>${key === 'pradhan' ? 'Pradhan' : 'Ward ' + key + ' Member'}</b>${list.map(c => `<div>${esc(cname(G, c))} · ${partyTag(G, G.citizens[c] && G.citizens[c].partyId)}${e.tallies ? ` — <b>${(e.tallies[key] || {})[c] || 0} votes</b>` : ''}</div>`).join('')}</div>`;
      }
    }
    const le = inst.lastElection;
    if (le && (!e || e.phase !== 'results')) {
      html += `<h3>LAST RESULT (ELECTION #${le.n}, TURNOUT ${le.turnout})</h3>`;
      for (const key of ['pradhan', '1', '2', '3', '4', '5', '6']) {
        const list = le.candidates[key] || []; if (!list.length) continue;
        html += `<div class="meta"><b>${key === 'pradhan' ? 'Pradhan' : 'Ward ' + key}</b>: ${list.map(c => `${esc(cname(G, c))} ${(le.tallies[key] || {})[c] || 0}`).join(' · ')}</div>`;
      }
    }
    return html;
  },

  institutions(G, me) {
    const inst = G.institutions, o = inst.offices;
    const holder = id => (id ? `${esc(cname(G, id))} ${inst.officeParty[id] ? partyTag(G, inst.officeParty[id]) : ''}` : '<span class="meta">vacant</span>');
    let html = `<h2>🏛️ GRAM PANCHAYAT</h2>
      <div class="kv"><span>Pradhan</span><b>${holder(o.pradhan)}</b><span>Up-Pradhan</span><b>${holder(o.upPradhan)}</b>
      <span>Approval</span><b>${inst.approval}%</b><span>Village fund</span><b>₹${inst.fund}k</b></div>
      <div class="bar" style="margin:6px 0"><i style="width:${inst.approval}%"></i></div>
      <h3>WARD MEMBERS</h3><div class="kv">${[1, 2, 3, 4, 5, 6].map(w => `<span>Ward ${w}</span><b>${holder(o.wards[w])}</b>`).join('')}</div>
      <h3>ELECTION COMMISSION</h3>
      <p class="meta">Chosen by lot from non-partisan citizens once Phulera has 3+ citizens. It calls elections and cannot contest.</p>
      ${inst.ec.members.length ? inst.ec.members.map(m => `<div>⚖️ ${esc(cname(G, m))}</div>`).join('') : '<p class="empty">Not yet formed.</p>'}`;
    if (me && o.pradhan === me.id) {
      const iss = issueOpts(G);
      html += `<h3>SANCTION FUNDS (PRADHAN ONLY)</h3>` + (iss.length ? `<form data-form="allocate"><label>Issue <select name="issueId">${opts(iss, '')}</select></label>
        <label>Amount (₹k) <input type="number" name="amount" min="10" max="${inst.fund}" value="${Math.min(G.config.issueCost, Math.max(10, inst.fund))}"></label>
        <button type="submit">💰 SANCTION</button><p class="meta">₹${G.config.issueCost}k resolves an issue and lifts your approval.</p></form>` : '<p class="empty">No open issues.</p>');
    }
    return html;
  },
};

export function officeOf(G, id) {
  const o = G.institutions.offices;
  if (o.pradhan === id) return 'Pradhan';
  if (o.upPradhan === id) return 'Up-Pradhan';
  for (const [w, c] of Object.entries(o.wards)) if (c === id) return `Ward ${w} Member`;
  if (G.institutions.ec.members.includes(id)) return 'Election Commissioner';
  return null;
}
export function leaderOf(G, ward) {
  const sup = G.support[ward] || {}; let best = null, bv = 0;
  for (const [pid, v] of Object.entries(sup)) if (G.parties[pid] && v > bv) { best = pid; bv = v; }
  return best;
}
