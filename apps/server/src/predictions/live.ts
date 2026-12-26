// The WebSocket messages after a scored over (T-010). A simulator onBall listener, so it runs
// only after the ball's transaction (and with it the over's scoring) has committed: fans never
// hear of points the database doesn't have.
import { errorLabel } from '../log.js';
import type { Hub } from '../realtime/hub.js';
import type { BallListener } from '../sim/simulator.js';
import type { LeaderboardCache } from './leaderboard.js';

export function scoredOverMessages({
  hub,
  leaderboard: board,
}: {
  hub: Hub;
  leaderboard: LeaderboardCache;
}): BallListener {
  return (event) => {
    const scored = event.overScored;
    if (scored === null) {
      return;
    }
    const { matchId } = event.ball;
    // First: the points just changed, so from now on GET reads them again (one read, below).
    board.overScored(matchId);
    hub.broadcast(matchId, {
      type: 'over_scored',
      innings: scored.innings,
      over: scored.over,
      runs: scored.runs,
      bucket: scored.bucket,
    });
    // The leaderboard needs a query, so it follows a moment later, in the background: the ball
    // and over_scored are already out and the next ball is not held up. If the query fails,
    // fans keep the previous leaderboard (GET still answers). The error must be caught here:
    // an unhandled rejection would end the process.
    board.get(matchId).then(
      (leaderboard) => {
        if (leaderboard !== null) {
          hub.broadcast(matchId, { type: 'leaderboard', leaderboard });
        }
      },
      (error: unknown) => {
        console.error(`Leaderboard broadcast failed: ${errorLabel(error)}`);
      },
    );
  };
}
