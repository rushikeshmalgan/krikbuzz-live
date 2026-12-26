# AI usage log

How I used AI tools to build Krikbuzz Live, day by day. The brief allows any AI tool as long as I understand every line I ship; this log records what each tool did and what I checked myself.

## Tools

| Tool | Used for |
|---|---|
| **Claude Code** (VS Code, Claude Opus) | Writing most of the code, tests, migrations and docs, one task at a time from `docs/TASKS.md` |
| **Claude** (chat) | Planning, reviewing Claude Code's reports, writing the prompts I gave Claude Code, deploy help, walkthrough practice |

## How I worked

- I wrote the spec pack first (PRD, API spec, DB schema, architecture, tasks) with Claude's help, then built one task at a time.
- Each task was built test-first by Claude Code. I read its report, checked test counts and decisions, and only then approved the commit and push.
- Design decisions were mine: 1-based overs, 5 overs per innings, a `cycle` column for the looping match, seq that never resets, over scoring in the same transaction as the over's last ball, and retention of 2 cycles (24 hours since 25 Dec).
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

## What I'd tell a reviewer

<!-- Fill in on Saturday, in your own words: what AI did well, where you had to correct it, and what you'd do differently. -->