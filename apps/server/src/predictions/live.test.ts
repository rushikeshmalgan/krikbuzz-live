// The messages after a scored over, without a database: a real hub with a fake socket, and a
// pool that fails. The success path (the leaderboard read and sent) is covered against the
// test database in leaderboard.integration.test.ts.
import type { Pool } from 'pg';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Ball } from '../matches/views.js';
import { createFanConnection, createHub, type FanSocket } from '../realtime/hub.js';
import type { BallEvent } from '../sim/simulator.js';
import { createLeaderboardCache, leaderboardFor } from './leaderboard.js';
import { scoredOverMessages } from './live.js';

class FakeSocket implements FanSocket {
  readyState = 1; // OPEN
  bufferedAmount = 0;
  sent: string[] = [];
  send(data: string): void {
    // The viewer count goes out on join; these tests are about the scoring messages.
    if (!data.startsWith('{"type":"viewers"')) {
      this.sent.push(data);
    }
  }
  ping(): void {}
  terminate(): void {}
}

const ball: Ball = {
  seq: 6,
  matchId: 'demo',
  cycle: 1,
  innings: 1,
  over: 1,
  ballInOver: 6,
  legal: true,
  runs: 4,
  extras: 0,
  extraType: null,
  wicket: false,
  batter: 'K. Dhanraj',
  bowler: 'C. Prescott',
  score: { runs: 9, wickets: 0, overs: '1.0', runRate: 9 },
  commentary: 'C. Prescott to K. Dhanraj, FOUR!',
  commentarySource: 'template',
  createdAt: '2026-12-23T10:00:00.000Z',
};

function event(overScored: BallEvent['overScored']): BallEvent {
  return {
    ball,
    overComplete: true,
    inningsComplete: false,
    matchComplete: false,
    overScored,
    breakAfter: null,
    resumed: false,
  };
}

function setup(pool: Pool) {
  const hub = createHub();
  const socket = new FakeSocket();
  hub.join(createFanConnection(socket, 'demo', null));
  const leaderboard = createLeaderboardCache((matchId) => leaderboardFor(pool, matchId));
  return { socket, listener: scoredOverMessages({ hub, leaderboard }) };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('scoredOverMessages (a simulator onBall listener)', () => {
  it('a ball whose transaction scored nothing sends nothing and reads nothing', () => {
    const query = vi.fn();
    const { socket, listener } = setup({ query } as unknown as Pool);

    listener(event(null));

    expect(socket.sent).toEqual([]);
    expect(query).not.toHaveBeenCalled();
  });

  it('a scored over: over_scored goes out at once; a failed leaderboard read is logged, never thrown', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const down = Object.assign(new Error('connect ECONNREFUSED db.example:5432'), {
      code: 'ECONNREFUSED',
    });
    const { socket, listener } = setup({ query: () => Promise.reject(down) } as unknown as Pool);

    listener(event({ innings: 1, over: 1, runs: 9, bucket: '6-10' }));

    // Sent before any query has answered.
    expect(socket.sent).toEqual([
      '{"type":"over_scored","innings":1,"over":1,"runs":9,"bucket":"6-10"}',
    ]);
    // The type and code only: a connection error's message can name the database host.
    await vi.waitFor(() =>
      expect(errors).toHaveBeenCalledWith('Leaderboard broadcast failed: Error ECONNREFUSED'),
    );
    expect(socket.sent).toHaveLength(1);
  });
});
