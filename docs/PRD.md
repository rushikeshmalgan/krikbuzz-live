# Krikbuzz Live: PRD

> **Source of truth:** the AccioJob Round 2 brief. If anything here disagrees with the brief, the brief wins: fix this file. Copy the brief's own IDs (M1–M7, G1–G2) next to the FR IDs below when you paste it in.
>
> **Status (v2):** the brief has not been pasted in yet. Values marked "our default" are our own decisions and give way to the brief.

## 1. Overview
A real-time cricket match centre. Fans follow a simulated live match ball by ball, predict the runs in each over, chat, and ask an AI questions about the match. The AI answers only from real match data.

## 2. Goals and non-goals
**Goals (scored):** working auth, live ball feed, realtime fan-out to 50+ clients within 1s, predictions with scoring, rate-limited moderated chat, grounded AI, clean engineering, live link in incognito until 31 Jan 2027.

**Non-goals:** real cricket data feeds, payments, native apps, multiple real matches, admin UI beyond the simulate endpoint.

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
- **FR-AUTH-05** Signup and login are limited to 10 requests per minute per IP. Over the limit → 429 `RATE_LIMITED`.

### Matches and live feed
- **FR-MATCH-01** GET /api/matches lists matches, including `demo`. Match status is `live` or `stopped`.
- **FR-SIM-01** The simulator produces at least one ball every 3 seconds for match `demo`, looping forever (a new cycle starts when the match ends). Each innings has 5 overs (our default).
- **FR-SIM-02** Every ball has an integer `seq`, strictly increasing per match and **never reset or reused**, even across cycles, resets and server restarts.
- **FR-SIM-03** After a server restart, the simulator continues from the last stored state.
- **FR-SIM-04** Overs are numbered from 1 and count legal balls only. Wides and no-balls add extras but do not advance the ball count.
- **FR-SIM-05** POST /api/matches/:id/simulate (admin only) starts, stops or resets the simulator. Reset starts a new cycle from innings 1, over 1; seq is not reset, and earlier predictions keep their original cycle.
- **FR-FEED-01** GET /api/matches/:id/balls?since=<seq> returns balls with `seq > since`, in ascending order, at most 500 per response. Clients page by using the last received seq as the next `since` until fewer than 500 come back.

### Realtime
- **FR-RT-01** WebSocket at `/ws?matchId=<id>&since=<seq>`. Each new ball is pushed as a message with `"type":"ball"` and its `seq`.
- **FR-RT-02** On connect with `since`, the client first receives every missed **retained** ball (seq > since), then live balls. No gaps, no duplicates, ascending order. If `since` is older than the oldest retained ball, replay starts at the oldest retained ball; that historical gap is allowed.
- **FR-RT-03** 50 concurrent clients each receive a new ball within 1 second of it being created (tested on the live link).
- **FR-RT-04** The server pings clients and drops dead connections.

### Predictions
- **FR-PRED-01** A signed-in fan predicts the runs bucket (`0-5`, `6-10`, `11+`) for an over by innings and over number (1-based).
- **FR-PRED-02** One prediction per fan per over per cycle. A second one → 409 `ALREADY_PREDICTED`.
- **FR-PRED-03** Predictions lock when the over's first delivery is bowled, **legal or illegal** (a wide or no-ball first delivery locks it too). Late → 409 `OVER_LOCKED`. Overs in the past or in a finished innings are locked too. Any valid upcoming over can be predicted, including the next over before its first delivery.
- **FR-PRED-04** When an over completes (6 legal balls), each prediction is scored: exact bucket 10 points, adjacent bucket 3 points, otherwise 0. Adjacent: `0-5`↔`6-10`, `6-10`↔`11+`. Runs in the over include extras. If an innings ends mid-over (all out), that **partial over is scored** with the runs so far.
- **FR-PRED-05** Scoring happens exactly once per over, even if the server restarts mid-way. It is saved in the same transaction as the ball that ends the over.
- **FR-LB-01** GET /api/matches/:id/leaderboard returns fans ranked by total points **across all cycles** (points accumulate across match loops; ties: earlier first prediction wins), top 50.

### Chat
- **FR-CHAT-01** A signed-in fan posts a message (1–280 chars). It's stored and broadcast to everyone on the match's WebSocket as `"type":"chat"`.
- **FR-CHAT-02** At most 5 messages per 10 seconds per user. The 6th → 429 `RATE_LIMITED`.
- **FR-CHAT-03** Abusive messages are rejected with 422 `MESSAGE_REJECTED` and not stored or broadcast.

### AI
- **FR-AI-01** Each ball gets a short commentary line. It's generated in the background and never delays the ball broadcast. If the LLM fails or is slow, or no LLM key is configured, a template line is used.
- **FR-AI-02** POST /api/matches/:id/ask {question} → `{"answer": "..."}`. Answers use only facts pulled from the database for that match.
- **FR-AI-03** If the data can't answer the question (predictions about the future, other matches, players not in this match, opinions), the AI says so plainly instead of guessing.
- **FR-AI-04** Ask is limited to 5 requests per minute per signed-in user (429 `RATE_LIMITED`) and times out after 8 s with a polite message.

### Good to have and bonus (only after everything above works on the live link)
- **FR-G1** Redis pub/sub so several server instances share balls and chat.
- **FR-G2** AI innings summary when an innings ends.
- **FR-BONUS-01** Offline PWA scorecard: the last known score shows with no network.

## 5. Business rules
| Rule | Value |
|---|---|
| Ball interval | ≤ 3 s (use 2.5 s) |
| Overs per innings | 5 (our default; the brief wins if it says otherwise) |
| Over numbering | 1-based everywhere |
| Ball fields | `runs` = off the bat; `extras` = wides, no-balls, byes, leg-byes; delivery total = runs + extras |
| Prediction lock | On the over's first delivery, legal or illegal |
| Buckets | 0-5, 6-10, 11+ |
| Points | Exact 10, adjacent 3, else 0 |
| Partial overs | Scored when an innings ends mid-over |
| Unbowled overs | Predictions for overs never bowled (innings ended early) are void: points stay NULL, excluded from the leaderboard, no penalty |
| Leaderboard | All cycles; points accumulate |
| Reset | New cycle from innings 1, over 1; seq never resets or is reused |
| Auth limit | 10 requests/min per IP (signup, login) |
| Chat limit | 5 per 10 s per user |
| Ask limit | 5 per min per user |
| Chat length | 1–280 chars |
| Password | ≥ 8 chars, bcrypt |
| Token | JWT, 7-day expiry |
| Ball retention | Keep the current and previous cycle; delete older, only when a new cycle starts |
| Replay | Pages of 500; starts at the oldest retained ball if `since` is older |

## 6. Non-functional
- 50 clients get each ball within 1 s on the live link.
- Every endpoint validates input on the server; one error shape everywhere.
- No secrets in the repo or its history.
- Live link works in incognito on a phone until 31 Jan 2027.
- Commits on several different days.

## 7. Open questions (answer from the brief)
1. Exact fields expected in a ball object and in the WebSocket message?
2. Exact leaderboard response shape?
3. Exact chat response and does chat history need a GET?
4. What does `/simulate` take in its body?
5. ~~Overs per innings: specified or free?~~ **Answered by our default: 5 overs per innings.** The brief still wins if it specifies a number.
6. ~~(ours) Predictions for overs that are never bowled because the innings ended early?~~ **Decided: void.** Points stay NULL, they are excluded from the leaderboard, and there is no penalty (see §5).
