import { describe, expect, it } from 'vitest';
import { createDailyBudget } from './budget.js';

// A clock the test moves by hand.
function clock(start: string): { now: () => Date; set: (iso: string) => void } {
  let current = new Date(start);
  return {
    now: () => current,
    set: (iso) => {
      current = new Date(iso);
    },
  };
}

describe('createDailyBudget (LLM_DAILY_BUDGET)', () => {
  it('allows `limit` calls in a day, then refuses', () => {
    const budget = createDailyBudget({ limit: 3 });

    expect([budget.take(), budget.take(), budget.take(), budget.take()]).toEqual([
      true,
      true,
      true,
      false,
    ]);
    expect(budget.used()).toBe(3);
  });

  it('starts again on the next UTC day', () => {
    const time = clock('2026-12-24T23:59:59.000Z');
    const budget = createDailyBudget({ limit: 1, now: time.now });
    expect(budget.take()).toBe(true);
    expect(budget.take()).toBe(false);

    time.set('2026-12-25T00:00:00.000Z');

    expect(budget.used()).toBe(0);
    expect(budget.take()).toBe(true);
    expect(budget.take()).toBe(false);
  });

  it('counts the day in UTC, not in IST', () => {
    // 05:29 IST on the 25th is still the 24th in UTC.
    const time = clock('2026-12-24T12:00:00.000Z');
    const budget = createDailyBudget({ limit: 1, now: time.now });
    expect(budget.take()).toBe(true);

    time.set('2026-12-24T23:59:00.000Z');

    expect(budget.take()).toBe(false);
  });

  it('with a limit of 0 never allows a call', () => {
    const budget = createDailyBudget({ limit: 0 });

    expect(budget.take()).toBe(false);
    expect(budget.used()).toBe(0);
  });
});
