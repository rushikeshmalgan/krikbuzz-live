// A line drawing behind the score: two floodlights, the stands, the boundary rope and the ball.
// Lines only, no fills, in theme tokens: the structure in --stadium-line, the lamps, boards and
// ball in the accent. The mask fades it out towards the left, where the score sits.
export function Stadium() {
  return (
    <svg
      className="stadium"
      aria-hidden="true"
      viewBox="0 0 300 210"
      fill="none"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <defs>
        <linearGradient id="stadium-fade" x1="0" x2="1">
          <stop offset=".2" stopColor="#fff" stopOpacity="0" />
          <stop offset=".7" stopColor="#fff" />
        </linearGradient>
        <mask id="stadium-mask">
          <rect width="300" height="210" fill="url(#stadium-fade)" />
        </mask>
        <g id="stadium-tower">
          {/* Mast, base and lattice. */}
          <path d="M0 2v68M-6 70h12" stroke="var(--stadium-line)" strokeWidth="1.25" />
          <path
            d="M-3 10 3 20-3 30 3 40-3 50 3 60"
            stroke="var(--stadium-line)"
            strokeWidth=".75"
          />
          {/* The lamp head and its two rows of lamps. */}
          <rect
            x="-13"
            y="-12"
            width="26"
            height="14"
            rx="2"
            stroke="var(--stadium-line)"
            strokeWidth="1.25"
          />
          <path
            d="M-8-7.5h16M-8-2.5h16"
            stroke="var(--accent)"
            strokeWidth="2"
            strokeDasharray="0 4"
          />
        </g>
      </defs>
      <g mask="url(#stadium-mask)" stroke="var(--stadium-line)">
        <use href="#stadium-tower" transform="translate(178 54) scale(.72)" />
        <use href="#stadium-tower" transform="translate(262 28)" />
        {/* Stands: the roof line, then the seat rows. */}
        <path d="M40 150Q190 150 300 96" strokeWidth="1.25" />
        <path
          d="M60 160Q200 158 300 116M80 169Q210 166 300 134M100 177Q220 174 300 150"
          strokeWidth=".75"
          strokeDasharray="3 4"
        />
        {/* Boundary rope, with the advertising boards in the accent. */}
        <path d="M30 186Q190 184 300 166" strokeWidth="1.25" />
        <path
          d="M30 186Q190 184 300 166"
          stroke="var(--accent)"
          strokeWidth="1.25"
          strokeDasharray="16 12"
        />
        {/* Outfield edge and the pitch. */}
        <ellipse cx="210" cy="203" rx="120" ry="12" strokeWidth=".75" />
        <path d="M196 198h28v10h-28z" strokeWidth=".75" />
      </g>
      {/* The ball, resting by the rope. */}
      <g transform="translate(272 186) rotate(-20)" stroke="var(--accent)">
        <circle r="8" strokeWidth="1.25" />
        <path
          d="M-2.4-7.6Q-4.6 0-2.4 7.6M2.4-7.6Q4.6 0 2.4 7.6"
          strokeWidth=".75"
          strokeDasharray="1.4 1.4"
        />
      </g>
    </svg>
  );
}
