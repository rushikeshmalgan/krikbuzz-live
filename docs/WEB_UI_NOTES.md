# Web UI handover

## 1. Summary

- The Next.js page at `/` follows match `demo` in a mobile layout capped at 520px, with separate day and night themes (since the 26 Dec redesign merge).
- Live shows the score (rolling digits), chase, current over (ball chips) and newest-first commentary grouped by over (the latest two open, earlier overs behind a button), with a slim score bar pinned at the top once the over scrolls away. The header's live mark carries the viewer count ("LIVE · 12").
- Fans can sign up, sign in and sign out. Guests can still follow the match, rankings and chat.
- Predict offers the next unstarted over, personal results and a live leaderboard. Chat shows the latest 50 messages; a fan's own message shows at once, faded, until the server confirms it. Ask answers questions about the match, also by voice where the browser has speech recognition.
- An admin sees Start, Stop and Reset on Live (the admin bar). Fans never see it; the server checks the role.
- All four tabs share one socket. Reconnects rely on ordered server replay for missed balls.

## 2. Change log

- 2026-12-27 · `HEAD` · Claude Code, on main: (1) Live keeps a slim score bar with this over's chips pinned at the top once the over strip scrolls away (`LivePanel` in page.tsx; aria-hidden, since it repeats the page). (2) Commentary is grouped by over (`oversNewestFirst` and `battingSide` in match.ts): a small heading per over with the side batting, its runs and wickets; the over being bowled and the one before stay open, earlier overs wait behind "Show earlier overs (n)". (3) Chat shows the sender's own message at once, faded with "Sending…", and empties the box; the server's copy replaces it, or a failed send removes it and puts the text back (`withOutgoing` in chat-messages.ts). Other fans still get a message only after moderation. (4) A hidden page (a tab in the background, a locked phone, a shut lid) closes its socket and reconnects with `since` when shown (`onHidden`, `onVisible`, `refresh` in feed.ts), so it leaves the viewer count at once. On return the replay brings the balls, and `refresh()` the match status, chat and rankings; over results the socket missed are worked out from the replayed balls (`scoredOvers` in predictions.ts, as the server's `score-over.ts` sums them). Needed because Render's proxy answers the server's pings itself: the heartbeat alone never removed a sleeping laptop there.
- 2026-12-26 · `4e773f0` · Claude Code merged light theme C into main (branch `ui-light-polish-c`, rebased on `fd53f16`; variant B's commit comes first and C builds on it). By day only: a white sheet on a pale green outfield with faint mown stripes (a soft green edge on phones), the score on a pale green panel with amber lamps and a red ball, boundary rows tinted pale amber and wicket rows pale red (a new one flashes first, with no flash under reduced motion), and a thin red line along the live header. Night is unchanged. Also in both themes: `ballNumber()` labels each delivery with the ball it is bowled on (legal balls so far + 1, at most 6), so a wide before the first legal ball reads 3.1, not 3.0; and the Ask question box lines up with the intro (no double indent).
- 2026-12-26 · `0279bb9` · Claude Code merged the redesign (`ui-redesign` at `485d6a0`, PR #6) into main, resolved locally, and brought back the viewer count in the live mark. Main's Ask tab, voice Ask, accessibility pass and admin bar are kept, with their CSS moved to the redesign's tokens (the merge commit lists the mapping). `49c84f0` (web-ui only: skip buffered balls at or below the replay cursor) is not included: `feed.ts` already drops a ball it has (`feed.test.ts`, "uses REST only at startup"). On the server, a delayed broadcast can still add one to `replay_done.count` in that race.
- 2026-12-25 · main · Built on main by Claude Code, not on web-ui: the Ask tab (`ask.tsx`, `ask-client.ts`), the accessibility pass (`latestAnnouncement`, spoken scores, `chatNotice`), voice Ask (`voice.ts`, `voice-button.tsx`) and the admin bar (`admin.ts`, `admin-bar.tsx`).
- 2026-12-25 · `485d6a0` · The redesign on `ui-redesign`, nine commits from `69039ee`: Archivo and IBM Plex Mono, separate day and night themes with fewer cards, a circular theme reveal, rolling score digits and moments, ball chips, commentary and tab motion, a small-caps live mark with a pulsing dot, one line for every icon and a line-only stadium.
- 2026-12-24 · `c4f9ef1` · Added a per-fan `replay_done` marker and used its count for the recovery banner so paused play and clock differences cannot skew the result. Updated the API spec and replay tests. Formatted the stadium SVG component from main to pass repository lint.
- 2026-12-24 · `6e51bd0` · Synced with `9ef0178` after PR #4 put the web replay client on main. The application files were identical.
- 2026-12-24 · `c20fe4c` · Merged `origin/main` at `b8c848a` to test against server replay, performance fixes, AI on every ball and the daytime stadium illustration.
- 2026-12-24 · `755d9c8` · Removed reconnect GETs now that the server replays missed balls. Count unique recovered deliveries and apply AI lines only to balls already present.
- 2026-12-24 · `d5ca528` · Added a dark stadium palette and a theme switch on every tab so fans can change the colours without interrupting play.
- 2026-12-24 · `26ee6f5` · Separated production TypeScript inputs from Vitest tests after Vercel failed with TS2307. The workspace typecheck still covers tests.
- 2026-12-24 · `8e8ff88` · Switched to a light printed scorecard palette for daylight reading. Ink boundaries and red wickets make the two events easy to distinguish.
- 2026-12-24 · `3c10b23` · Added accounts, moderated chat, predictions and live rankings so fans can participate without losing the score.
- 2026-12-23 · `9d2bede` · Verified the local server contract, corrected legal extras and finished overs, stopped permanent reconnect loops, added full jitter and centralised the theme for the next redesign.
- 2026-12-23 · `b71a1fb` · Added this handover so the merge agent can check the web changes and replay dependencies.
- 2026-12-23 · `0119938` · Built the Live screen, placeholder tabs, feed and tests so fans can follow the demo across disconnects.

Use a separate `web-ui` checkout. Update this file in the same commit as every change.
A commit cannot store its own literal hash. Before the next edit, replace `HEAD` above with the output of
`git log -1 --format=%h -- docs/WEB_UI_NOTES.md`, then prepend the new `HEAD` entry.

## 3. Files

Paths relative to `apps/web/`.

- `src/app/page.tsx` — Tabs, theme switch, Live display (score, live mark with the viewer count, Announcer, admin bar, over, commentary by over, pinned score), Retry and shared account, feed, chat cooldown and pick history.
- `src/app/view-transitions.ts` — The theme reveal (a circle from the toggle's centre) and the tab cross-fade, with View Transitions where supported; both change at once without support or under reduced motion. Tests: `view-transitions.test.ts`.
- `src/app/score-roll.ts` — Which score digits changed, so only those roll. Tests: `score-roll.test.ts`.
- `src/app/ball-chip.ts` — A delivery's chip kind in the over strip (dot, run, four, six, wicket, extra). Tests: `ball-chip.test.ts`.
- `src/app/ask.tsx`, `src/app/ask-client.ts` — The Ask tab: question box, suggestions, answer cards, waits and errors. Tests: `ask-client.test.ts`.
- `src/app/voice.ts`, `src/app/voice-button.tsx` — Voice Ask: the browser's speech recognition fills the question box. Tests: `voice.test.ts`.
- `src/app/admin.ts`, `src/app/admin-bar.tsx` — The admin bar: Start, Stop, Reset with `POST /api/matches/demo/simulate`, confirms for Stop and Reset. Tests: `admin.test.ts`.
- `src/app/break-notice.ts` — The countdown during a break between innings or matches. Tests: `break-notice.test.ts`.
- `src/app/single-flight.ts` — One request at a time for a repeated action. Tests: `single-flight.test.ts`.
- `src/app/no-raw-html.test.ts` — Fails if any file renders raw HTML.
- `src/app/api.ts` — JSON requests, Bearer header, timeout, 401 notification and structured errors.
- `src/app/account.ts` — Restore, save and clear the session and open the sheet on 401.
- `src/app/auth-sheet.tsx` — Modal signup and login forms, validation, focus and cancellation.
- `src/app/use-snapshot.ts` — Load public chat or rankings, cancel stale requests and retry failed reads.
- `src/app/chat.tsx` — Message log, composer, counter, moderation errors and sender cooldown.
- `src/app/chat-messages.ts` — Merge by ID, sort, cap history and count Unicode code points.
- `src/app/predict.tsx` — Bucket selection, POST, conflicts, results and ranked table.
- `src/app/predictions.ts` — Next open over, buckets and points.
- `src/app/pick-history.ts` — Store accepted picks per fan and attach results within the same cycle.
- `src/app/feed.ts` — Initial match snapshot, six socket message types, replay cursor, marker-driven banner and retry timers.
- `src/app/match.ts` — Types, sequence filtering, cycle changes, chase maths and delivery labels.
- `src/app/api.test.ts` — Public GET, authenticated POST, 401 and Retry-After tests.
- `src/app/chat-messages.test.ts` — History merging, echoed sends, retention and Unicode tests.
- `src/app/predictions.test.ts` — Over boundaries, opening extras, points and result retention tests.
- `src/app/feed.test.ts` — Socket-only recovery, replay markers, early commentary, deduplication, cycles, close codes, jitter and timer cleanup.
- `src/app/match.test.ts` — Chase, extras, over slots, duplicates and cycle tests.
- `src/app/layout.tsx` — Metadata, local fonts, global stylesheet and the script that selects the theme before first paint.
- `src/app/globals.css` — Edit the first `:root` block for both palettes, stadium colours, typography, spacing, sizes and radii. Each `light-dark()` pair lists day first. Day-only values (the desk and its stripes, the moment-row tints, the radii) are in the `:root:not([data-theme='dark'])` block below it.
- `src/app/icons.tsx` — Inline SVG brand, tab icons and India/Australia flags.
- `src/app/stadium.tsx` — Replaces `src/app/stadium.svg`. The inline stadium illustration uses theme variables for its palette.
- `src/app/fonts/archivo-variable.woff2` — Archivo, variable in weight and width: words and the score (expanded and heavy).
- `src/app/fonts/archivo-OFL.txt` — Archivo font licence.
- `src/app/fonts/ibm-plex-mono-400.woff2`, `src/app/fonts/ibm-plex-mono-600.woff2` — IBM Plex Mono for every other number (overs, rates, the viewer count).
- `src/app/fonts/ibm-plex-mono-OFL.txt` — IBM Plex Mono font licence.
- `next.config.ts` — Selects the build TypeScript config for production and keeps the default for development.
- `tsconfig.build.json` — Inherits the web compiler options and excludes the test files matched by Vitest.
- `vitest.config.mts` — Removed `passWithNoTests` so missing tests fail the run.

## 4. Data flow

Server references use `apps/server/src/` and `docs/API_SPEC.md` in this checkout, including replay commit `7c51ec4`.

The marker spans `realtime/replay.ts` (counts successful sends) and `realtime/hub.ts` (sends to one socket through the normal backpressure check). See `realtime/replay.test.ts` for deduplication and failure cases and `realtime/realtime.integration.test.ts` for actual frame order.

**Startup** — Fetch both endpoints in parallel without caching, then open the socket. Each REST request times out after 15 seconds. Match Retry starts a fresh subscription.

- `GET /api/matches` returns an array. Select `id === 'demo'`. Read `teamA`, `teamB`, `status`, `cycle` and `lastSeq`. Use `lastSeq` for Paused and to withhold picks while the initial history trails the summary.
- `GET /api/matches/demo/balls?since=0` returns `{ balls: Ball[] }` in ascending sequence order. The UI reads every Ball field below except `matchId`, `commentarySource` and `createdAt`. It uses `bowler` and `batter` when `commentary` is null.
- `/ws?matchId=demo&since=<lastSeq>` sends JSON text. Only balls with safe integer `seq` advance the cursor. Ignore unknown frame types. Ball timestamps play no role in recovery.

**Socket frames** — See `matches/views.ts`, `realtime/hub.ts`, `chat/routes.ts` and `predictions/{live,leaderboard}.ts`.

```text
Ball = { seq, matchId, cycle, innings, over, ballInOver, legal, runs, extras, extraType,
         wicket, batter, bowler, score: { runs, wickets, overs, runRate },
         commentary, commentarySource, createdAt }
{ type: "ball", ...Ball, sentAt }
{ type: "replay_done", count, gap? }          gap: retention deleted balls the fan missed
{ type: "match_status", status, resumesAt }
{ type: "viewers", matchId, count }           also `viewers` in GET /api/matches
{ type: "commentary", seq, text, source: "ai" }
{ type: "chat", id, user: { id, name }, text, createdAt }
{ type: "over_scored", innings, over, runs, bucket }
{ type: "leaderboard", leaderboard: [{ rank, userId, name, points, predictions, exact, close }] }
```

**Commentary** — Replace `commentary` and `commentarySource` on a retained ball with the matching `seq`. Other broadcasts can overtake replay. Discard any line that arrives before its ball or after its cycle has left the feed. Commentary never advances the cursor or changes the recovered count.

**Auth** — `POST /api/auth/signup` takes `{ email, password, name }` and returns 201. `POST /api/auth/login` takes `{ email, password }` and returns 200. Save `{ token, user: { id, email, name, role } }` under `krikbuzz.session` in localStorage. Use `token` for `Authorization: Bearer` on chat and prediction writes, `id` for ownership and `name` for the account button. Blocked storage falls back to memory. Sign-out clears the session. Any HTTP 401 clears it and opens the sheet. Errors use `error.code` and `error.message`.

**Chat** — On open, `GET /api/matches/demo/chat?limit=50` returns `{ messages }`. `POST /api/matches/demo/chat` takes `{ text }` and returns 201 `{ message }`. Both use the socket shape without `type`. Count 1–280 trimmed Unicode code points and reject NUL. Merge by numeric `id` because the broadcast precedes the POST response. Sort by ISO `createdAt` then ID and keep 50. Show “Message blocked” for 422 `MESSAGE_BLOCKED`. On 429, disable Send for `Retry-After` seconds, falling back to the server's 10-second window. The server counts five valid attempts per fan per window, including blocked messages.

**Predictions** — `POST /api/matches/demo/predictions` takes `{ innings, over, bucket }`. Use one-based overs and `0-5`, `6-10` or `11+`. The first delivery locks an over, including a wide or no-ball. Offer the next unstarted over, crossing innings and cycle boundaries. Pause picks while reconnecting. Handle 409 `OVER_LOCKED` and `ALREADY_PREDICTED` separately.

The response wraps `{ id, innings, over, bucket, points: null }` in `prediction`. Store the requested cycle locally. For `over_scored`, use the latest ball's cycle if innings and over match. Show `runs` including extras. Compare buckets for 10 exact, 3 adjacent or 0 points.

**Leaderboard** — Predict loads `GET /api/matches/demo/leaderboard`. The response is the socket shape without `type`. A newer live table takes precedence over the pending GET. Show `rank`, `name`, `predictions` and `points`. Highlight `userId` matching the session. `exact` and `close` are unused. Rankings cover the top 50 across cycles.

**Verified scoring** — `db/seed.ts` seeds five overs per innings. `sim/simulator.ts` and `sim/engine.ts` put India (`teamA`) first and Australia (`teamB`) second. The latest ball supplies the batting innings and score. The summary describes the next delivery. A new `cycle` clears ball history.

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
| 1011 | Server error during admission or replay | Automatic retry |
| 1006 | Browser reports a drop without a close frame, including heartbeat or backpressure termination | Automatic retry |

The client sends no data frames. The `ws` library can also reject malformed text (1007) or oversized input (1009). Only 4000 and 4004 stop automatic retries.

**Reconnect.**

1. Keep the highest accepted ball `seq` in memory, initially 0. Ignore `seq <= lastSeq`. Reload starts from 0.
2. A permanent rejection clears the banner. Retry starts over from REST.
3. For other closes, show `Reconnecting…` and reopen with `since=<lastSeq>`. Full jitter picks a fresh integer delay in milliseconds from zero through the current limit. Limits are 1, 2, 4, 8, then 10 seconds for every later failure.
4. On both initial join and reconnect, `realtime/replay.ts` sends retained balls above the cursor in order, then flushes buffered live deliveries. Append each new sequence immediately. Accept retention gaps. Reconnect never starts an HTTP read.
5. With `since` (including zero), the server sends one `replay_done` to this fan after flushing and before the next live ball. Its `count` includes the backlog and any additional buffered balls sent once. No marker on failure or when `since` is absent.
6. While reconnecting, accept the first nonnegative safe integer `count` from the current socket. Reset backoff and show `Back live · N missed balls recovered` for 3 seconds, using singular for one. After an interrupted replay, resume at the latest accepted sequence and display only the completed attempt’s count. Ignore initial join, stale, malformed and duplicate markers.

## 5. Contract assumptions

The UI assumes the running demo still uses the seeded innings length. The server reads `overs_per_innings` from the database but does not expose it in the match summary. A custom length would require a client change.

Prediction requests and responses omit `cycle`. The client assumes the targeted cycle is still current at insert time. An unseen admin reset or rollover during a delayed request can invalidate that mapping.

## 6. Temporary workarounds

There is no personal predictions GET. Keep the last ten accepted picks per fan in `krikbuzz.picks.demo.<userId>` on this browser, or in memory if storage fails. Retain 20 recent over events in memory to match late POST responses. Replace the local history when the server exposes picks and results.

## 7. Dependencies and config

No packages added. The app uses React, TypeScript and plain CSS. Next loads Archivo (variable weight and width) and IBM Plex Mono (400/600) from local WOFF2 files (`layout.tsx`, `next/font/local`). The icons, flags and stadium are local SVGs drawn with one line style (`.icon`).

At page load, use `krikbuzz.theme` in localStorage if it is `light` or `dark`. Otherwise read the device preference. The moon or sun button updates the root `data-theme` and saves the preference on this browser; where View Transitions exist and motion is allowed, the new theme spreads in a circle from the button. If storage is blocked, the choice lasts until reload.

Set `NEXT_PUBLIC_API_URL` (API base) and `NEXT_PUBLIC_WS_URL` (socket URL ending in `/ws`) before dev or build. The client adds `/ws` for a root socket path. Use `apps/web/.env.local` locally.

Vercel uses the Next.js preset with root `apps/web`. The preview for `8e8ff88` and production build for `07c1643` compiled, then failed resolving `vitest` in five test files. Vitest is a root dev dependency. Keep production type checking enabled and run the workspace typecheck with root dev dependencies installed.

## 8. How to verify

From the repo root with Node 22.12 or later in the 22.x series, run these commands. Use `npm.cmd` if PowerShell blocks `npm.ps1`.

```sh
npm ci
npm run test -w @krikbuzz/web
npm run typecheck -w @krikbuzz/web
npm run lint -w @krikbuzz/web
npm run build -w @krikbuzz/web
```

Expect 118 tests across 15 web files (26 Dec), clean type and lint checks, and a successful production build with `/` prerendered.

For both workspaces, point `TEST_DATABASE_URL` at an empty, disposable local test database. The integration tests clear tables. Run the following from the root.

```sh
npm run test
npm run typecheck
npm run lint
npm run build
```

Expect all server and web tests to pass, including the PostgreSQL replay suite, and both builds to complete.
After pushing `web-ui`, check the Vercel preview for that exact commit. Production tracks `main` and requires the fix to be merged.

In a fresh browser profile, check that the first load matches the device theme. Toggle with Enter, switch tabs, open the sign-in sheet and reload. The selected theme should remain. Changing themes while composing a message or selecting a prediction should preserve that input.

Use the backend in this checkout with a fresh local PostgreSQL database, generated development credentials and a local web origin allowed by CORS. See `apps/server/src/config.ts` for required variables. With a private ignored server environment configured, run these scripts from that root.

```sh
npm run migrate
npm run seed
npm run dev:server
```

With a running backend, run `npm run dev -w @krikbuzz/web`. At 390px, switch between `#live`, `#predict` and `#chat`. The score should keep updating over one socket. Interrupt the connection while deliveries continue, then restore it. Check both banners, the reconnect cursor and one row per retained sequence in the current cycle. The network panel should show a new socket with the last accepted sequence and no reconnect GETs. Pause play and reconnect again. Look for `replay_done` with zero and an immediate zero-ball banner that disappears after three seconds. A second socket without `since` should receive only live events.

Sign up, send a chat message and verify a second browser sees it once. Choose a bucket, submit it and watch for the result when the over closes. Compare points with the highlighted ranking on a fresh database. Sign out and confirm that chat history and Live stay readable.

**Local results (24 December 2026)**

- Before changing the protocol, ran the web feed against the server from `b8c848a` on disposable PostgreSQL. Recovered one missed delivery, then zero. PR #4 at `9ef0178` had identical server code.
- Ran the updated feed against this branch’s local server. The initial marker showed no banner. Reconnecting during paused play reported one recovered ball before the first live ball, then zero on a second reconnect. The banner cleared after three seconds. Only the two startup GETs ran. A second fan without `since` received live balls and no markers.

- Verified the production web build in Edge at 390px against `6d41ea9`. Live and Chat each recovered three balls. Predict recovered zero. Each reconnect used the correct cursor, excluded the first live ball and made no HTTP refill. No missing or duplicate sequences.
- Ran the feed in Node against unmodified server `6d41ea9` and disposable PostgreSQL. Verified two recovered balls, then zero on the next reconnect. Both counts excluded the next live delivery. Only the initial two GETs ran. Early and late AI commentary were tested with simulated socket frames.
- Verified dark and light device preferences, keyboard toggling, persistence, blocked storage, draft and prediction retention, and a live chase in Chromium. Checked the signed-in header at widths from 320px to 480px and the centred layout at 1280px.
- Light theme C (26 Dec): no text measured below 4.5:1 on any tab at 360px or 1440px. The lowest is the red WICKET tag at its row's flash peak, 4.73:1 (5.30:1 at rest). Ink and muted text on the score panel measure 16.61:1 and 6.15:1.
- Checked the new colours on Live during a chase, the auth sheet, selected and disabled prediction controls, the highlighted ranking and Chat. No horizontal overflow at 390px or 1280px.
- Ran the production app against unmodified server `ab73fdb` with disposable PostgreSQL and Chromium at 390px and 1280px. Verified guest access, keyboard controls, signup, login, sign-out, reload, denied storage and 401 recovery.
- Verified socket delivery and deduplication, Unicode length, real 422 and 429 responses, countdown expiry, both 409 responses, saved picks, live scoring and ranking updates.
- Interrupted chat and ranking reads recovered with Retry.

**Earlier local results (23 December 2026)**

- Verified locally with Chromium, a production web build, actual server processes, a disposable PostgreSQL cluster and an accelerated simulator. The checks covered all three frame shapes, both innings, cycle rollover, live scores and commentary, tab sharing and theme overrides.
- Invalid parameters and an unknown match produced 4000 and 4004 with manual Retry. An unavailable database and a terminated socket produced 1011 and 1006 with automatic recovery. No deployed service was tested.

## 9. Known gaps and next steps

- Deploy the server with `replay_done` before rolling out this web build. An older server leaves the banner at “Reconnecting…” because the client no longer guesses when replay ends.

- Picks do not sync across devices. The server does not replay `over_scored`. A missed or void over can show “No result” once play advances. The leaderboard still comes from the server.
- Only balls replay. Reopening Chat or Predict loads fresh history or rankings. A tab left open across a disconnect can miss chat messages or retain stale rankings until the next leaderboard broadcast.
- Match status is fetched once, so a later stop can go unnoticed.
