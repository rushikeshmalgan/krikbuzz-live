# Tasks

A task is done only when its verification passed. **[YOU]** = write it yourself (walkthrough material); Claude Code/ChatGPT may review it only.

## M0 Mon 21: skeleton deployed
### T-001: Repo and monorepo setup
Requirements: — | Files: package.json, apps/server, apps/web, .gitignore, .env.example
Acceptance: `apps/server` (Express + ws, TypeScript) and `apps/web` (Next.js) run locally; `.env` ignored; `.env.example` lists names only.
Verification: `npm run dev` in each; `git status` shows no .env. | Status: todo

### T-002: Database and migrations
Requirements: DB_SCHEMA | Depends: T-001
Acceptance: `npm run migrate` creates all tables on Supabase; seed creates match `demo` and one admin user (from env vars).
Verification: run migrate twice (second run does nothing); check tables in Supabase. | Status: todo

### T-003: Health and auth **[YOU: JWT middleware]**
Requirements: FR-AUTH-01..04 | Depends: T-002
Acceptance: health returns exactly `{"status":"ok"}`; signup/login match API_SPEC; bcrypt; Zod validation; error shape; `requireAuth` and `requireAdmin` middleware.
Verification: tests for signup, duplicate email (409), bad login (401), missing token (401), fan on admin route (403). | Status: todo

### T-004: Deploy
Depends: T-003
Acceptance: server on Render (free), web on Vercel, cron-job.org pings /api/health every 10 min, CORS allows the Vercel domain only.
Verification: curl the live health URL; sign up in incognito on your phone. | Status: todo

## M1 Tue 22: live feed and realtime (32 points, riskiest)
### T-005: Simulator
Requirements: FR-SIM-01..04 | Depends: T-002
Acceptance: ball every 2.5 s; legal-ball overs; wickets end innings at 10 or overs run out; new cycle after innings 2; resumes from `matches.state` after restart; ball insert + seq in one transaction (DB_SCHEMA).
Verification: unit tests for over counting with wides/no-balls; restart the server mid-over and check seq continues with no gap. | Risk: high

### T-006: Balls endpoint and matches list
Requirements: FR-MATCH-01, FR-FEED-01 | Verification: curl `?since=0` and `?since=<last>`; bad `since` → 400.

### T-007: WebSocket hub and replay **[YOU: replay]**
Requirements: FR-RT-01..04 | Depends: T-005
Acceptance: per-match rooms; broadcast after commit; replay = subscribe + buffer → send DB backlog since `since` → flush buffer skipping seq ≤ last sent; heartbeat ping every 30 s.
Verification: test: connect with since=N while balls are arriving → received seqs are exactly N+1, N+2, ... with no gap or duplicate. | Risk: high

### T-008: Load test script
Requirements: FR-RT-03 | Files: scripts/load.ts
Acceptance: opens 50 (then 200) clients against a URL, measures delay from ball `createdAt` to receipt, prints p50/p95/max and any missed seq.
Verification: passes (max < 1 s) on the **live** link.

## M2 Wed 23: predictions, leaderboard, chat
### T-009: Predictions **[YOU: locking]**
Requirements: FR-PRED-01..03 | Acceptance: current cycle filled by server; unique constraint catches duplicates (map the DB error 23505 → 409); lock check.
Verification: tests: duplicate → 409; predicting the current or a past over → 409 OVER_LOCKED; two parallel requests → exactly one 201.

### T-010: Scoring
Requirements: FR-PRED-04..05 | Acceptance: on the 6th legal ball, insert into `scored_overs` (ON CONFLICT DO NOTHING); only if inserted, update points in the same transaction; broadcast `over_scored`.
Verification: unit tests for bucket and points (0, 5, 6, 10, 11, with extras); restart test: an over is never scored twice.

### T-011: Leaderboard | FR-LB-01 | Verification: two test users with known points rank correctly; tie rule.

### T-012: Chat and rate limit
Requirements: FR-CHAT-01..02 | Acceptance: sliding window 5/10 s per user (in memory, Redis later if G1); broadcast `chat`.
Verification: 6 quick posts → 5×201 then 429 with Retry-After.

## M3 Thu 24: AI (18 points)
### T-013: Moderation | FR-CHAT-03 | Acceptance: cheap word-list check first, then LLM classify with a 3 s timeout; on LLM failure allow only if the word list passed. Verification: abusive text → 422, normal → 201.

### T-014: Commentary | FR-AI-01 | Acceptance: ball broadcast first, then LLM line in background → update ball row → send `commentary` message; template fallback; never more than one LLM call in flight per ball. Verification: kill the API key → template lines still appear.

### T-015: Ask the match | FR-AI-02..04 | Acceptance: build a facts JSON from SQL (score, overs, run rate, last 12 balls, per-batter and per-bowler totals); prompt: answer only from facts, else say the data doesn't say; temperature 0; 8 s timeout.
Verification: test questions: "What's the score?", "Who has the most runs?", "Who will win?" (refuses), "What did Kohli score?" when not in the match (refuses).

## M4 Fri 25: UI
### T-016: Match page: scoreboard, ball feed, reconnect with last seq, prediction panel, leaderboard.
### T-017: Chat and Ask panels; loading, empty and error states; works at 360 px width; keyboard reachable.
Verification: full journey on your phone in incognito.

## M5 Sat 26: harden and document
### T-018: Contract tests for every [contract] endpoint against the live URL.
### T-019: README (setup, env names, live link, test accounts), ARCHITECTURE.md, AI usage log.
### T-020: Live load test with 50 and 200 clients; fix what breaks. Move the server to an always-on host (Heroku or Railway).
### T-021 (if time): G2 innings summary.

## M6 Sun 27
### T-022 (if all above works): PWA offline scorecard.
### T-023: Walkthrough rehearsal; final incognito check; **submit by 6 PM**.
