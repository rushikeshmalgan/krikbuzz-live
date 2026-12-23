// Is an over still open for predictions? (FR-PRED-03; pure: the caller reads the state.)
// `state` is matches.state, which describes the NEXT delivery: its innings, its over and how
// many deliveries that over has had. An over locks at its first delivery, legal or not, so
// deliveriesInOver is checked, never legalBallsInOver (a wide as the first ball counts).
import type { SimState } from '../sim/engine.js';

export interface OverRef {
  innings: 1 | 2;
  over: number; // 1-based
}

export function isOverOpen(
  state: Pick<SimState, 'innings' | 'over' | 'deliveriesInOver'>,
  target: OverRef,
): boolean {
  if (target.innings !== state.innings) {
    // Innings 2 is still to come while innings 1 is played; innings 1 is over during innings 2,
    // including overs it never reached (all out early).
    return target.innings > state.innings;
  }
  if (target.over !== state.over) {
    // Later overs are still to come; earlier ones are finished.
    return target.over > state.over;
  }
  // The over the next delivery belongs to: open only until its first delivery.
  return state.deliveriesInOver === 0;
}
