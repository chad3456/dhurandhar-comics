# Phulera

A real-time multiplayer game about free will and village democracy, set in Phulera. Real people join as citizens and form parties, publish manifestos, raise issues, run campaigns, go door to door, protest, and elect a Pradhan through an Election Commission chosen by lot. The world is a retro voxel village drawn with Three.js.

Every action is a decision by a real person. The server checks every action before it is applied, and anti-bot measures guard the way in.

---

## Run it locally (no accounts needed)

```bash
cd phulera
npm install
npm run dev        # or: npm start
# open http://localhost:3000 (open a second browser or a private window to play against yourself)
```

The local dev server (`server/dev-server.js`):

- serves `public/`,
- mounts the same `api/*.js` handlers that Vercel runs,
- stores state in `server/data/state.json` (gitignored),
- sends real-time events and presence (online count, avatar positions) over a local WebSocket at `/rt`.

Supabase is not needed locally. If `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` are set, the local server uses Supabase too.

Use short timers to play-test elections:

```bash
NOMINATION_MS=30000 CAMPAIGN_PHASE_MS=30000 POLLING_MS=30000 RESULTS_MS=20000 PROTEST_MS=30000 npm run dev
```

---

## Game rules

| System | Rules |
|---|---|
| **Citizens** | Pick a name and a ward (1–6). You get one citizen per browser, kept as a signed session token in `localStorage`. Reloading restores your identity. |
| **Influence ⚡** | You start with 40, the cap is 100, and you regain 1 point every 10 s. Costs: raise an issue 5, outreach 5, protest 15, campaign 20, found a party 30. |
| **Parties** | Set a name (must be unique), a symbol emoji (must be unique, from a fixed list), a colour and an ideology. The village can have at most 12 parties. The founder is president. If the president leaves, the next member takes over. A party with no members dissolves. |
| **Manifesto** | Only the president can publish or revise it. It has one plank each for water, roads, electricity, schools, health, jobs, women's safety and farming. |
| **Issues** | Anyone can raise one, and others can back (upvote) it once. An issue can be *open*, *escalated* or *resolved*. |
| **Campaigns** | A party member spends influence to campaign in a ward on an issue. It adds +10 ward support, +5 if the party's manifesto has a plank in that issue's category, and +5 during the election's campaigning phase. A party can run one active campaign per ward (each lasts 5 min). Party flags appear in that ward. |
| **Outreach** | Door to door, aimed at a citizen (+4 support in their ward, and they see your party knocked) or at a whole ward (+2). There is a 30 s cooldown. |
| **Protests** | Launch one about an issue at a landmark. Others join live, and a voxel crowd with flags gathers there. When the 90 s timer ends: with **3 or more** protesters the issue becomes **escalated** and the incumbent loses 10 approval; with fewer, the protest fizzles. |
| **Election Commission** | It forms once there are 3 or more citizens. Its 3 members are **chosen by lot** from citizens who are not party presidents and not party members. Members must stay non-partisan, cannot contest, and are the only ones who can call an election. |
| **Elections** | The phases are **nominations (2 min) → campaigning (3 min) → polling (2 min) → results (1 min)**. Seats are Pradhan (village-wide) and one Ward Member per ward (you vote in your own ward). The runner-up for Pradhan becomes Up-Pradhan. Each citizen gets one secret ballot. The server keeps only anonymous tallies plus the list of who has voted, and tallies stay hidden until results. Ties go to the candidate with more ward support for their party, then to a stable id order. A polling booth appears beside the Panchayat. |
| **Offices & budget** | The village fund grows by ₹20k a minute, up to ₹1000k. The **Pradhan** can sanction money to issues. Once an issue reaches ₹100k it is **resolved**: approval rises, and so does support for the Pradhan's party. Approval resets to 60% after each election. |
| **Support map** | Each ward tracks support per party, shown as bars in the UI. A ward's house roofs take the colour of its leading party. |

Click a building to open its panel: Panchayat → institutions and budget, EC desk → elections, water tank and temple → protests, school and tube well → issues, chai stall → campaigns, banyan tree → parties. Click the ground to walk. Your avatar moves live for everyone.

---

## Architecture

```
phulera/
  lib/game.js        pure, storage-agnostic rules: tick(state, ctx), apply(state, citizen, type, payload, ctx), createCitizen(...)
  lib/security.js    HMAC-signed PoW challenges + HMAC-signed session tokens
  lib/store.js       storage adapter: SupabaseStore (REST, optimistic concurrency) | MemoryStore (file-backed)
  lib/realtime.js    event fan-out: Supabase Realtime broadcast REST endpoint | in-process hub (local)
  lib/service.js     request pipeline shared by Vercel + local: IP, body limits, rate limits, lazy tick, transact, broadcast
  api/challenge.js   POST  -> PoW challenge
  api/join.js        POST  {name, ward, challenge, nonce, website} -> {token, me}
  api/action.js      POST  {token, type, payload} -> {result, me}
  api/state.js       GET   -> snapshot (+ me when x-phulera-token header is set); also the daily cron target
  api/config.js      GET   -> realtime mode, Supabase URL + anon key (public by design)
  server/dev-server.js   local server: static + api/* + /rt WebSocket relay
  supabase/schema.sql    tables, RLS, rate-limit RPC
  public/            client: index.html, css/, js/{main,world,ui,net,pow-worker}.js (Three.js r128 from cdnjs, no build step)
```

**The server is authoritative.** Clients only send intents (`{type, payload}`). `lib/game.js` checks every field (types, length limits, enums, ownership, costs, cooldowns, phase) and throws `GameError` when something fails. Avatar positions are the only client-owned data, and they are cosmetic: they travel over presence and never touch game state.

**State and concurrency.** The whole village is one JSON document. Every request runs `transact(store, fn)`: load `{state, version}` → run `fn` on a fresh copy → `PATCH … where version = v` → if 0 rows changed, another request got there first, so reload and re-run (with backoff, up to 6 tries, then 503). A transaction that fails or that changed nothing never writes.

**Timers without background jobs.** Vercel functions don't keep running between requests, so every request starts with `tick(state, now)`. That call advances protests and election phases from their stored deadlines. Each new phase is timed from the previous deadline, not from the request time, so the result doesn't depend on which request happens to run it. Clients also call `GET /api/state` shortly after a deadline they can see has passed. A daily Vercel cron hits `/api/state` as a backstop (Hobby plans don't allow per-minute crons).

**Real-time.** After each successful action or tick, the function posts `{events, parts}` (the changed slices of public state plus feed events) to `POST {SUPABASE_URL}/realtime/v1/api/broadcast` on channel `phulera`. Browsers subscribe with supabase-js (pinned `@supabase/supabase-js@2.45.4` from jsdelivr) using the anon key, and use Realtime **presence** for the online count and avatar positions. Locally, the dev server relays the same payloads over `/rt`.

---

## Anti-bot and abuse design

1. **Proof of work on join.** `POST /api/challenge` returns `issuedAt.random.sig`. `sig` is an HMAC (key `POW_SECRET`) over the challenge and a hash of the caller's IP, so challenges are stateless and only work from the IP that requested them. The browser solves `SHA-256(challenge + nonce)` with `POW_BITS` leading zero bits (default 18, about 262k hashes) in a **Web Worker** with a progress bar ("Verifying you're human…"). It starts while you type, so real people barely wait. The server checks the signature, expiry (5 min), and the hash itself.
2. **Single use.** When a challenge is accepted, its id goes into `used_challenges` (primary key). A replay hits a 409 conflict and is rejected.
3. **Minimum time to submit.** The server rejects a join that arrives less than `MIN_FORM_MS` (3 s) after its challenge was issued. The client also requires the form to have been open for a few seconds.
4. **Honeypot.** A hidden `website` field sits off-screen with `tabindex=-1`. If it is filled, the join is rejected.
5. **Per-IP rate limits.** These are fixed-window counters in the store (an atomic SQL function `phulera_rate_hit` on Supabase). Limits: 40 challenges/h, 10 joins/h, 120 actions/min per IP, 45 actions/min per citizen, 240 state reads/min. Going over returns HTTP 429. IPs are stored only as HMAC hashes. On Vercel, `x-forwarded-for` / `x-real-ip` are set by the platform and trusted. Elsewhere they are trusted only when `TRUST_PROXY=1`.
6. **Size limits.** Request bodies are capped at 4 KB (HTTP 413). Text fields have their own limits (name 24, party 40, ideology 120, issue 90, plank 200, slogan 60). Control and bidi-override characters are stripped and whitespace is collapsed.
7. **Origin checks.** API calls carrying a foreign `Origin` get 403, except from same host, localhost and `ALLOWED_ORIGINS`. The local `/rt` WebSocket requires an allowed Origin. It also limits sockets per IP (8), caps messages at 4 KB, applies a token-bucket rate limit, and **drops the connection** (close 1008) on flooding.
8. **Signed sessions.** The session token is `citizenId.HMAC(citizenId)`, checked in constant time. A forged or tampered token returns 401.
9. **XSS.** The client escapes every user string (`esc()`) before it reaches `innerHTML`. The feed and 3D labels use `textContent` only. A CSP meta tag limits scripts to self, cdnjs and jsdelivr. Three.js loads with Subresource Integrity.
10. **Secret ballot.** Storage holds only who voted and anonymous tallies, never who voted for whom.

---

## Deploy: Vercel + Supabase

GitHub Pages can't run this game, because it needs server functions.

### 1. Supabase

1. Create a project at supabase.com.
2. Open **SQL Editor**, paste in `phulera/supabase/schema.sql` and run it. This creates `game_state`, `rate_limits`, `used_challenges` and the `phulera_rate_hit` function, turns on RLS, and adds no anon policies.
3. From **Project Settings → API**, copy the Project URL, the `anon` public key and the `service_role` key. Keep the service_role key secret.
4. Realtime broadcast and presence on a public channel work by default. If you turned on "private channels only", turn it off for channel `phulera`.

### 2. Vercel

1. **Add New → Project** and import this GitHub repository.
2. Set **Root Directory = `phulera`**. Leave the framework preset as "Other". `vercel.json` sets `outputDirectory: public`, so `/` serves the client and `/api/*` runs the functions.
3. Add these **Environment Variables**:

| Name | Value |
|---|---|
| `SUPABASE_URL` | `https://<project>.supabase.co` |
| `SUPABASE_ANON_KEY` | the anon public key (sent to browsers for Realtime; safe because RLS blocks table access) |
| `SUPABASE_SERVICE_ROLE_KEY` | the service_role key (server-only; **never** commit it or expose it) |
| `POW_SECRET` | a random string of 32+ characters, e.g. `openssl rand -hex 32` (it also signs session tokens, so rotating it logs everyone out) |
| `POW_BITS` | optional, default `18`; raise it to make joining harder for bots |

Optional: `ALLOWED_ORIGINS` (comma-separated, for custom domains), `MIN_FORM_MS`, `PROTEST_MS`, `PROTEST_MIN`, `NOMINATION_MS`, `CAMPAIGN_PHASE_MS`, `POLLING_MS`, `RESULTS_MS`.

4. Deploy. Nothing in the repository contains keys. Keep them in Vercel's env settings or a local, untracked `.env`.

### Other hosts

Any Node 18+ host (Render, Fly, Railway) can run `npm start`. It serves everything and uses the local WebSocket relay. Set `SUPABASE_*` for durable storage, or keep the file store on a persistent disk. Set `TRUST_PROXY=1` behind a reverse proxy.

---

## Known limitations

- All game state is one JSON row, which is plenty for a village of a few hundred active players. Heavy concurrent writing will produce optimistic-concurrency retries and, in the worst case, 503 "busy" responses.
- Without traffic, timers advance only when someone loads the page, plus the daily cron. Outcomes are still correct because transitions use stored deadlines.
- Proof of work slows bots down but doesn't stop a determined attacker with many IPs. It adds cost, and the per-IP and per-citizen limits cap the damage.
- Presence positions are client-reported and only cosmetic.
