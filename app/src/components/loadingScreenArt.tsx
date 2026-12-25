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

/**
 * The dove descending over the Jordan from the opened heavens. An original
 * drawing from the feast's traditional elements: the rocky banks, the fish, and
 * the axe laid at the root of the tree (Matthew 3:10).
 */
export function TheophanyArt() {
  const id = useId();
  return (
    <svg viewBox="0 0 240 240" aria-hidden="true" className="h-full w-full">
      <defs>
        <linearGradient id={`${id}sky`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#f7e6b4" />
          <stop offset="1" stopColor="#e3bd6c" />
        </linearGradient>
        <linearGradient id={`${id}river`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#1d4c86" />
          <stop offset="1" stopColor="#3f8cc4" />
        </linearGradient>
        <linearGradient id={`${id}ray`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#ffffff" stopOpacity="0.95" />
          <stop offset="1" stopColor="#d5efff" stopOpacity="0.55" />
        </linearGradient>
        <clipPath id={`${id}arch`}>
          <path d="M36 234 V90 A84 84 0 0 1 204 90 V234 Z" />
        </clipPath>
      </defs>
      <g clipPath={`url(#${id}arch)`}>
        <rect x="36" y="0" width="168" height="240" fill={`url(#${id}sky)`} />
        {/* Far hills. */}
        <path d="M36 118 L52 96 L66 100 L84 82 L100 104 V240 H36 Z" fill="#c4934a" />
        <path d="M204 118 L190 94 L174 100 L158 84 L140 104 V240 H204 Z" fill="#c4934a" />
        {/* River. */}
        <path
          d="M101 100 Q120 84 139 100 Q152 128 156 160 Q162 196 204 214 V240 H36 V214 Q78 196 84 160 Q88 128 101 100 Z"
          fill={`url(#${id}river)`}
        />
        <g fill="none" stroke="#9fd0ee" strokeWidth="1.3" strokeLinecap="round" opacity="0.7">
          <path d="M98 126 Q92 150 93 168 M103 116 Q97 134 98 152 M142 126 Q148 150 147 168 M137 116 Q143 134 142 152" />
          <path d="M90 176 Q84 194 66 208 M97 180 Q93 200 76 216 M150 176 Q156 194 174 208 M143 180 Q147 200 164 216" />
        </g>
        {/* Near banks. */}
        <path
          d="M36 128 L58 122 L76 136 L72 152 L84 164 L74 182 L62 188 L56 204 L36 212 Z"
          fill="#dcb066"
        />
        <path
          d="M36 128 L58 122 L76 136 L56 140 Z M72 152 L84 164 L62 168 Z M62 188 L56 204 L40 200 Z"
          fill="#f6dfa6"
        />
        <path
          d="M204 128 L182 122 L164 136 L168 152 L156 164 L166 182 L178 188 L184 204 L204 212 Z"
          fill="#dcb066"
        />
        <path
          d="M204 128 L182 122 L164 136 L184 140 Z M168 152 L156 164 L178 168 Z M178 188 L184 204 L200 200 Z"
          fill="#f6dfa6"
        />
        {/* Tree and axe. */}
        <path
          d="M54 186 Q55 174 53 164"
          stroke="#6b4522"
          strokeWidth="3.4"
          fill="none"
          strokeLinecap="round"
        />
        <g fill="#4f7a3a">
          <circle cx="46" cy="161" r="7" />
          <circle cx="60" cy="160" r="7" />
          <circle cx="53" cy="152" r="8.5" />
        </g>
        <g fill="#76a052">
          <circle cx="50" cy="150" r="4" />
          <circle cx="44" cy="159" r="3" />
          <circle cx="59" cy="157" r="3.2" />
        </g>
        <path d="M42.5 191 L60 176" stroke="#7a4d24" strokeWidth="1.8" strokeLinecap="round" />
        <path
          d="M56.5 176.5 L60.5 173 Q66 174 67.5 180.5 Q63 181.5 59 179.5 Z"
          fill="#eef3f7"
          stroke="#8fa3b3"
          strokeWidth="0.6"
        />
        {/* Heavens. */}
        <ellipse cx="120" cy="4" rx="48" ry="25" fill="#8cc9ee" />
        <ellipse cx="120" cy="4" rx="38" ry="19" fill="#3f86c2" />
        <ellipse cx="120" cy="4" rx="27" ry="13" fill="#17406f" />
        {/* Pool, with rings where the ray meets the water. */}
        <path
          d="M36 214 Q60 206 84 206 Q96 200 108 206 T132 206 T156 206 Q180 206 204 214 V240 H36 Z"
          fill="#3f8cc4"
          opacity="0.6"
        />
        <g fill="none" stroke="#d9f0fd" strokeLinecap="round">
          <ellipse cx="120" cy="182" rx="9" ry="3" strokeWidth="1.6" />
          <ellipse cx="120" cy="182" rx="19" ry="6.5" strokeWidth="1.3" opacity="0.75" />
          <ellipse cx="120" cy="182" rx="30" ry="10.5" strokeWidth="1.1" opacity="0.45" />
          <path
            d="M70 226 Q88 220 104 226 T138 226 T170 226 M94 213 Q107 208 120 213 T146 213"
            strokeWidth="1.5"
            opacity="0.85"
          />
        </g>
        <g fill="#e4f4fc">
          <path d="M72 217 q6 -5 12 0 l4 -3 v6 l-4 -3 q-6 5 -12 0 z" />
          <path d="M166 219 q-6 -5 -12 0 l-4 -3 v6 l4 -3 q6 5 12 0 z" />
          <path d="M106 201 q-4 -3.5 -8 0 l-3 -2 v4 l3 -2 q4 3.5 8 0 z" />
          <path d="M136 200 q4 -3.5 8 0 l3 -2 v4 l-3 -2 q-4 3.5 -8 0 z" />
        </g>
        {/* Ray and dove. */}
        <path
          className="loading-art-ray"
          d="M116.5 22 H123.5 L128 182 Q120 185 112 182 Z"
          fill={`url(#${id}ray)`}
        />
        <circle cx="120" cy="66" r="25" fill="#8cc9ee" />
        <circle cx="120" cy="66" r="18.5" fill="#3f86c2" />
        <path
          d="M120 41 V91 M95 66 H145 M102.3 48.3 L137.7 83.7 M137.7 48.3 L102.3 83.7"
          stroke="#ffffff"
          strokeWidth="1.2"
          opacity="0.7"
        />
        <path
          className="loading-art-dove"
          d="M120 55.8 Q124.4 55.8 125.1 60.9 Q140.4 51.4 160.8 58.7 Q149.1 61.6 144.7 67.5 Q136 71.9 126.6 71.9 L125.8 77.7 L130.2 86.4 H109.8 L114.2 77.7 L113.4 71.9 Q104 71.9 95.3 67.5 Q90.9 61.6 79.2 58.7 Q99.6 51.4 114.9 60.9 Q115.6 55.8 120 55.8 Z"
          fill="#ffffff"
        />
      </g>
      <path
        d="M36 234 V90 A84 84 0 0 1 204 90 V234 Z"
        fill="none"
        stroke="#f0c057"
        strokeWidth="4"
      />
    </svg>
  );
}
