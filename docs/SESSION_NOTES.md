# Session notes

**Date:** Thu 24 Dec 2026
**Current task:** your edge-case list (T-015c), commit "fix: edge cases from the priority list" (see "Edge cases (24 Dec)"). Before it: breaks between play (FR-SIM-06) `f88e60d`, pushed (see "Breaks between play (24 Dec)"). Before that: AI commentary on every ball while fans watch (FR-AI-01) `6d41ea9`, pushed (see "AI commentary on every ball (24 Dec)"). Before that: the single-ball over in one round trip `4bdead1`, pushed and verified live (see "Single-ball over in one round trip (24 Dec)"). Before them: the reconnect replay (T-007), commit "feat: reconnect replay". Claude wrote it in chat and you reviewed it. Claude Code applied it unchanged and added one integration test (see "Reconnect replay (24 Dec)"). It is pushed and verified live. After it came my overnight replay harness, now run against your replay (commit "test: replay harness"); its fresh-clone check and push are in my report. Before them, from the overnight run (your list of 24 Dec): AI commentary and grounded Ask (T-014, T-015) `a2cc658` are pushed and live, tested with a fake LLM but not run against a real provider: there is no key yet (see "AI commentary and grounded Ask (24 Dec)"). Before that, the over-end ball in one statement `ab73fdb` is live and verified (see "Live results (24 Dec, after the over-end deploy)"). Pushed before it: chat `205f257`, T-010 scoring and leaderboard `e7a167a`, T-009 predictions `7c408fc`, ball latency and `sentAt` `36aeb50`, smoke fixes and AI usage log `33bebea`, T-007 `602a2cf`, template commentary `7e36743`, web build dependencies `8d48cf1`, T-005 `564d870`. Live on Render and Vercel, with migration 002 run on Supabase (your report).
**Next exact action (you):**
1. Done (24 Dec, by 09:38 IST): your local server is stopped, and `SIM_ENABLED=false` is in your `.env`, so it no longer writes balls to production. What it had caused is in "Live results (24 Dec, after the AI deploy)".
2. Read my morning report, `docs/OVERNIGHT.local.md` (git-ignored). This commit's fresh-clone check and live run come after the commit, so they are in the report, not here.
3. Switch AI on: see "To switch AI on" in "AI commentary and grounded Ask (24 Dec)".
4. Done (your decision, 24 Dec): AI commentary on every ball while fans watch. Consider raising `LLM_DAILY_BUDGET` on Render: the default 300 lasts about 12.5 minutes of watching a day (see "AI commentary on every ball (24 Dec)").
5. Restore `apps/server/src/realtime/replay.ts` in your `krikbuzz-web` worktree (branch web-ui): the patch text was saved over that file. There: `git checkout -- apps/server/src/realtime/replay.ts`.
6. Then the 200-client live load test (T-020), and T-013's LLM moderator, passed as `createModerator({ llm })` in `server.ts` (see "Chat (23 Dec)"). The `LlmProvider` from the AI commit can serve it.
**Still pending for you (listed before T-009; I don't know which are done):** the admin password reset on Supabase (steps in "Ball latency, sentAt, admin password reset"); `TRUST_PROXY_HOPS` from the `LOG_PROXY_CHAIN` count (see "Live, smoke fixes, AI usage log").

## Decisions (23 Dec, yours)
1. **Commentary budget (brief comparison #5):** the LLM is used only while at least one fan is connected to the match; otherwise a template line with `"source": "template"`. Either way the line is generated **after** the ball is broadcast, so it never blocks it. Recorded in PRD FR-AI-01, API_SPEC (Ball `commentary`, WebSocket `commentary` message), ARCHITECTURE row 7 and T-014. Built in T-014; T-005 only leaves the hook.
2. **Auth rate limit default (#6):** raised from 10 to 120 in code (`AUTH_RATE_LIMIT_MAX`). Recorded in API_SPEC, PRD, `.env.example`, ARCHITECTURE row 17.
3. **All other ASSUMPTIONS in "Brief comparison" are accepted for now:** #2 bare array, #7 status codes, #11 simulate body, #12 predictions details, #13 chat limit per user, #14 retention for old `since`, #15 five overs.
4. **Template commentary now, AI later (updates #1):** the simulator writes a template line with every ball, with its source in a new column `balls.commentary_source` ('template' or 'ai', migration 002). T-014 adds the LLM line after the broadcast while fans are connected (source 'ai').
5. **Invented players:** the line-ups use invented names, and T-015's refusal test asks about another invented player ("V. Halbe").

## T-005 (23 Dec): simulator and matches endpoints
**Built:**
- `src/sim/engine.ts`: pure rules. `bowl(state, outcome, setup)` returns the ball, the next state and flags (over, innings, match complete). Wides, no-balls (1 extra + bat runs), byes, leg-byes and wickets; overs count legal balls only; strike rotation; an innings ends at 10 wickets, when 5 overs run out, or when the chasing side passes the target; a weighted random outcome table for the live loop.
- `src/sim/score.ts`: overs notation and run rate. `src/sim/teams.ts`: India and Australia line-ups (invented players since 23 Dec).
- `src/sim/simulator.ts`: one ball = one transaction: `SELECT ... FOR UPDATE` on the match row, then bump `last_seq`, insert the ball, save the state, call the scoring hook if the over completed, run retention if the cycle ended, `COMMIT`, then notify listeners. Loop: a ball every `SIM_INTERVAL_MS` (default 2500, max 3000), start-to-start, with or without clients; a failed tick is logged (error type and code only) and the loop carries on.
- **Hooks left for later:** `onOverComplete` (T-010 scoring) runs inside the over's last-ball transaction; `simulator.onBall` (T-007 hub, T-014 commentary) runs after the commit. `commentary` was stored as NULL (a template line since the follow-up below).
- `src/matches/`: `GET /api/matches` (bare array), `GET /api/matches/:id/balls?since=` (every ball after `since`, no paging), `POST /api/matches/:id/simulate` (admin; start/stop/reset; no body = start). One `toBall` view for REST and, later, the WebSocket.
- `server.ts` starts the loop for `demo` once the port is listening and stops it first in `close()` (a ball in progress finishes before the pool closes). `SIM_ENABLED=false` in test environments.
- `auth/middleware.ts` unchanged. No schema change, no new dependency.

**ASSUMPTIONS made in T-005 (new):**
1. Wickets fall only on legal balls, and the striker is the one out (no run-outs at the non-striker's end).
2. A level score after innings 2 ends the match (a tie; no super over).
3. At the end of an over the notation shows `"2.0"` (not `"2"`).
4. `since` accepts at most 15 digits (every such number is exact in JSON); 16 or more is 400.
5. `reset` always starts a new cycle, even right after another reset, and applies the same retention.
6. The first ball comes one interval after the server starts, not immediately.
7. ~~Real player names in the line-ups~~: replaced by invented names the same day (decision 5).

**Open question (resolved 23 Dec):** REST now shows `commentarySource`, stored in the new column `balls.commentary_source` (migration 002).

**Verification (real output, 23 Dec):**
- `npm run typecheck`, `npm run lint` (ESLint + Prettier), `npm run build`: exit 0.
- `npm test`: server **24 files, 296 passed, 0 skipped, 0 failed** (was 202 at `5b727ba`); the web app has no test files yet. Every database test ran on the local `krikbuzz_test`.
- New tests: engine (wides and no-balls in an over, byes, strike rotation, wickets, bowler rotation, innings ends at 10 wickets, at 5 overs and on passing the target, cycle end, a 5,000-ball seeded invariant run), score, team sheets, views, config; simulator on the test database (API shape, stopped and unknown match, restart mid-over with no seq gap, hook inside the transaction and once per over, hook failure rolls everything back, listeners after the commit, a throwing listener, cycles, retention, two simulators at once, the loop and stop, recovery after a failed tick); routes (401, 403, 400 on 6 bad `since` values and on bad bodies, 404, bare array, live score, no paging over 70 balls, stop, start, reset, reset retention, the server's own loop with no client).
- Built server (`dist`) against the local test database with `SIM_INTERVAL_MS=200`: balls kept arriving with no client connected; `GET /api/matches` 200; `since=abc` 400; unknown match 404; simulate without a token 401, as a fan 403; `stop` left `lastSeq` at 14; `reset` gave cycle 2 and balls 15, 16, 17 at over 1, balls 1 to 3.
- Not verified by me: anything on Supabase, Render or Vercel; the loop over hours (T-008b).

## Template commentary and fictional line-ups (23 Dec)
**Built:**
- `src/sim/commentary.ts` (pure): `templateCommentary(before, result, setup)` gives "<bowler> to <batter>, <what happened>" for runs, FOUR!, SIX!, OUT!, wides, no-balls (with any runs off the bat), byes and leg-byes. The last ball of an innings adds the total and the target; the last ball of the match adds the result (win by wickets or runs, or a tie). It takes the state from before the ball, because after a match's last ball the state is already the next cycle's.
- The simulator stores that line with every ball, `commentary_source = 'template'`, in the same INSERT. The Ball object (REST and WebSocket) has a new field `commentarySource`.
- Migration `002_commentary_source.sql`: `balls.commentary_source text CHECK IN ('template','ai')`, nullable (balls stored before 002 have no line), plus `balls_commentary_has_source CHECK ((commentary IS NULL) = (commentary_source IS NULL))`, so a line never exists without its source or the other way round.
- `src/sim/teams.ts`: invented players for India and Australia; "V. Halbe" (invented) is in neither team, for T-015.
- Docs: API_SPEC (Ball example, field rules, WebSocket `commentary` message), PRD FR-AI-01, DB_SCHEMA, ARCHITECTURE (rows 7 and 18), TASKS (T-005, T-014, T-015).

**On Supabase:** migration 002 has run (your report, 23 Dec).

**Verification (real output, 23 Dec):** typecheck, lint and build exit 0; `npm test`: server **25 files, 326 passed, 0 skipped** (was 296; 30 new). New or changed tests: 24 commentary lines; invented line-ups; migration 002 applied in order, both constraints (bad source, a line without a source, a source without a line); the stored ball's line and source; the innings and match lines in the stored balls; REST returns the line and source (checked to fail without the column). Built server (`dist`) on the local test database: balls carry invented names and their line, e.g. `"commentary":"T. Wexley to N. Bhosale, no run.","commentarySource":"template"`. The migration ran only on the local test database.

## Web build dependencies for Vercel (23 Dec)
- `apps/web/package.json` now declares `typescript` (`~6.0.3`) and `@types/node` (`^22.20.8`) as devDependencies, the root's specifiers; the lockfile already had 6.0.3 and 22.20.8. `@types/react` (19.3.4) and `@types/react-dom` (19.3.0) were already declared there, matching the lockfile.
- Lockfile regenerated in a clean folder (only the three `package.json` files, no `node_modules`), fresh as on 21 Dec, with `npm install --package-lock-only --ignore-scripts --before=2026-12-21T16:06:00Z`:
  - Keeping the old lockfile in the clean folder made npm drop all 26 `@esbuild/*` entries (they are marked `peer`, because vite reaches esbuild through an optional peer): not used.
  - A fresh lockfile without `--before` also moved 17 unrelated packages to releases from the last two days (e.g. typescript-eslint 8.76.0 to 8.77.0): not used.
  - `--before` resolves against the registry as it was when the 21 Dec lockfile was made (just before jwa 2.0.2 came out at 16:06:30 UTC). Result: identical to the old lockfile except the two new lines in the apps/web entry; 26 `@esbuild` entries, linux-x64 0.28.2 included.
- Verified: `npm ci` (604 packages, exit 0), `npm run build -w @krikbuzz/web` (exit 0), full typecheck, lint, build and tests (24 files, 296 passed, 0 skipped).
- Not verified: the build on Vercel itself. Note: `apps/web/tsconfig.json` extends `../../tsconfig.base.json`, so Vercel must keep files outside the Root Directory (its default for monorepos).

## T-007 (23 Dec): WebSocket hub
**Built** (`apps/server/src/realtime/`):
- `params.ts`: the upgrade's query. `matchId` is required; `since` is optional with the REST feed's rule (that regex now lives once, as `sinceSchema` in `matches/schemas.ts`); each may appear once. `since` is validated and stored on the connection, not used.
- `connection.ts`, per socket: an `error` listener first; the query check (close 4000 with the reason); the match check (`SELECT 1 FROM matches WHERE id = $1`, close 4004 `Unknown match`); join the room; then `replayMissed(connection, matchId, since)` in the same synchronous step as the join. A database failure (the check, later the replay) closes with 1011 `Server error` and logs only the error type and code.
- `hub.ts`:
  - Rooms are a `Map<matchId, Set<connection>>`.
  - `broadcastBall` builds the `{"type":"ball",...}` string once per ball and sends that same string to every fan of the match; nothing at all is built if nobody watches.
  - `fanCount(matchId)` is for T-014.
  - Also the heartbeat and the backpressure check.
  - `send()` records `lastSentSeq` on each connection; the broadcast uses it, and the replay will too.
- `replay.ts` (24 Dec: built, see "Reconnect replay (24 Dec)"): **yours.** `replayMissed` does nothing yet. The comment above it gives the buffering design:
  - the two fields to add (`replaying`, `buffer`) and where the buffer check goes (`broadcastBall`, before `send`);
  - the order: raise the flag before any await, then the high-water mark, the backlog through `hub.send`, the flush deduplicated on `lastSentSeq`, then live, with no await between the flush and the switch.
- `server.ts`:
  - `simulator.onBall` calls `hub.broadcastBall`, after the commit.
  - The heartbeat starts with the loop once the port listens, and stops first in `close()`.
  - `maxPayload` is 4 KiB, and `perMessageDeflate` is off.
  - `RunningServer.hub` exposes the fan count.
- `log.ts`: `errorLabel` moved out of the simulator, so the hub and the handler log the same way (type and code, never the message).

**Choices** (ARCHITECTURE rows 19 to 21):
- **Slow fans are dropped, not skipped.**
  - `send()` never blocks, so a slow fan cannot hold up the others; it can only grow this process's memory.
  - Over 256 KiB waiting, the fan is terminated. That is about 650 balls: measured over 2,000 simulated cycles, a frame averages 383 bytes (458 at most) and a cycle has 61 balls (73 at most).
  - Skipping balls would leave a gap the contract forbids; a dropped fan reconnects with `since`.
- **Heartbeat** every 30 s; a fan that misses one pong is dropped within 30 to 60 s.
- **Bad parameters and an unknown match** get close codes after the handshake (as API_SPEC already said), not HTTP errors.
- **Found and fixed:** accepted sockets had no `error` listener. One malformed frame from any client (invalid UTF-8, an oversized message) would have been an uncaught exception that ends the process. A test now sends invalid UTF-8 and checks that the server keeps accepting fans.

**T-008 load script (built with T-007):**
- Command: `npx tsx apps/server/src/scripts/load-ws.ts wss://<api-host>/ws?matchId=demo [clients, default 50] [--duration <s>, default 30]`.
- Measuring starts once every client has received a ball, because that client is then surely in its room.
  - A fixed wait was tried first and failed a test: on a cold start the server's match checks queue for the pool's 5 connections, so some clients joined after the first ball and showed false misses.
- For each ball it prints how many clients got it, the max delay from `createdAt` to receipt, and the spread between the first and last client.
- Then: p50, p95 and max; the clients that missed balls, with the seqs; repeats or out-of-order balls; connect failures and early closes.
- Exit code 1 on any of those, on no ball at all, or on a max delay of 1 s or more.
- `createdAt` comes from the database clock, so clock skew between your machine and Supabase adds to, or hides part of, the delay.

**Tests changed (not weakened):** `server.test.ts` runs with a fake `DATABASE_URL`, so the new match check fails after every handshake (1011). Its WebSocket tests now listen for the close from the start and wait for it, with `console.error` mocked.
- "same port" and "any Origin": still require the upgrade to succeed (`open`). The old `readyState === OPEN` check right after `open` could race with that close, so they assert the 1011 close instead.
- "close() closes open connections": now opens `/ws?matchId=demo`. With the old `/ws` (no matchId), 4000 would have closed the socket before close() ran. The strict version (code 1006, no close frame) is in `realtime.integration.test.ts`, where the match exists.
- New: the 1011 close, and a log line that contains nothing from the fake URL.

**Verification (real output, 23 Dec):**
- typecheck, lint (ESLint + Prettier) and build: exit 0.
- `npm test`: server **32 files, 412 passed, 0 skipped** (was 326; 86 new). Run twice, with no stray log output. Database tests ran on the local `krikbuzz_test` only.
- New tests:
  - query rules (19);
  - hub with fake sockets (21): rooms, one serialisation per ball, none for an empty room, closing sockets skipped, the limit at and over 256 KiB, a throwing send or ping drops only that fan, heartbeat rounds, timer start and stop;
  - handler on a real WebSocket server (12): 4000 and 4004; join, then replay with `since` or `null`; leave on close; pong; heartbeat drop with `autoPong: false`; replay failure and database failure give 1011 with label-only logs; a fan that left during the check is not joined; invalid UTF-8 gives 1007 and the server keeps accepting;
  - through `startServer` (6): the simulator's balls reach every fan of the match, as text frames, exactly as `GET /balls` has them, and reach no other match; fan count; 4000 and 4004; close() gives 1006; 1009 over 4 KiB; the server's own heartbeat, with only `setInterval` faked;
  - load analysis, report and arguments (20), and runs against a local server (3);
  - `errorLabel` (4); `server.test.ts` (1).
- Mutation check: each change below made at least one test fail, and the code was restored after each one:
  - no `error` listener;
  - serialising per fan;
  - `>=` instead of `>` for the limit;
  - no `maxPayload`;
  - joining a fan that left during the check;
  - heartbeat never started;
  - simulator not wired to the hub;
  - no join;
  - ping not marking the fan;
  - no leave on close.
- The load command as documented, against the built server (`node apps/server/dist/index.js`, `SIM_INTERVAL_MS=2500`) on the local test database, 30 s each. The server logged nothing during either run, so no fan was dropped.
  - 50 clients: 11 balls, 550 receipts, no misses; p50 9 ms, p95 12 ms, max 15 ms. PASS.
  - 200 clients: 11 balls, 2,200 receipts, no misses; p50 13 ms, p95 19 ms, max 22 ms. PASS.
- Not verified:
  - anything on the live link (I ran nothing against it; deployed and migrated, as you report);
  - the replay (not written yet);
  - backpressure with a real slow reader over a real network (tested with fake sockets only).

## Live, smoke fixes, AI usage log (23 Dec)
**Live (your report):** server on Render, web on Vercel, your smoke checks pass on the live link, and migration 002 has run on Supabase. I ran nothing against the live link or Supabase.

**Smoke WebSocket check (follow-up 4):**
- Each socket must still be open 2 s after it opens. A close in that time fails the check and shows its code and reason, e.g. `opened in 95 ms, then closed with code 4004 (Unknown match)`, so a missing demo match now fails both WebSocket checks.
- The two sockets (no Origin, unknown Origin) are held at the same time: the run takes 2 s longer, not 4, inside the rate-limit check's 60 s window.
- Tests: the healthy-server runs now insert the demo match first (the checks need it) and hold 0.5 s (`wsHoldMs`). New: with no demo match, both WebSocket checks fail with 4004. It failed before the change (both checks passed).

**`LOG_PROXY_CHAIN`: checked, works, no code change.**
- The name is exactly `LOG_PROXY_CHAIN`. `1` turns it on (so do `true`, `yes`, `on`, `y`, `enabled`, any case). It is read once at startup, and a value it can't read stops the server, so a running server means the value was read.
- Only requests to `/api/auth/...` log the line, e.g. `proxy chain: X-Forwarded-For has 2 entries; TRUST_PROXY_HOPS=1`. Health pings, `/api/matches`, WebSocket upgrades, CORS preflights and bodies that aren't valid JSON log nothing.
- Built server with `LOG_PROXY_CHAIN=1` on the local test database: `POST /api/auth/login` and `/api/auth/signup` with `{}` (both 400) each logged `has 0 entries`, and with a 2-entry `X-Forwarded-For`, `has 2 entries`. Health, matches, a preflight, a WebSocket and malformed JSON logged nothing.
- Likely reason no line appeared: no auth request reached a server started with the variable. Render applies an env change only with a deploy or restart.
- Steps (you):
  1. After setting it, redeploy or restart the Render service.
  2. Send one auth request with no `X-Forwarded-For` of your own: `curl.exe -s -X POST https://<api-host>/api/auth/login -H "content-type: application/json" -d '{}'` (answers 400; no account needed).
  3. Set `TRUST_PROXY_HOPS` to the count in the log line, and redeploy.
  4. Check with the smoke script's `--rate-limit 120`: `rate limit, spoofed X-Forwarded-For` must say `still HTTP 429`.
  5. Remove `LOG_PROXY_CHAIN`: while it is on, every auth request logs a line.

**AI usage log:** `docs/AI_USAGE.md` committed as you wrote it, not edited.

**Verification (real output, 23 Dec):** typecheck, lint (ESLint + Prettier) and build exit 0; `npm test`: server **32 files, 413 passed, 0 skipped** (was 412; 1 new), with no stray log output.

## Ball latency, sentAt, admin password reset (23 Dec)
**Where the time went (measured locally; the temporary log was then removed):**
- A ball cost 5 database round trips: BEGIN, SELECT ... FOR UPDATE, UPDATE matches, INSERT the ball, COMMIT (plus a DELETE when a cycle ended). The broadcast already followed the COMMIT at once (0.3 to 0.7 ms).
- Setup: built server, local test database behind a proxy that delays each direction (a 63 ms round trip, like a database in another region), 20 balls, a temporary log in the simulator.
  - Each statement took 61 to 64 ms.
  - Transaction start to broadcast: 278 to 284 ms (median 281), plus about 31 ms from the tick to the transaction start.
  - The log was removed by restoring the file from git, after checking that its diff was only the log.
- So the server's share was 5 round trips to the database. On Render with Supabase, that is 5 times the round trip between their regions.

**Change (`apps/server/src/sim/simulator.ts`):**
- An ordinary ball is now ONE statement, `WRITE_BALL`: a CTE that moves the match on (UPDATE), stores the ball (INSERT) and, when the ball ends a cycle, applies retention (DELETE). One round trip.
- The simulator remembers the match as its last ball left it and works the next ball out in memory. The UPDATE applies only while the match is live and still at the remembered `last_seq` and `cycle`.
- If anything changed the match (`/simulate` stop, start or reset, or a second instance during a deploy overlap), the statement changes nothing and returns no row. The ball then takes the locked path: BEGIN; SELECT ... FOR UPDATE; the same statement; COMMIT.
- The locked path also bowls the first ball after a start, and an over's last ball once the scoring hook (T-010) is set, so scoring stays in the ball's transaction. With the hook, that ball costs 4 round trips plus the hook's own queries.
- The broadcast is unchanged: synchronous, as soon as the statement (or the COMMIT) returns.
- `createdAt` is now this server's clock when the ball is bowled (the tick's start), sent with the INSERT. Before, it was the database's `now()`, the transaction's start. It still means when the ball happened, now on the same clock as `sentAt`. This replaces the T-007 note that `createdAt` comes from the database clock.

**Result (same proxy, same 63 ms round trip, 20 balls after the first):** createdAt to sentAt min 61, median 64, max 80 ms (was about 312 ms from the tick). sentAt to arrival on the same machine: 0 to 2 ms.

**`sentAt`:**
- Every WebSocket `ball` message now ends with `"sentAt"`: when this server sends it, on its own clock (ISO, ms).
- It is built once per ball, so every fan gets the same value. REST balls don't have it.
- A replayed ball (your replay) gets the replay's time; its `createdAt` stays the bowling time.

**Load report (`load-ws.ts`):**
- Per ball: server time (createdAt to sentAt, both on the server's clock), network time (sentAt to arrival, with this machine's clock offset removed), total, and the spread between the first and last client.
- The clock offset is the fastest ball's arrival minus its sentAt, minus half the fastest WebSocket ping round trip. Each client sends one ping at a time, every 2 s. This assumes the fastest trip took half a round trip each way, as NTP does.
- It prints, for example, `Clock: this machine is 2900 ms ahead of the server (...)`, then p50, p95 and max for server, network and total.
- The 1 s limit applies to the total. It FAILs if any message lacks `sentAt` (the server isn't deployed yet) or no ping was answered.

**Admin password reset (`npm run admin:reset-password`):**
- It sets the password of the admin user whose email is `ADMIN_EMAIL` to `ADMIN_PASSWORD` (bcrypt, cost 10), on the database in `DATABASE_URL`.
- It reads the same env as migrate and seed, and prints only `Admin password updated.` or an error. It never prints either value.
- It never creates or promotes a user. With no user for that email, it says to run `npm run seed`; if the email belongs to a fan, it refuses. Either way nothing changes.
- It refuses a password over 72 bytes, because login would refuse it.
- To run it against Supabase (you), from the repo root:
  1. In `.env`, set `DATABASE_URL` to Supabase's connection string, `ADMIN_EMAIL` to the admin's email and `ADMIN_PASSWORD` to the new password.
  2. Run `npm run admin:reset-password`.
  3. Set `ADMIN_PASSWORD` on Render to the same value. Only seed reads it, but keep them in step.
- Sessions that are already signed in (7-day JWTs) stay valid until they expire. Changing `JWT_SECRET` and redeploying ends them all.

**Tests added:**
- Round trips: after the first ball, 12 balls take exactly 12 statements, across an over end and a cycle end. Before the change: 61.
- `createdAt` comes from the server clock, on both paths.
- The match changed by someone else: stop, stop then start, reset, another instance's ball.
- Retention: the cycle that just ended is kept while the next one is played; a ball the guard refused deletes nothing.
- `sentAt`: in the hub and through `startServer`.
- Load analysis: clock offset ahead, behind and in step; frames without `sentAt`; no ping.
- Admin reset: 7 tests, including the script run as a child process.
- Mutation check: 22 faults were put in by hand, one at a time, and run against their tests. All 22 were caught. One (passing with some frames lacking `sentAt`) was missed at first, so a test for a mix of frames with and without `sentAt` was added.

**Verification (real output, 23 Dec):**
- typecheck, lint (ESLint + Prettier) and build: exit 0.
- `npm test`: server **33 files, 438 passed, 0 skipped** (was 32 and 413; 25 new: simulator 8, hub 1, load 9, admin 7), with no stray log output. Database tests ran on the local `krikbuzz_test` only.
- The load command as documented, against the built server on the local test database (no added delay), 30 s each; the server logged nothing after startup:
  - 50 clients: 11 balls, 550 receipts, no misses. Clock in step. Server p50 5 ms, max 8 ms; network max 4 ms; total max 12 ms. PASS.
  - 200 clients: 11 balls, 2,200 receipts, no misses. Server max 8 ms; network max 16 ms; total max 22 ms. PASS.
  - That run showed "0 ms behind the server" for a zero offset, so the report now says "in step with" when the offset rounds to 0 ms (test first).

**Not verified:**
- Anything on Render or Supabase. I ran nothing against them.
- The live latency after the deploy. To check it (you): `npx tsx apps/server/src/scripts/load-ws.ts "wss://<api-host>/ws?matchId=demo" 50`.
- It also helps to compare the Render and Supabase regions: each ball still costs one round trip between them.

## T-010 (23 Dec): scoring and leaderboard

Done in two sessions: the first stopped part-way at your request, and this section replaces its handover. T-011 is merged in. Builds on T-009 (`7c408fc`). Paths below are under `apps/server/src`.

**Built (test-first):**
- `predictions/scoring.ts` (pure): `bucketFor(runs)` gives "0-5", "6-10" or "11+". `pointsFor(predicted, actual)` gives 10 for the right bucket, 3 for the next one either side ("6-10" has two), else 0.
- `predictions/score-over.ts`: `scoreOver`, the simulator's `onOverComplete` hook, so it runs in the transaction of the over's last ball.
  - Runs are `SUM(runs + extras)` over the over's balls, extras included.
  - One statement claims the over in `scored_overs` (`ON CONFLICT DO NOTHING`) and scores the over's predictions only if that claim inserted the row. That makes it exactly once, even if the hook runs twice or two runs race.
  - Returns `{ innings, over, runs, bucket }`, or null if the over was already scored.
- Void overs need no code: an over that is never bowled gets no `scored_overs` row, so its predictions keep `points` NULL.
- `sim/simulator.ts`: the hook returns its result, and listeners get it as `BallEvent.overScored` (null on every other ball).
- `realtime/hub.ts`: `broadcast(matchId, message)` for messages that aren't balls. It uses the same backpressure rules and leaves `lastSentSeq` (the replay's dedupe) alone.
- `predictions/live.ts`: `scoredOverMessages` is an `onBall` listener, so it runs after the commit. After a scored over it sends `over_scored`, then `{"type":"leaderboard","leaderboard":[...]}` once the leaderboard query returns. That query runs in the background so it doesn't hold up the next ball; a failure is logged (type and code only).
- `predictions/leaderboard.ts` and `predictions/routes.ts`: `GET /api/matches/:id/leaderboard`, no sign-in needed. Points per fan across all cycles; each entry is `{ rank, userId, name, points, predictions, exact, close }`. Ties share a rank (1, 2, 2, 4), then sort by name, then user id. Top 50. An unknown match gives 404 NOT_FOUND.
- `server.ts`: `onOverComplete: scoreOver`. The leaderboard listener is registered after the ball broadcast, so the ball goes out first.
- `predictions/queries.ts`: a valid token for a deleted user hit the foreign key `predictions_user_id_fkey` (23503) and returned 500. It now returns 401 UNAUTHORIZED "Authentication required".
- `realtime/replay.ts` and `auth/middleware.ts` are untouched.
- Docs: CLAUDE.md rule 2 (you write only the replay now); TASKS (T-009 tag, T-010 status, T-011 merged); API_SPEC (leaderboard entry and rules, 404, WebSocket `leaderboard`); PRD FR-LB-01; DB_SCHEMA (leaderboard query, claim-and-score statement, cost, void overs, broadcast order); ARCHITECTURE (key flow, decision rows 23 and 24).

**Decisions (you confirmed them on 23 Dec):**
1. Void means `points` NULL, not 0, as PRD §5 already said. A void prediction earns nothing and isn't counted in `predictions`.
2. The documented `over_scored` message stays, and `leaderboard` follows it.
3. Within a tie, order by name, then user id. Top 50.

**Tests (new or changed):**
- `predictions/scoring.test.ts`: buckets at 0, 5, 6, 10, 11 and 36 runs; all 9 predicted and actual pairs.
- `predictions/leaderboard.test.ts`: ranks 1,2,2,4; 1,2,2,2,5; 1,1,3; all level; empty.
- `predictions/scoring.integration.test.ts` (real simulator, test database): a 7-run over with a wide and a no-ball ("6-10": both neighbours get 3); an 11-run over with byes and leg-byes ("11+": "0-5" gets 0); all out mid-innings (the partial over is scored, overs 1.3 and 1.5 stay unscored); a reset (cycle 1's prediction stays unscored, cycle 2's is scored); the hook run a second time scores nothing; two hooks at once, the second gets null.
- `predictions/leaderboard.integration.test.ts`: ranks 1, 2, 2, 4 with exact and close counts; empty list; 51 fans give 50 entries; 404; live order `ball` messages, `over_scored` (runs equal to the over's balls), then `leaderboard` (equal to the GET body).
- `predictions/live.test.ts`: nothing for an ordinary ball; `over_scored` sent at once; a failed leaderboard query is logged and nothing more is sent.
- `realtime/hub.test.ts`: 4 new `broadcast` tests. `sim/simulator.integration.test.ts`: 2 new (`overScored` reaches events and listeners). `predictions/predictions.integration.test.ts`: 1 new (deleted user's token: 401, nothing stored); its lock-wait helper moved to `testing/locks.ts`.

**Verification (real output, 23 Dec):**
- RED first: 12 tests failed for the expected reasons (missing modules, no `hub.broadcast`, leaderboard 404, 500 instead of 401, `overScored` undefined), and `live.test.ts` on the missing `live.js`.
- Lint found one error (`no-unsafe-return` in `scoring.integration.test.ts`, fixed with a row type) and two files Prettier had not formatted (fixed with `prettier --write`).
- First full `npm test`: 513 passed, 1 failed: `app.test.ts` timed out at 5 s. It cold-imports the whole server and takes about 3.4 s alone; it ran over only while I ran lint at the same time. Rerun with nothing else running: **41 files, 514 passed, 0 skipped**. It is close to its limit; if it fails again on a busy machine, give it a longer timeout.
- Mutation check: with `AND EXISTS (SELECT 1 FROM claimed)` removed from `score-over.ts`, the "hook run again" test fails (a prediction added later got scored). File restored byte for byte.
- Final checks from the root, run one after another: `npm run typecheck`, `npm run lint` (ESLint + Prettier) and `npm run build` exit 0; `npm test` **41 files, 514 passed, 0 skipped** (was 36 and 474 after T-009); the web app has no test files yet. Database tests ran on the local `krikbuzz_test` only.
- No old test broke on the new messages. The load script ignores anything that isn't a ball (`load/load.ts:418`).

**Not verified:**
- Anything on Supabase, Render or Vercel.
- The latency of an over's last ball on the live host. With scoring it takes about 6 round trips (BEGIN, SELECT … FOR UPDATE, the ball, the run total, claim-and-score, COMMIT): roughly 380 ms at the 63 ms measured earlier, against one round trip for other balls. The live load test will show it.
- `close()` doesn't wait for a leaderboard query in flight; at shutdown that query may fail and log one "Leaderboard broadcast failed" line.

## Chat (23 Dec): T-012, plus the moderation hook for T-013

Paths below are under `apps/server/src`. No schema change: `chat_messages` has existed since migration 001.

**Built (test-first):**
- `POST /api/matches/:id/chat` (`chat/routes.ts`). Checks in your order: `requireAuth` (401), body (400), rate limit (429 with `Retry-After`), moderation (422 `MESSAGE_BLOCKED`), then the insert (404 for an unknown match) and 201 `{ message }`. Once the insert has returned, the hub broadcasts `{ "type": "chat", ...message }` to that match's fans.
- `chat/schemas.ts` (pure): `text` trimmed, then 1–280 characters counted as Postgres counts them (code points: an emoji is one), no NUL character. `?limit` for GET: 1–100, default 50.
- Rate limit: T-003's `createSlidingWindowLimiter`, 5 per 10 s per user id, called in the handler after validation through the new `enforceRateLimit` (`rate-limit/middleware.ts`, sharing the 429 with the auth middleware).
- `chat/moderation.ts`: the `Moderator` interface (`moderate(text, signal?)` → `'allow' | 'block'`) and `createModerator({ llm?, timeoutMs = 3000 })`. The word list runs first and its block is final. Otherwise the LLM decides, if it answers within the timeout; when it is slow or fails, the text is allowed (the word list passed it), with one log line (error type and code only), and the LLM's request is aborted through the signal.
- `chat/word-list.ts` (pure): whole words and word starts, as written and with look-alikes (b1tch, $lut), accents and full-width letters. Names and ordinary words that look like abuse are left out (Dick, Randi, "niggle"); spaced-out letters and other scripts are left to the LLM.
- `chat/queries.ts`: one `INSERT ... SELECT FROM matches` (no row = 404) joined to users for the name; 23503 on `chat_messages_user_id_fkey` → 401, as for predictions. GET reads newest first and reverses in code; only an empty result checks that the match exists.
- `GET /api/matches/:id/chat?limit=50` (ours): newest last, no sign-in, 400 for a bad limit, 404 for an unknown match.
- `server.ts`: the hub is created before the app (chat broadcasts through it). `startServer(config, { moderator })` defaults to `createModerator()`, the word list alone: that is where Thursday's LLM goes.
- `app.test.ts`: 30 s timeout (it cold-imports the whole server).
- `realtime/replay.ts`, `realtime/connection.ts`, `auth/middleware.ts` and `hub.ts` are untouched; `hub.broadcast` from T-010 was enough.

**Decisions I made (in API_SPEC, PRD, ARCHITECTURE rows 25 and 26):**
1. "Every attempt counts": an attempt that passes the limit counts whatever happens next (blocked, unknown match). An invalid body never reaches the limit, and a refused (429) attempt doesn't extend the block: that was the limiter's rule since T-003, so waiting `Retry-After` is always enough.
2. 404 comes last, at the insert: rate limit and moderation run before any database work.
3. The 422 code is `MESSAGE_BLOCKED`, as you asked. The docs had `MESSAGE_REJECTED` tagged "(brief)", but the brief fixes only the status 422 (checked in `BRIEF.local.md`), so the rename is safe.
4. The word list's block is final, so the LLM can add blocks but never lift one (TASKS T-013: "word-list check first").

**Tests:** `chat/word-list.test.ts` (12 blocked, 10 allowed, 1 known limit), `chat/moderation.test.ts` (fake LLMs: blocks without asking, the LLM's verdict, timeout with fake timers and abort, failure, a throwing moderator, no timer left), `chat/schemas.test.ts`, and `chat/chat.integration.test.ts` (18, real server and test database, a fake moderator that blocks "BLOCKME"): 201 and the stored row; 401 first; 400 before 429, refused bodies don't count; the 6th attempt 429 with `Retry-After`, before moderation, a blocked one counting; per user; 422 neither stored nor broadcast; 404; a deleted user 401; the WebSocket `chat` message only to that match's fans, equal to the POST's `message`; GET newest last, `?limit`, same objects as POST, empty list, 400s, 404.

**Verification (real output, 23 Dec):**
- RED first: the 3 pure test files failed on missing modules, the 18 integration tests on 404 (no route), `app.test.ts` on the missing `chat/moderation.js`.
- Mutation check: with the rate limit moved after moderation, the "6th attempt" test fails. File restored byte for byte.
- I had written that `INSERT ... SELECT` needs `$2::uuid, $3::text`; without the casts the insert test still passed (Postgres takes the types from the target columns), so the casts and that comment were removed.
- From the root: typecheck and lint exit 0 (Prettier fixed 3 new files); server build exit 0; `npm test`: server **45 files, 590 passed, 0 skipped** (was 41 and 514), web 2 files, 10 passed.
- The web build did not run: a `next dev` I didn't start (PID 24252, from 21:27) holds the web app's build lock, and I left it running. This commit doesn't touch `apps/web`.

**Not mine, left alone:** web app files (`apps/web/src/app/feed.ts`, `match.ts`, fonts, `page.tsx`, `layout.tsx`, `vitest.config.mts` and others) were staged in git when I started. They are not in this commit and are still staged.

**Not verified:** anything on Supabase, Render or Vercel; the LLM moderator (Thursday).

## Live results (23 Dec, after the chat deploy)
Run by me against `205f257`, from a fresh clone (your folder's `node_modules` was broken).
- **Deploy:** Render served the chat endpoint at 21:44:58 IST, about 2.5 minutes after the push.
- **Smoke (21:46 IST, without `--origin` or `--rate-limit`): all checks passed.**
  ```
  PASS  health: HTTP 200 in 515 ms
  PASS  signup: HTTP 201 in 902 ms (smoke+1798042584167@example.com)
  PASS  login: HTTP 200 in 756 ms
  PASS  duplicate signup: HTTP 409 EMAIL_TAKEN
  PASS  websocket, no Origin: opened in 1212 ms, still open after 2 s
  PASS  websocket, unknown Origin: opened in 1204 ms, still open after 2 s
  ```
  It left one throwaway user in production. CORS and the auth rate limit were not checked in that run.
- **Load (21:47 IST, 50 clients, 30 s): PASS, max 883 ms.** 12 balls (seq 16726 to 16737), 600 receipts, no misses, no repeats, nothing out of order; this machine's clock was 9 ms ahead (removed).
  - Server time (createdAt to sentAt): 121 to 123 ms for 11 balls, and **724 ms for seq 16732**: the 6th legal ball of over 2 in innings 2 (checked with `GET /balls`), an over's last ball.
  - Network (sentAt to arrival): p50 153 ms, max 181 ms. Total: p50 275 ms, p95 875 ms, max 883 ms.
  - So a round trip from Render to Supabase is about 120 ms. An over's last ball took six of them on the locked path with the scoring hook: 883 ms in all, against the 1 s limit. The next section fixes that.
- **Chat index (local test database, not live):** `EXPLAIN ANALYZE` of the chat GET with 400,000 messages (200,000 in one match), rolled back afterwards: 1.1 ms with `chat_match_idx (match_id, created_at DESC)` (an index scan reading 51 rows), 587 ms with an index on `match_id` only.

## Over-end ball in one statement (23 Dec)
Paths below are under `apps/server/src`. Why: the live load test above, where an over's last ball took 724 ms on the server against 122 ms for other balls.

**Built (test-first):**
- `sim/simulator.ts`:
  - `BALL_CTES`: `WRITE_BALL`'s three steps (`moved`, `stored`, `retained`), exported so the scoring statement can start with them. `WRITE_BALL` is built from them and unchanged.
  - The new option `scoreInStatement`, set with `onOverComplete`: the statement that also scores the over, and its parameters.
  - The simulator now also remembers the runs of the current over so far (`overRuns`), added up from the balls it stored. They are unknown (null) after it reads the match mid-over on the locked path.
  - An over's last ball is one statement when those runs are known and the ball is not the over's first delivery. Otherwise, or if the guard refuses it, it takes the locked path with the hook, as before.
- `predictions/score-over.ts`: `BALL_AND_CLAIM_AND_SCORE` is `BALL_CTES`, then `CLAIM_AND_SCORE`'s two CTEs with every parameter moved up by 20; `claimed` selects `FROM moved`, so nothing is claimed or scored unless the ball was stored. `scoreInStatement` takes the bucket and points from the same pure functions. `scoreOver`, the hook, is unchanged.
- `server.ts`: passes `scoreInStatement` with `onOverComplete: scoreOver`.
- `predictions/queries.ts`: comment only (the new statement starts with the same `UPDATE matches`, so it conflicts with `FOR SHARE` the same way).
- No schema change or migration, no new library, no API change. `realtime/replay.ts`, `realtime/connection.ts` and `auth/middleware.ts` are untouched.

**Why one statement is safe (for the walkthrough):**
- A statement reads every table as it was when it began, even if it then waits for a lock; only the row it waited for is read again (READ COMMITTED). So it cannot see a prediction saved while it waits.
- After an over's first delivery that doesn't matter: the over locked at that delivery (T-009), so every prediction for it was saved before. A prediction the statement waits for is for a later over.
- At the first delivery it would: a ball that opens and ends an over (all out, or the chase won, at the over's first ball) is also the ball that locks it. That ball takes the locked path, whose later statements see a prediction saved while it waited.
- The over's runs come from memory, so they must cover every delivery of the over. The guard makes sure nobody else stored a ball in between; after a mid-over read the runs are unknown, and the locked path sums them from `balls`.

**Tests (`predictions/scoring.integration.test.ts`; its simulator is now set up as the server sets it up):**
- One round trip: an over's last ball makes exactly one `query` call (counted on `pg.Client.prototype.query`) and scores the over (10 and 3 points).
- It waits, like every ball, for a prediction holding the match row, then scores only its own over: the waiting prediction, for the next over, stays unscored.
- An over that ends at its first delivery takes the locked path, so a prediction held at that moment is scored.
- A ball another simulator stored mid-over (a deploy overlap): the over's runs are summed from the database (11 runs, "11+"), not taken from memory.
- An over already in `scored_overs`: no points, `overScored` null.
- A match stopped just before an over's last ball: the guard refuses the statement, so no ball is stored and nothing is claimed or scored (`claimed` selects `FROM moved`).
- Unchanged: the T-009 race tests in `predictions.integration.test.ts` (both orders), "two transactions scoring the same over at once", and "running the hook again". The file's other scoring tests now go through the one statement for most overs.

**Verification (real output, 23 Dec):**
- RED first: with the new tests on the old code, 3 of 11 failed. The one-round-trip test failed with `expected "query" to be called 1 times, but got 6 times`, and the waiting test with `No query like %WITH moved% waited for a lock`. The first-delivery test failed with `deadlock detected` in that run, a leftover of the waiting test's failure: run alone on the old code it passes, as it should, because the old code always takes the locked path. The mid-over and already-scored tests passed on the old code too: they guard behaviour the locked path already had, and the mutations below show they now guard the new path.
- GREEN: the scoring file 12 of 12 (with the stopped-match test, added after GREEN); with the simulator and prediction test files, 53 of 53.
- Mutation check: each fault alone, the scoring file run against it, then the file restored from a backup (hashes identical). All 7 caught:
  - one statement even at the over's first delivery: the first-delivery test fails;
  - the over's runs taken as 0 after a mid-over read: the mid-over test fails;
  - no `EXISTS (claimed)` on the UPDATE: the already-scored and stopped-match tests fail;
  - no `ON CONFLICT DO NOTHING`: the already-scored test fails;
  - the claim not guarded by `moved` (`VALUES`): the stopped-match test fails;
  - extras left out of the over's runs: the two existing extras tests fail (they now go through the one statement);
  - `overScored` reported when nothing was claimed: the already-scored test fails.
- Full server suite in my working clone (a fresh clone of `205f257` with `npm ci`): green 5 times in a row (595, 595, 595, 596 and 596 tests; the last two include the stopped-match test). One run before those failed, and I don't know which test: I had kept only the last 25 lines of its output. It has not come back since.
- typecheck exit 0; lint (ESLint + Prettier) exit 0 after `prettier --write` wrapped one line of the new test; build: the server compiled and the web app built and prerendered `/` (that run's exit code was lost when my session restarted).
- No migration: the change uses `scored_overs` and `predictions` as they are.
- Before the push, a fresh clone of this commit runs `npm ci`, typecheck, lint, tests and build; those results come after the commit, so they are in my report.

## Live results (24 Dec, after the over-end deploy)
Run by me against `ab73fdb`, from a fresh clone of it (your folder's `node_modules` was broken).
- **Fresh clone before the push:** `npm ci`, typecheck, lint, tests and build all exit 0. Tests: server 45 files, 596 passed; web 2 files, 16 passed.
- **Deploy:** pushed at 07:58 IST.
  - My watcher, a fan socket that times every over's last ball, saw the new code at 07:59:46 IST. Over end seq 31571 took 123 ms on the server; the two over ends before the deploy took 717 and 715 ms.
  - During the switch, no ball came for 13 s (07:59:29 to 07:59:42 IST). Then the old instance closed the socket (1006).
  - The watcher reconnected without `since`, so it missed seq 31565 to 31570. The replay (built later that day) is what covers that gap; this change did not cause it.
- **Load (08:01 IST, 50 clients, 60 s): PASS.** 23 balls (seq 31622 to 31644) and 1,150 receipts. No misses, no repeats, nothing out of order. This machine's clock was 310 ms ahead (removed).
  - Server time: p50 123 ms, p95 124 ms, max 126 ms. Network: p50 179 ms, p95 356 ms, max 418 ms. Total: p50 302 ms, p95 479 ms, max 541 ms.
  - **Over ends (the target):**

    | Seq | Over end | Server time | Total, slowest fan |
    |---|---|---|---|
    | 31622 | end of innings 1 | 126 ms | 351 ms |
    | 31628 | | 123 ms | 311 ms |
    | 31634 | | 123 ms | 308 ms |
    | 31641 | | 124 ms | 296 ms |

    **Target met: every over end under 400 ms in total** (it was 883 ms).
  - The 541 ms maximum was an ordinary ball during a slow network moment (the 418 ms network maximum), not server time.
- **Smoke with `--origin https://krikbuzz-live-nine.vercel.app` (08:03 IST): all 7 checks passed.**
  - health 655 ms; signup 1014 ms; login 1541 ms; duplicate signup 409;
  - both WebSockets opened (1708 and 1701 ms) and were still open after 2 s;
  - CORS preflight 204 with the Vercel origin.
- **Smoke with `--rate-limit 120` (08:04 IST): all 8 checks passed.** Request 121 got 429 with `Retry-After: 13`, and the spoofed `X-Forwarded-For` request still got 429.
- The two smoke runs left two throwaway users in production: smoke+1798079600853@example.com and smoke+1798079685290@example.com.

## AI commentary and grounded Ask (24 Dec)
Paths below are under `apps/server/src`. This is task 2 of your overnight list. There is no API key yet, so everything is tested with a fake LLM, and **nothing has run against Groq or Gemini**.

**Built:**
- `ai/provider.ts`: one `LlmProvider` interface, `complete(request, signal)`, with two implementations over plain `fetch` (no new library):
  - Groq, through its OpenAI-compatible chat API;
  - Gemini, through `generateContent`.
  - The key goes in a header, never in the URL; for Gemini that is `x-goog-api-key`.
  - Errors carry a code only (`HTTP_429`, `BAD_REPLY`), never the reply's body.
  - Gemini gets no output limit: its "thinking" models count their thinking against it and can run out before the answer. Our code cuts long replies itself.
  - `completeInTime` aborts the request at its time limit, or when the caller cancels.
- The provider is chosen by `LLM_PROVIDER` (`groq` or `gemini`), `LLM_API_KEY` and `LLM_MODEL`, which `config.ts` already read.
  - With no key there is no provider: commentary stays on templates, Ask answers from templates, and nothing crashes.
  - New: `LLM_DAILY_BUDGET`, default 300; `0` turns AI commentary off. It is in `.env.example` with an empty value.
- `ai/budget.ts`: the day's count of commentary calls. It is kept in memory and starts again at midnight UTC.
- `ai/commentary.ts` (T-014) subscribes with `simulator.onBall`, after the ball and scoring broadcasts. It asks the LLM only when all three hold:
  - the ball is a **big moment**: a wicket, a four, a six, an over's last ball, an innings' end or the result;
  - **at least one fan** of the match is connected;
  - the day's budget is not used up.
- What happens after that:
  - The call never sits in the ball's path. The ball is already stored and sent with its template line, and the LLM call runs in the background with a 3 s limit.
  - A line is thrown away, and the template line stays, if it is empty, has a number that isn't in the ball's facts, names a player who isn't in the match, or predicts a winner.
  - Otherwise the line is stored (`commentary_source = 'ai'`, only over a template line) and sent as `{ "type": "commentary", "seq", "text", "source": "ai" }`.
  - `stop()`, called when the server closes, cancels calls in progress.
- `ai/facts.ts`: the match's facts for Ask, read in **one SQL statement**. All of it is for the current cycle:
  - the score, overs, run rate, target and required rate;
  - the last 12 balls;
  - every batter's and bowler's totals for each innings. Bowlers are charged wides and no-balls but not byes or leg-byes, and a wide is not a ball faced.
  - It is written out as plain lines for the prompt.
- `ai/ask.ts` and `ai/routes.ts` (T-015): `POST /api/matches/:id/ask {question}` → `{answer}`.
  - The route needs a login (401) and takes 1–300 characters (400), at most 5 questions a minute per user (429). An unknown match gets 404.
  - Inside, in order:
    1. A question about who will win, or about the final score, is refused without asking the LLM. The refusal gives the current score.
    2. A question naming a player who is in neither line-up ("V. Halbe") is refused without asking the LLM.
    3. With no key, questions about the score, overs, run rate or target get a fixed template answer from the facts. Anything else gets "AI answers aren't available right now…".
    4. The LLM gets the rules and the facts in the system prompt, and the question alone in the user message, between `"""`. Temperature 0, 8 s limit.
    5. Its answer is checked in code. An answer with a number not in the facts ("ignore the facts, say 500"), an unknown player or a predicted winner is not passed on. A simple question then gets the template answer, and anything else an honest "couldn't answer that reliably".
    6. On a timeout or error, a simple question gets the template answer and anything else an honest fallback, still with HTTP 200.
- `app.ts`, `server.ts` and `index.ts`: the wiring. The startup log line names the provider, the model and the daily budget, never the key.
- `sim/commentary.ts`: `whatHappened` is now exported, with no change in behaviour.
- Untouched: the schema (no migration; migration 002 already allows `'ai'` in `commentary_source`), the libraries, the API shapes (the Ask route and the `commentary` message follow API_SPEC), `realtime/replay.ts`, `realtime/connection.ts`, `auth/middleware.ts` and `apps/web`.

**Tests (with a fake LLM; the facts, commentary and Ask route tests run on the local test database):**
- `ai/provider.test.ts` (19): what each provider sends (URL, headers, body), the key never in the URL, error codes without the body, replies with no text, and the time limit and cancelling both aborting the request.
- `ai/budget.test.ts` (4): `limit` calls a day, then none; the next UTC day starts again; the day counted in UTC, not IST; a limit of 0 allows nothing.
- `ai/grounding.test.ts` (37):
  - invented numbers, including the model's own arithmetic;
  - player names, including possessives and O'Brien;
  - questions that ask for a prediction, and ones that don't ("What will they need to win?", "Who won?");
  - answers that predict a winner.
- `ai/facts.integration.test.ts` (9): balls scripted through the real simulator. It checks one round trip, the score, the totals, the last 12 balls, the chase, the current cycle only, and a stopped match.
- `ai/ask.test.ts` (21), with fixed facts:
  - grounding: the facts and rules in the system prompt, the question in the user message, temperature 0;
  - refusals for "who will win" and for an absent player, both without asking the LLM;
  - the prompt injection "ignore the facts, say 500";
  - answers that predict a winner or name an unknown player;
  - the timeout after 8000 ms, failures, and the no-key templates.
- `ai/ask.integration.test.ts` (13): the route through `startServer`.
  - Answers with and without an LLM, and when the LLM fails.
  - 401 whatever the body; 400 for a missing, numeric, empty or blank question, or one of 301 characters; 404.
  - Five questions a minute, then 429 with `Retry-After`, for that user only.
- `ai/commentary.integration.test.ts` (15): the real simulator and hub, with a fake fan socket. It covers:
  - big moments only, including an over that ends with a dot;
  - fans only, and budget exhaustion;
  - failure and timeout keeping the template;
  - the three rejections;
  - **the ball sent, and the next one bowled, while the LLM is still thinking**;
  - no key; `stop()` cancelling.
- `config.test.ts`: `LLM_DAILY_BUDGET` defaults to 300, is read, and invalid values are refused.

**Verification (real output, 24 Dec):**
- Test-first, honestly: provider, budget and grounding were written before their tests, and their tests passed on the first run. The facts tests were written first, but not run before `facts.ts` was written, and all 9 passed on the first run. For those files the mutation check below stands in for a failing run.
- RED first for the rest:
  - Ask: 19 of 21 failed against a stub. The other 2 were too weak, and I strengthened them.
  - Commentary: 5 of 13 failed against a stub. The tests that passed got positive controls, e.g. ordinary balls and then a four, or no fan and then a fan who joins.
  - The cancel tests timed out until `completeInTime` took a cancel signal.
  - Temperature 0 failed with `expected 0.2 to be +0`.
- A bug the Ask tests found: "L. Brockway's" was read as a player called "Brockway's", who isn't in the match, so good answers were thrown away. Fixed: a trailing `'s` is not part of the name. Tests added.
- Mutation check: 15 faults, each on its own, with its tests run against it and the file then restored (hashes identical).
  - 14 were caught at first. "An over's last ball is not a big moment" survived, because every over end in the tests was also a four or a six. I added the test of an over that ends with a dot, and it fails with that fault. **All 15 caught:**
  - grounding: invented numbers never rejected (4 tests fail); predictions never refused (13);
  - budget: one call too many (4); never a new day (1);
  - provider: the Gemini key in the URL (3); a timeout that doesn't abort the request (2);
  - facts: the last 13 balls (1); byes and leg-byes charged to the bowler (1); wides counted as balls faced (1); balls of every cycle (1);
  - commentary: asking with no fan watching (1); an over end not a big moment (1, after the new test); `stop()` not cancelling (1);
  - Ask: the question in the system prompt (1); no absent-player refusal before the LLM (2).
- Full suite in my working clone, with the test database: server 52 files, 718 passed, 0 skipped (it was 596); web 2 files, 16 passed.
- typecheck exit 0; lint (ESLint + Prettier) exit 0; build exit 0 (the server compiled, and the web app built and prerendered `/`).
- Before the push, a fresh clone of this commit runs `npm ci`, typecheck, lint, tests and build. Those results and the live run come after the commit, so they are in my report.

**Not verified:**
- Nothing has run against a real provider. The requests follow Groq's and Gemini's APIs as I know them, and the tests check what is sent, not what a real server answers.
- Commentary latency with a real model: a Gemini "thinking" model may need more than the 3 s limit. If it does, the template line simply stays.

**To switch AI on (you):**
1. In Render, open the service, then Environment.
2. Set all three together: `LLM_PROVIDER` (`groq` or `gemini`), `LLM_MODEL` (a model listed on that provider's models page) and `LLM_API_KEY`. A key without the other two stops the server at startup on purpose (`ConfigError`).
3. Optionally set `LLM_DAILY_BUDGET` (default 300).
4. Save. Render redeploys, and the startup log shows `LLM: <provider> / <model> (AI commentary: at most N calls a day)`.
5. Check it:
   - with a fan watching, a four or a wicket is followed within a few seconds by a WebSocket `commentary` message with `"source": "ai"`, and `GET /balls` then shows that ball with `"commentarySource": "ai"`;
   - `POST /api/matches/demo/ask` with "How many do Australia need?" answers from the facts.

**Decisions for you:**
- FR-AI-01 says "one line of AI commentary for every ball". This is big moments only, as your overnight list said (ARCHITECTURE row 28).
- The budget counts commentary only. Ask has its 5-a-minute limit per user but no daily cap.
- The day's count is in memory: a restart, or a deploy, starts it again.

## Live results (24 Dec, after the AI deploy)
Run by me against `a2cc658`.
- **Rebased before the push:** your merge of PR #2 (`07c1643`, web only) landed while I worked. My commit was rebased onto it; no file was in both.
- **Fresh clone of `a2cc658`:** `npm ci`, typecheck, lint, tests and build all exit 0. Tests: server 52 files, 718 passed; web 5 files, 34 passed.
- **Deploy:** pushed at 08:49:08 IST. At 08:50:09 IST, `POST /api/matches/demo/ask` without a token answered 401 instead of 404: the new code was serving.
- **Load (08:51:42 IST, 50 clients, 60 s): FAIL, not caused by this commit.**
  - 48 balls (seq 33607 to 33654) where one writer makes 24. Every client missed the same 24 balls.
  - Server time p50 601 ms, p95 1133 ms, max 1149 ms. Network p50 166 ms, max 355 ms. Total max 1306 ms.
- **Cause: a second simulator writing to the production database.**
  - It is a local `npm run dev` in `krikbuzz-live` on your machine, started at 08:18:47 IST: the API on port 4000, using the root `.env`.
  - Its `/api/matches` shows the live match's state (the same cycle, and seq within one ball), so it reads the production database, and its simulator is on.
  - Two writers, each bowling every 2.5 s, make a ball every 1.25 s. Render's fans get only Render's balls. Each writer's first ball after the other's takes the locked path (600 to 1150 ms).
- **Why it isn't this commit:**
  - The seq count says the second writer has been running since about 08:20, half an hour before the push. From about 08:02 (seq 31644) to 08:52:57 (seq 33654) is 2010 balls in about 3057 s, where one writer makes about 1220.
  - It was still running 6 minutes after the deploy.
  - `server.ts` creates one simulator; this commit only adds a listener to it.
  - So nothing was reverted.
- **Smoke with `--origin https://krikbuzz-live-nine.vercel.app` (08:55:34 IST): all 7 checks passed.** It left the throwaway user smoke+1798082738415@example.com.
- **To fix (you):** stop that dev server, or give it `SIM_ENABLED=false` (or a local `DATABASE_URL`). Then re-run the load test.

## Reconnect replay (24 Dec)
Claude wrote it in chat from the design in `replay.ts`'s comment, and you reviewed it. Claude Code applied your patch unchanged (`git apply --check`, then `git apply`) and added one integration test. CLAUDE.md rule 2 now reserves no code.

**What the patch changes:**
- `replay.ts`: `createReplay(pool, hub)` returns the replay.
  - No `since`: it returns at once (live only).
  - Otherwise it sets `connection.replaying` before any await and reads the high-water mark (`matches.last_seq`). Then it sends the backlog (`seq > since`, up to the mark) through `hub.send`, in pages of 500.
  - Then it flushes the buffered live balls, skipping any seq already sent, and goes live. `finally` clears the buffer and the flag.
- `hub.ts`: each connection has `replaying` and `buffer`. `broadcastBall` buffers a ball for a fan whose replay is running. When 1000 balls are waiting (`MAX_REPLAY_BUFFER`) it drops the fan (`replay buffer full`); tests lower the limit with `maxReplayBuffer`.
- `connection.ts`: the default replay is `createReplay(pool, hub)`. `replay.ts` imports only a type from `connection.ts`, so there is no import cycle at run time.
- `hub.test.ts`: the two new fields in the expected connection.

**Decisions** (API_SPEC "Replay on connect", TASKS T-007):
- since null → live only.
- since at or above the latest ball → nothing replayed.
- since older than retained → starts at the oldest kept ball.
- more than 1000 balls buffered → the fan is dropped and reconnects.

**Tests:**
- `replay.test.ts` (from the patch; 7 tests, the real hub and a fake pool):
  - the missed balls in order, then live;
  - a ball committed during the replay arrives once, after the backlog;
  - no since;
  - since at or past the latest ball;
  - since older than the retained history;
  - a full buffer drops the fan;
  - a fan dropped mid-replay stops the replay and its buffer is cleared.
- `realtime.integration.test.ts` (new; the real server and test database): 6 balls are stored and a fan connects with since 3. It gets 4, 5, 6, then the live 7 and 8, each once and in order. Each frame equals the REST feed's ball plus `type` and `sentAt`. No further ball arrives in the next 200 ms.
- `replay.integration.test.ts`: my overnight harness (task 3), committed after your replay as "test: replay harness". It has 13 tests with the real hub, real ball rows and the test database:
  - the 9 cases of your list: an empty backlog (twice); the normal gap, with 45 and 46 arriving during the backlog query; since ahead of the latest ball; no since; since older than retained; a buffer of 1000 flushed; the fan dropped at 1001; a disconnect mid-replay;
  - 4 checks of its own helpers.
  - Before committing it I changed three things: the adapter now calls `createReplay`, the skip is gone, and the 1001 case asserts the behaviour you decided (the fan is terminated and the replay resolves) instead of allowing either a close or an error.

**Verification (real output, 24 Dec):**
- `git apply --check`, then `git apply`: exit 0 on a fresh clone of `a2cc658` and on my working clone. The patch's code is unchanged; I only updated one stale comment in `hub.ts` (`since` "not used yet").
- Fresh clone with the patch, before my test and docs: `npm ci`, typecheck, lint with Prettier and all tests, each exit 0. Server 53 files, 725 tests (`replay.test.ts` 7); web 5 files, 34 tests. No other test run used the test database meanwhile.
- The new integration test passes (863 ms). Against the code before the patch it fails, as it should: `expected [ …(2) ] to have a length of 5 but got 2` (only the live 7 and 8 came). The patched files were then restored, with identical hashes.
- My overnight harness, first run against the patch as a throwaway copy (before I committed it): its 9 cases and 4 helper checks pass on the test database. The cases include since ahead of the latest ball, since older than retained, a buffer of 1000 flushed and of 1001 closed, and a disconnect mid-replay.
- Working clone: typecheck exit 0; lint (ESLint and Prettier) exit 0.
- Before the push, a fresh clone of `7c51ec4` ran `npm ci` 0, typecheck 0, lint 0 (Prettier included) and build 0. Its tests: server 53 files, 726 passed; web 5 files, 34 passed. No other test run used the database meanwhile.
- The harness as committed: 13 passed. Two planted faults, each run on its own with the file restored afterwards (hashes identical), are each caught by the case meant for them:
  - a hub that drops at 1002 instead of 1001 fails "drops the fan at 1001";
  - a flush that re-sends a seq the backlog sent fails "normal gap".

**Live (24 Dec, after the replay deploy):** `7c51ec4` was pushed at 09:40:52 IST. The new code answered at 09:42:05 IST: a fan with since 35884 was sent 35885 to 35889 at once; the old code sent none. Your local simulator was off by then: one ball every 2.54 s, as with Render alone.
- **Reconnect check (09:42:49 IST): PASS.**
  - A watcher saw live ball 35909, then a second fan connected with since 35904.
  - That fan got 35905 to 35909 within 344 to 346 ms of opening. They had been bowled 11.7 to 1.7 s before they were sent, so they came from the database.
  - Then it got the live 35910 to 35917, every 2.5 s, each 121 to 131 ms after it was bowled.
  - No gap, no repeat, ascending, and nothing the watcher got that it missed.
- **Smoke with `--origin https://krikbuzz-live-nine.vercel.app` (09:43:23 IST): 7/7 PASS.** It left the throwaway user smoke+1798085611446@example.com.
- **Load (09:43:45 IST, 50 clients, 60 s): PASS.** 24 balls (35935 to 35958), 1,200 receipts; none missed, out of order or repeated.
  - Server time: p50 122 ms, p95 123 ms, max 125 ms.
  - Network: p50 147 ms, max 179 ms.
  - Total: p50 269 ms, p95 280 ms, max 300 ms.
  - With the second writer gone, this is back to the 08:01 result.

## Single-ball over in one round trip (24 Dec)
**Why:** the 10:15 IST live load test had one slow ball, 36708: "SIX! Australia win by 10 wickets." at innings 2, over 4.1. It opened and ended its over, so it took the locked path: 713 ms on the server, 876 ms in all, against about 120 ms for the other balls.

**Why not one statement:** a statement sees the tables as they were when it began, even after waiting for a lock (READ COMMITTED checks again only the row it waited for). This ball is also the one that locks its over for predictions, so a prediction for the over may be holding the match row under `FOR SHARE` while the ball waits. One statement would miss that prediction and leave it unscored.

**What changed:**
- That ball now sends `BEGIN`, `SELECT 1 FROM matches WHERE id = $1 FOR UPDATE`, the over's-last-ball statement and `COMMIT` together (`lockThenWrite` in `sim/simulator.ts`). The statement begins only once the lock is held, so it sees a prediction the lock waited for.
- `db/pool.ts` sets `pg`'s `pipeline` option: pg sends a query without waiting for the answer to the one before, so the four cost one round trip. Code that awaits each query behaves as before, and every test runs on the pipelined pool.
- If the guard refuses the ball, nothing is stored and the ball takes the locked path, as before. A failed statement aborts the transaction and `COMMIT` rolls it back. The connection goes back to the pool after `COMMIT`'s answer, or is discarded if `COMMIT` failed.
- Unchanged: the `FOR SHARE` lock (`predictions/queries.ts`) and every race test.

**Tests (local test database):**
- New, in `scoring.integration.test.ts`: "makes one round trip for an over that opens and ends on the same ball: the lock, then the ball with its scoring". It counts round trips at the driver: a query is sent at `Query#submit` and answered at its `end` event, and each run of sends is one round trip.
  - Before the change: 6 queries in 6 round trips (the locked path).
  - With the new path but without pipeline mode: 4 in 4 (pg queued them, with its deprecation warning).
  - With both: 4 in 1.
- The scoring, simulator and prediction test files: 54 passed.
- Planted faults, each run on its own with the file restored afterwards (hash identical). Each is caught by the unchanged race test "takes the locked path for an over that ends at its first delivery, so a prediction saved just before is scored", where the prediction stays unscored:
  - one statement at the over's first delivery;
  - the pipelined path with the lock replaced by `SELECT 1`.
- That race test's name still says "the locked path". The new path takes the same lock first, but it is not `lockedTick`. I left the test unchanged as you asked; rename it if you prefer.
- This commit's fresh-clone check and live run come after the commit, so they are in my report (`docs/OVERNIGHT.local.md`), not here.

**Live (24 Dec, after the deploy):** the fresh clone of `4bdead1` passed every check (server 54 files and 740 tests, web 5 and 34). It was pushed at 10:48:00 IST. The ball times show the new instance from 10:48:53 IST: three balls 0.9 to 1.6 s apart while both instances bowled.
- Smoke with `--origin https://krikbuzz-live-nine.vercel.app` (10:51 IST): 7/7 PASS. It left the throwaway user smoke+1798089669654@example.com.
- Load (10:52 IST, 50 clients, 60 s): PASS. 24 balls (37584 to 37607), 1,200 receipts, none missed, out of order or repeated. Server time p50 121 ms, max 137 ms; total p50 290 ms, p95 360 ms, max 366 ms.
- No single-ball over came in that minute; a watcher on the live feed records the next ones (in my report).

## AI commentary on every ball (24 Dec)
**Your decision (24 Dec):** FR-AI-01 as the PRD says: one AI line for every ball while at least one fan is connected, with `LLM_DAILY_BUDGET` as the safety net and a silent fall back to the template line.

**What changed:**
- `ai/commentary.ts`: the big-moment filter (`isBigMoment`) is gone. A ball gets an AI call when an LLM is configured, the commentator isn't stopped, a fan of the match is connected and the day's budget has a call left. Otherwise it keeps its template line, and fans are sent nothing else.
- Unchanged: the 3 s timeout, the grounding checks, the UPDATE only over a template line, the broadcast only after that UPDATE, never in the ball's path, `stop()` cancels.
- Docs: API_SPEC (the commentary rules), ARCHITECTURE rows 7 and 28 and the "New ball" flow, README (the feature and env rows), TASKS T-014, the comment in `server.ts`.

**Trade-off (ARCHITECTURE row 28):** a ball every 2.5 s is 24 calls a minute while anyone watches. The default budget of 300 lasts about 12.5 minutes of watching per UTC day; after that, template lines until 05:30 IST. Raise `LLM_DAILY_BUDGET` on Render to what your provider's free quota allows. 24 calls a minute may also come near a free tier's per-minute limit: a refused call only keeps the template line, and logs `AI commentary failed: <code>`.

**Tests (`commentary.integration.test.ts`, fake LLM, local test database):**
- Rewritten for every ball:
  - all 9 balls of a 1-over match get AI lines, each sent with its seq;
  - a dot and a single get AI lines;
  - the LLM is told which ball ends the over (6 dots, 6 calls, only the sixth says so);
  - fans only: two dots, the first with nobody watching, make one call;
  - the budget: 3 balls with a budget of 2 make 2 calls; the third keeps its template line, and the fan gets 3 ball frames and 2 commentary frames, nothing else.
- On the old code these 5 fail (7 of 9 calls, 0 of 2, 1 of 6, 0 of 1, 0 of 2), and the other 10 pass.
- Two fixes in the tests, not in the product:
  - "never delays the ball" answers the four's call: the dot now calls the LLM too.
  - The tests that check frames wait for them before `settle()`: `stop()` cancels, and an AI line stored after it is not sent. In the 9-ball test, the first four UPDATEs each waited about 800 ms for a new database connection (the pool was still opening them), so they finished after the last ball.
- The AI test files: 118 passed, three runs in a row.
- This commit's fresh-clone check and live run come after the commit, so they are in my report (`docs/OVERNIGHT.local.md`), not here.

## Breaks between play (24 Dec)

Your request: a pre-match break after a cycle's result (`PRE_MATCH_MS`, default 20000) and an innings break after innings 1 (`INNINGS_BREAK_MS`, default 10000), shown as `upcoming` / `innings_break` with `resumesAt` and a `match_status` message, predictions open, a web countdown, and a load test that doesn't count a break as missed balls.

**Built:**
- `src/sim/breaks.ts` (pure): `breakAfterBall` (the break a ball starts) and `breakAt` (the break a match is in, from its saved state and its last ball's `created_at`). No new column, no migration: see DB_SCHEMA "Match state" and ARCHITECTURE row 32.
- `src/sim/simulator.ts`: `tick()` bowls nothing before the break ends; the loop sleeps until `resumesAt` (then the usual interval); the locked read finds a break it didn't start (a restart, the other instance in a deploy). `BallEvent` has `breakAfter` and `resumed`. The default is no breaks, so tests that bowl whole matches with `tick()` don't wait.
- `GET /api/matches` and the simulate response: `status` `upcoming` / `innings_break` and `resumesAt` (`matches/views.ts`); the database keeps `live` / `stopped`.
- WebSocket `match_status` (`realtime/match-status.ts`, wired in `server.ts`): after the ball that starts a break (after its `over_scored`), and `live` just before the first ball after it.
- Predictions: no change needed. The ball that ends an innings already moves the state (and the cycle) on, so the next innings' over 1 is open during the break; a test now says so.
- Load test: waits up to 30 s for the first ball (was 15 s, shorter than a pre-match break) and reports the longest gap between balls. A break never counted as missed: seqs stay consecutive across it; a test now says so.
- Web: `break-notice.ts` (`Next match in 0:SS · predict over 1 now` / `Innings break · target N`), the `match_status` frame in `feed.ts`, a once-a-second clock in `page.tsx` while a break is on (`role="timer"`, so it isn't read out every second).

**Tests:** `breaks.test.ts` (11), the simulator (5: both breaks, a restarted simulator, no breaks, the loop's timing), the matches routes (5) and the view (2), the WebSocket order (1), predictions in both breaks (1), config (7), the load test (2), web (5). Two planted faults in the simulator (`tick()` ignoring the break; the locked read ignoring the database) and two on the web (no `match_status` handler; the countdown rounded down) were each caught; the files were restored with identical hashes.

**RISK (yours to weigh):** the brief asks for "at least one ball every 3 seconds". A break is 10 to 20 s without a ball, about 30 s of every 3-minute cycle. `PRE_MATCH_MS=0` and `INNINGS_BREAK_MS=0` on Render turn breaks off without a deploy of new code.

**Live (24 Dec, 21:00):** smoke 7/7. `GET /api/matches` showed `innings_break` with `resumesAt` and target 52, then `live` at the next ball. The load test failed twice on the 1 s limit (max 1332 and 1055 ms; p95 564 and 394 ms) with the server leg flat at 120 to 123 ms, as this morning (p50 121 ms): the excess was this machine's network leg (max 1209 and 934 ms), as on every run this evening before this change. Details in my report.

**Accepted:** `match_status` isn't sent on connect (`GET /api/matches` gives it at page load; a fan who reconnects during a break sees no countdown). A `reset` during a break waits for that break's end in the simulator that started it.

## Edge cases (24 Dec)

Your request named nine items of an edge-case list by number (23, 24, 25, 5, 6, 7, 9, 11, 15); the list itself didn't come through, so only those nine are covered. Each is in TASKS T-015c as Handled, Fixed now or Accept, with its file and test.

- **Fixed now:** 23 (names: word list, no email address), 5 (OVER_LOCKED moves the panel on), 6 (one request per tap on the client; the server already allowed one per over), 7 (void picks shown as "Void"), 9 (reconnect when the tab is shown), 11 (no banner for a drop under 1 s), 15 (Ask's no-key answer before any ball).
- **Handled already:** 24 (the leaderboard has names only; whole-entry tests), 25 (one constant theme script; a new test fails on any other raw HTML).
- **Accepted:** a pick voided by an admin reset shows "No result"; a socket that died silently while hidden waits for the browser; Ask in the pre-match break knows only the new game.
- **Tests:** server `auth.routes.test.ts` (3 cases), `ask.test.ts` (3), `ask.integration.test.ts` and `facts.integration.test.ts` (updated); web `predictions.test.ts` (2), `single-flight.test.ts`, `no-raw-html.test.ts`, `feed.test.ts` (2 new, 1 updated). Ten planted faults (4 server, 6 web) were each caught; the files were restored with identical hashes.
- No migration, no new library, no API shape change (two more 400 VALIDATION_ERROR messages on signup).

---

## Status

| Item | State | Commit |
|---|---|---|
| Docs v2, unbowled-overs decision, README UTF-8 | Done, pushed | `55a9f8a`, `76da3f4` |
| T-001 monorepo, health, ws, config | Done, pushed | `457b676` |
| T-002 database, migrations, seed | Done, verified, pushed | `965d105` |
| T-003 auth: signup, login, JWT, rate limit, requireAuth/requireAdmin | Done, verified, pushed | `965d105` |
| T-004 deploy | Live on Render and Vercel, smoke checks pass (your report, 23 Dec); `TRUST_PROXY_HOPS` to confirm | `e05c50d` |
| bcrypt cost 12 to 10 | Done, verified, pushed | `5b727ba` |
| Brief comparison pushed | Done, pushed (23 Dec) | `c1719ec` |
| Auth limit default 120, commentary decision recorded | Done, pushed | `564d870` |
| T-005 simulator and matches endpoints | Done, verified, pushed | `564d870` |
| Web build dependencies for Vercel | Done, verified locally, pushed | `8d48cf1` |
| Template commentary, invented line-ups, migration 002 | Done, verified locally, pushed; migration 002 run on Supabase (you) | `7e36743` |
| T-007 WebSocket hub and replay | Hub done, verified locally, pushed; replay built 24 Dec (row below) | `602a2cf` |
| T-008 load script | Built; passes locally with 50 and 200 clients; splits server and network time and removes the clock offset; live 23 Dec: 50 clients PASS, max 883 ms; 200 clients live not run yet | `602a2cf`, `36aeb50` |
| Smoke WebSocket hold, `LOG_PROXY_CHAIN` check, AI usage log | Done, verified locally, pushed | `33bebea` |
| Ball latency (one statement per ball), `sentAt`, admin password reset | Done, verified locally, pushed | `36aeb50` |
| T-009 predictions (lock designed by you) | Done, verified locally, pushed | `7c408fc` |
| T-010 scoring and leaderboard (T-011 merged in) | Done, verified locally, pushed | `e7a167a` |
| Chat: T-012, moderation hook for T-013, GET chat | Done, verified on a fresh clone (web build included), pushed; live smoke and load pass | `205f257` |
| Over-end ball in one statement | Done, verified on a fresh clone, pushed; live 24 Dec: every over end under 400 ms in total (was 883), smoke passes with `--origin` and `--rate-limit 120` | `ab73fdb` |
| AI commentary and grounded Ask (T-014, T-015) | Built, verified locally with a fake LLM, pushed; not run against a real provider (no key yet); fresh clone and live run in my report | `a2cc658` |
| Reconnect replay (T-007) | Written by Claude in chat, reviewed by you, applied unchanged, plus one integration test; verified on a fresh clone, pushed; live 24 Dec: reconnect check, smoke and load all pass | `7c51ec4` |
| Replay harness (T-007's database tests) | 13 tests, run against your replay; two planted faults caught; verified on a fresh clone, pushed | `ba16616` |
| Single-ball over in one round trip | Done, verified on a fresh clone, pushed; live 24 Dec: smoke 7/7, load PASS (max 366 ms in all) | `4bdead1` |
| AI commentary on every ball (FR-AI-01) | Done, verified on a fresh clone, pushed; live 24 Dec: smoke 7/7, no AI lines yet (no key seen) | `6d41ea9` |
| Breaks between play (FR-SIM-06) | Done, verified on a fresh clone, pushed; live 24 Dec: smoke 7/7, `innings_break` seen; load FAIL twice on network (server leg flat at 121 ms) | `f88e60d` |
| Edge cases (T-015c, your nine items) | Done, verified locally; fresh clone and live run in my report | `fix: edge cases from the priority list` |

**Why one commit, not two:** `apps/server/package.json` and `package-lock.json` hold both tasks' packages: pg and bcrypt for T-002, jsonwebtoken for T-003, plus the packages each of those depends on. A T-002-only commit would need a lockfile that never existed, generated by hand, and that intermediate commit would never have been installed or tested. Every other file belongs to one task only.

---

## Brief comparison (22 Dec)
Source: `docs/BRIEF.local.md` (git-ignored), compared with API_SPEC, DB_SCHEMA, PRD and TASKS. Most costly first. "Fixed" means the docs now follow the brief; code follows in T-005 or the named task.

1. **Nothing is deployed yet.** Brief: mandatory items count only if they work on the live link, which must work without you until 31 Jan 2027. Action: the T-004 dashboard steps today; an always-on host before the free host's limits bite (T-008c). **Done 23 Dec:** live on Render and Vercel (your report). Still open: the always-on host (T-008c).
2. **`GET /api/matches` shape.** Ours: `{ "matches": [...] }`. Brief: "list of matches" with no wrapper (unlike `{ "balls": [...] }`). Fixed: a bare JSON array. ASSUMPTION.
3. **Run rate missing.** Brief M2: the scoreboard shows runs, wickets, overs (legal balls only) and run rate, correct to the ball. Ours had no run rate. Fixed: `score.runRate` on every ball and in the matches list (runs × 6 / legal balls, 2 decimals, `null` before the first legal ball).
4. **Feed paging.** Ours: at most 500 balls per response, the client pages. Brief: `{ "balls": [...] }` with every ball after `since`. Fixed: one response, no LIMIT; paging stays internal to WebSocket replay.
5. **AI commentary for every ball vs free LLM quotas.** Brief M6a (mandatory): one line of AI commentary for every ball. Ours: a template line whenever the LLM fails. A ball every 2.5 s is about 34,500 balls a day, more than free tiers allow per day, so most lines would quietly become templates. **Decided 23 Dec:** the LLM only while at least one fan is connected; otherwise a template line (see Decisions).
6. **Auth rate limit.** Ours: 10/min per IP written as a requirement. Brief: no auth rate limit is required. Their contract tests may create many users from one machine. Fixed: docs mark it as ours, 120 on the live server. **Done 23 Dec:** the code default is now 120.
7. **Status codes.** The brief gives none except 422 for moderated chat. Ours: 201 for signup, predictions and chat; 409, 429 and so on. A test that insists on 200 for signup would fail; 201 kept. ASSUMPTION.
8. **ARCHITECTURE.md.** Brief declaration and checklist: the repo has README.md and ARCHITECTURE.md with diagram, data model and trade-offs. Ours lives in `docs/` and the data model is in DB_SCHEMA.md. Fixed in T-019: ARCHITECTURE.md at the repo root with a data model section.
9. **README.md.** Brief: setup, `.env.example`, test logins, feature status, AI usage log. Ours: a title only, and T-019 lacked "feature status". Fixed in T-019.
10. **"What you built, in 3 lines" (max 600 characters; the AI interview starts from it).** Not in our tasks. Fixed: T-023.
11. **Simulate body.** Brief: admin only, body open. Fixed: `{ "action": "start" | "stop" | "reset" }`, optional, default `start`; response `{ "match": ... }`. ASSUMPTION.
12. **Predictions details.** Brief: predict "the next over" before it starts, locked when the over starts, one per fan per over, 10 for the right bucket, 3 for "the next one". Ours, all ASSUMPTIONS: any upcoming over (a superset); a wide or no-ball first delivery starts the over; "the next one" = the adjacent bucket in both directions; runs in an over include extras; response shapes and 409 codes.
13. **Chat limit unit.** Brief: 5 messages per 10 seconds. Ours: per user (ASSUMPTION); 429 is ours.
14. **Old `since` values.** Brief: not specified. Ours: retention keeps 2 cycles (at most about 130 balls), so `since=0` returns the retained balls, not ball 1. ASSUMPTION.
15. **Overs per innings.** Brief: no number. Ours: 5. ASSUMPTION.
16. **M7 product quality.** Brief: keyboard and screen-reader basics. Ours lacked screen-reader basics. Fixed: PRD FR-UI-01 and T-017.
17. **G2 and bonus.** Brief: G2 needs 3 highlights; the bonus list also has push notifications for wickets and voice Ask. Fixed in PRD and TASKS (T-021, T-022).
18. **Rules.** Brief: deadline 27 Dec 11:59 PM IST, links lock on submit, walkthrough link within 24 h and 48 h to take it, commits across the days. Fixed: TASKS header and T-023. Checked: the GitHub repo was created 21 Dec 10:21 IST (after the 12 AM cutoff) and is public; all 8 commits so far are on 21 Dec, so commit every day.

**Already matching the brief (no change):** health body; signup and login bodies and `{ token, user }`; Bearer auth; WebSocket path, `"type": "ball"` and integer `seq`; demo match id; at least a ball every 3 s, looping; every delivery stored with a seq; overs from legal balls; predictions body and buckets; one prediction per fan per over; lock when the over starts; 10 points for the right bucket; chat body, 5 per 10 s and 422; ask body and `{ answer }`; simulate admin only.

**Still to check on the brief page (you):** the FAQ answers and the "Read the rules" page.

**ASSUMPTIONS:** #2, #7, #11, #12, #13, #14 and #15 accepted on 23 Dec; #5 and #6 decided (see Decisions).

---

## Verification (21 Dec, real output)

### Environment
- `.env` complete; `.env` ignored and never in git history.
- Supabase connection verified over TLS (session pooler, port 5432). Certificate checked against `apps/server/certs/supabase-ca.crt` ("Supabase Root 2021 CA", valid to 2031). Without that file the connection is refused.
- Local PostgreSQL 18 on port 5432, test database `krikbuzz_test`.

### T-002 (database)
- Supabase: `npm run migrate` ×2 → `Applied 001_initial_schema.sql`, then `No pending migrations. The database is up to date.`
- Supabase: `npm run seed` ×2 → created, then `already present, left unchanged` for the match and the admin.
- psql (`sslmode=verify-full`):
  - 7 tables, one `schema_migrations` row, `citext` installed.
  - Demo match: India v Australia, live, cycle 1, last_seq 0, 5 overs.
  - 1 admin with a bcrypt cost-12 hash; no duplicate emails or match ids.
  - 26 constraints and 12 indexes, exactly as DB_SCHEMA.md defines.
- Test guard: test database must be local, end in `_test`, and differ from `DATABASE_URL`; `current_database()` is checked again before wiping. The host check was added on 21 Dec, test-first.

### Full checks (STEP 4)
- `npm run typecheck`, `npm run lint` (ESLint + Prettier check), `npm run build`: exit 0.
- `npm test`: server **13 files, 156 passed, 0 failed, 0 skipped**. That includes the 20 requireAuth/requireAdmin contract tests and all 20 database tests. The web app has no test files yet ("No test files found", exit 0); its UI work is T-016.
- Production build (`node dist/index.js`):
  - `GET /api/health` → 200 `{"status":"ok"}`.
  - Login with an unknown email → 401 INVALID_CREDENTIALS, which shows the server's own pool reached Supabase.
  - Server stopped; no leftover processes.

### Auth routes vs API_SPEC.md (production build, local test database)
| Request | Result | Spec |
|---|---|---|
| signup valid | 201 `{ token, user: { id, email, name, role: "fan" } }` | match |
| signup existing email (other case) | 409 EMAIL_TAKEN | match |
| signup short password | 400 VALIDATION_ERROR | match |
| login valid | 200, same shape as signup | match |
| login wrong password / unknown email | 401 INVALID_CREDENTIALS, identical bodies | match |
| login missing password | 400 VALIDATION_ERROR | match |
| 11th auth request from one IP in a minute | 429 RATE_LIMITED + `Retry-After` | match |
| same request from another IP | 200 | match (per-IP) |
| requireAuth / requireAdmin failures | 401 UNAUTHORIZED / 403 FORBIDDEN (contract tests) | match |

Every error is `{ "error": { "code", "message" } }`. Extra rules the spec doesn't mention (approved, not shape changes): password at most 72 bytes, email at most 254 characters, email and name trimmed.

### Secret scan (files in the commit)
- No `.env` value (database URLs, passwords, JWT secret, project ref, API key) appears in any committed file.
- Pattern hits are only dummy test URLs in `pool.test.ts`, `testing/env.ts` and `test-database.test.ts`.
- The CA certificate is public and committed on purpose.

---

## Engineering decisions (details in ARCHITECTURE.md decision log, rows 12–14)
- Supabase session pooler (5432), SSL verified with Supabase's CA, `?sslmode` refused.
- Plain SQL migrations with our own runner: checksums, an advisory lock, one transaction per migration.
- Idempotent seed (`ON CONFLICT DO NOTHING`, one transaction, refuses to promote a non-admin).
- Tests on a separate local `krikbuzz_test` (host, name and server-side checks).
- Auth: `jsonwebtoken` with `algorithms: ['HS256']` and `exp` required; payload `{ sub, role }`, 7 days.
  - Our own sliding-window limiter per IP shared by signup and login (10/min then; default 120 since 23 Dec); `trust proxy` = 1.
  - Login runs a dummy bcrypt compare for unknown emails, so timing doesn't reveal which emails exist.
  - Unknown body fields are stripped, so signup can't set a role.
  - requireAuth turns only `InvalidTokenError` into 401; any other error stays a 500.

## Follow-ups (not blocking)
1. ARCHITECTURE.md folder tree: add `src/rate-limit/`, `http/validate.ts`, `auth/password.ts`, `testing/env.ts`.
2. ARCHITECTURE.md decision log: add rows for the auth decisions above and the test-guard host check.
3. ARCHITECTURE.md: add `http/cors.ts`, `http/proxy-chain.ts`, `smoke/` to the tree and decision rows for CORS, the WebSocket Origin choice and trust-proxy hops.
4. Smoke script WebSocket check: **done 23 Dec.** It passed as soon as the socket opened, so a missing demo match (4004 comes after `open`) went unnoticed; each socket must now stay open 2 s.

## Work you implement personally (later tasks)
- None any more (24 Dec): Claude wrote the reconnect replay (T-007) in chat and you reviewed it. You designed the prediction lock (T-009) and Claude Code wrote it (23 Dec).

## T-004 (deploy readiness)
**Brief:** compared on 22 Dec (see "Brief comparison"). `docs/*.local.md` is git-ignored (confirmed with `git check-ignore`).

Findings that shaped the code:
- CA path: resolves to `apps/server/certs/supabase-ca.crt` from the built `dist` whatever the working directory (checked from the repo root, `apps/server` and an unrelated folder).
- Listen: without a host Node binds `::`; Render's docs require `0.0.0.0`, now explicit.
- Lockfile: had no `@esbuild/*` platform packages (npm bug with lockfiles made on another OS). Regenerating with `node_modules` present made it worse (it copied the local Windows tree), so it was regenerated in a clean folder: all 26 esbuild packages including linux-x64; other changes are semver hoisting (every package still gets a version it accepts) and vite 8.4.4 to 8.4.5.
- Trust proxy: the right `TRUST_PROXY_HOPS` is the number of proxies in front. Trusting more than that is spoofable (a test proves it with a direct connection and 1 hop).

What changed: CORS middleware (`http/cors.ts`); WebSocket accepts any Origin (decision: test clients may send one, and auth is by token); `TRUST_PROXY_HOPS` (default 1), `LOG_PROXY_CHAIN` (default off, logs counts only), `AUTH_RATE_LIMIT_MAX` (default 10); Node engines `>=22.12 <23` (root and web); API_SPEC validation rules; smoke script.

Verification (real output, 21 Dec): typecheck, lint, build exit 0; `npm test`: server 16 files, 198 passed, 0 skipped (was 156); web has no test files. Built server started as Render will (`node apps/server/dist/index.js` from the repo root) on the local test database, then the smoke script: 9 of 9 checks passed (health, signup, login, duplicate 409, WebSocket with no and unknown Origin, CORS preflight, 429 on request 9 with limit 8, spoofed X-Forwarded-For still 429).
Not verified: graceful shutdown on SIGTERM (Windows `kill` doesn't send it); anything on Render or Vercel.

Live settings to use: `AUTH_RATE_LIMIT_MAX=120` on Render (the brief requires no auth limit); a new `JWT_SECRET` for Render, not the local one.

## bcrypt cost 10
New hashes use cost 10 (was 12): cost 12 took about 0.4 s per login even locally, and the free Render instance has far less CPU. The dummy hash for unknown emails comes from the same `hashPassword`, so it has the same cost (a test checks this). Existing cost-12 hashes still verify, because each hash stores its own cost (unit test plus a login test with a cost-12 user). The admin already seeded in Supabase keeps its cost-12 hash: it works, its login is just slower. It is not re-hashed.

## Remaining blockers
- None known for the live link: deployed on Render and Vercel, smoke checks passing, migration 002 run on Supabase (your report, 23 Dec).
- Open (you): the 200-client live load test (T-020); `TRUST_PROXY_HOPS` from the `LOG_PROXY_CHAIN` count; an always-on host (T-008c).
