import { useEffect, useState } from 'react';
import { api } from './api';

// Chat and rankings receive events while their initial or reconnect GET is pending.
// Keep snapshots separate from those events so a slow response cannot erase them.
export function useSnapshot<T>(path: string, connection: number) {
  const [attempt, setAttempt] = useState(0);
  const [snapshot, setSnapshot] = useState<{ data: T | null; request: string }>();
  const request = `${path}:${connection}:${attempt}`;
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    api<T>(path, { signal }).then(
      (data) => {
        if (!signal.aborted) setSnapshot({ request, data });
      },
      () => {
        if (!signal.aborted) setSnapshot({ request, data: null });
      },
    );
    return () => controller.abort();
  }, [path, request]);
  return {
    data: snapshot?.data,
    loading: snapshot?.request !== request,
    failed: snapshot?.request === request && snapshot.data === null,
    retry: () => setAttempt((n) => n + 1),
  };
}
