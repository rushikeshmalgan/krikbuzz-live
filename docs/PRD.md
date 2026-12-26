# Krikbuzz Live: PRD

> **Source of truth:** the AccioJob Round 2 brief (`docs/BRIEF.local.md`, git-ignored). If anything here disagrees with the brief, the brief wins: fix this file. The brief's own IDs (M1–M7, G1–G2) are shown next to the FR IDs.
>
> **Status (v3, 22 Dec):** compared with the brief. Values marked **ASSUMPTION** are our own decisions where the brief is silent or ambiguous; they give way if the brief page (FAQ, rules) says otherwise.

## 1. Overview
A real-time cricket match centre. Fans follow a simulated live match ball by ball, predict the runs in each over, chat, and ask an AI questions about the match. The AI answers only from real match data.

## 2. Goals and non-goals
**Goals (scored, brief points):** auth and roles (10), live feed and data model (12), realtime fan-out to 50 clients within 1 s with reconnect replay (20), predictions and leaderboard (15), rate-limited moderated chat (10), grounded AI (18), engineering: contract tests, unit tests, docs, commits, UX (15). Bonus up to +30, total capped at 100. **Mandatory items count only if they work on the live link**, which must work in incognito, without the author, until 31 Jan 2027.

**Non-goals:** real cricket data feeds, payments, native apps, multiple real matches, admin UI beyond a small Start / Stop / Reset bar on the Live tab (added 25 Dec).

## 3. Users
| User | Wants |
|---|---|
| Fan (signed in) | Watch the score live, predict overs, chat, ask questions, climb the leaderboard |
| Visitor (signed out) | See the live score and feed (read-only) |
| Admin | Start or reset the simulator |
| Evaluator (tests + AI walkthrough) | Exact contract, fast realtime, honest AI, explainable code |

## 4. Functional requirements

### Auth
- **FR-AUTH-01** Sign up with email, password and name. Returns a token and the user.
  - Given a new email, When POST /api/auth/signup, Then 201 with `{token, user}` and no password hash in `user`.
  - Given an existing email, Then 409 `EMAIL_TAKEN`.
  - Given an invalid email, a password under 8 characters or a missing name, Then 400 `VALIDATION_ERROR`.
- **FR-AUTH-02** Log in with email and password. Returns a token and the user.
  - Wrong email or password → 401 `INVALID_CREDENTIALS` (the same message for both).
- **FR-AUTH-03** Protected routes need `Authorization: Bearer <token>`. Missing or invalid → 401. Wrong role → 403.
- **FR-AUTH-04** Users have role `fan` or `admin`. Admin is set by seed or env, never by signup.
- **FR-AUTH-05** (ours; the brief requires no auth rate limit) Signup and login are limited per IP to `AUTH_RATE_LIMIT_MAX` requests per minute (default 120 since 23 Dec, so test suites aren't blocked even if the variable is forgotten). Over the limit → 429 `RATE_LIMITED`.

### Matches and live feed
- **FR-MATCH-01** GET /api/matches returns the list of matches as a JSON array (ASSUMPTION: the brief says "list of matches"), including `demo`. Match status is `live` or `stopped` (the admin's switch), and during a break `upcoming` or `innings_break` (FR-SIM-06).
- **FR-SIM-01** (brief) The simulator produces at least one ball every 3 seconds for match `demo` (2.5 s by default), looping forever (a new cycle starts when the match ends), whether or not anyone is connected. Each innings has 5 overs (ASSUMPTION: the brief doesn't give a number).
- **FR-SIM-02** Every ball has an integer `seq`, strictly increasing per match and **never reset or reused**, even across cycles, resets and server restarts.
- **FR-SIM-03** After a server restart, the simulator continues from the last stored state.
- **FR-SIM-04** Overs are numbered from 1 and count legal balls only. Wides and no-balls add extras but do not advance the ball count.
- **FR-SIM-05** POST /api/matches/:id/simulate (admin only) starts, stops or resets the simulator. Reset starts a new cycle from innings 1, over 1; seq is not reset, and earlier predictions keep their original cycle.
- **FR-SIM-06** (24 Dec, the author's decision) Breaks: after a cycle's result the new cycle's first ball comes `PRE_MATCH_MS` later, and after innings 1 innings 2's first ball comes `INNINGS_BREAK_MS` later (both 0 = no break by default since 25 Dec; 20 s and 10 s before). During a break the match status is `upcoming` / `innings_break` with `resumesAt` (GET /api/matches and a WebSocket `match_status` message), and predictions for the coming overs are open. The ball interval in play is unchanged (FR-SIM-01). The web app counts down: "Next match in 0:SS · predict over 1 now" / "Innings break · target N". RISK, settled 25 Dec: the brief's "at least one ball every 3 seconds" has no exception for breaks, so both now default to 0 (off); a deployment can still set them.
- **FR-FEED-01** (brief M2) GET /api/matches/:id/balls?since=<seq> returns **every** ball with `seq > since`, in ascending order, in one response (no paging). Every delivery, wides and no-balls included, is stored with its own seq.
- **FR-FEED-02** (brief M2) The scoreboard shows runs, wickets, overs (**legal balls only**) and run rate, correct to the ball: every ball carries the score after it, and the matches list carries the current score. Run rate = runs × 6 / legal balls, 2 decimals.

### Realtime
- **FR-RT-01** (brief M3) WebSocket at `/ws?matchId=<id>&since=<seq>`. Each new ball is pushed as a message with `"type":"ball"` and its `seq`.
- **FR-RT-02** On connect with `since`, the client first receives every missed **retained** ball (seq > since), then live balls. No gaps, no duplicates, ascending order. If `since` is older than the oldest retained ball, replay starts at the oldest retained ball; that historical gap is allowed, and since 25 Dec `replay_done` reports it (`"gap": true`) so the client reloads its snapshot.
- **FR-RT-03** 50 concurrent clients each receive a new ball within 1 second of it being created (tested on the live link).
- **FR-RT-04** The server pings clients and drops dead connections.

### Predictions
- **FR-PRED-01** (brief M4) A signed-in fan predicts the runs bucket (`0-5`, `6-10`, `11+`) for an over by innings and over number (1-based). The brief describes predicting "the next over" before it starts; we accept any upcoming over (ASSUMPTION: a superset).
- **FR-PRED-02** One prediction per fan per over per cycle. A second one → 409 `ALREADY_PREDICTED`.
- **FR-PRED-03** Predictions lock when the over starts, i.e. when its first delivery is bowled, **legal or illegal** (ASSUMPTION: a wide or no-ball first delivery locks it too). Late → 409 `OVER_LOCKED`. Overs in the past or in a finished innings are locked too. Any valid upcoming over can be predicted, including the next over before its first delivery.
- **FR-PRED-04** When an over completes (6 legal balls), each prediction is scored: exact bucket 10 points (brief), adjacent bucket 3 points (ASSUMPTION: the brief's "3 for the next one" read as the adjacent bucket, both directions), otherwise 0. Adjacent: `0-5`↔`6-10`, `6-10`↔`11+`. Runs in the over include extras (ASSUMPTION). If an innings ends mid-over (all out), that **partial over is scored** with the runs so far.
- **FR-PRED-05** Scoring happens exactly once per over, even if the server restarts mid-way. It is saved in the same transaction as the ball that ends the over.
- **FR-LB-01** GET /api/matches/:id/leaderboard returns fans ranked by total points **across all cycles** (points accumulate across match loops), top 50. Fans level on points share a rank (1, 2, 2, 4) and are listed by name, then user id. Each entry also counts the fan's exact (10-point) and close (3-point) predictions. The leaderboard is also pushed on the WebSocket after each scored over.

### Chat
- **FR-CHAT-01** (brief M5) A signed-in fan posts a message (1–280 chars). It's stored and broadcast to everyone on the match's WebSocket as `"type":"chat"`.
- **FR-CHAT-02** At most 5 messages per 10 seconds (brief) per user (ASSUMPTION). The 6th → 429 `RATE_LIMITED` with `Retry-After` (ours). Every attempt that passes the body check counts, including one that moderation then blocks.
- **FR-CHAT-03** AI moderation (brief): abusive messages are rejected with HTTP 422 (brief) and the code `MESSAGE_BLOCKED` (ours), and are not stored or broadcast. A local word list always runs first; the LLM check (T-013) follows with a 3 s timeout, and if the LLM is slow or down, the word list's answer stands.
- **FR-CHAT-04** (ours) GET /api/matches/:id/chat returns the match's recent messages, newest last (`limit`, default 50, at most 100), for the chat panel.

### AI
- **FR-AI-01** (brief M6a) **One line of AI commentary for every ball**, generated from the ball data only. Every ball is stored with a template line (`commentarySource: "template"`, 23 Dec), so no ball is ever without commentary. The AI line is generated after the ball is broadcast, never delays it, and replaces the template line (`"ai"`). Budget (decided 23 Dec): the LLM is called only while at least one fan is connected to the match; otherwise, and whenever the LLM fails, the template line stays. This keeps calls within free quotas: a ball every 2.5 s is about 34,500 balls a day, but nobody watches most of them. Players are invented, so no generated line credits a real cricketer. Shared limit (the author's decision, 25 Dec): one LLM limit for commentary, Ask and the chat check (`LLM_MAX_PER_MINUTE`, default 8 calls a minute; `LLM_DAILY_BUDGET`, default 100 a day), of which commentary may use at most 70%; when its share can't cover every ball, big moments first (a wicket, a four, a six, an over's last ball, which includes an innings' end and the result) and template lines for the others; after a 429 from the provider, template lines for 60 s. Batches (25 Dec, ARCHITECTURE row 38): one call covers 3 to 5 balls, so every watched ball gets an AI line from 5 commentary calls a minute (the default 8 in all). **RISK:** the day's commentary share still runs out (about 15 minutes of watching at the defaults, about 39 at 450 a day); then template lines until 00:00 UTC.
- **FR-AI-02** (brief M6b) POST /api/matches/:id/ask {question} → `{"answer": "..."}`. Answers use only facts pulled from the database for that match and never invent a number.
- **FR-AI-03** If the data can't answer the question (predictions about the future, other matches, players not in this match, opinions), the AI says so plainly instead of guessing.
- **FR-AI-04** Ask is limited to 5 requests per minute per signed-in user (429 `RATE_LIMITED`) and times out after 8 s with a polite message.

### Product quality (brief M7, mandatory)
- **FR-UI-01** Responsive mobile-first UI; loading, empty and error states; keyboard and screen-reader basics (labels, focus order, visible focus, contrast). Screen readers hear the match politely but not every ball (25 Dec): wickets, the end of each over, all out and a won chase; countdowns are read once, not every second.

### Good to have and bonus (only after everything above works on the live link)
- **FR-G1** (brief G1) Scale the WebSocket hub across 2 instances with Redis pub/sub, so both share balls and chat.
- **FR-G2** (brief G2) AI innings summary with 3 highlights when an innings ends. Not built.
- **FR-BONUS-01** Offline PWA scorecard: the last known score shows with no network. Not built.
- **FR-BONUS-02** Push notifications for wickets. Not built.
- **FR-BONUS-03** Voice "Ask the match". Built 25 Dec: the browser's speech recognition fills the question box and the fan presses Ask; browsers without it (Firefox) show no microphone.

## 5. Business rules
| Rule | Value |
|---|---|
| Ball interval | ≤ 3 s (brief; we use 2.5 s, `SIM_INTERVAL_MS`) |
| Overs per innings | 5 (ASSUMPTION; the brief gives no number) |
| Overs notation | Legal balls only (brief); run rate = runs × 6 / legal balls, 2 decimals |
| Over numbering | 1-based everywhere |
| Ball fields | `runs` = off the bat; `extras` = wides, no-balls, byes, leg-byes; delivery total = runs + extras |
| Prediction lock | On the over's first delivery, legal or illegal |
| Buckets | 0-5, 6-10, 11+ |
| Points | Exact 10 (brief), adjacent 3 (ASSUMPTION: "the next one"), else 0 |
| Partial overs | Scored when an innings ends mid-over |
| Unbowled overs | Predictions for overs never bowled (innings ended early) are void: points stay NULL, excluded from the leaderboard, no penalty |
| Leaderboard | All cycles; points accumulate |
| Reset | New cycle from innings 1, over 1; seq never resets or is reused |
| Auth limit | Ours, not required: `AUTH_RATE_LIMIT_MAX`/min per IP (default 120) |
| Chat limit | 5 per 10 s (brief) per user (ASSUMPTION) |
| Ask limit | 5 per min per user |
| Chat length | 1–280 characters after trimming (Unicode code points: an emoji is one) |
| Password | ≥ 8 chars, bcrypt |
| Token | JWT, 7-day expiry |
| Ball retention | 3 hours (the author's decision, 26 Dec; 24 hours from 25 Dec, the current and previous cycle before), deleted when a cycle ends and on reset: at most about 4,320 balls, about 0.9 MiB with indexes (ASSUMPTION: the brief leaves old `since` values open) |
| Feed (REST) | Every retained ball after `since` in one response, no paging (brief) |
| Replay (WebSocket) | Read from the database in pages of 500 internally, paced by the fan's send buffer; starts at the oldest retained ball if `since` is older, and `replay_done` then says `"gap": true` |

## 6. Non-functional
- 50 clients get each ball within 1 s on the live link.
- Every endpoint validates input on the server; one error shape everywhere.
- No secrets in the repo or its history.
- Live link works in incognito on a phone, without the author, until 31 Jan 2027 (brief).
- Public repo created after 21 Dec 12 AM IST (checked: created 21 Dec 10:21 IST), with commits on each day of the window (brief: "commits across the 5 days").
- README.md: setup, `.env.example`, test logins, feature status, AI usage log. ARCHITECTURE.md: diagram, data model, trade-offs (brief checklist).

## 7. Open questions (answered from the brief, 22 Dec)
1. ~~Fields of a ball object and the WebSocket message?~~ The brief fixes only `"type": "ball"` and an increasing integer `"seq"`; the other fields are ours (API_SPEC).
2. ~~Leaderboard response shape?~~ Not given: ours.
3. ~~Chat response; does chat history need a GET?~~ Not given: ours (the GET is ours).
4. ~~What does `/simulate` take in its body?~~ Not given: ours, `{ "action": "start" | "stop" | "reset" }`, optional, default `start` (ASSUMPTION).
5. ~~Overs per innings?~~ Not given: 5 (ASSUMPTION).
6. ~~(ours) Predictions for overs that are never bowled because the innings ended early?~~ **Decided: void.** Points stay NULL, they are excluded from the leaderboard, and there is no penalty (see §5).
7. Still to check on the brief page: the FAQ answers and the "Read the rules" page.
