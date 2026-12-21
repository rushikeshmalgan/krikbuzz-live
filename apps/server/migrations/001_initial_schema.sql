-- 001: initial schema, exactly as docs/DB_SCHEMA.md (spec pack v2).
-- Applied migrations are never edited: change the schema with a new NNN_name.sql file.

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
  created_at   timestamptz NOT NULL DEFAULT now(),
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
