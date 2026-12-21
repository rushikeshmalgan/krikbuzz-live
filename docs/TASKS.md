# Tasks

A task is done only when its verification passed. **[YOU]** = write it yourself (walkthrough material); Claude Code/ChatGPT may review it only.

## M0 Mon 21: skeleton deployed
### T-001: Repo and monorepo setup
Requirements: — | Files: package.json, apps/server, apps/web, .gitignore, .env.example
Acceptance: `apps/server` (Express + ws, TypeScript) and `apps/web` (Next.js) run locally; `.env` ignored; `.env.example` lists names only.
Verification: `npm run dev` in each; `git status` shows no .env. | Status: done (21 Dec: typecheck, lint, 38 tests and build pass; both apps start locally)

### T-002: Database and migrations
Requirements: DB_SCHEMA | Depends: T-001
Acceptance: `npm run migrate` creates all tables on Supabase; seed creates match `demo` and one admin user (from env vars).
Verification: run migrate twice (second run does nothing); check tables in Supabase. | Status: done (21 Dec: verified on Supabase: migrate ×2, seed ×2, psql verify-full check of tables/constraints/indexes; 136 server tests pass with 0 skipped on local `krikbuzz_test`; typecheck, lint, build pass. Committed in one commit with T-003)

### T-003: Auth (health endpoint done in T-001)
Requirements: FR-AUTH-01..05 | Depends: T-002
Acceptance: health returns exactly `{"status":"ok"}`; signup/login match API_SPEC; bcrypt; Zod validation; error shape; `requireAuth` and `requireAdmin` middleware; auth rate limiter (10/min per IP on signup and login); `app.set('trust proxy', 1)` so the limiter sees the real client IP behind the Render proxy.
Verification: tests for signup, duplicate email (409), bad login (401), missing token (401), fan on admin route (403), 11th auth request in a minute → 429. | Status: done (21 Dec: 156 server tests pass, 0 skipped, including the 20 requireAuth/requireAdmin contract tests; on the production build against the local test database: signup 201, duplicate 409, short password 400, login 200, bad login 401, 11th request 429 with Retry-After; typecheck, lint, build pass)

### T-004: Deploy
Depends: T-003
Acceptance: server on Render (free), web on Vercel, cron-job.org pings /api/health every 10 min, CORS allows the Vercel domain only (`CORS_ORIGIN` on Render = the Vercel URL); `NEXT_PUBLIC_API_URL` and `NEXT_PUBLIC_WS_URL` set on Vercel.
Verification: curl the live health URL; sign up in incognito on your phone. | Status: code done (commit `feat: T-004 deploy readiness`); dashboards and live checks pending
Code: binds 0.0.0.0; CORS middleware from `CORS_ORIGIN` (no Origin header = untouched); WebSocket accepts any Origin; `TRUST_PROXY_HOPS`, `LOG_PROXY_CHAIN`, `AUTH_RATE_LIMIT_MAX` env vars; Node engines bounded to 22; lockfile regenerated with every platform's esbuild package; smoke script `npx tsx apps/server/src/scripts/smoke.ts <api-url> [--origin <web-url>] [--rate-limit <n>]`.

## M1 Tue 22: live feed and realtime (32 points, riskiest)
### T-005: Simulator
Requirements: FR-SIM-01..04 | Depends: T-002
Acceptance: ball every 2.5 s; legal-ball overs, numbered from 1; wickets end innings at 10 or overs run out; new cycle after innings 2; resumes from `matches.state` after restart; ball insert + seq in one transaction (DB_SCHEMA); `matches.state` records the current innings, over and deliveries bowled in it (needed by the T-009 lock check).
Verification: unit tests for over counting with wides/no-balls; restart the server mid-over and check seq continues with no gap. | Risk: high

### T-006: Balls endpoint and matches list
Requirements: FR-MATCH-01, FR-FEED-01 | Verification: curl `?since=0` and `?since=<last>`; at most 500 balls per response; bad `since` → 400.

### T-007: WebSocket hub and replay **[YOU: replay]**
Requirements: FR-RT-01..04 | Depends: T-005
Acceptance: per-match rooms; broadcast after commit; replay = subscribe + buffer → fix a high-water mark → send DB backlog since `since` up to it in batches of 500 → flush buffer in seq order skipping seq ≤ last sent → live; heartbeat ping every 30 s.
Verification: test: connect with since=N while balls are arriving → received seqs are exactly N+1, N+2, ... with no gap or duplicate. | Risk: high

### T-008: Load test script
Requirements: FR-RT-03 | Files: scripts/load.ts
Acceptance: opens 50 (then 200) clients against a URL, measures delay from ball `createdAt` to receipt, prints p50/p95/max and any missed seq.
Verification: passes (max < 1 s) on the **live** link.

### T-008b (Tuesday evening): Overnight run
Acceptance: leave the live server running overnight.
Verification: Wednesday morning, check that seq kept increasing without unexplained gaps.

## M2 Wed 23: predictions, leaderboard, chat
### T-008c (Wednesday): Always-on host
Acceptance: move the server to an always-on host: Heroku if the Student Pack is approved, otherwise Railway Hobby. Update `CORS_ORIGIN`, the Vercel env vars and the cron ping.
Verification: rerun the 50-client load test against the new host.

### T-009: Predictions **[YOU: locking]**
Requirements: FR-PRED-01..03 | Acceptance: current cycle filled by server; `SELECT ... FROM matches ... FOR SHARE` and the prediction insert in the **same transaction** (DB_SCHEMA "Prediction insert"); lock decided from `matches.state` (an illegal first delivery locks the over too); unique constraint catches duplicates (map the DB error 23505 → 409 ALREADY_PREDICTED).
Verification: tests: duplicate → 409; predicting the current or a past over → 409 OVER_LOCKED; two parallel requests → exactly one 201; concurrency test where a prediction races the over's first delivery → it either commits before the delivery or is rejected after it, never succeeds late.

### T-010: Scoring
Requirements: FR-PRED-04..05 | Acceptance: scoring happens **inside the over-ending ball transaction** (DB_SCHEMA "Insert a ball"): on the 6th legal ball, or when the innings ends mid-over (partial over), insert into `scored_overs` (ON CONFLICT DO NOTHING); only if inserted, update points; broadcast `over_scored` after commit. Predictions for overs never bowled (innings ended early) are void: points stay NULL, they are excluded from the leaderboard, no penalty.
Verification: unit tests for bucket and points (0, 5, 6, 10, 11, with extras); partial over scored; restart test: an over is never scored twice; rollback test: if the transaction fails, neither the ball nor its scoring is saved.

### T-011: Leaderboard | FR-LB-01 | Acceptance: points accumulate across all cycles. Verification: two test users with known points rank correctly; tie rule.

### T-012: Chat and rate limit
Requirements: FR-CHAT-01..02 | Acceptance: sliding window 5/10 s per user (in memory, Redis later if G1); broadcast `chat`.
Verification: 6 quick posts → 5×201 then 429 with Retry-After.

## M3 Thu 24: AI (18 points)
### T-013: Moderation | FR-CHAT-03 | Acceptance: cheap word-list check first, then LLM classify with a 3 s timeout; on LLM failure allow only if the word list passed. Verification: abusive text → 422, normal → 201.

### T-014: Commentary | FR-AI-01 | Acceptance: ball broadcast first, then LLM line in background → update ball row → send `commentary` message; template fallback; never more than one LLM call in flight per ball. Verification: kill the API key → template lines still appear.

### T-015: Ask the match | FR-AI-02..04 | Acceptance: build a facts JSON from SQL (score, overs, run rate, last 12 balls, per-batter and per-bowler totals); prompt: answer only from facts, else say the data doesn't say; temperature 0; 8 s timeout; rate limit 5/min per user.
Verification: test questions: "What's the score?", "Who has the most runs?", "Who will win?" (refuses), "What did Kohli score?" when not in the match (refuses); 6th question in a minute → 429.

## M4 Fri 25: UI
### T-016: Match page: scoreboard, ball feed, reconnect with last seq, prediction panel, leaderboard.
### T-017: Chat and Ask panels; loading, empty and error states; works at 360 px width; keyboard reachable.
Verification: full journey on your phone in incognito.

## M5 Sat 26: harden and document
### T-018: Contract tests for every [contract] endpoint against the live URL.
### T-019: README (setup, env names, live link, test accounts), ARCHITECTURE.md, AI usage log.
### T-020: Live load test with 50 and 200 clients; fix what breaks.
### T-021 (if time): G2 innings summary.

## M6 Sun 27
### T-022 (if all above works): PWA offline scorecard.
### T-023: Walkthrough rehearsal; final incognito check; **submit by 6 PM**.
