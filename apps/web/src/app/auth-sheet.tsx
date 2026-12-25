'use client';

import { useEffect, useRef, useState, type FormEvent } from 'react';
import { api, ApiError, type Session } from './api';

type AuthSheetProps = {
  onClose: () => void;
  onSignedIn: (session: Session) => void;
};

export function AuthSheet({ onClose, onSignedIn }: AuthSheetProps) {
  const dialog = useRef<HTMLDialogElement>(null);
  const request = useRef<AbortController | null>(null);
  const [signup, setSignup] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const title = signup ? 'Sign up' : 'Sign in';

  useEffect(() => {
    const sheet = dialog.current!;
    const opener = document.activeElement;
    sheet.showModal();
    return () => {
      request.current?.abort();
      sheet.close();
      if (opener instanceof HTMLElement) opener.focus({ preventScroll: true });
    };
  }, []);

  useEffect(() => {
    dialog.current?.querySelector('input')?.focus();
  }, [signup]);

  useEffect(() => {
    if (error && !pending) dialog.current?.querySelector('input')?.focus();
  }, [error, pending]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    const data = new FormData(event.currentTarget);
    const email = String(data.get('email')).trim();
    const password = String(data.get('password'));
    const name = String(data.get('name') ?? '').trim();
    if (signup && !name) return setError('Enter your name.');
    if (new TextEncoder().encode(password).length > 72) {
      return setError('Password must be at most 72 bytes.');
    }

    const controller = new AbortController();
    request.current = controller;
    setError('');
    setPending(true);
    try {
      const session = await api<Session>(signup ? '/api/auth/signup' : '/api/auth/login', {
        body: signup ? { email, password, name } : { email, password },
        signal: controller.signal,
      });
      if (!controller.signal.aborted) onSignedIn(session);
    } catch (err) {
      if (controller.signal.aborted) return;
      if (err instanceof ApiError && err.status === 429 && err.retryAfter) {
        setError(`Too many attempts. Try again in ${err.retryAfter} seconds.`);
      } else {
        setError(err instanceof ApiError ? err.message : 'Couldn’t connect. Please try again.');
      }
    } finally {
      if (!controller.signal.aborted) setPending(false);
    }
  }

  return (
    <dialog ref={dialog} className="auth-sheet" aria-labelledby="auth-title" onCancel={onClose}>
      <div className="sheet-heading">
        <h2 id="auth-title">{title}</h2>
        <button type="button" className="sheet-close" aria-label="Close" onClick={onClose}>
          <svg
            aria-hidden="true"
            viewBox="0 0 24 24"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
          >
            <path d="M6 6l12 12M18 6 6 18" />
          </svg>
        </button>
      </div>
      <form method="post" onSubmit={submit} aria-busy={pending}>
        {signup && (
          <label>
            Name
            <input name="name" autoComplete="name" maxLength={50} required disabled={pending} />
          </label>
        )}
        <label>
          Email
          <input
            type="email"
            name="email"
            autoComplete="username"
            spellCheck={false}
            maxLength={signup ? 254 : undefined}
            required
            disabled={pending}
          />
        </label>
        <label>
          Password
          <input
            name="password"
            type="password"
            autoComplete={signup ? 'new-password' : 'current-password'}
            minLength={signup ? 8 : 1}
            placeholder={signup ? 'At least 8 characters' : undefined}
            required
            disabled={pending}
          />
        </label>
        {error && (
          <p className="form-error" role="alert">
            {error}
          </p>
        )}
        <button type="submit" className="primary-action" disabled={pending}>
          {pending ? (signup ? 'Creating account…' : 'Signing in…') : title}
        </button>
      </form>
      <button
        type="button"
        className="auth-switch"
        disabled={pending}
        onClick={() => {
          setSignup(!signup);
          setError('');
        }}
      >
        {signup ? 'Already have an account? Sign in' : 'New to Krikbuzz? Sign up'}
      </button>
    </dialog>
  );
}
