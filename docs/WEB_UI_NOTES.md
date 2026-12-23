# Web UI handover

## 1. Summary

- The Next.js page at `/` follows match `demo` in a centred, mobile-first layout capped at 480px.
- Live shows the score, chase, current over and newest-first commentary.
- Predict and Chat are placeholders with a sticky scorebar. All three hash tabs share one subscription.
- The page handles loading, an empty feed, initial failure with Retry and socket recovery.

## 2. Change log

- 2026-12-23 · `HEAD` · Verified the local server contract, corrected legal extras and finished overs, stopped permanent reconnect loops, added full jitter and centralised the theme for the next redesign.
- 2026-12-23 · `b71a1fb` · Added this handover so the merge agent can check the web changes and replay dependencies.
- 2026-12-23 · `0119938` · Built the Live screen, placeholder tabs, feed and tests so fans can follow the demo across disconnects.

Use a separate `web-ui` checkout. Update this file in the same commit as every change.
A commit cannot store its own literal hash. Before the next edit, replace `HEAD` above with the output of
`git log -1 --format=%h -- docs/WEB_UI_NOTES.md`, then prepend the new `HEAD` entry.

## 3. Files

Paths relative to `apps/web/`.

- `src/app/page.tsx` — Tabs, score, over strip, commentary, connection status and Retry.
- `src/app/feed.ts` — REST requests, socket lifetime, gap recovery and timers.
- `src/app/match.ts` — Types, sequence filtering, cycle changes, chase maths and delivery labels.
- `src/app/feed.test.ts` — Mocked HTTP, sockets, random draws and timers for recovery, close codes, jitter and cleanup.
- `src/app/match.test.ts` — Chase, extras, over slots, duplicates and cycle tests.
- `src/app/layout.tsx` — Metadata, local fonts and global stylesheet import.
- `src/app/globals.css` — Edit the first `:root` block for colours, typography, spacing, sizes, radii and illustration colours.
- `src/app/icons.tsx` — Inline SVG brand, tab icons and India/Australia flags.
- `src/app/stadium.tsx` — Replaces `src/app/stadium.svg`. The inline scoreboard illustration inherits theme variables.
- `src/app/fonts/barlow-condensed-600.woff2` — Semibold numbers.
- `src/app/fonts/barlow-condensed-700.woff2` — Bold score and numbers.
- `src/app/fonts/barlow-condensed-OFL.txt` — Barlow font licence.
- `src/app/fonts/inter.woff2` — Variable Inter for interface text.
- `src/app/fonts/inter-OFL.txt` — Inter font licence.
- `vitest.config.mts` — Removed `passWithNoTests` so missing tests fail the run.

## 4. Data flow

**Startup.** Fetch both REST endpoints in parallel without caching, then open the socket.
Each REST request has a 15-second timeout. Retry starts a fresh subscription.

- `GET /api/matches` returns an array. Select `id === 'demo'`. Read `teamA`, `teamB`, `status` and `lastSeq`. The summary's `lastSeq` only helps decide whether to show Paused.
- `GET /api/matches/demo/balls?since=0` returns `{ balls: Ball[] }` in ascending sequence order. The UI reads every Ball field below except `matchId`, `commentarySource` and `createdAt`. It uses `bowler` and `batter` when `commentary` is null.
- `/ws?matchId=demo&since=<lastSeq>` sends JSON text. Only `type: "ball"` with a safe integer `seq` is consumed. The client ignores `sentAt` and all other frame types.

**Verified server frames.** Server paths below are relative to `apps/server/src/` on `web-ui`. See `matches/views.ts`, `realtime/hub.ts` and `predictions/{live,leaderboard}.ts`. The ball fields are flat. Neither chat nor standalone commentary updates are emitted in this revision.

```text
Ball = { seq, matchId, cycle, innings, over, ballInOver, legal, runs, extras, extraType,
         wicket, batter, bowler, score: { runs, wickets, overs, runRate },
         commentary, commentarySource, createdAt }
{ type: "ball", ...Ball, sentAt }
{ type: "over_scored", innings, over, runs, bucket }
{ type: "leaderboard", leaderboard: [{ rank, userId, name, points, predictions, exact, close }] }
```

`createdAt` and `sentAt` are ISO timestamps. A scored over produces `over_scored` after the ball, then an asynchronous leaderboard on query success. Buckets are `0-5`, `6-10` and `11+`.

**Verified scoring.** `db/seed.ts` seeds five overs per innings. `sim/simulator.ts` and `sim/engine.ts` put India (`teamA`) first and Australia (`teamB`) second. The latest ball supplies the batting innings and score. The summary describes the next delivery. A new `cycle` clears history.

| `extraType` | `runs` | `extras` | `legal` | Strip |
| --- | --- | --- | --- | --- |
| `wide` | 0 | 1 | false | Wd pill |
| `noball` | Bat runs | 1 | false | Nb or Nb+4 for four off the bat |
| `bye` / `legbye` | 0 | Bye runs | true | Circle with B or Lb suffix |
| `null` | Bat runs or 0 on a wicket | 0 | true | Run or W circle |

Sum `runs + extras` for the latest innings and over. Only legal balls advance `ballInOver`. Leave `6 - ballInOver` empty slots unless the innings has ended. Commentary positions use `(over - 1).ballInOver`. Only bat runs earn FOUR or SIX.

In innings 2, need = final innings-1 runs + 1 − current runs. Balls left = `30 - ((over - 1) * 6 + ballInOver)`. Required rate = `need * 6 / ballsLeft`. Hide the chase if the first total is missing, the target is reached, no balls remain or ten wickets have fallen.

**Close codes.** `realtime/connection.ts` checks the query and match after the handshake. A wrong path gives HTTP 404 before upgrade.

| Code | Cause | UI |
| --- | --- | --- |
| 4000 | Missing, empty or repeated `matchId`, or repeated/invalid `since` (must be 1–15 digits when supplied) | Error and manual Retry |
| 4004 | Unknown match | Error and manual Retry |
| 1011 | Server error during admission | Automatic retry |
| 1006 | Browser reports a drop without a close frame, including heartbeat or backpressure termination | Automatic retry |

The client sends no data frames. The `ws` library can also reject malformed text (1007) or oversized input (1009). Only 4000 and 4004 stop automatic retries.

**Reconnect.**

1. Keep the highest accepted ball `seq` in memory, initially 0. Ignore `seq <= lastSeq`. Reload starts from 0.
2. A permanent rejection clears the banner. Retry starts over from REST.
3. For other closes, show `Reconnecting…` and reopen with `since=<lastSeq>`. Full jitter picks a fresh integer delay in milliseconds from zero through the current limit. Limits are 1, 2, 4, 8, then 10 seconds for every later failure.
4. On every open or live sequence jump, buffer frames and fetch `/api/matches/demo/balls?since=<lastSeq>`. If the first newer buffered ball still skips a number, repeat the read once. Apply REST first, then buffered balls, deduplicating both.
5. A failed refill closes the socket. Success resets the limit to one second. After reconnect, show `Back live · N missed balls recovered` for 3 seconds, using singular for one. N counts rows above the previous cursor in the final REST response. Buffered-only frames and expired history are excluded.

## 5. Contract assumptions

The UI assumes the running demo still uses the seeded innings length. The server reads `overs_per_innings` from the database but does not expose it in the match summary. A custom length would require a client change.

## 6. Temporary workarounds

`realtime/replay.ts` is still a no-op here. `sim/simulator.ts` increments the sequence atomically and `server.ts` broadcasts after commit, so REST can fill a live gap. Keep the refill until ordered replay covers the join window and the UI has a way to count recovered balls.

## 7. Dependencies and config

No packages added. The app uses React, TypeScript and plain CSS. Next loads Inter and Barlow Condensed (600/700) from local WOFF2 files. The icons, flags and stadium are local SVGs.

Set `NEXT_PUBLIC_API_URL` (API base) and `NEXT_PUBLIC_WS_URL` (socket URL ending in `/ws`) before dev or build. The client adds `/ws` for a root socket path. Use `apps/web/.env.local` locally.

## 8. How to verify

From the repo root with Node 22.12 or later in the 22.x series, run these commands. Use `npm.cmd` if PowerShell blocks `npm.ps1`.

```sh
npm ci
npm run test -w @krikbuzz/web
npm run typecheck -w @krikbuzz/web
npm run lint -w @krikbuzz/web
npm run build -w @krikbuzz/web
```

Expect 16 tests across two files, no type or lint errors, and a successful production build with `/` prerendered.

For a local backend, the README here is a placeholder. Use a fresh local PostgreSQL database, generated development credentials and a local web origin allowed by CORS. See `apps/server/src/config.ts` for required server variables. With your own ignored server environment configured, run these scripts from the root.

```sh
npm run migrate
npm run seed
npm run dev:server
```

With a running backend, run `npm run dev -w @krikbuzz/web`. At 390px, switch between `#live`, `#predict` and `#chat`. The score should keep updating over one socket. Interrupt the connection while deliveries continue, then restore it. Check both banners, the reconnect cursor and one row per retained sequence in the current cycle.

**Local results (23 December 2026)**

- Verified locally with Chromium, a production web build, actual server processes, a disposable PostgreSQL cluster and an accelerated simulator. The checks covered all three frame shapes, both innings, cycle rollover, live scores and commentary, tab sharing and theme overrides.
- Invalid parameters and an unknown match produced 4000 and 4004 with manual Retry. An unavailable database and a terminated socket produced 1011 and 1006 with automatic recovery. No deployed service was tested.

## 9. Known gaps and next steps

- Predict and Chat have no actions. Live ignores later commentary replacements.
- Match status is fetched once, so a later stop can go unnoticed.
