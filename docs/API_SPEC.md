# API spec

> Paths, field names and response shapes required by the brief are marked **[contract]**: never rename them. Anything else is ours and may change. Where the brief gives a shape, copy it here exactly.

> **Status (v2):** the official brief has not been pasted in yet. Every shape below that is not confirmed by the brief is **our assumption**, not a confirmed requirement. Items marked "check the brief" must be compared against the brief before they are treated as fixed.

**Base:** `https://<backend-host>`. JSON everywhere. Auth: `Authorization: Bearer <jwt>`.

**Error shape (every error):**
```json
{ "error": { "code": "VALIDATION_ERROR", "message": "Password must be at least 8 characters" } }
```
Codes: 400 VALIDATION_ERROR, 401 UNAUTHORIZED / INVALID_CREDENTIALS, 403 FORBIDDEN, 404 NOT_FOUND, 409 EMAIL_TAKEN / ALREADY_PREDICTED / OVER_LOCKED, 422 MESSAGE_REJECTED, 429 RATE_LIMITED, 500 INTERNAL (no stack traces).

**Match status values:** `"live" | "stopped"`, the same in the database, the matches list and the simulate response.

---

### GET /api/health  **[contract]**  (—)
Auth: none
Success: 200 `{"status":"ok"}`. Exactly this body.

### POST /api/auth/signup  **[contract]**  (FR-AUTH-01)
Auth: none
Request: `{ "email": string, "password": string (≥8), "name": string (1–50) }`
Success: 201 `{ "token": "...", "user": { "id", "email", "name", "role" } }`
Validation (ours, check the brief): `email` and `name` are trimmed first; `email` at most 254 characters; `password` at most 72 **bytes** in UTF-8 (bcrypt ignores anything beyond, so longer passwords are refused, not truncated). Emails are compared case-insensitively, so a different case is still 409.
Errors: 400 VALIDATION_ERROR, 409 EMAIL_TAKEN, 429 RATE_LIMITED
Rate limit: 10 requests/minute per IP

### POST /api/auth/login  **[contract]**  (FR-AUTH-02)
Auth: none
Request: `{ "email": string, "password": string }`
Success: 200 same shape as signup
Validation (ours, check the brief): `email` is trimmed; `password` at most 72 bytes (same reason as signup). No format check: a wrong value just gets 401.
Errors: 400, 401 INVALID_CREDENTIALS, 429 RATE_LIMITED
Rate limit: 10 requests/minute per IP

**Auth rate limit details (ours):** one sliding 60 s window per client IP, shared by signup and login, counted before validation. 429 responses carry `Retry-After` (seconds). The limit is `AUTH_RATE_LIMIT_MAX` (default 10, the value above; the live server may use a higher value until the brief confirms the number).

### GET /api/matches  **[contract]**  (FR-MATCH-01)
Auth: none
Success: 200 `{ "matches": [ { "id": "demo", "teamA", "teamB", "status": "live" | "stopped", "innings", "score": { "runs", "wickets", "overs": "3.4" }, "lastSeq" } ] }`
(Check the brief: if it wants a bare array, use that.)

### GET /api/matches/:id/balls?since=<seq>  **[contract]**  (FR-FEED-01)
Auth: none
Query: `since` integer ≥ 0, default 0. Returns balls with `seq > since`, ascending by seq, **at most 500 per response**.
Paging: to catch up, the client uses the last received `seq` as the next `since` and repeats until a response has fewer than 500 balls.
If `since` is older than the oldest retained ball, the response starts at the oldest retained ball.
Success: 200 `{ "balls": [ Ball ] }`
Errors: 400 (since not an integer), 404 match not found

**Ball object** (same in REST and WebSocket):
```json
{
  "seq": 1042, "matchId": "demo", "cycle": 3, "innings": 1,
  "over": 3, "ballInOver": 4, "legal": true,
  "runs": 4, "extras": 0, "extraType": null, "wicket": false,
  "batter": "R. Sharma", "bowler": "M. Starc",
  "score": { "runs": 27, "wickets": 1, "overs": "2.4" },
  "commentary": "Driven through cover for four!",
  "createdAt": "2026-12-22T10:00:00.000Z"
}
```
Field rules:
- `over` is **1-based** everywhere (balls, WebSocket, predictions, `over_scored`): over 1 is the first over of an innings.
- `ballInOver` is 1–6 for legal deliveries. A wide or no-ball has `legal: false` and keeps `ballInOver` equal to the number of legal deliveries already bowled in the over, which can be 0.
- `runs` is runs off the bat. `extras` is wides, no-balls, byes and leg-byes. Total runs for the delivery = `runs + extras`.
- `score.overs` uses cricket notation and counts legal deliveries only: `"<completed overs>.<legal balls in the current over>"`. The example above is the 4th legal ball of over 3, so `"2.4"`.

### WebSocket /ws?matchId=<id>&since=<seq>  **[contract]**  (FR-RT-01..04)
Auth: none to watch.
Server → client messages:
- `{ "type": "ball", "seq": 1042, ...Ball }` **[contract: type + seq]**
- `{ "type": "commentary", "seq": 1042, "text": "..." }` (late AI line for a ball already sent)
- `{ "type": "chat", "id", "user": { "id", "name" }, "text", "createdAt" }`
- `{ "type": "over_scored", "innings", "over", "runs", "bucket" }` (`runs` includes extras; also sent for a partial over when an innings ends mid-over)

Replay on connect (missed balls since `since`, then live):
1. Subscribe the socket to the match room in buffering mode **before** reading the backlog; live events that arrive meanwhile are buffered.
2. Fix a replay high-water mark (the match's last seq at that moment).
3. Send the backlog `seq > since` up to the high-water mark from the database in batches of 500.
4. Flush the buffered balls in seq order, skipping any seq already sent (deduplicate), then switch the socket to live mode.

Retention runs only when a new cycle starts and keeps the previous cycle, so it cannot remove rows during a replay that takes milliseconds. No extra locking is needed.
Historical gaps caused by retention are allowed (if `since` is older than the oldest retained ball, replay starts there). Gaps or duplicates within retained replay and live delivery are not.
Close codes: 4004 unknown match, 4000 bad params.

### POST /api/matches/:id/predictions  **[contract]**  (FR-PRED-01..03)
Auth: fan or admin
Request: `{ "innings": 1|2, "over": int (1-based, 1–5), "bucket": "0-5"|"6-10"|"11+" }`
Success: 201 `{ "prediction": { "id", "innings", "over", "bucket", "points": null } }`
Errors: 400 VALIDATION_ERROR, 401, 404, 409 ALREADY_PREDICTED, 409 OVER_LOCKED (the over's first delivery, legal or illegal, has been bowled; or the over or innings is already finished)
Side effects: insert into predictions (the server fills in the current cycle)

### GET /api/matches/:id/leaderboard  **[contract]**  (FR-LB-01)
Auth: none
Success: 200 `{ "leaderboard": [ { "rank": 1, "userId", "name", "points": 23, "predictions": 5 } ] }`
Points accumulate across all cycles of the match.
(Copy the brief's shape if it gives one.)

### POST /api/matches/:id/chat  **[contract]**  (FR-CHAT-01..03)
Auth: fan or admin
Request: `{ "text": string (1–280) }`
Success: 201 `{ "message": { "id", "user": { "id", "name" }, "text", "createdAt" } }`
Errors: 400, 401, 404, 422 MESSAGE_REJECTED, 429 RATE_LIMITED (add a `Retry-After` header)
Side effects: insert chat_messages, broadcast `type: "chat"`
Rate limit: 5 per 10 s per user (checked before moderation)

### GET /api/matches/:id/chat?limit=50  (ours)
Auth: none. Success: 200 `{ "messages": [...] }` newest last.

### POST /api/matches/:id/ask  **[contract]**  (FR-AI-02..04)
Auth: fan or admin
Request: `{ "question": string (1–300) }`
Success: 200 `{ "answer": "..." }`
Errors: 400, 401, 404, 429 RATE_LIMITED
Rate limit: 5 requests/minute per authenticated user
Notes: on LLM failure or timeout (8 s), still 200 with an honest fallback answer.

### POST /api/matches/:id/simulate  **[contract]**  (FR-SIM-05)
Auth: admin only (403 for fans)
Request: `{ "action": "start" | "stop" | "reset" }` (check the brief)
Success: 200 `{ "status": "live" | "stopped" }` (check the brief)
`reset` starts a new cycle from innings 1, over 1. Sequence numbers are never reset, and earlier predictions keep their original cycle.
