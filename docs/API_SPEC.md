# API spec

> Paths, field names and response shapes required by the brief are marked **[contract]**: never rename them. Anything else is ours and may change. Where the brief gives a shape, it is copied here exactly.

> **Status (v3, 22 Dec; T-005, template commentary, the WebSocket hub and `sentAt` built 23 Dec; AI commentary and Ask built 24 Dec; breaks and `match_status` 24 Dec):** compared with the official brief (`docs/BRIEF.local.md`, git-ignored). The brief fixes only: the paths and methods below, the request bodies `{ email, password, name }`, `{ email, password }`, `{ innings, over, bucket }`, `{ text }`, `{ question }`, the responses `{ "status": "ok" }`, `{ "token", "user" }`, `{ "balls": [...] }` (every ball after `since`) and `{ "answer" }`, a list for `GET /api/matches`, admin-only simulate, Bearer auth, HTTP 422 for moderated chat, and the WebSocket path with `"type": "ball"` and an increasing integer `"seq"`. Everything else (other status codes, other response shapes, limits) is ours; where an automated test could depend on it, it is marked **ASSUMPTION**.

**Base:** `https://<backend-host>`. JSON everywhere. Auth: `Authorization: Bearer <jwt>`.

**Error shape (every error):**
```json
{ "error": { "code": "VALIDATION_ERROR", "message": "Password must be at least 8 characters" } }
```
Unknown paths under `/api` get 404 NOT_FOUND (`"Route not found"`). Since 25 Dec the server also serves the web app on the same origin: other GET paths get its pages, and a missing file (a path with a file extension) gets the same JSON 404.

Codes: 400 VALIDATION_ERROR, 401 UNAUTHORIZED / INVALID_CREDENTIALS, 403 FORBIDDEN, 404 NOT_FOUND, 409 EMAIL_TAKEN / ALREADY_PREDICTED / OVER_LOCKED, 422 MESSAGE_BLOCKED / NAME_BLOCKED, 429 RATE_LIMITED, 500 INTERNAL (no stack traces). The brief fixes only the status 422 for moderated chat (the code names are ours: `MESSAGE_BLOCKED` since 23 Dec); the other status codes are ours (ASSUMPTION: standard HTTP meanings).

**Match status values:** `"live" | "stopped" | "upcoming" | "innings_break"` in the matches list, the simulate response and the `match_status` message. The database keeps only `live` or `stopped` (the admin's switch); a live match in a break shows the break instead (24 Dec, "Breaks" below).

**Breaks (24 Dec, ours):** after a cycle's result, the new cycle's first ball comes `PRE_MATCH_MS` later; after innings 1, innings 2's first ball comes `INNINGS_BREAK_MS` later. Both default to 0 since 25 Dec (20 000 and 10 000 before), so by default there is no break and a ball comes every interval. Meanwhile the status is `"upcoming"` or `"innings_break"`, with `resumesAt`, and predictions for the coming overs are open (the next innings' over 1 included). The ball interval in play is unchanged. A seed or `/simulate reset` starts at once, with no break.
- **RISK, settled 25 Dec:** the brief asks for "at least one ball every 3 seconds". A break of 10 to 20 s without a ball broke that, so both variables now default to `0`. A deployment that sets them brings the breaks back.

---

### GET /api/health  **[contract]**  (—)
Auth: none
Success: 200 `{"status":"ok"}`. Exactly this body.

### POST /api/auth/signup  **[contract]**  (FR-AUTH-01, brief M1)
Auth: none
Request: `{ "email": string, "password": string (≥8), "name": string (1–50) }`
Success: 201 `{ "token": "...", "user": { "id", "email", "name", "role" } }` (ASSUMPTION: 201; the brief gives the body, not the status code)
Validation (ours): `email` and `name` are trimmed first; `email` at most 254 characters; `password` at most 72 **bytes** in UTF-8 (bcrypt ignores anything beyond, so longer passwords are refused, not truncated). Emails are compared case-insensitively, so a different case is still 409.
Name moderation (ours, 24 Dec): `name` is shown to every fan (chat, leaderboard), so it gets the chat word list, look-alikes included. A blocked name is **422 NAME_BLOCKED** ("That name isn’t allowed. Please pick another."), checked after the 400 rules and before any query; nothing is stored. Names in any script, with accents or emoji, pass. Login never checks the name, so a fan whose name a later word list refuses can still sign in.
Errors: 400 VALIDATION_ERROR, 422 NAME_BLOCKED, 409 EMAIL_TAKEN, 429 RATE_LIMITED
Rate limit: see "Auth rate limit" below.

### POST /api/auth/login  **[contract]**  (FR-AUTH-02, brief M1)
Auth: none
Request: `{ "email": string, "password": string }`
Success: 200 same shape as signup
Validation (ours): `email` is trimmed; `password` at most 72 bytes (same reason as signup). No format check: a wrong value just gets 401.
Errors: 400, 401 INVALID_CREDENTIALS, 429 RATE_LIMITED
Rate limit: see below.

**Auth rate limit (ours; the brief requires none):** one sliding 60 s window per client IP, shared by signup and login, counted before validation. 429 responses carry `Retry-After` (seconds). The limit is `AUTH_RATE_LIMIT_MAX` per minute: **default 120** (decided 23 Dec), so a test suite that creates many users from one machine is not blocked even if the variable is forgotten on a new host. Our own tests set a lower value to reach the limit quickly.

### GET /api/matches  **[contract: path]**  (FR-MATCH-01)
Auth: none
Success: 200, a JSON **array** of matches. The brief says "list of matches" without a wrapper object, so it is a bare array (ASSUMPTION; the match fields are ours):
```json
[
  {
    "id": "demo", "teamA": "India", "teamB": "Australia",
    "status": "live", "resumesAt": null, "cycle": 3, "innings": 1, "battingTeam": "India",
    "score": { "runs": 27, "wickets": 1, "overs": "2.4", "runRate": 10.13 },
    "target": null, "lastSeq": 1042
  }
]
```
- `innings`, `battingTeam` and `score` describe the innings in progress: the one the next delivery belongs to. Right after an innings ends they show the next innings at 0/0.
- `target`: in innings 2, the runs needed to win (first-innings total + 1); in innings 1, `null`.
- `score.runRate`: see the Ball object rules below.
- `status` and `resumesAt` (24 Dec): during a break, `"upcoming"` (the new cycle hasn't started; `cycle` is already the new one, at 0/0) or `"innings_break"` (`innings` 2 at 0/0, `target` set), and `resumesAt` is when the next ball is due: the last ball's `createdAt` plus the break (ISO 8601 UTC). Otherwise `"live"` or `"stopped"`, and `resumesAt` is `null`. A stopped match shows `"stopped"`, break or not.
- `viewers` (24 Dec, ours, additive): the open WebSocket connections watching the match in this server process right now. It counts sockets, not people: two tabs are two viewers. Also in the simulate response.

### GET /api/matches/:id/balls?since=<seq>  **[contract]**  (FR-FEED-01, brief M2)
Auth: none
Query: `since` integer ≥ 0, default 0.
Success: 200 `{ "balls": [ Ball ] }`: **every** stored ball with `seq > since`, ascending by seq, in **one response, with no paging** (brief: "every ball after seq").
Retention keeps 3 hours of balls (26 Dec; 24 hours from 25 Dec, the current and previous cycle before), at most about 4,320, so `since=0` returns at most about 1.6 MB (about 370 bytes a ball; on 26 Dec, before the change, it was 17,826 balls and 6.6 MB); the web app asks for its last 200 balls instead. If `since` is older than the oldest retained ball, the list starts at the oldest retained ball (ASSUMPTION: the brief leaves this open).
Errors: 400 VALIDATION_ERROR (`since` is not a non-negative integer), 404 NOT_FOUND (unknown match)

**Ball object** (same in REST and WebSocket):
```json
{
  "seq": 1042, "matchId": "demo", "cycle": 3, "innings": 1,
  "over": 3, "ballInOver": 4, "legal": true,
  "runs": 4, "extras": 0, "extraType": null, "wicket": false,
  "batter": "K. Dhanraj", "bowler": "C. Prescott",
  "score": { "runs": 27, "wickets": 1, "overs": "2.4", "runRate": 10.13 },
  "commentary": "C. Prescott to K. Dhanraj, FOUR!", "commentarySource": "template",
  "createdAt": "2026-12-22T10:00:00.000Z"
}
```
Field rules:
- `seq` is a JSON **integer**, strictly increasing per match, never reset or reused.
- `over` is **1-based** everywhere (balls, WebSocket, predictions, `over_scored`): over 1 is the first over of an innings.
- `ballInOver` is 1–6 for legal deliveries. A wide or no-ball has `legal: false` and keeps `ballInOver` equal to the number of legal deliveries already bowled in the over, which can be 0.
- `runs` is runs off the bat. `extras` is wides, no-balls, byes and leg-byes. Total runs for the delivery = `runs + extras`.
- `score` is the batting side's score in this innings **after** this delivery (brief M2: correct to the ball).
- `score.overs` uses cricket notation and counts **legal deliveries only**: `"<completed overs>.<legal balls in the current over>"`. The example above is the 4th legal ball of over 3, so `"2.4"`.
- `score.runRate` = runs per over over legal deliveries: `runs × 6 / legal balls`, rounded to 2 decimals (27 runs in 2.4 overs = 16 legal balls → 10.13). `null` before the first legal ball of the innings.
- `batter` and `bowler` are invented players (no real cricketer's name: the simulator makes up every run and wicket).
- `commentary` is a template line written **with the ball**, so every ball has commentary from the start, and `commentarySource` is `"template"` (decided 23 Dec). The last ball of an innings also gives the total and the target; the last ball of a match gives the result.
- While at least one fan is connected to the match, T-014 asks the LLM for AI lines **after** the balls are broadcast (it never delays a ball), 4 to 5 balls a call (since 26 Dec; 3 to 5 on 25 Dec), replaces the stored lines and sets `commentarySource` to `"ai"`; the WebSocket `commentary` message sends each new line. If the LLM fails, the template lines stay.
  - While at least one fan of the match is connected, within one LLM limit shared with Ask and the chat check (25 Dec): at most `LLM_MAX_PER_MINUTE` calls in any 60 s (default 8) and `LLM_DAILY_BUDGET` per day (default 100; the date in Los Angeles since 26 Dec, so it resets at 13:30 IST; a UTC day before), of which commentary may use at most 70% (5 a minute and 70 a day at the defaults).
  - Every ball when commentary's share covers a ball every `SIM_INTERVAL_MS` (24 balls a minute at 2.5 s): a call goes out once 4 or 5 balls wait, never fewer than 4 (since 26 Dec). At 5 commentary calls a minute (the default `LLM_MAX_PER_MINUTE` 8) that is 5 balls a call, a call every 12.5 s; at 6 or more (`LLM_MAX_PER_MINUTE` 9 or more) it is 4 balls a call, a call every 10 s (6 a minute), and any further calls allowed go unused. Below 5 commentary calls a minute, not every ball can have a line. Otherwise big moments first: at most 5 balls wait for a call, and when the limit says no the oldest ordinary ball makes room, so a wicket, a four or a six off the bat, and an over's last ball (which includes an innings' last ball and the result) keep their place. The other balls keep their template line, as does every ball once the share is used up, and fans are sent no other message.
  - After a 429 from the provider, no LLM call at all for 60 s: template lines meanwhile.
  - The LLM gets 5 s for a batch and answers JSON, one line per ball by its `seq`. Each line is checked against its own ball only: a line with a number that isn't in that ball's facts, a player those facts don't name, a wicket, a four or a six the ball didn't have, or a predicted winner is thrown away (that ball keeps its template line; the batch's other lines are used). A reply that isn't a JSON object leaves the whole batch its template lines.
- `commentary` and `commentarySource` are both `null` only for balls stored before migration 002 (23 Dec).
- `createdAt` is when the ball was bowled, on the server's clock (ISO 8601 in UTC, with milliseconds).

### WebSocket /ws?matchId=<id>&since=<seq>  **[contract]**  (FR-RT-01..04, brief M3)
Auth: none to watch.
Query (ours): `matchId` is required; `since` is optional and follows the REST feed's rule (digits only, at most 15); each may appear once. `since` drives the replay (below).
Server → client messages:
- `{ "type": "replay_done", "count": 3 }` goes once to the connecting fan after a successful replay with `since`, including `since=0`. The nonnegative integer `count` is the number of ball frames sent from the backlog and buffer after deduplication. It can be zero. Other messages do not count. An omitted `since` or interrupted replay produces no marker. `"gap": true` (25 Dec) is added when retention had deleted balls after `since` (the replay could not start at `since + 1`): `{ "type": "replay_done", "count": 3, "gap": true }`. The web page then reloads the match and its latest balls. Without a gap the marker is unchanged.
- `{ "type": "ball", "seq": 1042, ...Ball, "sentAt": "2026-12-22T10:00:00.064Z" }` **[contract: type + integer seq]**
  - `sentAt` (ours, 23 Dec): when the server sent the message, on its own clock, in the same format as `createdAt`. It is built once per ball, so every fan of the match gets the same value. `sentAt` minus `createdAt` is the server's share of the delay, measured on one clock. A replayed ball gets the time of the replay. REST balls have no `sentAt`.
- `{ "type": "commentary", "seq": 1042, "text": "...", "source": "ai" }` (sent when T-014 replaces the template line of a ball already sent with the AI line, once the new line is stored; it may arrive after later balls, so `seq` says which ball it belongs to)
- `{ "type": "chat", "id", "user": { "id", "name" }, "text", "createdAt" }` (sent to the match's fans once the message is stored: the same object as the POST's `message`; never for a blocked message)
- `{ "type": "over_scored", "innings", "over", "runs", "bucket" }` (`runs` includes extras; also sent for a partial over when an innings ends mid-over)
- `{ "type": "leaderboard", "leaderboard": [ ... ] }` (ours, T-010): sent after each `over_scored`, with the same entries as `GET /api/matches/:id/leaderboard`. It needs one more query, so it follows a moment later; if that query fails, it is not sent and fans keep the previous leaderboard.
- `{ "type": "match_status", "status": "upcoming" | "innings_break" | "live" | "stopped", "resumesAt": "2026-12-24T14:00:20.000Z" | null }` (ours, 24 Dec): a break starts, sent after the ball that ends innings 1 or the match (after its `over_scored`); play resumes (`"live"`, `null`), sent just before the first ball after the break; and (24 Dec night) after every admin `/simulate`, once its update has committed, with the status of the simulate response: `"stopped"` after a stop, the break or `"live"` after a start, `"live"` after a reset. The status and `resumesAt` are those of `GET /api/matches`. Not sent on connect: a fan who joins during a break or a stop reads it from `GET /api/matches`, and one who reconnects during a break gets only the balls it missed. Sent by the server that handled the request: during a deploy's overlap, fans on the other instance see the stop only on their next reload or reconnect.
- `{ "type": "viewers", "matchId": "demo", "count": 52 }` (ours, 24 Dec): the live viewer count, to every fan of the match when someone joins or leaves (the heartbeat dropping a silent fan counts as leaving). At most one per 2 s per match: the first change goes out at once, later ones in the next 2 s become one message at the end with the count at that moment, so the last message always matches the real count. Not sent to other matches.

Replay on connect (missed balls since `since`, then live):
1. Subscribe the socket to the match room in buffering mode **before** reading the backlog; live events that arrive meanwhile are buffered.
2. Fix a replay high-water mark (the match's last seq at that moment).
3. Send the backlog `seq > since` up to the high-water mark from the database in batches of 500 (paging is internal to the server; the REST endpoint has none), pausing while more than 64 KiB wait on the fan's socket (at most 10 s at a time; then the fan is dropped and reconnects).
4. Flush buffered balls in sequence order, skipping any sequence already sent and any the fan already had (`seq <= since`, since 26 Dec), unless `since` is above the high-water mark (a `since` from before a database reset), so `replay_done`'s `count` is exactly the balls the fan gained.
5. Send `replay_done` to this fan before the first live ball. Use its `count` for the recovery banner. It carries no sequence and leaves the reconnect cursor unchanged.

**`replay_done` (24 Dec, PR #5 merged by Claude Code with the 1 s banner delay):** only the fan that connected gets it, after the last replayed ball. A replay that fails (a query error, a dropped fan) sends none and closes the socket, so the client reconnects. The web page joins with `since` every time, the first visit too, so it uses the marker only after a drop: "Back online · Caught up on N deliveries" (or "Back online" for 0), and only if the drop lasted long enough (1 s) to show "Reconnecting…". Tests: `replay.test.ts` (order, count, buffered ball, this fan only, failure, partway drop, repeated reconnects, retention fallback, since at or ahead of the latest ball), `realtime.integration.test.ts`, web `feed.test.ts`.

**Status (24 Dec):** built (T-007: `apps/server/src/realtime/replay.ts`, with the buffering in `hub.ts`). Decisions:
- No `since`: live only, nothing is replayed (a first visit).
- `since` at or above the latest ball (e.g. a client that saw the database before a reset): nothing is replayed; the fan goes live.
- `since` older than the oldest retained ball (3 hours kept since 26 Dec): the replay starts at the oldest ball kept, and `replay_done` says `"gap": true`.
- More than 1000 live balls buffered during a replay: the fan is dropped (the socket is terminated, so the client sees 1006) and reconnects.

Retention runs only when a cycle ends (and on reset) and deletes the balls bowled more than 3 hours earlier. A replay reaching back that far can lose balls it has not sent yet; it then reports `"gap": true` too. No extra locking is needed.
Historical gaps caused by retention are allowed (if `since` is older than the oldest retained ball, replay starts there). Gaps or duplicates within retained replay and live delivery are not.
Close codes: 4004 unknown match, 4000 bad params.
- Reasons (ours): 4000 `matchId is required`, `matchId must be given once` or `since must be a non-negative integer`; 4004 `Unknown match`.
- 1011 `Server error` (ours): the database could not answer the match check or the replay. The client may reconnect.
- The query and the match are checked after the handshake, so these refusals are close codes, never HTTP errors. Only a path other than `/ws` gets HTTP 404.
- Hosting limit (measured 25 Dec): through the live host's proxy (Render), a close that the server starts never reaches the client, which sees 1006 about 20 s later instead. Against a local server the codes arrive at once (4000 within 4 ms, 4004 within 180 ms). Details: ARCHITECTURE.md, "Free hosting".

Connection rules (ours):
- Every message is a text frame of JSON.
- Heartbeat: the server pings every 5 s (every 30 s until 27 Dec); a client that has not answered the previous ping is disconnected. Browsers and the `ws` library answer pings on their own. Behind Render's proxy the pings never reach the client: the proxy answers them itself (measured 27 Dec: a socket that never answered got no ping in 75 s and stayed connected), so a laptop put to sleep is not caught this way there. So the web app closes its socket while the page is hidden (a tab in the background, a locked phone, a shut lid) and reconnects with `since` when it is shown again (web `feed.ts`). A closed tab or a hidden page leaves the viewer count at once (measured live: 0.4 s).
- Backpressure: a client with more than 256 KiB waiting to be sent is disconnected at once (no close frame, so the client sees 1006). It should reconnect with `since` = the last seq it received.
- Clients have nothing to send: their messages are ignored, and one over 4 KiB closes the connection with 1009.

### POST /api/matches/:id/predictions  **[contract]**  (FR-PRED-01..03, brief M4)
Auth: fan or admin
Request: `{ "innings": 1|2, "over": int (1-based, 1–5), "bucket": "0-5"|"6-10"|"11+" }`
Success: 201 `{ "prediction": { "id", "innings", "over", "bucket", "points": null } }` (shape ours)
Errors: 400 VALIDATION_ERROR, 401, 404, 409 ALREADY_PREDICTED, 409 OVER_LOCKED (the over's first delivery, legal or illegal, has been bowled; or the over or innings is already finished)
Side effects: insert into predictions (the server fills in the current cycle; the brief: the client sends nothing for it)
ASSUMPTIONS: the status codes above; any upcoming over may be predicted (the brief describes predicting "the next over"; ours is a superset); a wide or no-ball as the first delivery counts as "the over starts".

### GET /api/matches/:id/leaderboard  **[contract: path]**  (FR-LB-01, brief M4)
Auth: none
Success: 200 `{ "leaderboard": [ { "rank": 1, "userId", "name", "points": 23, "predictions": 5, "exact": 2, "close": 1 } ] }` (shape ours: the brief gives none)
Errors: 404 NOT_FOUND (unknown match)
Points accumulate across all cycles of the match. Rules (ours, 23 Dec):
- `predictions` counts scored predictions only: a void one (its over was never bowled) earns nothing and is not counted. `exact` counts those that earned 10 points, `close` those that earned 3.
- Fans with the same points share a rank, and the next rank skips (1, 2, 2, 4). Within a tie they are listed by name, then `userId`, so the order is stable.
- Top 50. A fan with no scored prediction is not listed; a match with none gives `[]`.

### POST /api/matches/:id/chat  **[contract]**  (FR-CHAT-01..03, brief M5)
Auth: fan or admin
Request: `{ "text": string }`: trimmed first, then 1–280 characters (ours: counted as Unicode code points, as the database counts them, so an emoji is one); no NUL character.
Success: 201 `{ "message": { "id", "user": { "id", "name" }, "text", "createdAt" } }` (shape ours: `id` an integer, `text` as stored (trimmed), `createdAt` ISO 8601 in UTC with milliseconds)
Errors (ours, 23 Dec), checked in this order:
1. 401 UNAUTHORIZED: no token, an invalid one, or a valid token whose user no longer exists.
2. 400 VALIDATION_ERROR: the body. (A body that isn't valid JSON is refused with 400 before the token is checked, as on every route.)
3. 429 RATE_LIMITED, with a `Retry-After` header (seconds).
4. 422 MESSAGE_BLOCKED (brief: moderation blocks abuse with HTTP 422; the code is ours).
5. 404 NOT_FOUND: an unknown match, found when the message is stored, so a flood of messages is refused before any database work.

Side effects: insert into chat_messages, then broadcast `type: "chat"` to the match's fans. A blocked message is neither stored nor broadcast.
Rate limit: 5 messages per 10 s (brief) **per user** (ASSUMPTION: the brief doesn't say per what), a sliding window in the server's memory. Every attempt that passes the body check counts, including one that moderation then blocks or whose match doesn't exist. An attempt refused with 429 doesn't count, so waiting `Retry-After` seconds is always enough.
Moderation (24 Dec), after the rate limit:
1. The word list (`chat/word-list.ts`). A hit is final (422), and the LLM is never asked.
2. When an LLM is configured, the LLM check (`chat/llm-moderator.ts`): the same provider as AI commentary and Ask, asked for one word, ALLOW or BLOCK, within 3 s. A timeout, a failure, any other answer, no call left in the LLM limit shared with commentary and Ask (`LLM_MAX_PER_MINUTE`, `LLM_DAILY_BUDGET`; commentary can't use the last 30%), or the 60 s pause after a 429 means the word list's answer stands: the message is allowed. Logs carry only the error type and code, never the text.
3. Then the message is stored and broadcast.

### GET /api/matches/:id/chat?limit=50  (ours, 23 Dec: for the chat panel)
Auth: none.
Query: `limit` is optional: digits only, 1–100, default 50, given once.
Success: 200 `{ "messages": [ ... ] }`: the match's most recent `limit` messages, **newest last**, each the same object as the POST's `message`; `[]` if there are none.
Errors: 400 VALIDATION_ERROR (a bad `limit`), 404 NOT_FOUND (unknown match)

### POST /api/matches/:id/ask  **[contract]**  (FR-AI-02..04, brief M6b)
Auth: fan or admin
Request: `{ "question": string (1–300) }`
Success: 200 `{ "answer": "..." }`
Errors: 400, 401, 404, 429 RATE_LIMITED
Rate limit (ours): 5 requests/minute per authenticated user
Notes: on LLM failure or timeout (8 s), still 200 with an honest fallback answer.

Details (ours, built 24 Dec):
- Checks in this order: 401 UNAUTHORIZED, 400 VALIDATION_ERROR (`question` is trimmed first; `question must be a string`, `question must be 1–300 characters`, counted in Unicode characters), 429 RATE_LIMITED with `Retry-After` (an invalid body doesn't count against the 5), 404 NOT_FOUND (`Match not found`), then 200.
- The answer uses only facts read with SQL for the match's current cycle: the score, overs, run rate, target and required rate, the last 12 balls, the batters' and bowlers' totals, who is at the crease, and both line-ups.
- Refused without an LLM call, still 200: a question about who will win or how the match will end, and a question about a player in neither line-up (`"V. Halbe is not playing in this match (India v Australia), so I have no facts about them."`).
- A simple calculation, a question about the score, overs, run rate or target in plain words (every word on a short list in `ai/ask.ts`; "How did the last over go?" is not one), gets a fixed answer from the facts, with or without an LLM, and uses no LLM call (25 Dec): `"Australia are 34/2 after 3.4 overs. The run rate is 9.27."`
- An LLM answer with a number that isn't in the facts, a predicted winner or a player not in the match is replaced: `"Sorry, I couldn't answer that reliably from the match data."`
- Any other question without an LLM (no `LLM_API_KEY`), or with no call left in the shared LLM limit or during the 60 s pause after a 429 (25 Dec), gets `"AI answers aren't available right now. I can still tell you the score, overs, run rate and target."`
- In a break (24 Dec night), the facts' status line names it and when play resumes, and the fixed answer starts with it: `"The next match starts in 18 seconds. India bat first."` before a new game, `"It’s the innings break: innings 2 starts in 8 seconds. Australia are 0/0 after 0.0 overs."` between innings (seconds rounded up). The break is read as `GET /api/matches` reads it (`PRE_MATCH_MS`, `INNINGS_BREAK_MS`); a stopped match has none.
- Timeout: `"Sorry, I couldn't get an answer in time. Please try again."`; LLM error: `"Sorry, AI answers aren't working right now. Please try again later."`

### POST /api/matches/:id/simulate  **[contract: path, admin only]**  (FR-SIM-05)
Auth: admin only (401 without a valid token, 403 for fans)
Request (ours: the brief leaves the body open): `{ "action": "start" | "stop" | "reset" }`. ASSUMPTION: the body is optional and defaults to `start`, so an admin call with no body succeeds.
- `start`: status `live` (or the break, if one is still on); the simulator carries on from where it stopped.
- `stop`: status `stopped`; no new balls until `start` or `reset`.
- A `reset` during a break takes effect when that break would have ended: the simulator sleeps until then (the response already shows `live`). A stop during a break holds play past the break's end; a start before that end lets the break run on (tests: `simulator.integration.test.ts`, "breaks").
- Every action also reaches the match's fans as a `match_status` message (WebSocket, above), so a stop shows as "Match paused" at once.
- `reset`: starts a new cycle from innings 1, over 1, with status `live`. Sequence numbers are never reset, earlier predictions keep their original cycle, and predictions for overs not completed in the abandoned cycle stay unscored (void). Retention runs as at the end of a cycle (balls bowled more than 3 hours ago are deleted).

Success: 200 `{ "match": <the same object as one entry of GET /api/matches> }`
Errors: 400 VALIDATION_ERROR (unknown action, or a body that is not an object), 401, 403, 404 NOT_FOUND
