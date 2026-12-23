import { describe, expect, it } from 'vitest';
import { bucketFor, pointsFor } from './scoring.js';

describe('bucketFor (the runs in an over, extras included)', () => {
  it.each([
    [0, '0-5'],
    [5, '0-5'],
    [6, '6-10'],
    [10, '6-10'],
    [11, '11+'],
    [36, '11+'],
  ] as const)('%i runs → %s', (runs, bucket) => {
    expect(bucketFor(runs)).toBe(bucket);
  });
});

describe('pointsFor (FR-PRED-04: 10 for the right bucket, 3 for an adjacent one)', () => {
  it.each([
    ['0-5', '0-5', 10],
    ['6-10', '6-10', 10],
    ['11+', '11+', 10],
    // "6-10" has two neighbours; "0-5" and "11+" have one each.
    ['0-5', '6-10', 3],
    ['6-10', '0-5', 3],
    ['6-10', '11+', 3],
    ['11+', '6-10', 3],
    // Two buckets apart.
    ['0-5', '11+', 0],
    ['11+', '0-5', 0],
  ] as const)('predicted %s, the over went %s → %i', (predicted, actual, points) => {
    expect(pointsFor(predicted, actual)).toBe(points);
  });
});
