// One request at a time: a second tap while the first request is in flight is ignored. A plain
// flag, not React state: state changes only on the next render, so two taps in the same frame
// would both see "not pending".
export function singleFlight() {
  let busy = false;
  return async function run(task: () => Promise<void>): Promise<void> {
    if (busy) return;
    busy = true;
    try {
      await task();
    } finally {
      busy = false;
    }
  };
}
