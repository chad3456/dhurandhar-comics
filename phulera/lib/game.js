'use strict';
/*
 * Phulera game rules — pure and storage-agnostic.
 *
 *   tick(state, ctx)                      -> { events, dirty }
 *   apply(state, citizenId, type, payload, ctx) -> { result, events, dirty }
 *   createCitizen(state, {name, ward}, ctx) -> { citizen, events, dirty }
 *
 * `state` is a plain JSON object which these functions mutate in place; callers
 * (the store) hand in a fresh clone per transaction, so a failed/conflicting
 * transaction never leaks. `ctx = { now, rand }` injects time and randomness so
 * everything is deterministic under test. All validation is server-side here:
 * clients only send intents. Invalid intents throw GameError.
 */

const num = (v, d) => (v !== undefined && v !== '' && !isNaN(+v) ? +v : d);
const env = (typeof process !== 'undefined' && process.env) || {};

const CFG = {
  WARDS: 6,
  INFLUENCE_START: 40, INFLUENCE_MAX: 100, INFLUENCE_REGEN_MS: 10000,
  COST: { issue: 5, campaign: 20, outreach: 5, protest: 15, party: 30 },
  OUTREACH_COOLDOWN_MS: 30000,
  CAMPAIGN_MS: 5 * 60 * 1000,
  PROTEST_MS: num(env.PROTEST_MS, 90 * 1000),
  PROTEST_MIN: num(env.PROTEST_MIN, 3),
  PHASE_MS: {
    nominations: num(env.NOMINATION_MS, 2 * 60 * 1000),
    campaigning: num(env.CAMPAIGN_PHASE_MS, 3 * 60 * 1000),
    polling: num(env.POLLING_MS, 2 * 60 * 1000),
    results: num(env.RESULTS_MS, 60 * 1000),
  },
  EC_SIZE: 3, EC_MIN_CITIZENS: 3,
  FUND_START: 300, FUND_MAX: 1000, FUND_REGEN_PER_MIN: 20, ISSUE_COST: 100,
  MAX_PARTIES: 12, MAX_ISSUES_OPEN: 60, MAX_CITIZENS: 3000, FEED_MAX: 60,
};
const ISSUE_CATS = ['water', 'roads', 'electricity', 'schools', 'health', 'jobs', 'women_safety', 'farming'];
const LOCATIONS = ['panchayat', 'watertank', 'temple', 'school', 'chai', 'tubewell', 'fields', 'banyan'];
const SYMBOLS = ['🌾', '🚜', '💧', '🪔', '🐄', '🚲', '☀️', '🌳', '🏏', '🪷', '✋', '🔔', '⭐', '🌻', '🐘', '🦚', '📚', '🛺', '🥭', '🔨'];
const PHASES = ['nominations', 'campaigning', 'polling', 'results'];
const PARTS = ['citizens', 'parties', 'issues', 'campaigns', 'protests', 'support', 'institutions', 'election'];

class GameError extends Error {}
const fail = m => { throw new GameError(m); };
const need = (c, m) => { if (!c) fail(m); };
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

function defaultCtx(ctx = {}) {
  return {
    now: ctx.now !== undefined ? ctx.now : Date.now(),
    rand: ctx.rand || (n => Math.floor(Math.random() * n)),
    id: ctx.id || (() => Math.random().toString(16).slice(2, 10) + Math.random().toString(16).slice(2, 6)),
  };
}

function freshState(now = Date.now()) {
  const support = {};
  for (let w = 1; w <= CFG.WARDS; w++) support[w] = {};
  return {
    version: 1, seq: 0,
    citizens: {}, parties: {}, issues: {}, campaigns: {}, protests: {},
    support,
    ec: { members: [], formedAt: null },
    offices: { pradhan: null, upPradhan: null, wards: { 1: null, 2: null, 3: null, 4: null, 5: null, 6: null } },
    officeParty: {},
    approval: 50,
    fund: CFG.FUND_START, fundAt: now,
    election: null, lastElection: null, electionCount: 0,
    feed: [],
  };
}

// ---------------------------------------------------------------- validation helpers
function cleanText(v, max, { min = 1, field = 'text' } = {}) {
  need(typeof v === 'string', `${field} must be text`);
  const s = v.replace(/[\u0000-\u001f\u007f‪-‮⁦-⁩]/g, ' ').replace(/\s+/g, ' ').trim();
  need(s.length >= min, `${field} is too short`);
  need(s.length <= max, `${field} is too long (max ${max})`);
  return s;
}
const intIn = (v, a, b, field) => { need(Number.isInteger(v) && v >= a && v <= b, `invalid ${field}`); return v; };
const oneOf = (v, list, field) => { need(list.includes(v), `invalid ${field}`); return v; };

// ---------------------------------------------------------------- transaction recorder
function recorder(S, ctx) {
  const events = [], dirty = new Set();
  return {
    events, dirty,
    mark: (...p) => p.forEach(x => dirty.add(x)),
    feed(text, kind = 'info', extra = {}) {
      const ev = { id: ++S.seq, at: ctx.now, kind, text, ...extra };
      S.feed.push(ev);
      while (S.feed.length > CFG.FEED_MAX) S.feed.shift();
      events.push(ev);
    },
  };
}
const nameOf = (S, cid) => (S.citizens[cid] ? S.citizens[cid].name : 'someone');
const isPresident = (S, cid) => Object.values(S.parties).some(p => p.presidentId === cid);
const isOfficeHolder = (S, cid) => { const o = S.offices; return o.pradhan === cid || o.upPradhan === cid || Object.values(o.wards).includes(cid); };

function regenInfluence(c, now) {
  const gained = Math.floor((now - c.influenceAt) / CFG.INFLUENCE_REGEN_MS);
  if (gained > 0) { c.influence = Math.min(CFG.INFLUENCE_MAX, c.influence + gained); c.influenceAt += gained * CFG.INFLUENCE_REGEN_MS; }
  if (c.influence >= CFG.INFLUENCE_MAX) c.influenceAt = now;
}
function spend(c, cost, now) { regenInfluence(c, now); need(c.influence >= cost, `not enough influence (need ${cost}, have ${c.influence})`); c.influence -= cost; }

function maintainEC(S, ctx, rec) {
  const before = S.ec.members.join(',');
  S.ec.members = S.ec.members.filter(m => S.citizens[m] && !isPresident(S, m) && !S.citizens[m].partyId);
  if (Object.keys(S.citizens).length >= CFG.EC_MIN_CITIZENS) {
    const standing = new Set();
    if (S.election) for (const list of Object.values(S.election.candidates)) for (const c of list) standing.add(c);
    const pool = Object.keys(S.citizens).sort().filter(c => !S.ec.members.includes(c) && !isPresident(S, c) && !S.citizens[c].partyId && !standing.has(c) && !isOfficeHolder(S, c));
    while (S.ec.members.length < CFG.EC_SIZE && pool.length) {
      const pick = pool.splice(ctx.rand(pool.length), 1)[0];
      S.ec.members.push(pick);
      if (!S.ec.formedAt) S.ec.formedAt = ctx.now;
      rec.feed(`🎲 ${nameOf(S, pick)} was chosen by lot to serve on the Election Commission.`, 'institution');
    }
  }
  if (before !== S.ec.members.join(',')) rec.mark('institutions');
}

// ---------------------------------------------------------------- citizens
function createCitizen(S, input, ctxIn) {
  const ctx = defaultCtx(ctxIn), rec = recorder(S, ctx);
  need(Object.keys(S.citizens).length < CFG.MAX_CITIZENS, 'Phulera is full');
  const name = cleanText(input.name, 24, { min: 2, field: 'name' });
  need(/^[\p{L}\p{M}\p{N} .'-]+$/u.test(name), "name may contain letters, numbers, spaces, . ' -");
  need(!Object.values(S.citizens).some(c => c.name.toLowerCase() === name.toLowerCase()), 'that name is taken in Phulera');
  const ward = intIn(input.ward, 1, CFG.WARDS, 'ward');
  const c = {
    id: ctx.id(), name, ward, partyId: null, joinedAt: ctx.now,
    influence: CFG.INFLUENCE_START, influenceAt: ctx.now, outreachReadyAt: 0,
    color: `hsl(${ctx.rand(360)},55%,55%)`,
  };
  S.citizens[c.id] = c;
  rec.mark('citizens');
  rec.feed(`🙏 ${name} has arrived in Phulera (ward ${ward}). Welcome!`, 'join');
  maintainEC(S, ctx, rec);
  return { citizen: c, events: rec.events, dirty: [...rec.dirty] };
}

// ---------------------------------------------------------------- intent handlers
const H = {};
H.party_create = (S, c, m, ctx, rec) => {
  need(!c.partyId, 'leave your current party first');
  need(!S.ec.members.includes(c.id), 'Election Commission members must stay non-partisan');
  need(Object.keys(S.parties).length < CFG.MAX_PARTIES, 'Phulera already has the maximum number of parties');
  const name = cleanText(m.name, 40, { min: 3, field: 'party name' });
  need(!Object.values(S.parties).some(p => p.name.toLowerCase() === name.toLowerCase()), 'a party with that name exists');
  const symbol = oneOf(m.symbol, SYMBOLS, 'symbol');
  need(!Object.values(S.parties).some(p => p.symbol === symbol), 'that symbol is taken by another party');
  need(typeof m.color === 'string' && /^#[0-9a-fA-F]{6}$/.test(m.color), 'invalid colour');
  const ideology = cleanText(m.ideology, 120, { min: 3, field: 'ideology' });
  spend(c, CFG.COST.party, ctx.now);
  const p = { id: ctx.id(), name, symbol, color: m.color.toLowerCase(), ideology, presidentId: c.id, members: [c.id], manifesto: {}, manifestoAt: null, createdAt: ctx.now };
  S.parties[p.id] = p; c.partyId = p.id;
  S.support[c.ward][p.id] = (S.support[c.ward][p.id] || 0) + 5;
  rec.mark('parties', 'citizens', 'support');
  rec.feed(`${symbol} ${c.name} founded the ${name} party — "${ideology}"`, 'party', { partyId: p.id });
  maintainEC(S, ctx, rec);
  return { partyId: p.id };
};
H.party_join = (S, c, m, ctx, rec) => {
  need(!c.partyId, 'leave your current party first');
  const p = S.parties[m.partyId]; need(p, 'no such party');
  need(!S.ec.members.includes(c.id), 'Election Commission members must stay non-partisan');
  p.members.push(c.id); c.partyId = p.id;
  S.support[c.ward][p.id] = (S.support[c.ward][p.id] || 0) + 2;
  rec.mark('parties', 'citizens', 'support');
  rec.feed(`${c.name} (ward ${c.ward}) joined ${p.symbol} ${p.name}`, 'party', { partyId: p.id });
};
H.party_leave = (S, c, m, ctx, rec) => {
  const p = S.parties[c.partyId]; need(p, 'you are not in a party');
  p.members = p.members.filter(x => x !== c.id); c.partyId = null;
  rec.feed(`${c.name} left ${p.name}`, 'party');
  if (p.presidentId === c.id) {
    if (p.members.length) { p.presidentId = p.members[0]; rec.feed(`${nameOf(S, p.presidentId)} is now president of ${p.name}`, 'party'); }
    else {
      delete S.parties[p.id];
      for (const w of Object.keys(S.support)) delete S.support[w][p.id];
      for (const k of Object.keys(S.campaigns)) if (S.campaigns[k].partyId === p.id) delete S.campaigns[k];
      rec.feed(`${p.symbol} ${p.name} has dissolved.`, 'party'); rec.mark('campaigns');
    }
  }
  rec.mark('parties', 'citizens', 'support');
  maintainEC(S, ctx, rec);
};
H.manifesto = (S, c, m, ctx, rec) => {
  const p = S.parties[c.partyId]; need(p && p.presidentId === c.id, 'only the party president can publish the manifesto');
  need(m.planks && typeof m.planks === 'object', 'missing planks');
  const planks = {};
  for (const k of ISSUE_CATS) {
    if (m.planks[k] === undefined || m.planks[k] === '') continue;
    planks[k] = cleanText(m.planks[k], 200, { min: 3, field: `${k} plank` });
  }
  need(Object.keys(planks).length >= 1, 'write at least one plank');
  const first = !p.manifestoAt;
  p.manifesto = planks; p.manifestoAt = ctx.now;
  rec.mark('parties');
  rec.feed(`📜 ${p.symbol} ${p.name} ${first ? 'launched' : 'revised'} its manifesto (${Object.keys(planks).length} planks)`, 'manifesto', { partyId: p.id });
};
H.issue_raise = (S, c, m, ctx, rec) => {
  need(Object.values(S.issues).filter(i => i.status !== 'resolved').length < CFG.MAX_ISSUES_OPEN, 'too many open issues — resolve some first');
  const title = cleanText(m.title, 90, { min: 6, field: 'issue title' });
  const category = oneOf(m.category, ISSUE_CATS, 'category');
  const ward = m.ward === 0 ? 0 : intIn(m.ward, 1, CFG.WARDS, 'ward');
  need(!Object.values(S.issues).some(i => i.status !== 'resolved' && i.title.toLowerCase() === title.toLowerCase()), 'this issue is already raised — upvote it instead');
  spend(c, CFG.COST.issue, ctx.now);
  const i = { id: ctx.id(), title, category, ward, by: c.id, votes: [c.id], status: 'open', createdAt: ctx.now, funded: 0 };
  S.issues[i.id] = i;
  rec.mark('issues');
  rec.feed(`📣 ${c.name} raised an issue: "${title}" (${category.replace('_', ' ')}${ward ? ', ward ' + ward : ''})`, 'issue', { issueId: i.id });
  return { issueId: i.id };
};
H.issue_upvote = (S, c, m, ctx, rec) => {
  const i = S.issues[m.issueId]; need(i, 'no such issue'); need(i.status !== 'resolved', 'issue already resolved');
  need(!i.votes.includes(c.id), 'you already backed this issue');
  i.votes.push(c.id);
  rec.mark('issues');
  rec.feed(`👍 ${c.name} backed "${i.title}" (${i.votes.length})`, 'issue');
};
H.campaign = (S, c, m, ctx, rec) => {
  const p = S.parties[c.partyId]; need(p, 'join a party to campaign');
  const ward = intIn(m.ward, 1, CFG.WARDS, 'ward');
  const i = S.issues[m.issueId]; need(i && i.status !== 'resolved', 'pick an open issue');
  need(!Object.values(S.campaigns).some(x => x.partyId === p.id && x.ward === ward && x.endsAt > ctx.now), `${p.name} already has a campaign running in ward ${ward}`);
  spend(c, CFG.COST.campaign, ctx.now);
  const boost = 10 + (p.manifesto[i.category] ? 5 : 0) + (S.election && S.election.phase === 'campaigning' ? 5 : 0);
  S.support[ward][p.id] = (S.support[ward][p.id] || 0) + boost;
  const k = { id: ctx.id(), partyId: p.id, ward, issueId: i.id, by: c.id, startedAt: ctx.now, endsAt: ctx.now + CFG.CAMPAIGN_MS, boost };
  S.campaigns[k.id] = k;
  rec.mark('campaigns', 'support');
  rec.feed(`🚩 ${p.symbol} ${p.name} launched a campaign in ward ${ward} on "${i.title}" (+${boost} support)`, 'campaign', { partyId: p.id, ward });
};
H.outreach = (S, c, m, ctx, rec) => {
  const p = S.parties[c.partyId]; need(p, 'join a party to do outreach');
  need(ctx.now >= (c.outreachReadyAt || 0), 'you are still walking back from your last visit (cooldown)');
  let ward, target = null;
  if (m.targetId) { target = S.citizens[m.targetId]; need(target && target.id !== c.id, 'invalid citizen to visit'); ward = target.ward; }
  else ward = intIn(m.ward, 1, CFG.WARDS, 'ward');
  spend(c, CFG.COST.outreach, ctx.now);
  c.outreachReadyAt = ctx.now + CFG.OUTREACH_COOLDOWN_MS;
  S.support[ward][p.id] = (S.support[ward][p.id] || 0) + (target ? 4 : 2);
  if (target) target.canvassedBy = [...new Set([...(target.canvassedBy || []), p.id])].slice(-6);
  rec.mark('support', 'citizens');
  rec.feed(target ? `🚪 ${c.name} knocked on ${target.name}'s door for ${p.symbol} ${p.name}` : `🚪 ${c.name} went door-to-door in ward ${ward} for ${p.symbol} ${p.name}`, 'outreach', { ward });
};
H.protest_launch = (S, c, m, ctx, rec) => {
  const i = S.issues[m.issueId]; need(i && i.status !== 'resolved', 'pick an open issue');
  const location = oneOf(m.location, LOCATIONS, 'location');
  need(!Object.values(S.protests).some(p => p.status === 'active' && p.issueId === i.id), 'a protest on this issue is already underway — join it');
  need(!Object.values(S.protests).some(p => p.status === 'active' && p.by === c.id), 'you are already leading a protest');
  const slogan = m.slogan ? cleanText(m.slogan, 60, { min: 2, field: 'slogan' }) : 'Hamari maangein poori karo!';
  spend(c, CFG.COST.protest, ctx.now);
  const pr = { id: ctx.id(), issueId: i.id, location, by: c.id, slogan, participants: [c.id], startedAt: ctx.now, endsAt: ctx.now + CFG.PROTEST_MS, status: 'active' };
  S.protests[pr.id] = pr;
  rec.mark('protests');
  rec.feed(`✊ ${c.name} started a protest at the ${location} over "${i.title}" — "${slogan}"`, 'protest', { protestId: pr.id });
  return { protestId: pr.id };
};
H.protest_join = (S, c, m, ctx, rec) => {
  const pr = S.protests[m.protestId]; need(pr && pr.status === 'active' && pr.endsAt > ctx.now, 'that protest is not active');
  need(!pr.participants.includes(c.id), 'you are already protesting');
  pr.participants.push(c.id);
  rec.mark('protests');
  rec.feed(`✊ ${c.name} joined the protest at the ${pr.location} (${pr.participants.length}/${CFG.PROTEST_MIN})`, 'protest', { protestId: pr.id });
};
H.election_call = (S, c, m, ctx, rec) => {
  need(S.ec.members.includes(c.id), 'only Election Commission members can call an election');
  need(!S.election, 'an election is already underway');
  S.electionCount++;
  const blank = () => ({ pradhan: [], 1: [], 2: [], 3: [], 4: [], 5: [], 6: [] });
  const tal = { pradhan: {}, 1: {}, 2: {}, 3: {}, 4: {}, 5: {}, 6: {} };
  S.election = { id: ctx.id(), n: S.electionCount, phase: 'nominations', phaseEndsAt: ctx.now + CFG.PHASE_MS.nominations, calledBy: c.id, candidates: blank(), tallies: null, _t: tal, voted: [] };
  rec.mark('election');
  rec.feed(`🗳️ The Election Commission (${c.name}) announced Panchayat Election #${S.electionCount}. Nominations are open!`, 'election');
};
H.nominate = (S, c, m, ctx, rec) => {
  const e = S.election; need(e && e.phase === 'nominations', 'nominations are not open');
  need(!S.ec.members.includes(c.id), 'Election Commission members cannot contest');
  const office = m.office === 'pradhan' ? 'pradhan' : 'ward';
  for (const list of Object.values(e.candidates)) need(!list.includes(c.id), 'you are already a candidate');
  const key = office === 'pradhan' ? 'pradhan' : String(c.ward);
  need(e.candidates[key].length < 8, 'too many candidates for this seat');
  e.candidates[key].push(c.id);
  rec.mark('election');
  const p = S.parties[c.partyId];
  rec.feed(`📝 ${c.name}${p ? ' (' + p.symbol + ' ' + p.name + ')' : ' (independent)'} filed nomination for ${office === 'pradhan' ? 'Pradhan' : 'Ward ' + c.ward + ' Member'}`, 'election');
};
H.vote = (S, c, m, ctx, rec) => {
  const e = S.election; need(e && e.phase === 'polling', 'polling booths are closed');
  need(!e.voted.includes(c.id), 'you have already voted — one citizen, one vote');
  const ward = String(c.ward);
  const pv = m.pradhan || null, wv = m.ward || null;
  need(pv || wv, 'empty ballot');
  if (pv) need(e.candidates.pradhan.includes(pv), 'invalid Pradhan candidate');
  if (wv) need(e.candidates[ward].includes(wv), 'invalid ward candidate for your ward');
  // Secret ballot: only THAT you voted is recorded, plus anonymous tallies.
  e.voted.push(c.id);
  if (pv) e._t.pradhan[pv] = (e._t.pradhan[pv] || 0) + 1;
  if (wv) e._t[ward][wv] = (e._t[ward][wv] || 0) + 1;
  rec.mark('election');
  rec.feed(`🗳️ A citizen of ward ${c.ward} cast a ballot (${e.voted.length} polled)`, 'vote');
};
H.allocate = (S, c, m, ctx, rec) => {
  need(S.offices.pradhan === c.id, 'only the Pradhan can allocate the village fund');
  const i = S.issues[m.issueId]; need(i && i.status !== 'resolved', 'pick an open issue');
  const amount = intIn(m.amount, 10, CFG.FUND_MAX, 'amount');
  regenFund(S, ctx.now);
  need(S.fund >= amount, `the village fund only has ₹${Math.floor(S.fund)}k`);
  S.fund -= amount; i.funded += amount;
  let msg = `💰 Pradhan ${c.name} sanctioned ₹${amount}k for "${i.title}"`;
  if (i.funded >= CFG.ISSUE_COST) {
    i.status = 'resolved'; i.resolvedAt = ctx.now;
    S.approval = clamp(S.approval + 6 + Math.min(10, i.votes.length), 0, 100);
    const pid = S.officeParty[c.id];
    if (pid && S.parties[pid]) for (let w = 1; w <= CFG.WARDS; w++) if (!i.ward || i.ward === w) S.support[w][pid] = (S.support[w][pid] || 0) + 4;
    msg += ' — issue RESOLVED ✅';
  }
  rec.mark('issues', 'institutions', 'support');
  rec.feed(msg, 'budget');
};

function apply(S, citizenId, type, payload, ctxIn) {
  const ctx = defaultCtx(ctxIn), rec = recorder(S, ctx);
  need(typeof type === 'string' && Object.prototype.hasOwnProperty.call(H, type), 'unknown action');
  const c = S.citizens[citizenId]; need(c, 'join Phulera first');
  need(payload === undefined || (payload && typeof payload === 'object' && !Array.isArray(payload)), 'bad payload');
  const result = H[type](S, c, payload || {}, ctx, rec) || {};
  rec.mark('citizens');
  return { result, events: rec.events, dirty: [...rec.dirty] };
}

// ---------------------------------------------------------------- time: lazy, deterministic ticking
function regenFund(S, now) {
  const mins = (now - S.fundAt) / 60000;
  if (mins <= 0) return false;
  const before = Math.floor(S.fund);
  S.fund = Math.min(CFG.FUND_MAX, S.fund + mins * CFG.FUND_REGEN_PER_MIN); S.fundAt = now;
  return Math.floor(S.fund) !== before;
}

function advanceElection(S, e, at, ctx, rec) {
  if (e.phase === 'nominations') {
    const any = Object.values(e.candidates).some(l => l.length);
    if (!any) { S.election = null; rec.feed('🗳️ No nominations were filed. The election was called off.', 'election'); return; }
    e.phase = 'campaigning'; e.phaseEndsAt = at + CFG.PHASE_MS.campaigning;
    rec.feed('📢 Nominations closed. Campaigning season has begun — campaigns get a bonus!', 'election');
  } else if (e.phase === 'campaigning') {
    e.phase = 'polling'; e.phaseEndsAt = at + CFG.PHASE_MS.polling;
    rec.feed('🗳️ Polling booths are OPEN at the Panchayat. Every citizen gets one secret ballot.', 'election');
  } else if (e.phase === 'polling') {
    e.phase = 'results'; e.phaseEndsAt = at + CFG.PHASE_MS.results;
    e.tallies = e._t;
    const rank = key => e.candidates[key].map(cid => {
      const c = S.citizens[cid];
      return [cid, e._t[key][cid] || 0, c ? ((S.support[c.ward] || {})[c.partyId] || 0) : 0];
    }).sort((a, b) => b[1] - a[1] || b[2] - a[2] || (a[0] < b[0] ? -1 : 1)); // ties: ward support, then id
    const pr = rank('pradhan');
    const winners = { pradhan: pr[0] ? pr[0][0] : S.offices.pradhan, upPradhan: pr[1] ? pr[1][0] : null, wards: {} };
    for (let w = 1; w <= CFG.WARDS; w++) { const r = rank(String(w)); winners.wards[w] = r[0] ? r[0][0] : S.offices.wards[w]; }
    e.winners = winners;
    S.offices = winners; S.officeParty = {};
    for (const cid of [winners.pradhan, winners.upPradhan, ...Object.values(winners.wards)]) if (cid && S.citizens[cid]) S.officeParty[cid] = S.citizens[cid].partyId;
    S.approval = 60;
    S.lastElection = { n: e.n, at, tallies: e.tallies, candidates: e.candidates, winners, turnout: e.voted.length };
    rec.feed(`🏆 Results! ${winners.pradhan ? nameOf(S, winners.pradhan) + ' is the new Pradhan of Phulera' : 'No Pradhan elected'}${winners.upPradhan ? ', ' + nameOf(S, winners.upPradhan) + ' is Up-Pradhan' : ''}. Turnout: ${e.voted.length}.`, 'election');
    rec.mark('institutions');
  } else {
    S.election = null;
    rec.feed('📦 The Election Commission has packed up the polling booth.', 'election');
  }
  rec.mark('election');
}

/** Advance every timer to `ctx.now`. Idempotent; transitions are computed from
 *  stored deadlines, so it does not matter which request (or cron) runs it. */
function tick(S, ctxIn) {
  const ctx = defaultCtx(ctxIn), rec = recorder(S, ctx), now = ctx.now;
  for (const pr of Object.values(S.protests)) {
    if (pr.status !== 'active' || pr.endsAt > now) continue;
    const i = S.issues[pr.issueId];
    if (pr.participants.length >= CFG.PROTEST_MIN) {
      pr.status = 'succeeded';
      if (i && i.status === 'open') i.status = 'escalated';
      S.approval = clamp(S.approval - 10, 0, 100);
      rec.feed(`🔥 Protest at the ${pr.location} drew ${pr.participants.length} people! "${i ? i.title : 'issue'}" is ESCALATED. Incumbent approval falls to ${Math.round(S.approval)}%.`, 'protest');
    } else {
      pr.status = 'fizzled';
      rec.feed(`💨 The protest at the ${pr.location} fizzled out (${pr.participants.length}/${CFG.PROTEST_MIN}).`, 'protest');
    }
    rec.mark('protests', 'issues', 'institutions');
  }
  for (const [k, pr] of Object.entries(S.protests)) if (pr.status !== 'active' && now - pr.endsAt > 10 * 60e3) { delete S.protests[k]; rec.mark('protests'); }
  for (const [k, cp] of Object.entries(S.campaigns)) if (now - cp.endsAt > 60e3) { delete S.campaigns[k]; rec.mark('campaigns'); }
  // Elections: catch up through every phase whose deadline has passed, each at its own deadline.
  let guard = 0;
  while (S.election && S.election.phaseEndsAt <= now && guard++ < 8) advanceElection(S, S.election, S.election.phaseEndsAt, ctx, rec);
  maintainEC(S, ctx, rec);
  // fund only marked when there is something else to persist, to avoid a write per request
  if ((now - S.fundAt) > 60000 || rec.events.length) { if (regenFund(S, now)) rec.mark('institutions'); }
  return { events: rec.events, dirty: [...rec.dirty] };
}

// ---------------------------------------------------------------- public views
function publicPart(S, part, now = Date.now()) {
  switch (part) {
    case 'citizens': {
      const out = {};
      for (const c of Object.values(S.citizens)) out[c.id] = { id: c.id, name: c.name, ward: c.ward, partyId: c.partyId, color: c.color, joinedAt: c.joinedAt };
      return out;
    }
    case 'institutions': return { ec: S.ec, offices: S.offices, officeParty: S.officeParty, approval: Math.round(S.approval), fund: Math.floor(Math.min(CFG.FUND_MAX, S.fund + Math.max(0, (now - S.fundAt) / 60000) * CFG.FUND_REGEN_PER_MIN)), lastElection: S.lastElection };
    case 'election': {
      const e = S.election; if (!e) return null;
      return { id: e.id, n: e.n, phase: e.phase, phaseEndsAt: e.phaseEndsAt, calledBy: e.calledBy, candidates: e.candidates, votedCount: e.voted.length, tallies: e.phase === 'results' ? e.tallies : null, winners: e.winners || null };
    }
    default: return S[part];
  }
}
function publicParts(S, parts, now) { const o = {}; for (const p of parts) o[p] = publicPart(S, p, now); return o; }
function publicConfig() {
  return { wards: CFG.WARDS, cost: CFG.COST, issueCats: ISSUE_CATS, locations: LOCATIONS, symbols: SYMBOLS, protestMin: CFG.PROTEST_MIN, protestMs: CFG.PROTEST_MS, issueCost: CFG.ISSUE_COST, influenceMax: CFG.INFLUENCE_MAX, influenceRegenMs: CFG.INFLUENCE_REGEN_MS, phaseMs: CFG.PHASE_MS, outreachCooldownMs: CFG.OUTREACH_COOLDOWN_MS };
}
function snapshot(S, now = Date.now()) {
  return { ...publicParts(S, PARTS, now), feed: S.feed.slice(-40), config: publicConfig(), serverTime: now };
}
function meView(S, cid, now = Date.now()) {
  const c = S.citizens[cid]; if (!c) return null;
  const copy = { ...c }; regenInfluence(copy, now);
  const e = S.election;
  return { id: c.id, name: c.name, ward: c.ward, partyId: c.partyId, influence: copy.influence, influenceAt: copy.influenceAt, outreachReadyAt: c.outreachReadyAt || 0, hasVoted: !!(e && e.voted.includes(c.id)), canvassedBy: c.canvassedBy || [] };
}

module.exports = { CFG, ISSUE_CATS, LOCATIONS, SYMBOLS, PHASES, PARTS, GameError, freshState, createCitizen, apply, tick, snapshot, publicParts, meView, cleanText };
