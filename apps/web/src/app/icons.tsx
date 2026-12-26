import type { ReactNode } from 'react';

// Every icon is drawn on a 24-unit grid with the same line: `.icon` in globals.css sets the
// stroke width, the round caps and joins, and no fill.
function Icon({ children }: { children: ReactNode }) {
  return (
    <svg className="icon" aria-hidden="true" viewBox="0 0 24 24">
      {children}
    </svg>
  );
}

// Three stumps and two bails.
export function Brand() {
  return (
    <Icon>
      <path d="M6.5 7.5v13m5.5-13v13m5.5-13v13M6.5 4.5h4.3m2.4 0h4.3" />
    </Icon>
  );
}

export function TabIcon({ tab }: { tab: string }) {
  return (
    <Icon>
      {tab === 'Live' ? (
        // A signal going out.
        <>
          <circle cx="12" cy="12" r="1.75" />
          <path d="M8.5 8.5a5 5 0 0 0 0 7m7-7a5 5 0 0 1 0 7M5.6 5.6a9 9 0 0 0 0 12.8m12.8-12.8a9 9 0 0 1 0 12.8" />
        </>
      ) : tab === 'Predict' ? (
        // A target with an arrow in the middle.
        <>
          <circle cx="12" cy="12" r="8.5" />
          <circle cx="12" cy="12" r="4" />
          <path d="m12 12 7.5-7.5m-4 0h4v4" />
        </>
      ) : tab === 'Ask' ? (
        // A question mark in a circle.
        <>
          <circle cx="12" cy="12" r="9.5" />
          <path d="M9.3 9.4a2.8 2.8 0 0 1 5.5.8c0 1.9-2.8 2.4-2.8 4.1" />
          <circle cx="12" cy="17.4" r="1" fill="currentColor" stroke="none" />
        </>
      ) : (
        // A speech bubble with two lines of text.
        <path d="M5 4.5h14a2 2 0 0 1 2 2v8.5a2 2 0 0 1-2 2h-7l-4.5 3.5V17H5a2 2 0 0 1-2-2V6.5a2 2 0 0 1 2-2ZM8 9.5h8M8 13h5" />
      )}
    </Icon>
  );
}

// The theme switch shows where it goes: a moon to go dark, a sun to go light.
export function ThemeIcon({ to }: { to: 'dark' | 'light' }) {
  return (
    <Icon>
      {to === 'dark' ? (
        <path d="M20 14.5A8.5 8.5 0 0 1 9.5 4a8.5 8.5 0 1 0 10.5 10.5Z" />
      ) : (
        <>
          <circle cx="12" cy="12" r="4" />
          <path d="M12 2.5v2m0 15v2M2.5 12h2m15 0h2M5.3 5.3l1.4 1.4m10.6 10.6 1.4 1.4M5.3 18.7l1.4-1.4M17.3 6.7l1.4-1.4" />
        </>
      )}
    </Icon>
  );
}

export function CloseIcon() {
  return (
    <Icon>
      <path d="M6 6l12 12M18 6 6 18" />
    </Icon>
  );
}

export function TeamFlag({ name }: { name: string }) {
  if (name !== 'India' && name !== 'Australia') return null;
  return (
    <svg aria-hidden="true" viewBox="0 0 24 16">
      {name === 'India' ? (
        <>
          <path fill="var(--flag-white)" d="M0 0h24v16H0z" />
          <path fill="var(--india-saffron)" d="M0 0h24v5.33H0z" />
          <path fill="var(--india-green)" d="M0 10.67h24V16H0z" />
          <circle cx="12" cy="8" r="2" fill="none" stroke="var(--india-navy)" strokeWidth=".7" />
          <circle cx="12" cy="8" r=".8" fill="var(--india-navy)" />
        </>
      ) : (
        <>
          <path fill="var(--australia-blue)" d="M0 0h24v16H0z" />
          <path stroke="var(--flag-white)" strokeWidth="1.6" d="M0 0l12 8M0 8 12 0" />
          <path stroke="var(--flag-white)" strokeWidth="2.6" d="M6 0v8M0 4h12" />
          <path stroke="var(--australia-red)" strokeWidth="1.4" d="M6 0v8M0 4h12" />
          <path
            fill="var(--flag-white)"
            d="m6 9.5.8 1.6 1.8.3-1.3 1.2.3 1.8L6 13.5l-1.6.9.3-1.8-1.3-1.2 1.8-.3z"
          />
          <path
            stroke="var(--flag-white)"
            strokeWidth="1.7"
            strokeLinecap="round"
            d="M18 3h.01m-3 4h.01m6-1h.01m-3 7h.01m1-4h.01"
          />
        </>
      )}
    </svg>
  );
}
