export function Stadium() {
  return (
    <svg className="stadium" aria-hidden="true" viewBox="0 0 300 210">
      <defs>
        <radialGradient id="sky" cx=".8" cy=".65" r=".72">
          <stop stopColor="var(--sky-centre)" />
          <stop offset=".6" stopColor="var(--sky-edge)" />
          <stop offset="1" stopColor="var(--surface)" />
        </radialGradient>
        <radialGradient id="glow">
          <stop stopColor="var(--light-centre)" stopOpacity=".85" />
          <stop offset=".48" stopColor="var(--light-halo)" stopOpacity=".28" />
          <stop offset="1" stopColor="var(--light-halo)" stopOpacity="0" />
        </radialGradient>
        <linearGradient id="beam" x2="0" y2="1">
          <stop stopColor="var(--light-beam)" stopOpacity=".24" />
          <stop offset="1" stopColor="var(--light-halo)" stopOpacity="0" />
        </linearGradient>
        <pattern id="seats" width="27" height="11" patternUnits="userSpaceOnUse">
          <path stroke="var(--seat-light)" strokeDasharray="1 5 2 11 1 3" d="M0 0h27M4 6h19" />
          <path stroke="var(--seat-shade)" strokeDasharray="3 3 1 12 3 2" d="M6 3h18M0 9h26" />
          <circle cx="14" cy="4" r=".9" fill="var(--accent)" />
        </pattern>
        <g id="tower">
          <path d="M-6 96-2 0h4l6 96" fill="var(--tower)" stroke="var(--tower-edge)" />
          <path
            d="M-2 14 3 22l-6 9 7 8-8 10 9 10-10 10 11 9-12 11"
            fill="none"
            stroke="var(--tower-brace)"
          />
          <g transform="rotate(13)">
            <rect x="-33" y="-15" width="66" height="30" rx="2" fill="var(--ink)" />
            <path fill="url(#beam)" d="M-32 0h64L14 144h-168Z" />
            <ellipse rx="73" ry="52" fill="url(#glow)" />
            <path
              stroke="var(--lamps)"
              strokeWidth="4"
              strokeDasharray="4 2"
              d="M-29-9h58M-29-3h58M-29 3h58M-29 9h58"
            />
          </g>
        </g>
      </defs>
      <path fill="url(#sky)" d="M0 0h300v210H0z" />
      <use href="#tower" transform="translate(139 100) scale(.44)" opacity=".64" />
      <use href="#tower" transform="translate(242 51) scale(.87)" opacity=".84" />
      <path fill="var(--stands)" d="M0 144Q200 147 304 92v118H0Z" />
      <path fill="url(#seats)" opacity=".75" d="M0 144Q200 147 304 92v91L0 210Z" />
      <g stroke="var(--rail)" fill="none">
        <path d="M0 144Q200 147 304 92" strokeWidth="4" />
        <path d="M0 144Q200 147 304 92" stroke="var(--upper-tier)" strokeDasharray="14 3" />
        <path d="M0 164Q206 166 304 130M0 173Q206 176 304 147" strokeWidth="3" />
        <path
          d="M0 168Q206 171 304 138"
          stroke="var(--lower-tier)"
          strokeDasharray="4 5"
          strokeWidth="3"
        />
        <path d="M0 191Q183 191 304 174" strokeWidth="8" />
        <path
          d="M0 191Q183 191 304 174"
          stroke="var(--accent)"
          strokeDasharray="30 1"
          opacity=".65"
        />
      </g>
      <path d="M0 196Q183 196 304 179v31H0Z" fill="var(--outfield)" />
      <path d="M0 201Q216 201 304 181" stroke="var(--secondary)" fill="none" opacity=".4" />
    </svg>
  );
}
