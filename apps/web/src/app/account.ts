import { useEffect, useState } from 'react';
import { unauthorized, type Session } from './api';

const key = 'krikbuzz.session';

function loadSession(): Session | null {
  try {
    const value = JSON.parse(localStorage.getItem(key) ?? 'null');
    if (
      typeof value?.token === 'string' &&
      value.token &&
      typeof value.user?.id === 'string' &&
      typeof value.user.name === 'string'
    ) {
      return value;
    }
  } catch {
    // Private browsing may block storage.
  }
  return null;
}

export function useAccount() {
  const [session, setSession] = useState<Session | null>(null);
  const [open, setOpen] = useState(false);

  function save(value: Session | null) {
    setSession(value);
    try {
      if (value) localStorage.setItem(key, JSON.stringify(value));
      else localStorage.removeItem(key);
    } catch {
      // Keep the in-memory session usable until the page is reloaded.
    }
  }

  useEffect(() => {
    function restore() {
      setSession(loadSession());
    }
    function expire() {
      save(null);
      setOpen(true);
    }
    restore();
    window.addEventListener(unauthorized, expire);
    return () => window.removeEventListener(unauthorized, expire);
  }, []);

  return {
    session,
    open,
    signIn: () => setOpen(true),
    dismiss: () => setOpen(false),
    signOut: () => save(null),
    signedIn: (value: Session) => {
      save(value);
      setOpen(false);
    },
  };
}
