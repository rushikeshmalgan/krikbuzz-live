import { expect, it } from 'vitest';
import { singleFlight } from './single-flight';

it('runs one task at a time: a second call while the first is in flight is dropped', async () => {
  const once = singleFlight();
  let runs = 0;
  let finish = () => {};
  const task = () =>
    new Promise<void>((resolve) => {
      runs++;
      finish = resolve;
    });

  const first = once(task);
  await once(task);
  expect(runs).toBe(1);
  finish();
  await first;

  // Free again once the first has settled, even after a failure.
  await expect(once(() => Promise.reject(new Error('network')))).rejects.toThrow('network');
  const third = once(task);
  expect(runs).toBe(2);
  finish();
  await third;
});
