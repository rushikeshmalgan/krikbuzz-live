# DB schema (PostgreSQL)

Rules the code must never break live in constraints, so the database blocks bad data even if the code has a bug. Apply changes through migrations only (`apps/server/migrations/NNN_name.sql`, recorded in `schema_migrations`), never by hand in production. Applied migrations are never edited; add a new file instead.

Overs are **1-based** everywhere (database, API, predictions): over 1 is the first over of an innings.

```sql
CREATE EXTENSION IF NOT EXISTS citext;

CREATE TABLE users (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email         citext UNIQUE NOT NULL,
  name          text NOT NULL CHECK (length(name) BETWEEN 1 AND 50),
  password_hash text NOT NULL,
  role          text NOT NULL DEFAULT 'fan' CHECK (role IN ('fan','admin')),
  created_at    timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE matches (
  id              text PRIMARY KEY,            -- 'demo'
  team_a          text NOT NULL,
  team_b          text NOT NULL,
  status          text NOT NULL DEFAULT 'live' CHECK (status IN ('live','stopped')),
  cycle           int  NOT NULL DEFAULT 1,     -- which loop of the demo match
  last_seq        bigint NOT NULL DEFAULT 0,   -- seq is never reset or reused
  overs_per_innings int NOT NULL DEFAULT 5,
  state           jsonb NOT NULL DEFAULT '{}', -- simulator state to resume after restart (see "Match state")
  updated_at      timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE balls (
  match_id     text   NOT NULL REFERENCES matches(id),
  seq          bigint NOT NULL,
  cycle        int    NOT NULL,
  innings      smallint NOT NULL CHECK (innings IN (1,2)),
  over_no      int    NOT NULL CHECK (over_no >= 1),
  ball_in_over smallint NOT NULL,              -- 1-6 for legal balls; for wides/no-balls = legal balls already bowled (can be 0)
  legal        boolean NOT NULL,
  runs         smallint NOT NULL CHECK (runs BETWEEN 0 AND 7),  -- runs off the bat
  extras       smallint NOT NULL DEFAULT 0,    -- wides, no-balls, byes, leg-byes
  extra_type   text CHECK (extra_type IN ('wide','noball','bye','legbye')),
  wicket       boolean NOT NULL DEFAULT false,
  batter       text NOT NULL,
  bowler       text NOT NULL,
  score_runs   int NOT NULL,
  score_wkts   smallint NOT NULL,
  commentary   text,
  commentary_source text CHECK (commentary_source IN ('template','ai')),  -- 002: 'template' with the ball, 'ai' from T-014
  created_at   timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT balls_commentary_has_source
    CHECK ((commentary IS NULL) = (commentary_source IS NULL)),  -- 002: a line and its source go together
  PRIMARY KEY (match_id, seq)                 -- also the replay index
);
CREATE INDEX balls_over_idx ON balls (match_id, cycle, innings, over_no);

CREATE TABLE predictions (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id    uuid NOT NULL REFERENCES users(id),
  match_id   text NOT NULL REFERENCES matches(id),
  cycle      int  NOT NULL,
  innings    smallint NOT NULL CHECK (innings IN (1,2)),
  over_no    int  NOT NULL CHECK (over_no >= 1),
  bucket     text NOT NULL CHECK (bucket IN ('0-5','6-10','11+')),
  points     smallint CHECK (points IN (0,3,10)), -- null until scored
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id, match_id, cycle, innings, over_no)   -- FR-PRED-02
);
CREATE INDEX predictions_over_idx ON predictions (match_id, cycle, innings, over_no) WHERE points IS NULL;

CREATE TABLE scored_overs (                     -- makes scoring run exactly once (FR-PRED-05)
  match_id text NOT NULL, cycle int NOT NULL, innings smallint NOT NULL, over_no int NOT NULL,
  runs int NOT NULL, bucket text NOT NULL, scored_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (match_id, cycle, innings, over_no)
);

CREATE TABLE chat_messages (
  id         bigserial PRIMARY KEY,
  match_id   text NOT NULL REFERENCES matches(id),
  user_id    uuid NOT NULL REFERENCES users(id),
  text       text NOT NULL CHECK (length(text) BETWEEN 1 AND 280),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX chat_match_idx ON chat_messages (match_id, created_at DESC);
```

**Migrations:** `001_initial_schema.sql` creates everything above except the lines marked 002; `002_commentary_source.sql` (23 Dec) adds `balls.commentary_source` and `balls_commentary_has_source`. The column is nullable because balls stored before 002 have no commentary; every ball stored since has a template line.

## Why the `cycle` column
The demo match loops forever, so "innings 1, over 3" happens again every cycle. Predictions and scoring are keyed by cycle, so a prediction from the last loop can't block or score in this one. The API body stays `{innings, over, bucket}` as the contract says; the server fills in the current cycle. `/simulate reset` also starts a new cycle (innings 1, over 1); seq keeps counting up and earlier predictions keep their original cycle.

## Match state (`matches.state`)
The simulator saves its state in the same transaction as each ball (shape final since T-005, `src/sim/engine.ts` `SimState`). It describes the **next** delivery's situation:
- `innings`: the innings the next delivery belongs to (1 or 2).
- `over`: the over (1-based) the next delivery belongs to.
- `legalBallsInOver`: legal balls already bowled in that over (0–5).
- `deliveriesInOver`: deliveries already bowled in that over, legal **or illegal**. `0` means the over has not started (the T-009 lock reads this).
- `runs`, `wickets`: the batting side's score in this innings.
- `striker`, `nonStriker`, `nextBatter`: positions in the batting order.
- `firstInningsRuns`: `null` in innings 1; the first-innings total in innings 2 (target = this + 1).

`'{}'` means "a new cycle starts here" (the seed and `/simulate reset` write it). Any other value must be a complete state: a damaged one makes the tick fail and log, never silently restart the match.

An illegal first delivery (wide or no-ball) makes `deliveriesInOver` 1, so it locks the over too.

**Breaks (24 Dec, no schema change):** `matches.status` stays `live` or `stopped`. A break is read from what is already stored (`src/sim/breaks.ts`, `breakAt`). A complete state at `over` 1 with `deliveriesInOver` 0 can only have been written by the ball that ended the previous innings: in innings 1 by a cycle's result (the pre-match break), in innings 2 by innings 1's last ball (the innings break). `'{}'` (seed, reset) is no break. The break ends at that last ball's `created_at` plus `PRE_MATCH_MS` or `INNINGS_BREAK_MS`. The last ball is read with the match: `(SELECT created_at FROM balls WHERE balls.match_id = matches.id AND balls.seq = matches.last_seq)`, by the primary key, in `GET /api/matches`, the simulate response and the simulator's locked read.

## Key queries
- Feed (REST, brief: every ball after `since` in one response): `SELECT ... FROM balls WHERE match_id=$1 AND seq > $2 ORDER BY seq` with **no LIMIT** (uses the primary key). With 3 hours kept (26 Dec), `since=0` is at most about 4,320 balls, about 1.6 MB; the web app asks only for its last 200 balls.
- WebSocket replay (internal paging): the same query with `LIMIT 500`, repeated with the last returned seq until fewer than 500 rows come back. If `since` is older than the oldest retained ball, both naturally start at the oldest retained ball (gaps from retention are historical and allowed); the replay says so with `"gap": true` in `replay_done`, and pauses while more than 64 KiB wait on the fan's socket.
- Is an over open for predictions: read `cycle, state` from `matches` under `FOR SHARE` (see "Prediction insert"). The lock is decided from `matches.state`, **not** by searching `balls`.
- Leaderboard (all cycles: points accumulate across match loops; `leaderboard.ts`): `SELECT u.id, u.name, SUM(p.points), COUNT(*), COUNT(*) FILTER (WHERE p.points = 10) AS exact, COUNT(*) FILTER (WHERE p.points = 3) AS close FROM predictions p JOIN users u ON u.id = p.user_id WHERE p.match_id=$1 AND p.points IS NOT NULL GROUP BY u.id, u.name ORDER BY SUM(p.points) DESC, u.name, u.id LIMIT 50`. Shared ranks (1, 2, 2, 4) are worked out in code (`withRanks`, a pure function). `points IS NOT NULL` leaves out unscored and void predictions.
- Chat message (one statement, `chat/queries.ts`): `WITH inserted AS (INSERT INTO chat_messages (match_id, user_id, text) SELECT id, $2, $3 FROM matches WHERE id = $1 RETURNING id, user_id, text, created_at) SELECT inserted.*, users.name FROM inserted JOIN users ON users.id = inserted.user_id`. No row back means no such match (404); the sender's name comes in the same round trip. A deleted user's token fails the `user_id` foreign key (23503), answered as 401.
- Recent chat (GET): `SELECT ... FROM chat_messages c JOIN users u ON u.id = c.user_id WHERE c.match_id = $1 ORDER BY c.created_at DESC, c.id DESC LIMIT $2` (the order of `chat_match_idx`), reversed in code so the newest is last. Only an empty result runs a second query, to tell "no messages" from "no such match".

## Insert a ball (one statement; on the locked path, one transaction)
A ball is ONE statement, so one round trip to the database, and all or nothing like a transaction: `WRITE_BALL` in `simulator.ts`, or for an over's last ball the same steps plus the over's scoring (below). The simulator remembers the match as its last ball left it and works the next ball out in memory; the UPDATE's WHERE is the guard.
```sql
WITH moved AS (
  -- 1. Next seq, the new simulator state and (after innings 2) the next cycle ($4).
  --    Only if the match is live and still at the remembered last_seq ($2) and cycle ($3).
  UPDATE matches SET last_seq = last_seq + 1, cycle = $4, state = $5, updated_at = now()
  WHERE id = $1 AND status = 'live' AND last_seq = $2 AND cycle = $3
  RETURNING last_seq
), stored AS (
  -- 2. The ball itself, with that seq, its template commentary line (commentary_source =
  --    'template'; T-014 may replace it with an AI line after the broadcast) and
  --    created_at = when the ball was bowled, on the server's clock ($19).
  INSERT INTO balls (...) SELECT $1, moved.last_seq, $3, ..., 'template', $19 FROM moved
  RETURNING ...
), retained AS (
  -- 3. Retention (below), only if this ball ends the cycle ($20) and was stored.
  DELETE FROM balls WHERE $20 AND match_id = $1 AND EXISTS (SELECT 1 FROM moved)
    AND seq < (SELECT seq FROM balls WHERE match_id = $1
                 AND created_at >= $19::timestamptz - interval '3 hours' ORDER BY seq LIMIT 1)
)
SELECT * FROM stored;
```
No row back means the guard refused the ball: the match was stopped, started again or reset by `/simulate`, or another instance bowled (a deploy overlap). The statement then changed nothing, and the ball takes the locked path.

**An over's last ball (one statement since 23 Dec):** the three steps above, then the over's scoring, in ONE statement (`BALL_AND_CLAIM_AND_SCORE` in `score-over.ts`). One round trip, where the locked path takes six.
```sql
WITH moved AS (...), stored AS (...), retained AS (...),  -- 1-3 as above, $1-$20
claimed AS (
  -- 4. Claim the over: only if the ball was stored (FROM moved) and the over isn't claimed.
  --    $25 = the over's runs, extras included, added up by the simulator from the balls it
  --    stored (this ball isn't in `balls` yet for this statement, so it can't SUM them).
  --    $26 = the bucket, a pure function of those runs (bucketFor, in code).
  INSERT INTO scored_overs (match_id, cycle, innings, over_no, runs, bucket)
  SELECT $21, $22, $23, $24, $25, $26 FROM moved
  ON CONFLICT DO NOTHING
  RETURNING over_no
), scored AS (
  -- 5. Score every unscored prediction for the over, only if this claim inserted the row.
  --    $27-$29 are what a "0-5", "6-10" and "11+" prediction earn (pointsFor, in code).
  UPDATE predictions
  SET points = CASE bucket WHEN '0-5' THEN $27 WHEN '6-10' THEN $28 WHEN '11+' THEN $29 END
  WHERE match_id=$21 AND cycle=$22 AND innings=$23 AND over_no=$24 AND points IS NULL
    AND EXISTS (SELECT 1 FROM claimed)
)
-- 6. The stored ball for the broadcast, and whether this statement scored the over.
SELECT stored.*, EXISTS (SELECT 1 FROM claimed) AS over_scored FROM stored;
```
- **The over's runs, from memory:** the simulator adds every ball it stores to the over's total. It knows the total only if it stored every delivery of the over, and the guard keeps that true: if anyone else stores a ball, ours stores nothing and the locked path reads the match again. After reading the match mid-over (the first ball after a start or a restart, a refused ball) it doesn't know the total, so that over's last ball takes the locked path.
- **Why every prediction for the over is there:** a statement reads every table as it was when the statement began, even if it then waits for a lock (READ COMMITTED: only the row it waited for is checked again). An over locks at its first delivery (T-009): every prediction for it was saved before that delivery's statement committed, and the over's last ball is sent after that. A prediction this statement waits for (one holding the match row under `FOR SHARE`) is for a later over, and stays unscored as it should.
- **Except an over that ends at its first delivery** (all out, or the chase won, at the over's first ball, a wide included). That ball also locks the over, so a prediction for the over may be holding the match row while the statement waits, and the statement would not see it. So that ball (since 24 Dec) takes the lock first, in a statement of its own: `BEGIN; SELECT 1 FROM matches WHERE id = $1 FOR UPDATE;` this statement; `COMMIT`. The statement begins only once the lock is held, so it sees every prediction saved before, including one the lock waited for. The pool runs in pipeline mode (`db/pool.ts`): pg sends the four without waiting for each answer, so they cost one round trip (`lockThenWrite` in `sim/simulator.ts`).

**Locked path:** the first ball after a start, a ball the guard refused, and an over's last ball whose runs the simulator doesn't know.
```sql
BEGIN;
-- 0. Lock the match row and read the state. A second simulator (deploy overlap)
--    or /simulate waits here, so the state can't be read twice and forked.
--    status = 'stopped' or no row: COMMIT, store nothing.
SELECT team_a, team_b, status, cycle, last_seq, overs_per_innings, state FROM matches WHERE id = $1 FOR UPDATE;
-- 1-3. The statement above, worked out from the state just read.
-- 4. Only if this ball completes an over (the 6th legal ball, or the innings ends mid-over):
--    total runs for the over, extras included.
SELECT COALESCE(SUM(runs + extras), 0) FROM balls
  WHERE match_id=$1 AND cycle=$2 AND innings=$3 AND over_no=$4;
--    bucket = pure function of those runs (in code).
-- 5-6. Claim the over for scoring and, only if this claim inserted the row, score every
--    unscored prediction for that over: one statement (CLAIM_AND_SCORE in score-over.ts).
--    $7-$9 are what a "0-5", "6-10" and "11+" prediction earn for this bucket (pure
--    pointsFor, in code).
WITH claimed AS (
  INSERT INTO scored_overs (match_id, cycle, innings, over_no, runs, bucket)
  VALUES ($1, $2, $3, $4, $5, $6)
  ON CONFLICT DO NOTHING
  RETURNING over_no
), scored AS (
  UPDATE predictions
  SET points = CASE bucket WHEN '0-5' THEN $7 WHEN '6-10' THEN $8 WHEN '11+' THEN $9 END
  WHERE match_id=$1 AND cycle=$2 AND innings=$3 AND over_no=$4 AND points IS NULL
    AND EXISTS (SELECT 1 FROM claimed)
)
SELECT over_no FROM claimed;
COMMIT;
```
- **Cost:** one round trip per ball, an over's last ball included, and since 24 Dec an over that ends at its first delivery too. On the locked path an over's last ball takes six (BEGIN, the lock, the ball, the run total, claim-and-score, COMMIT): measured live on 23 Dec, before the one-statement change, at 724 ms against 122 ms for other balls; on 24 Dec a match-winning six at an over's first ball still took the locked path, 713 ms on the server.
- **Void overs:** an over that is never bowled (the innings ended early) gets no `scored_overs` row, so its predictions keep `points` NULL: they earn nothing and the leaderboard leaves them out.
- **Why one statement:** every statement is a network round trip to the database, and fans wait for all of them. A ball used to take five (BEGIN, SELECT ... FOR UPDATE, UPDATE, INSERT, COMMIT). Measured 23 Dec with a 63 ms round trip: 281 ms from the transaction's start to the broadcast before, 64 ms (median) from the bowling now.
- **Why the guard is enough:** only three statements change a match: a ball (`last_seq + 1`), `/simulate` stop or start (`status`) and `/simulate` reset (`cycle + 1`); the seed never overwrites a match. `last_seq` and `cycle` only grow, so a live match at the remembered `last_seq` and `cycle` is exactly the match the ball was worked out from. An UPDATE that had to wait for another transaction checks its WHERE again on the row that transaction left (READ COMMITTED).
- **Why the ball and its scoring together (one statement, or one transaction on the locked path):** a crash must never leave a completed over unscored. The ball and its scoring are saved together or not at all; after a crash the simulator resumes from the last committed state.
- `scored_overs` + `ON CONFLICT DO NOTHING` is the second guard: even if the same over were processed twice (for example two server instances briefly overlapping during a deploy), only the first insert returns a row, so points are written once. A second run that races the first waits for its insert, then finds the row: it scores nothing.
- Broadcast `ball`, then `over_scored` (if the over was scored), then the leaderboard, only **after** the statement or the COMMIT has returned, so no client sees data the database doesn't have. The leaderboard needs one more query (above), which runs in the background so the next ball isn't held up. If the ball fails, nothing is broadcast, and the next ball reads the match again under the lock.
- `created_at` comes with the INSERT (since 23 Dec), so the column's `DEFAULT now()` is no longer used for balls. No migration was needed.

## Prediction insert (one transaction)
```sql
BEGIN;
SELECT cycle, state FROM matches WHERE id = $1 FOR SHARE;   -- no row → 404
-- In code (pure function): validate the requested innings and over against state.
--   Reject (409 OVER_LOCKED): completed overs, overs in a finished innings,
--   and the current over once its first delivery (legal or illegal) has happened.
--   Allow: any valid upcoming over, including the next over before its first delivery.
INSERT INTO predictions (user_id, match_id, cycle, innings, over_no, bucket)
  VALUES ($2, $1, <cycle from the SELECT>, $3, $4, $5)
  RETURNING id, innings, over_no, bucket, points;
-- Unique violation (SQLSTATE 23505) on the (user_id, match_id, cycle, innings, over_no)
-- constraint → 409 ALREADY_PREDICTED.
COMMIT;
```
**Why `FOR SHARE`:** the simulator's step 1 (`UPDATE matches ...`, in the one statement or in the locked transaction) needs a row lock that conflicts with `FOR SHARE` on the same match row. So the two can't interleave:
- If the prediction takes the share lock first, the simulator's UPDATE waits until the prediction commits: the prediction was saved before the first ball.
- If the simulator's UPDATE gets there first, the prediction's `SELECT ... FOR SHARE` waits for that ball's commit and then reads the new state, which shows the over has started: the prediction is rejected.

A prediction can therefore never succeed after the first ball of its over. Share locks don't conflict with each other, so many predictions can run at the same time.

## Retention
Keep 3 hours of balls (26 Dec; 24 hours from 25 Dec, the current and previous cycle before that). When a cycle ends, the statement that stores its last ball deletes every ball before the first one bowled within 3 hours of it, by seq through the primary key (seq and `created_at` rise together, so the read stops at the first young ball: 0.4 ms with 24 hours of balls, measured 25 Dec). `/simulate reset` deletes `created_at < now() - interval '3 hours'`. A ball every 2.5 s is 4,320 rows in 3 hours: about 0.9 MiB of table and indexes (34,560 balls took 7.3 MiB, measured on the local test database, 25 Dec), and `since=0` returns at most about 1.6 MB (about 370 bytes a ball, measured live on 26 Dec), far under Supabase's free 500 MB.

Retention runs only when a cycle ends (and on reset). A replay reaching back 3 hours can lose balls it has not sent yet; it then reports `"gap": true` in `replay_done` (as when `since` is older than the oldest ball kept), and the client reloads. No extra locking is needed. Sequence numbers are never reset or reused, so deleted seqs simply leave a historical gap before the oldest retained ball.
