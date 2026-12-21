# API spec

> Paths, field names and response shapes required by the brief are marked **[contract]**: never rename them. Anything else is ours and may change. Where the brief gives a shape, copy it here exactly.

**Base:** `https://<backend-host>`. JSON everywhere. Auth: `Authorization: Bearer <jwt>`.

**Error shape (every error):**
```json
{ "error": { "code": "VALIDATION_ERROR", "message": "Password must be at least 8 characters" } }
```
Codes: 400 VALIDATION_ERROR, 401 UNAUTHORIZED / INVALID_CREDENTIALS, 403 FORBIDDEN, 404 NOT_FOUND, 409 EMAIL_TAKEN / ALREADY_PREDICTED / OVER_LOCKED, 422 MESSAGE_REJECTED, 429 RATE_LIMITED, 500 INTERNAL (no stack traces).

---

### GET /api/health  **[contract]**  (—)
Auth: none
Success: 200 `{"status":"ok"}`. Exactly this body.

### POST /api/auth/signup  **[contract]**  (FR-AUTH-01)
Auth: none
Request: `{ "email": string, "password": string (≥8), "name": string (1–50) }`
Success: 201 `{ "token": "...", "user": { "id", "email", "name", "role" } }`
Errors: 400 VALIDATION_ERROR, 409 EMAIL_TAKEN
Rate limit: 10/min per IP

### POST /api/auth/login  **[contract]**  (FR-AUTH-02)
Auth: none
Request: `{ "email": string, "password": string }`
Success: 200 same shape as signup
Errors: 400, 401 INVALID_CREDENTIALS
Rate limit: 10/min per IP

### GET /api/matches  **[contract]**  (FR-MATCH-01)
Auth: none
Success: 200 `{ "matches": [ { "id": "demo", "teamA", "teamB", "status", "innings", "score": { "runs", "wickets", "overs": "3.4" }, "lastSeq" } ] }`
(Check the brief: if it wants a bare array, use that.)

### GET /api/matches/:id/balls?since=<seq>  **[contract]**  (FR-FEED-01)
Auth: none
Query: `since` integer ≥ 0, default 0. Return at most 500 balls, ascending by seq.
Success: 200 `{ "balls": [ Ball ] }`
Errors: 400 (since not an integer), 404 match not found

**Ball object** (same in REST and WebSocket):
```json
{
  "seq": 1042, "matchId": "demo", "cycle": 3, "innings": 1,
  "over": 2, "ballInOver": 4, "legal": true,
  "runs": 4, "extras": 0, "extraType": null, "wicket": false,
  "batter": "R. Sharma", "bowler": "M. Starc",
  "score": { "runs": 27, "wickets": 1, "overs": "2.4" },
  "commentary": "Driven through cover for four!",
  "createdAt": "2026-12-22T10:00:00.000Z"
}
```
`over` is 0-based (over 2 = the third over) or 1-based: pick one, write it here, and keep it the same in predictions.

### WebSocket /ws?matchId=<id>&since=<seq>  **[contract]**  (FR-RT-01..04)
Auth: none to watch.
Server → client messages:
- `{ "type": "ball", "seq": 1042, ...Ball }` **[contract: type + seq]**
- `{ "type": "commentary", "seq": 1042, "text": "..." }` (late AI line for a ball already sent)
- `{ "type": "chat", "id", "user": { "id", "name" }, "text", "createdAt" }`
- `{ "type": "over_scored", "innings", "over", "runs", "bucket" }`
Replay order on connect: missed balls since `since`, then live. Never a duplicate seq.
Close codes: 4004 unknown match, 4000 bad params.

### POST /api/matches/:id/predictions  **[contract]**  (FR-PRED-01..03)
Auth: fan or admin
Request: `{ "innings": 1|2, "over": int, "bucket": "0-5"|"6-10"|"11+" }`
Success: 201 `{ "prediction": { "id", "innings", "over", "bucket", "points": null } }`
Errors: 400 VALIDATION_ERROR, 401, 404, 409 ALREADY_PREDICTED, 409 OVER_LOCKED
Side effects: insert into predictions

### GET /api/matches/:id/leaderboard  **[contract]**  (FR-LB-01)
Auth: none
Success: 200 `{ "leaderboard": [ { "rank": 1, "userId", "name", "points": 23, "predictions": 5 } ] }`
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
Errors: 400, 401, 404, 429
Notes: on LLM failure or timeout (8 s), still 200 with an honest fallback answer.

### POST /api/matches/:id/simulate  **[contract]**  (FR-SIM-05)
Auth: admin only (403 for fans)
Request: `{ "action": "start" | "stop" | "reset" }` (check the brief)
Success: 200 `{ "status": "running" | "stopped" }`
