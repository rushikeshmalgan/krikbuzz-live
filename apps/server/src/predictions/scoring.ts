// The scoring rules (FR-PRED-04; pure). An over's bucket comes from every run the batting side
// scored in it, extras included. A prediction earns 10 for the right bucket, 3 for an adjacent
// one (the brief's "3 for the next one", read both ways, so "6-10" has two neighbours) and 0
// for the bucket two away.
import { BUCKETS, type Bucket } from './schemas.js';

export type Points = 0 | 3 | 10;

export function bucketFor(runs: number): Bucket {
  if (runs <= 5) {
    return '0-5';
  }
  return runs <= 10 ? '6-10' : '11+';
}

export function pointsFor(predicted: Bucket, actual: Bucket): Points {
  // BUCKETS is in order, so the distance between two positions says how far apart they are.
  const distance = Math.abs(BUCKETS.indexOf(predicted) - BUCKETS.indexOf(actual));
  if (distance === 0) {
    return 10;
  }
  return distance === 1 ? 3 : 0;
}
