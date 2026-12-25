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
 * Christ standing in the Jordan, under the opened heavens and the dove. An
 * original drawing from the feast's traditional elements: the rocky banks, the
 * fish, and the axe laid at the root of the tree (Matthew 3:10).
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
        <linearGradient id={`${id}skin`} x1="0" y1="0" x2="1" y2="0">
          <stop offset="0" stopColor="#c98f58" />
          <stop offset="0.45" stopColor="#e6b782" />
          <stop offset="1" stopColor="#c0854f" />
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
        {/* Figure. */}
        <g>
          <circle cx="120" cy="103" r="15.5" fill="#ffe08a" stroke="#b3402f" strokeWidth="1.2" />
          <path d="M120 88.5 V97 M105 103 H112 M128 103 H135" stroke="#b3402f" strokeWidth="3.4" />
          {/* Legs. */}
          <path
            d="M110 168 Q110 186 112.5 198 Q112 208 113 217 L109 222 H117.5 L119 200 L120 176 L121 200 L122.5 222 H131 L127 217 Q128 208 127.5 198 Q130 186 130 168 Z"
            fill={`url(#${id}skin)`}
          />
          {/* Arm hanging (viewer's right). */}
          <path
            d="M132 122 Q138 126 138.5 138 Q139 148 136 160 L134.5 167 Q132 170 131 166 L132 156 Q133.5 144 131 132 Z"
            fill="#cf985f"
            stroke="#b07a48"
            strokeWidth="0.5"
          />
          {/* Torso. */}
          <path
            d="M115.5 113 H124.5 L125 118 Q132 119.5 134.5 123 Q133 136 129.5 146 L130 158 H110 L110.5 146 Q107 136 105.5 123 Q108 119.5 115 118 Z"
            fill={`url(#${id}skin)`}
          />
          <path
            d="M120 123 V148 M111 132 Q116 135 119.5 131.5 M129 132 Q124 135 120.5 131.5"
            stroke="#a06b3c"
            strokeWidth="0.9"
            fill="none"
            strokeLinecap="round"
            opacity="0.75"
          />
          {/* Arm bent in blessing. */}
          <path
            d="M106 121.5 Q101 125 100.5 135 L100 146 Q102 150 106 148.5 L119 141 Q121 139 119 137.5 L106 141 L107.5 130 Z"
            fill="#dca972"
            stroke="#b07a48"
            strokeWidth="0.5"
          />
          {/* Loincloth. */}
          <path
            d="M109.5 152 Q120 157 130.5 152 L132.5 177 Q126 181 120 180 Q113 181 107.5 177 Z"
            fill="#fdf8ea"
          />
          <path
            d="M110 155.5 Q119 163 131 156.5 M109.5 160 Q117 167.5 126 163"
            stroke="#c9c1a5"
            strokeWidth="0.9"
            fill="none"
            strokeLinecap="round"
          />
          <path
            d="M124 159 Q129 162 128.5 178 L125 178.5 Q126 168 122 162 Z"
            fill="#eee5cc"
            stroke="#c9c1a5"
            strokeWidth="0.7"
          />
          <path
            d="M112.5 166 Q113 172 112 178 M118 167.5 Q119 174 118.5 179"
            stroke="#c9c1a5"
            strokeWidth="0.8"
            fill="none"
            strokeLinecap="round"
          />
          {/* Head. */}
          <path
            d="M120 91 Q129.5 91 129 103 Q129 112 131 117 Q126 119 124 114 H116 Q114 119 109 117 Q111 112 111 103 Q110.5 91 120 91 Z"
            fill="#54301a"
          />
          <path
            d="M120 95 Q125.5 95 125.5 102.5 Q125 111 120 114.5 Q115 111 114.5 102.5 Q114.5 95 120 95 Z"
            fill="#e6b782"
          />
          <path
            d="M114.7 104 Q115 113 120 117.5 Q125 113 125.3 104 Q124 108 122 107.7 Q120 106.8 118 107.7 Q116 108 114.7 104 Z"
            fill="#54301a"
          />
          <path
            d="M115.9 100.4 Q117.3 99.3 118.8 100.2 M121.2 100.2 Q122.7 99.3 124.1 100.4"
            stroke="#7a4b28"
            strokeWidth="0.6"
            fill="none"
            strokeLinecap="round"
          />
          <circle cx="117.5" cy="102" r="0.75" fill="#3f2413" />
          <circle cx="122.5" cy="102" r="0.75" fill="#3f2413" />
          <path d="M120 101.5 V105.3" stroke="#b98350" strokeWidth="0.7" strokeLinecap="round" />
          <path d="M118.8 109.7 H121.2" stroke="#b5654a" strokeWidth="0.7" strokeLinecap="round" />
        </g>
        {/* Water over the feet. */}
        <path
          d="M36 214 Q60 206 84 206 Q96 200 108 206 T132 206 T156 206 Q180 206 204 214 V240 H36 Z"
          fill="#3f8cc4"
          opacity="0.6"
        />
        <g fill="none" stroke="#d9f0fd" strokeWidth="1.5" strokeLinecap="round" opacity="0.85">
          <path d="M96 206 Q108 201 120 206 T144 206 M88 217 Q104 211 120 217 T152 217 M70 227 Q88 221 104 227 T138 227 T170 227" />
        </g>
        <g fill="#e4f4fc">
          <path d="M80 214 q6 -5 12 0 l4 -3 v6 l-4 -3 q-6 5 -12 0 z" />
          <path d="M160 222 q-6 -5 -12 0 l-4 -3 v6 l4 -3 q6 5 12 0 z" />
          <path d="M96 190 q-4 -3.5 -8 0 l-3 -2 v4 l3 -2 q4 3.5 8 0 z" />
        </g>
        {/* Ray and dove. */}
        <path className="loading-art-ray" d="M117 22 H123 L125 88 H115 Z" fill={`url(#${id}ray)`} />
        <circle cx="120" cy="50" r="17" fill="#8cc9ee" />
        <circle cx="120" cy="50" r="12.5" fill="#3f86c2" />
        <path
          d="M120 33 V67 M103 50 H137 M108 38 L132 62 M132 38 L108 62"
          stroke="#ffffff"
          strokeWidth="0.9"
          opacity="0.7"
        />
        <path
          className="loading-art-dove"
          d="M120 43 Q123 43 123.5 46.5 Q134 40 148 45 Q140 47 137 51 Q131 54 124.5 54 L124 58 L127 64 H113 L116 58 L115.5 54 Q109 54 103 51 Q100 47 92 45 Q106 40 116.5 46.5 Q117 43 120 43 Z"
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
