# AI usage log

How I used AI tools to build Krikbuzz Live, day by day. The brief allows any AI tool as long as I understand every line I ship; this log records what each tool did and what I checked myself.

## Tools

| Tool | Used for |
|---|---|
| **Claude Code** (VS Code, Claude Opus) | Writing most of the code, tests, migrations and docs, one task at a time from `docs/TASKS.md` |
| **Claude** (chat) | Planning, reviewing Claude Code's reports, writing the prompts I gave Claude Code, deploy help, walkthrough practice |
| **Codex** | The web UI redesign on its own branch (`ui-redesign`, PR #6), which Claude Code reviewed and merged into main on 26 Dec |

## How I worked

- I wrote the spec pack first (PRD, API spec, DB schema, architecture, tasks) with Claude's help, then built one task at a time.
- Each task was built test-first by Claude Code. I read its report, checked test counts and decisions, and only then approved the commit and push.
- Design decisions were mine: 1-based overs, 5 overs per innings, a `cycle` column for the looping match, seq that never resets, over scoring in the same transaction as the over's last ball, and retention of 2 cycles (24 hours since 25 Dec, 3 hours since 26 Dec).
- I designed the FOR SHARE lock; Claude Code wrote it and its race tests; I reviewed them.
- Secrets never go in the repo. A secret scan is part of every commit check.

## Log

### 21 Dec (Mon)
- Spec pack v2 written and reviewed with Claude; T-001 monorepo, health endpoint, WebSocket upgrade and config validation built by Claude Code.
- T-002 database, migrations and seed, and T-003 auth built by Claude Code (136, then 156 tests).
- JWT middleware (`requireAuth`, `requireAdmin`): written with Claude's help in chat after I worked through the skeleton. I reviewed it line by line: the Bearer parsing edge cases, why only `InvalidTokenError` becomes a 401, and why demoted admins keep access until their token expires.
- T-004 deploy readiness: CORS, trust-proxy setting, configurable auth rate limit, Linux-safe lockfile, smoke script. Lowered bcrypt cost from 12 to 10 for the small free host.

### 22 Dec (Tue)
- Saved the official brief locally and had Claude Code compare it with our spec; aligned API_SPEC, PRD, DB_SCHEMA and TASKS with the official contract.

### 23 Dec (Wed)
- Deployed: server on Render, web app on Vercel, database on Supabase. All smoke checks pass on the live link.
- T-005 simulator and matches endpoints built by Claude Code (296 tests). I checked the live data for correct overs, run rate, targets and strike rotation.
- Switched the line-ups to invented players, so the app never shows made-up performances for real cricketers; added template commentary on every ball.
- <!-- add: WebSocket hub -->

### 24 Dec (Thu)
- Reconnect replay (replay.ts, hub buffering): written by Claude in chat from the design in the replay.ts comment; I reviewed it and applied it.

### 25 Dec (Fri)
_Facts recorded by Claude Code from its own checks; reword them in your own voice._
- Built by Claude Code, test-first: one shared LLM limit for commentary, Ask and the chat check; AI commentary in batches of 3 to 5 balls per call (4 to 5 since 26 Dec); balls kept 24 hours instead of 2 cycles (3 hours since 26 Dec), with a paced reconnect replay that says `"gap": true` when older balls are gone; a contract suite of 30 tests for the brief's 11 interfaces; an accessibility pass; voice Ask (the bonus); later that night, the admin bar (Start, Stop, Reset).
- Each change was also checked by planting faults in the code and confirming a test caught every one: batching 13 of 13, retention 9 of 9, contract suite 23 of 23.
- The accessibility pass and voice Ask were checked in headless Chrome against a local server, with the microphone simulated. That check found one bug, fixed before the commit: the "Microphone blocked" message disappeared at once. The admin bar was checked the same way (21 checks), with the confirm dialogs answered by the script.
- Live after the night's first deploy: smoke test 7 of 7; 50 clients got every ball once and in order, at most 313 ms. Live AI check: the live server answered as it does without an LLM (every ball kept its template line; open Ask questions were told AI answers aren't available), while the exact Ask answers, the refusal to predict a winner and chat moderation worked without it.

### 26 Dec (Sat)
_Facts recorded by Claude Code from its own checks; reword them in your own voice._
- Codex's UI redesign (branch `ui-redesign`, PR #6) was reviewed and merged into main by Claude Code, keeping both sides: the redesign plus main's admin bar, Ask styles, voice button and accessibility pass. The viewer count, which the redesign had dropped, was restored in its live mark ("● LIVE · 12"). One redesign commit was left out: it hid a server-side count problem in the page instead of fixing it.
- Built by Claude Code, test-first: balls kept 3 hours instead of 24 (`since=0` went from 20,380 balls and 7.5 MB to about 4,300 balls and 1.6 MB, measured live); commentary batches of 4 to 5 balls a call, so the day's AI share lasts longer; GET /leaderboard from memory until the next scored over; the LLM daily budget resetting at midnight Los Angeles time (13:30 IST), when Gemini's own quota resets.
- The reconnect off-by-one: the banner said "Caught up on 1 delivery" when nothing was missed. A failing test came first (reconnecting with `since` = the latest ball must report 0; with the latest minus 3, it must report 3). The cause: after an empty replay, the server flushed a buffered copy of the fan's own last ball and counted it. Fixed in `realtime/replay.ts`, then checked live with short and long drops of the page's socket.
- Innings and result cards: breaks are 0 (the brief wants a ball at least every 3 s), so innings and match ends went unnoticed. A card now shows for 10 s ("Innings over · …", "… won by … · next match starting"), with tests for when it shows and when it must not (a fresh page load in mid-innings). Checked against a local server and then live, in both themes at 360 and 1440 px.
- Every push: checks on a clean clone (server 987 tests and web 115 by the evening), the Render switch confirmed, a live smoke test, and a 50-client load test (every ball to every client, at most about 420 ms).
- What I reviewed and decided myself _(drafted by Claude Code from my instructions that day; check and reword)_:
  - I asked for the reconnect bug to be shown by a failing test before any fix, with the two cases above, then read the fix and approved it.
  - I kept the breaks at 0 for the brief's ball every 3 s and chose cards to mark innings and match ends instead; I set their text, the 10 s, and that they must never block Predict, Chat or Ask.
  - I set the morning's list: 3 hours of retention, batches of 4 to 5, the leaderboard cache and the Los Angeles budget day.
  - I made it a rule that live checks never post chat or predictions to production, so the graders see no test traffic.
  - The README keeps the admin login for the graders; I rotate it after grading.

## What I'd tell a reviewer

<!-- Fill in on Saturday, in your own words: what AI did well, where you had to correct it, and what you'd do differently. -->