import { useId } from "react";

/*
 * The drawn pictures for the standard loading screens. Inline SVG rather than
 * files: they are on screen before anything has been fetched, and have to be
 * in the bundle to be there at all.
 *
 * Gradient ids go through `useId`, since the gallery shows several at once.
 */

/** The star over the cave at Bethlehem, its beam falling on the manger. */
export function BethlehemArt() {
  const id = useId();
  return (
    <svg viewBox="0 0 240 240" aria-hidden="true" className="h-full w-full">
      <defs>
        <linearGradient id={`${id}beam`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#ffe9b0" stopOpacity="0.75" />
          <stop offset="1" stopColor="#ffe9b0" stopOpacity="0.08" />
        </linearGradient>
        <radialGradient id={`${id}halo`}>
          <stop offset="0" stopColor="#fff3cf" stopOpacity="0.8" />
          <stop offset="1" stopColor="#fff3cf" stopOpacity="0" />
        </radialGradient>
        <radialGradient id={`${id}cave`} cx="0.5" cy="0.85" r="0.8">
          <stop offset="0" stopColor="#f2bd62" />
          <stop offset="0.55" stopColor="#8a4d22" />
          <stop offset="1" stopColor="#1c1420" />
        </radialGradient>
      </defs>

      {/* Hills, the nearer one holding the cave. */}
      <path d="M6 212 Q44 158 88 176 T168 168 T234 212 Z" fill="#2d4470" />
      <path d="M22 220 Q50 150 92 138 Q122 122 152 140 Q194 154 218 220 Z" fill="#435d8c" />
      <path
        d="M52 178 L78 156 M168 154 L192 184 M96 142 L86 160"
        stroke="#6b86b5"
        strokeWidth="2"
        strokeLinecap="round"
      />

      <path d="M82 220 V190 Q84 154 120 154 Q156 154 158 190 V220 Z" fill={`url(#${id}cave)`} />
      <path d="M120 62 L92 208 H148 Z" fill={`url(#${id}beam)`} />

      {/* The manger, with the Child wrapped in swaddling clothes. */}
      <circle cx="105" cy="193" r="9" fill="#ffe3a0" />
      <circle cx="105" cy="193" r="5" fill="#e9bd94" />
      <path d="M109 188 Q131 187 137 197 Q128 203 107 200 Z" fill="#fffaf0" />
      <path d="M116 189 L113 200 M125 190 L122 201" stroke="#cfc3ab" strokeWidth="1.5" />
      <path d="M94 199 H146 L139 212 H101 Z" fill="#7b4a26" />
      <path d="M103 211 L98 220 M137 211 L142 220" stroke="#7b4a26" strokeWidth="4" />

      <g className="loading-art-star">
        <circle cx="120" cy="54" r="46" fill={`url(#${id}halo)`} />
        <path
          d="M120 8 L126 44 L143 31 L130 48 L166 54 L130 60 L143 77 L126 64 L120 104 L114 64 L97 77 L110 60 L74 54 L110 48 L97 31 L114 44 Z"
          fill="#ffdc7d"
        />
        <circle cx="120" cy="54" r="6" fill="#fffdf5" />
      </g>
    </svg>
  );
}

const RAYS = Array.from({ length: 24 }, (_, i) => i * 15);

/** The three-barred Orthodox cross in a burst of light. */
export function PaschaCrossArt() {
  const id = useId();
  return (
    <svg viewBox="0 0 240 240" aria-hidden="true" className="h-full w-full">
      <defs>
        <radialGradient id={`${id}halo`}>
          <stop offset="0" stopColor="#fff6d8" stopOpacity="0.85" />
          <stop offset="0.6" stopColor="#ffd98a" stopOpacity="0.3" />
          <stop offset="1" stopColor="#ffd98a" stopOpacity="0" />
        </radialGradient>
        <linearGradient id={`${id}gold`} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#fff0b8" />
          <stop offset="0.5" stopColor="#f0c057" />
          <stop offset="1" stopColor="#c98f2b" />
        </linearGradient>
      </defs>
      <g className="loading-art-rays">
        {RAYS.map((angle, i) => (
          <path
            key={angle}
            d={i % 2 === 0 ? "M120 4 L124.5 74 H115.5 Z" : "M120 26 L123 74 H117 Z"}
            fill="#ffd98a"
            opacity={i % 2 === 0 ? 0.6 : 0.4}
            transform={`rotate(${angle} 120 120)`}
          />
        ))}
      </g>
      <circle cx="120" cy="120" r="92" fill={`url(#${id}halo)`} />
      {/* The foot-rest rises to the viewer's left, toward the repentant thief. */}
      <g fill={`url(#${id}gold)`} stroke="#8a5a14" strokeWidth="1.5" strokeLinejoin="round">
        <path d="M113 36 H127 V58 H143 V69 H127 V86 H168 V100 H127 V149 L152 160 L147 171 L127 162 V206 H113 V156 L88 145 L93 134 L113 143 V100 H72 V86 H113 V69 H97 V58 H113 Z" />
      </g>
    </svg>
  );
}
