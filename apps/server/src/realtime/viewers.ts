// Live viewer count: the open sockets watching a match (two tabs count as two), sent to the
// match's fans as {"type":"viewers","matchId","count"}. A burst of joins (50 fans after a
// deploy) must not mean 50 messages to each fan, so it is throttled per match:
// - leading: the first change in a quiet period goes out at once;
// - window: then nothing for intervalMs; changes in that time only set `pending`;
// - trailing: at the window's end, if anything changed, one message with the count as it is
//   then, and a new window starts.
// So messages are at least intervalMs apart, and the last one always carries the real count
// (the count is read when the message is sent, never stored). The count lives in this process
// only: a second server instance would need shared presence (Redis or similar).
export const VIEWERS_INTERVAL_MS = 2000;

export interface ViewerThrottleOptions {
  intervalMs: number;
  // The current count for a match (the hub's room size).
  count: (matchId: string) => number;
  send: (matchId: string, count: number) => void;
}

export interface ViewerThrottle {
  // A fan joined or left this match.
  changed(matchId: string): void;
  // Shutdown: cancel every window's timer.
  stop(): void;
}

interface Window {
  timer: NodeJS.Timeout;
  pending: boolean;
}

export function createViewerThrottle({
  intervalMs,
  count,
  send,
}: ViewerThrottleOptions): ViewerThrottle {
  // Only matches inside a window have an entry, so a quiet match leaves no timer behind.
  const windows = new Map<string, Window>();

  function open(matchId: string): void {
    send(matchId, count(matchId));
    const timer = setTimeout(() => {
      close(matchId);
    }, intervalMs);
    // A pending window must not keep the process (or a test run) alive.
    timer.unref();
    windows.set(matchId, { timer, pending: false });
  }

  function close(matchId: string): void {
    const window = windows.get(matchId);
    windows.delete(matchId);
    if (window?.pending === true) {
      open(matchId);
    }
  }

  return {
    changed(matchId) {
      const window = windows.get(matchId);
      if (window !== undefined) {
        window.pending = true;
        return;
      }
      open(matchId);
    },
    stop() {
      for (const window of windows.values()) {
        clearTimeout(window.timer);
      }
      windows.clear();
    },
  };
}
