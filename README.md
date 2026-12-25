# Krikbuzz Live

A real-time cricket match centre. A simulated match is played ball by ball. Fans follow it live, predict each over's runs, climb a leaderboard and chat. They can also ask an AI assistant about the match, and it answers only from the match's own data.

Built for the AccioJob India AI Open, Round 2.

## Live

- **The link to submit: https://krikbuzz-live-589s.onrender.com**. One origin serves the web app (`/`), the API (`/api/*`; health: `GET /api/health`) and the live feed (`/ws`). The free server sleeps after 15 idle minutes, so the first visit after that takes about a minute.
- Live feed: `wss://krikbuzz-live-589s.onrender.com/ws?matchId=demo`. Add `&since=<seq>` to get the balls after that seq first, then the live ones.
- Mirror: https://krikbuzz-live-nine.vercel.app, the same web app on Vercel, calling the server above. It shows the page at once while the server wakes.

## Test logins

- Fan: sign up in the web app with any email, a name and a password of at least 8 characters, or use `POST /api/auth/signup`.
- Admin (can start, stop and reset the match with `POST /api/matches/demo/simulate`): _to be added by the author before submission._
- **After grading, rotate the admin password**: run `npm run admin:reset-password` with `DATABASE_URL` (the production database) and the new `ADMIN_PASSWORD` set in the shell for that one command, not in `.env` (a later `npm run dev` would bowl into production). Deploys keep it: the seed never changes an existing admin. Tokens already issued stay valid for up to 7 days; to end them at once, also change `JWT_SECRET` on Render (this signs every fan out).
- Keeping it live until 31 Jan 2027 on free plans (Render sleeps after 15 idle minutes; Supabase pauses a project after 7 quiet days; one free Render service per workspace): see [Free hosting](ARCHITECTURE.md#free-hosting-until-31-jan-2027-limits-restarts-and-storage-24-dec-night).

## Feature status (25 Dec 2026)

**Live** means checked on the live site; **built and tested** means implemented with passing tests but not running live; **not done yet** means planned.

| Feature                                                                                                                                                                   | Status                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Sign up, log in, JWT, fan and admin roles, auth rate limit                                                                                                                | Live                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| Simulated match, match list, ball feed with `since`                                                                                                                       | Live                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| Breaks between play: off by default since 25 Dec, so balls keep coming every 2.5 s across innings and matches; a break shows `upcoming` / `innings_break` and a countdown | Built (`PRE_MATCH_MS`, `INNINGS_BREAK_MS`; both default to 0, because the brief asks for a ball at least every 3 s). Predictions stay open during a break                                                                                                                                                                                                                                                                                                                                                                                |
| WebSocket feed: a room per match, broadcast after the database commit, heartbeat, slow fans dropped                                                                       | Live. In the latest load tests (25 Dec), 50 and then 200 read-only clients each got every ball once and in order: at most 327 ms (50) and 447 ms (200) from the ball being bowled to its arrival, with the server's own share about 122 ms. 200 is the largest run so far                                                                                                                                                                                                                                                                |
| Reconnect replay: a fan that reconnects with `since` gets the balls it missed, then the live ones, each once and in order                                                 | Live (24 Dec)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| Over predictions (0–5, 6–10 or 11+ runs; closed once the over's first ball is bowled), scoring, leaderboard                                                               | Live                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| Chat with a rate limit and moderation: the word list, then an LLM check; the word list also applies to signup names (422)                                                 | Live. The LLM check is built and tested with a fake LLM and runs once the API key is set on Render; without it, or if the LLM fails or is slow, the word list decides                                                                                                                                                                                                                                                                                                                                                                    |
| AI commentary on every ball while quota allows; big moments first; templates otherwise                                                                                    | Built and tested with a fake LLM, but not running in production yet: on 25 Dec every live ball had its template line. It starts once `LLM_PROVIDER`, `LLM_MODEL` and `LLM_API_KEY` are set on Render. At the defaults (`LLM_MAX_PER_MINUTE` 8, `LLM_DAILY_BUDGET` 100), AI lines go to wickets, fours, sixes and an over's last ball, at most 5 a minute while fans watch; other balls keep their template line, as does every ball once commentary's share is used up or for 60 s after the provider refuses a call (429)               |
| Grounded Ask (`POST /api/matches/:id/ask`)                                                                                                                                | Built and tested with a fake LLM; runs once the key is set on Render. The web app's Ask tab uses it (25 Dec). A simple calculation (the score, overs, run rate or target, asked in plain words) gets an exact answer from the match data and uses no LLM call; every other question goes to the grounded LLM. Ask, the chat check and commentary share one LLM limit, and commentary may use at most 70% of it, so it can't use up Ask's calls. Without a key or with no call left, an open question is told AI answers aren't available |
| Web app: live score and commentary, accounts, predictions and leaderboard, chat, Ask                                                                                      | Live, checked at 320 to 1440 px wide (25 Dec). Ask tab added 25 Dec: question box, suggested questions, answer cards, waiting, 429 countdown and error states                                                                                                                                                                                                                                                                                                                                                                            |
| Not done yet                                                                                                                                                              | Contract tests against the live link (T-018), the innings summary (T-021), a bonus feature (T-022)                                                                                                                                                                                                                                                                                                                                                                                                                                       |

## Run it locally

Needs Node 22 (`>=22.12 <23`) and Postgres.

1. `npm ci`
2. Copy `.env.example` to `.env` in the repo root and fill it in (names below). For `npm run dev`, where the web app runs on its own port, put the `NEXT_PUBLIC_*` values in `apps/web/.env.local`.
3. `npm run migrate`, then `npm run seed`. The seed creates the demo match and the admin user, and is safe to run again.
4. `npm run dev`: the API and WebSocket on port 4000, the web app on port 3000. Or, as in production, `npm run build` then `npm start -w @krikbuzz/server`: one server on port 4000 for the app, the API and the WebSocket.

Point `DATABASE_URL` at a local database: the server's simulator bowls balls into whichever database it is given. `SIM_ENABLED=false` turns the simulator off.

## Environment

`.env.example` lists every name with a comment and no values.

| Name                                        | Meaning                                                                                                                                                                                                     |
| ------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `DATABASE_URL`                              | Postgres connection string (required)                                                                                                                                                                       |
| `JWT_SECRET`                                | At least 32 random characters (required)                                                                                                                                                                    |
| `ADMIN_EMAIL`, `ADMIN_PASSWORD`             | The seeded admin; the password has at least 8 characters (required)                                                                                                                                         |
| `CORS_ORIGIN`                               | Comma-separated web origins, e.g. `http://localhost:3000` (required)                                                                                                                                        |
| `PORT`                                      | Default 4000                                                                                                                                                                                                |
| `TRUST_PROXY_HOPS`                          | Proxies in front of the server, default 1; 0 locally                                                                                                                                                        |
| `AUTH_RATE_LIMIT_MAX`                       | Signups and logins per IP per minute, default 120                                                                                                                                                           |
| `SIM_INTERVAL_MS`, `SIM_ENABLED`            | The simulator: milliseconds between balls (default 2500), and on or off (default on)                                                                                                                        |
| `PRE_MATCH_MS`, `INNINGS_BREAK_MS`          | Breaks without balls, in ms: after a match's result and after innings 1. Default 0 = no break (20000 and 10000 until 25 Dec)                                                                                |
| `LLM_PROVIDER`, `LLM_MODEL`, `LLM_API_KEY`  | The AI: `groq` or `gemini`. Set all three or none; without a key the server uses templates                                                                                                                  |
| `LLM_MAX_PER_MINUTE`                        | LLM calls in any 60 s, for AI commentary, Ask and the chat check together, default 8; commentary may use at most 70%                                                                                        |
| `LLM_DAILY_BUDGET`                          | LLM calls per UTC day, for the same three together, default 100; commentary may use at most 70%; 0 means no LLM calls                                                                                       |
| `LOG_PROXY_CHAIN`                           | Temporary deploy diagnostic, default false                                                                                                                                                                  |
| `TEST_DATABASE_URL`                         | Tests only: a local database whose name ends in `_test`. The tests wipe it                                                                                                                                  |
| `NEXT_PUBLIC_API_URL`, `NEXT_PUBLIC_WS_URL` | Web app on another origin (`npm run dev`, the Vercel mirror): the API's base URL, and the WebSocket URL ending in `/ws`. Leave both empty when the server serves the built app: it then uses its own origin |

## Checks

- `npm test` runs the server and web tests. Tests that need Postgres use `TEST_DATABASE_URL`, and are reported as skipped without it. On 25 Dec: server 58 files and 841 tests, web 8 files and 57 tests, all passing.
- `npm run typecheck`, `npm run lint` (ESLint and Prettier), `npm run build` (compiles the server and exports the web app to `apps/web/out`, which the server serves).
- Load test: `npx tsx apps/server/src/scripts/load-ws.ts wss://<api-host>/ws?matchId=demo 50`
- Smoke test of a deployment: `npx tsx apps/server/src/scripts/smoke.ts https://<api-host> --origin https://<web-origin>`

## Docs

- [PRD](docs/PRD.md): what and why.
- [API spec](docs/API_SPEC.md): endpoints, WebSocket messages and the reconnect replay.
- [DB schema](docs/DB_SCHEMA.md): tables and constraints.
- [Architecture](ARCHITECTURE.md): how it works, the data model, and the decision log.
- [Tasks](docs/TASKS.md): the work, one task at a time.

## AI usage

How AI tools were used to build this, day by day: [docs/AI_USAGE.md](docs/AI_USAGE.md).
