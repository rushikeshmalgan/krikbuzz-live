# Architecture

## Components
```
Next.js (Vercel)  ──HTTPS──▶  Express API ─┐
       │                                    ├─▶ PostgreSQL (Supabase)
       └────────── WebSocket /ws ──▶  ws hub ┘
                                     ▲
                    Simulator loop ──┘ (same Node process)
                    LLM (Groq/Gemini) ◀── commentary worker, moderation, ask
```
One Node process holds the API, the WebSocket hub and the simulator, on **one HTTP server and one port**: Express handles normal requests and the `ws` library handles the WebSocket upgrade at `/ws`. That's why it needs an always-on host (Vercel can't hold WebSockets or loops; free hosts that sleep stop the simulator).

## Folders
```
apps/server/src/
  app.ts              # Express application configuration (routes, middleware); importing it starts nothing
  server.ts           # HTTP server + WebSocket upgrade at /ws on the same port
  index.ts            # startup and lifecycle: load config, start the server, shut down cleanly
  config.ts           # env vars, validated with Zod at startup
  cli.ts              # shared by entry points: load config or exit with a readable error
  log.ts              # errorLabel: log an error's type and code, never its message
  db/                 # pool (SSL), migration runner, seed, queries
  auth/               # signup, login, jwt, requireAuth, requireAdmin
  sim/                # simulator engine (pure) + loop (I/O)
  realtime/           # hub (rooms, broadcast, heartbeat, backpressure, fan count), connection checks, replay
  load/               # WebSocket load test logic (scripts/load-ws.ts runs it)
  predictions/        # lock check, scoring (pure), routes
  chat/               # rate limiter, moderation, routes
  ai/                 # llm client, commentary worker, ask (facts builder)
  http/errors.ts      # AppError + error middleware (one error shape)
  scripts/            # entry points: migrate, seed, smoke, load-ws
  testing/            # test-only helpers (test database guard); not built
apps/server/migrations/  # 001_initial_schema.sql, ... (plain SQL)
apps/server/certs/       # supabase-ca.crt (public CA certificate for SSL verification)
apps/web/             # Next.js app (App Router)
```

## Environment variables
Names are listed in `.env.example` (no values). The server validates its variables with Zod at startup and refuses to start if one is missing or invalid.

| Name | Used by | Meaning |
|---|---|---|
| `PORT` | server | HTTP + WebSocket port (default 4000; hosts set it) |
| `DATABASE_URL` | server | Postgres connection string |
| `JWT_SECRET` | server | Signs tokens; at least 32 characters |
| `ADMIN_EMAIL`, `ADMIN_PASSWORD` | server / seed | The seeded admin account |
| `CORS_ORIGIN` | server | Comma-separated allowlist of web origins; locally `http://localhost:3000`, in production the Vercel URL |
| `LLM_PROVIDER` | server | `groq` or `gemini` |
| `LLM_MODEL` | server | Model name for that provider |
| `LLM_API_KEY` | server | **Optional.** Without it the server runs and uses template commentary/fallbacks. If set, `LLM_PROVIDER` and `LLM_MODEL` are required |
| `TEST_DATABASE_URL` | server tests | Local test database (name must end in `_test`); tests wipe it. Never the Supabase URL |
| `NEXT_PUBLIC_API_URL` | web | Base URL of the API |
| `NEXT_PUBLIC_WS_URL` | web | WebSocket URL (`ws://` or `wss://`, ending in `/ws`) |

Locally the server reads the root `.env`; the web app reads `apps/web/.env.local` (Next.js loads env files from its own folder). In production the hosts set them.

## Key flows
**New ball:** loop tick (this moment, on the server's clock, is the ball's `createdAt`) → engine computes the next ball from the match as the last ball left it (pure function of state and the outcome) → **one statement**: bump `last_seq`, insert the ball with its template commentary line, save state, and apply retention if the cycle ended, only if the match is still live at the remembered `last_seq` and `cycle`; if this ball ends an over (6th legal ball, or the innings ends mid-over), the same statement also scores that over (`scored_overs` ON CONFLICT DO NOTHING; only if inserted, update prediction points), with the over's runs the simulator added up from the balls it stored → otherwise (the match changed, the first ball after a start, or an over's last ball the statement can't score: runs not known, or the over ends at its first delivery) **one transaction**: lock the match row (`SELECT ... FOR UPDATE`; a stopped match stores nothing), recompute from the state read, run the ball statement and, if this ball ends an over, sum the over's runs and score it → as soon as the statement or the commit returns: hub broadcasts `ball` with `sentAt`, then `over_scored` if the over was scored, then the leaderboard once one more query returns (in the background, so the next ball isn't held up) → while fans are connected, T-014 asks the LLM for a better line in the background and replaces the template one. A crash can never leave a completed over unscored, because the ball and its scoring are saved together or not at all.

**Reconnect replay (walkthrough Q1):** client sends its last seen `seq`. Server (1) adds the socket to the room in buffering mode, (2) fixes a replay high-water mark (the match's last seq at that moment), (3) reads `balls WHERE seq > since` up to the high-water mark from the DB in pages of 500 and sends them, (4) flushes the buffered live balls in seq order, skipping any seq it already sent, (5) switches the socket to live. Subscribing *before* reading the DB means no ball can fall in the gap between the read and the subscribe; the seq check removes the overlap. Retention only runs when a new cycle starts and keeps the previous cycle, so it can't delete rows during a replay; if `since` is older than the oldest retained ball, replay starts at the oldest retained ball.

**Prediction (walkthrough):** one transaction: `SELECT cycle, state FROM matches ... FOR SHARE` → pure lock check on `state` → insert. `FOR SHARE` conflicts with the simulator's `UPDATE matches`, so a prediction either commits before the over's first delivery or sees the new state and is rejected.

**Chat message:** `requireAuth` (401) → body check (400: trimmed, 1–280 characters) → rate limit, in memory, 5 per 10 s per user (429 with `Retry-After`; every attempt that gets past it counts, blocked ones included) → moderation behind a `Moderator` interface (422 `MESSAGE_BLOCKED`): the word list first, then (T-013) the LLM with a 3 s timeout, falling back to the word list's answer → one `INSERT ... SELECT FROM matches` (no row: 404) → once it has returned, the hub broadcasts `chat` to the match's fans → 201. A blocked message is never stored or sent, and a flood is refused in memory before any database work.

**Grounded Ask (walkthrough Q2):** the model never sees free text from the internet. The server builds a small facts object from SQL for this match and tells the model to answer only from it and to say "the match data doesn't show that" otherwise. Temperature 0, short answers. Numbers come from SQL, never from the model's memory. Tested with questions that must be refused.

**What breaks first at 100,000 fans (walkthrough Q3):** (1) one Node process's socket and send-buffer limits, so fan-out needs several instances behind a load balancer with Redis pub/sub (G1) or a managed pub/sub; (2) chat writes and the in-memory rate limiter, which must move to Redis; (3) Postgres connections, which need pooling (PgBouncer); (4) LLM cost and rate limits, so commentary is generated once per ball and cached, never per client. Balls are generated once and only fanned out, so the database load does not grow with fans.

## Decision log (becomes ADRs)
| # | Decision | Why | Alternatives |
|---|---|---|---|
| 1 | Express + `ws` in one process | Simplest way to share state; I know Express | Socket.IO (adds its own protocol, the contract wants plain WS), Fastify |
| 2 | PostgreSQL on Supabase free | Constraints enforce the rules; free tier doesn't sleep on constant writes | Neon free (runs out of compute hours with a nonstop simulator), MongoDB |
| 3 | `seq` from `matches.last_seq` in the same statement as the ball's insert | Gap-free, ordered, survives restarts | DB sequence (can leave gaps on rollback), timestamps (not unique) |
| 4 | `cycle` column for the looping match | Predictions and scoring don't mix across loops | Reset seq (breaks replay), new match id per loop |
| 5 | Unique constraint for one prediction per over | DB blocks races the code could miss | Check-then-insert in code (race) |
| 6 | Atomic scoring: the over-ending ball and its scoring in one transaction (one statement since 23 Dec, row 27), with `scored_overs` ON CONFLICT | A crash can't leave a completed over unscored, and an over is never scored twice | Separate scoring transaction after the ball (crash in between leaves the over unscored); in-memory flag (lost on restart) |
| 7 | A template commentary line stored with every ball (`commentary_source = 'template'`); the AI line comes after the broadcast and replaces it (`'ai'`), and the LLM is called only while at least one fan is connected to the match (23 Dec) | No ball is ever without commentary; LLM latency never delays the 1 s fan-out; about 34,500 balls a day would exceed free quotas, but nobody watches most of them | Generate before broadcast (slow, fragile); batch several balls per call; a second provider |
| 8 | JWT in Authorization header | Contract requires Bearer | Cookies |
| 9 | Hosting: Vercel + Render free (pinged) Mon–Tue; always-on host from **Wednesday** (Heroku via Student Pack if approved, else Railway Hobby) | Sleeping free hosts stop the simulator; moving early leaves four days to test on the real host | Fly.io (no free tier), Koyeb (sleeps after 1 h), staying on Render free until Saturday (too late to find problems) |
| 10 | Prediction validation under `SELECT ... FOR SHARE` on the match row, in the same transaction as the insert | Conflicts with the simulator's `UPDATE`, so a prediction can't slip in after the over's first delivery | Checking `balls` without a lock (race with the first ball); `FOR UPDATE` (would also serialise predictions with each other) |
| 11 | Leaderboard points accumulate across cycles | A fan's points aren't wiped every time the demo match loops | Current cycle only (leaderboard empties every loop) |
| 12 | Supabase **session pooler** (port 5432) with SSL verified against Supabase's CA certificate | Render can't reach the IPv6-only direct connection; the transaction pooler (6543) breaks the `FOR SHARE` transactions; verifying the CA stops a fake server | Direct connection, transaction pooler, `rejectUnauthorized: false` (encrypted but unverified) |
| 13 | Plain SQL migrations + small runner with checksums and an advisory lock | Every line is visible SQL I can explain; edited or out-of-order migrations fail loudly | An ORM or migration library (more to learn and defend) |
| 14 | Tests use a separate local `krikbuzz_test` database | Tests wipe their database; a physically separate one can never touch Supabase data | A test schema inside Supabase (one `search_path` mistake hits real tables) |
| 15 | An ordinary ball is ONE statement, guarded: its UPDATE applies only while the match is live at the `last_seq` and `cycle` the simulator remembers. The first ball, a ball the guard refused, and an over's last ball once the scoring hook is set take `SELECT ... FOR UPDATE` first (changed 23 Dec; most over ends are one statement too since row 27) | Each statement costs a round trip to the database and fans wait for all of them: one instead of five (measured with a 63 ms round trip: 281 ms from the transaction's start to the broadcast before, 64 ms from the bowling now). Two instances overlapping in a deploy, or `/simulate` between balls, still can't fork the state or reuse a seq: the guard refuses a ball worked out from an old state, and the locked path reads the new one (tests: stop, start, reset, another instance, two simulators at once) | `SELECT ... FOR UPDATE` on every ball (the design until 23 Dec: five round trips); the bowling in a stored procedure (the engine would leave tested TypeScript); the UPDATE's lock without the guard (the state would be read before the lock, so two instances could compute from the same state) |
| 16 | Simulator engine is a pure function `bowl(state, outcome, setup)`; the loop injects a random outcome, tests inject scripted ones | Wides, no-balls, wickets and innings ends are tested exactly; a 5,000-ball seeded run checks the scoreboard invariants | Random outcomes inside the engine (untestable without mocking Math.random) |
| 17 | `AUTH_RATE_LIMIT_MAX` default 120 (23 Dec) | The brief requires no auth limit and its tests may create many users from one IP; a forgotten variable must not fail them | Default 10 with 120 set only on the live host |
| 18 | Invented player names (23 Dec) | The simulator makes up every run and wicket; real names would credit made-up performances to real cricketers. T-015's refusal test asks about another invented player | Real squads (realistic, but fake stats about real people) |
| 19 | A WebSocket fan with more than 256 KiB waiting is dropped (terminate), not skipped (23 Dec) | `send()` never blocks, so a slow fan cannot hold up the others, but its queue grows this process's memory. Skipping balls would leave a silent gap, which the contract forbids; a dropped fan reconnects with `since` and the replay fills the gap. 256 KiB is about 650 balls, well above the largest replay burst | Skip balls for that fan (silent gap); no limit (memory grows without bound); keep only the latest ball per fan (loses balls) |
| 20 | Heartbeat: ping every 30 s, drop a fan that missed one pong (23 Dec) | A phone that lost signal may never close its TCP connection: it would stay counted as a fan (which keeps the LLM running) and be sent every ball. The pings also keep proxies from closing connections that are quiet while the match is stopped | TCP keepalive (OS-level, minutes); client-sent pings (a message the contract does not have) |
| 21 | One `JSON.stringify` per ball for the whole room; permessage-deflate off (23 Dec) | Fan-out cost per ball is one serialisation plus one socket write per fan, so it grows only with the writes; compression would run once per fan per ball | Serialise per fan; compression (smaller frames, CPU per fan) |
| 22 | Ball times: `createdAt` is the server's clock when the ball is bowled; each WebSocket `ball` message adds `sentAt`, the server's clock when it is sent; the load test removes its own clock's offset (23 Dec) | `sentAt` minus `createdAt` is the server's share, measured on one clock. The client's offset is estimated as the fastest ball's arrival minus its `sentAt`, minus half the fastest ping round trip (NTP's assumption), so a laptop clock 2.9 s fast no longer counts as delay | `createdAt` from the database's `now()` (the transaction's start: another clock, and before the round trips the ball waits for); trusting the client's clock (skew counts as delay); time-sync messages (the contract has no client messages; pings are control frames) |
| 23 | Leaderboard ties share a rank (1, 2, 2, 4) and are listed by name, then user id; each entry counts exact and close predictions; void predictions keep `points` NULL (23 Dec) | Fans level on points did equally well, and a stable order keeps the list from shuffling between refreshes. NULL keeps a void prediction from looking like a wrong guess or counting in a fan's total | Earlier first prediction wins (a tie-break fans can't see); storing 0 for a void prediction |
| 24 | Over scoring is one statement: claim in `scored_overs` and score the predictions in one CTE, the UPDATE guarded by `EXISTS (SELECT 1 FROM claimed)`; the WebSocket leaderboard follows `over_scored` after one more query, outside the ball's transaction (23 Dec) | One round trip fewer on an over's last ball, and still exactly once; the leaderboard query never delays a ball or holds the match row's lock | Claim, check the result in code, then UPDATE (one more round trip); building the leaderboard inside the transaction |
| 25 | Chat checks in the order 401, 400, 429, 422, then the insert (404 last); the limit counts every attempt that passes it, blocked ones included, but not invalid bodies or refused retries (23 Dec) | Spam is refused in memory before moderation or the database is touched; blocked abuse can't be retried faster than clean chat; a fan who waits `Retry-After` always gets through (the limiter's rule since T-003) | Counting refused retries too (a fan who retries early stays blocked); checking the match first (a database query for every spam attempt) |
| 26 | Moderation behind a `Moderator` interface: the word list always first, then the LLM (T-013) with a 3 s timeout; slow or down → the word list's answer stands (23 Dec) | Abuse the list knows never costs an LLM call; chat never waits more than 3 s, and never stops because the LLM is down; tests use a fake moderator | LLM only (chat stops when the LLM is down); blocking when the LLM fails (the same); letting the LLM overrule the list (a listed slur could pass) |
| 27 | An over's last ball is ONE statement too: the ball's three CTEs, then claim and score, with the over's runs added up in memory from the balls the simulator stored. The locked path stays for an over whose runs it doesn't know (it read the match mid-over) and an over that ends at its first delivery (23 Dec) | Live, an over's last ball took 724 ms on the server (six round trips) against 122 ms for other balls: 883 ms of the 1 s limit. A statement reads predictions as they were when it began, even after waiting for a lock: enough after an over's first delivery (every prediction for the over was saved before it, T-009), not at it, hence the exception. Still atomic and exactly once | Summing the runs in the statement (the bucket and points would then be worked out in SQL, duplicating the tested pure functions); keeping the over's runs in `matches.state` (changes the stored state's shape while an old instance may still read it in a deploy overlap); a stored procedure (game logic leaves tested TypeScript) |

Add a row every time you make a real choice. It becomes your walkthrough answers.
