// A daytime line drawing behind the score: stands, two floodlights, the boundary rope and a
// ball. Lines only (no fills or glows), in theme tokens, so it works in light and dark mode
// and never competes with the numbers. Fades in from the left, where the score sits.
export function Stadium() {
  return (
    <svg
      className="stadium"
      aria-hidden="true"
      viewBox="0 0 300 210"
      fill="none"
      strokeLinecap="round"
    >
      <defs>
        <linearGradient id="stadium-fade" x1="0" x2="1">
          <stop stopColor="#fff" stopOpacity="0" />
          <stop offset=".45" stopColor="#fff" />
        </linearGradient>
        <mask id="stadium-mask">
          <rect width="300" height="210" fill="url(#stadium-fade)" />
        </mask>
        <g id="stadium-tower">
          <path d="M0 0v70M-5 70h10" stroke="var(--stadium-line)" strokeWidth="1.4" />
          <path
            d="M-3 8 3 18-3 28 3 38-3 48 3 58"
            stroke="var(--stadium-line)"
            strokeWidth=".7"
            opacity=".7"
          />
          <rect
            x="-13"
            y="-10"
            width="26"
            height="12"
            rx="1.5"
            fill="var(--paper)"
            stroke="var(--stadium-line)"
            strokeWidth="1.2"
          />
          <path
            d="M-9-6.5h18M-9-1.5h18"
            stroke="var(--accent)"
            strokeWidth="2.2"
            strokeDasharray="2.2 2.2"
          />
        </g>
      </defs>
      <g mask="url(#stadium-mask)">
        <use href="#stadium-tower" transform="translate(178 52) scale(.72)" />
        <use href="#stadium-tower" transform="translate(262 26)" />
        {/* Stands: the roof line, then the seat rows. */}
        <path d="M40 150Q190 150 300 96" stroke="var(--stadium-line)" strokeWidth="1.6" />
        <path
          d="M60 160Q200 158 300 116M80 169Q210 166 300 134M100 177Q220 174 300 150"
          stroke="var(--stadium-line)"
          strokeWidth=".8"
          strokeDasharray="3 3"
          opacity=".55"
        />
        {/* Boundary rope, with the advertising boards in the accent colour. */}
        <path d="M30 186Q190 184 300 166" stroke="var(--ink)" strokeWidth="1.4" />
        <path
          d="M30 186Q190 184 300 166"
          stroke="var(--accent)"
          strokeWidth="1.4"
          strokeDasharray="18 10"
          opacity=".8"
        />
        {/* Outfield edge and the pitch. */}
        <ellipse
          cx="210"
          cy="203"
          rx="120"
          ry="12"
          stroke="var(--stadium-line)"
          strokeWidth=".9"
          opacity=".5"
        />
        <path d="M196 198h28v10h-28z" stroke="var(--stadium-line)" strokeWidth=".9" opacity=".6" />
      </g>
      <g transform="translate(272 186) rotate(-20)">
        <circle r="9" fill="var(--accent)" />
        <path
          d="M-2.5-8.6Q-5 0-2.5 8.6M2.5-8.6Q5 0 2.5 8.6"
          stroke="var(--paper)"
          strokeWidth=".9"
          strokeDasharray="1.4 1.2"
        />
      </g>
    </svg>
  );
}
