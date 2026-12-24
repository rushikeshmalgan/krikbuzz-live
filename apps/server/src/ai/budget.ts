// LLM_DAILY_BUDGET (default 300): at most this many AI commentary calls per day, counted in
// UTC days, so commentary can never use up a free quota. When it is used up, every ball keeps
// its template line until the next day. A call counts when it starts, whether or not it
// succeeds: a failing provider still uses quota.
// In memory, so a restart starts the day's count again (at worst one more day's budget on a
// day with restarts); keeping it in the database would cost a write per call.
export interface DailyBudget {
  // Takes one call from today's budget; false when none is left.
  take(): boolean;
  // Calls taken today.
  used(): number;
}

export function createDailyBudget({
  limit,
  now = () => new Date(),
}: {
  limit: number;
  now?: () => Date;
}): DailyBudget {
  let day = '';
  let count = 0;
  const today = (): string => now().toISOString().slice(0, 10);

  return {
    take() {
      const current = today();
      if (current !== day) {
        day = current;
        count = 0;
      }
      if (count >= limit) {
        return false;
      }
      count += 1;
      return true;
    },
    used() {
      return today() === day ? count : 0;
    },
  };
}
