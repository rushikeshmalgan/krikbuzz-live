-- 002: where each ball's commentary line came from (23 Dec).
-- 'template': written by the simulator with the ball. 'ai': the LLM line that replaces
-- it after the broadcast (T-014).
-- Nullable because balls stored before this migration have no commentary at all; the
-- second constraint keeps a line and its source together, so neither exists without the other.

ALTER TABLE balls
  ADD COLUMN commentary_source text CHECK (commentary_source IN ('template', 'ai'));

ALTER TABLE balls
  ADD CONSTRAINT balls_commentary_has_source
  CHECK ((commentary IS NULL) = (commentary_source IS NULL));
