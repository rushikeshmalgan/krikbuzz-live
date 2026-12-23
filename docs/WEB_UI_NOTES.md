# Web UI handover

## 1. Summary

- The Next.js page at `/` follows match `demo` in a centred, mobile-first layout capped at 480px.
- Live shows the score, chase, current over and newest-first commentary.
- Predict and Chat are placeholders with a sticky scorebar. All three hash tabs share one subscription.
- The page handles loading, an empty feed, initial failure with Retry and socket recovery.

## 2. Change log

- 2026-12-23 · `HEAD` · Added this handover so the merge agent can check the web changes and replay dependencies.
- 2026-12-23 · `0119938` · Built the Live screen, placeholder tabs, feed and tests so fans can follow the demo across disconnects.

Use a separate `web-ui` checkout. Update this file in the same commit as every change.
A commit cannot store its own literal hash. Before the next edit, replace `HEAD` above with the output of
`git log -1 --format=%h -- docs/WEB_UI_NOTES.md`, then prepend the new `HEAD` entry.

## 3. Files

Paths relative to `apps/web/`.

- `src/app/page.tsx` — Tabs, score, over strip, commentary, connection status and Retry.
- `src/app/feed.ts` — REST requests, socket lifetime, gap recovery and timers.
- `src/app/match.ts` — Types, sequence filtering, cycle changes, chase maths and delivery labels.
- `src/app/feed.test.ts` — Mocked HTTP, sockets and timers for replay, gaps, backoff and cleanup.
- `src/app/match.test.ts` — Chase, extras, over slots, duplicates and cycle tests.
- `src/app/layout.tsx` — Metadata, local fonts and global stylesheet import.
- `src/app/globals.css` — Navy and lime theme, layout, navigation and loading states.
- `src/app/icons.tsx` — Inline SVG brand, tab icons and India/Australia flags.
- `src/app/stadium.svg` — Scoreboard background.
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
- `GET /api/matches/demo/balls?since=0` supplies `balls[]`. Each delivery uses `seq`, `cycle`, `innings`, `over`, `ballInOver`, `runs`, `extras`, `extraType`, `wicket`, `score.runs`, `score.wickets`, `score.overs`, `score.runRate` and `commentary`. Null commentary falls back to `bowler`, `batter` and the delivery label.
- On `/ws?matchId=demo&since=<lastSeq>` the client handles only `type: "ball"` with a safe integer `seq` and the same delivery fields. It ignores `commentary`, `over_scored`, `leaderboard`, `chat` and other message types. It never reads `legal`, `commentarySource`, `sentAt`, `createdAt` or the ball's `matchId`.

**Scoring.** The latest ball supplies the score. A change between known cycles or a drop from innings 2 to 1 clears history. For the latest innings and over, sum `runs + extras` and leave `6 - ballInOver` empty slots. Commentary positions use `(over - 1).ballInOver`.

In innings 2, need = final innings-1 runs + 1 − current runs. Balls left = `30 - ((over - 1) * 6 + ballInOver)`. Required rate = `need * 6 / ballsLeft`. Hide the chase if the first total is missing, the target is reached, no balls remain or ten wickets have fallen.

**Reconnect.**

1. Keep the highest accepted ball `seq` in memory, initially 0. Ignore `seq <= lastSeq`. Reload starts from 0.
2. On close, show `Reconnecting…` and reconnect with `since=<lastSeq>` after 1, 2, 4, 8, then 10 seconds per attempt.
3. On every open or live sequence jump, buffer frames and fetch `/api/matches/demo/balls?since=<lastSeq>`. If the first newer buffered ball still skips a number, repeat the read once. Apply REST first, then buffered balls, deduplicating both.
4. A failed refill closes the socket. Success resets backoff. After reconnect, show `Back live · N missed balls recovered` for 3 seconds, using singular for one. N counts rows above the previous cursor in the final REST response. Buffered-only frames and expired history are excluded.

## 5. Contract assumptions

- The demo uses five six-ball overs per innings (PRD FR-SIM-01), ten wickets, `teamA` batting first and `teamB` second. The client picks the team from the latest ball's innings.
- A no-ball label assumes one extra plus any bat runs. A sequence jump triggers a check because the client expects broadcast balls to be readable over REST.
- The client tolerates missing `cycle`. Without it, a reset within innings 1 is undetectable.

## 6. Temporary workarounds

At `0119938`, server replay is pending. Keep the REST refill until ordered replay works across the join window. The protocol has no replay-complete message. Preserve a way to count recovered balls before removing the refill.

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

Expect 10 tests across two files, no type or lint errors, and a successful production build with `/` prerendered.

With a running backend, run `npm run dev -w @krikbuzz/web`. At 390px, switch between `#live`, `#predict` and `#chat`. The score should keep updating over one socket. Interrupt the connection while deliveries continue, then restore it. Check both banners, the reconnect cursor and one row per retained sequence in the current cycle.

## 9. Known gaps and next steps

- Browser checks used a simulated feed. Verify recovery against the deployed backend after merging.
- Predict and Chat have no actions. Live ignores later commentary replacements.
- Match status is fetched once, so a later stop can go unnoticed. All socket close codes retry, including permanent parameter errors.
