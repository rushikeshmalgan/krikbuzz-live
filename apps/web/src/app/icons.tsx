export function Brand() {
  return (
    <svg aria-hidden="true" viewBox="0 0 36 30" fill="currentColor">
      <path d="M18 3H6L4 6h10zm-5 6H2l-2 3h12zm-2 6H5l-2 3h9zm2 6H8l-2 3h10z" />
      <circle cx="23" cy="15" r="13" />
      <g fill="none" stroke="var(--ink)" transform="rotate(34 23 15)">
        <path d="M23 2v26" strokeWidth="1.7" />
        <path d="M20.4 3v24m5.2-24v24" strokeDasharray="2 1.5" />
      </g>
    </svg>
  );
}

export function TabIcon({ tab }: { tab: string }) {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeLinecap="round"
      strokeLinejoin="round"
      strokeWidth="1.85"
    >
      {tab === 'Live' ? (
        <>
          <circle cx="12" cy="12" r="2.1" fill="currentColor" stroke="none" />
          <path d="M7.8 7.8a6 6 0 0 0 0 8.4M16.2 7.8a6 6 0 0 1 0 8.4M5 5a10 10 0 0 0 0 14M19 5a10 10 0 0 1 0 14" />
        </>
      ) : tab === 'Predict' ? (
        <>
          <path d="M20.9 10.5a9 9 0 1 1-7.4-7.4M16.8 10.7A5 5 0 1 1 13.3 7.2M12 12l5-5m0 0V4l3-2v2h2l-2 3z" />
        </>
      ) : tab === 'Ask' ? (
        <>
          <circle cx="12" cy="12" r="9.5" />
          <path d="M9.3 9.4a2.8 2.8 0 0 1 5.5.8c0 1.9-2.8 2.4-2.8 4.1" />
          <circle cx="12" cy="17.4" r="1" fill="currentColor" stroke="none" />
        </>
      ) : (
        <path d="M21.5 11.5a9.5 8.5 0 0 1-9.5 8.6c-1.5 0-2.9-.3-4.2-.9L3 21l1.2-4.8a8 8 0 0 1-1.7-4.7 9.5 8.5 0 0 1 19 0ZM8 10h8m-8 4h5" />
      )}
    </svg>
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
