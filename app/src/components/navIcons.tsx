import type { ReactNode } from "react";

/**
 * The glyphs in the phone's bottom bar and its menu, and in page headers.
 *
 * Inline SVG, per the convention in SearchField -- the app ships no icon
 * package. All drawn on one 24px grid with one stroke, so they read as a set;
 * colour is `currentColor` and size is the caller's `className`.
 */

interface IconProps {
  className?: string;
  /** Heavier in a header control, where the icon stands beside bold text. */
  strokeWidth?: number;
  /** Tints the inside of the shape: the lit tab. */
  filled?: boolean;
}

function Glyph({
  className = "h-6 w-6",
  strokeWidth = 1.75,
  children,
}: IconProps & { children: ReactNode }) {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 24 24"
      className={`shrink-0 ${className}`}
      fill="none"
      stroke="currentColor"
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      {children}
    </svg>
  );
}

const tint = (filled?: boolean) => ({
  fill: filled ? "currentColor" : "none",
  fillOpacity: 0.22,
});

/** Two overlapping speech bubbles: groups are conversations. */
export function GroupsIcon({ className, filled }: IconProps) {
  return (
    <Glyph className={className}>
      <path
        {...tint(filled)}
        d="M5 3h8.5A2.5 2.5 0 0 1 16 5.5v4A2.5 2.5 0 0 1 13.5 12H7.2L3.7 14.9a.45.45 0 0 1-.74-.35L2.5 5.5A2.5 2.5 0 0 1 5 3Z"
      />
      <path
        {...tint(filled)}
        d="M19 9a2.5 2.5 0 0 1 2.5 2.5l-.4 9a.45.45 0 0 1-.74.35L17 18h-5.5A2.5 2.5 0 0 1 9 15.5V15"
      />
    </Glyph>
  );
}

/** An address book: a person on the cover, index tabs down the spine. */
export function DirectoryIcon({ className, filled }: IconProps) {
  return (
    <Glyph className={className}>
      <rect {...tint(filled)} x="5" y="2.75" width="15.5" height="18.5" rx="2.5" />
      <path d="M3 7.5h3.5M3 12h3.5M3 16.5h3.5" />
      <circle cx="13.25" cy="9.25" r="2.25" />
      <path d="M9.25 16.5c.3-2.3 1.9-3.5 4-3.5s3.7 1.2 4 3.5" />
    </Glyph>
  );
}

/** A lit candle, which is what a prayer looks like in an Orthodox church. */
export function PrayerIcon({ className, filled }: IconProps) {
  return (
    <Glyph className={className}>
      <path
        {...tint(filled)}
        d="M12 1.75c2 2.2 2.9 3.5 2.9 4.9a2.9 2.9 0 0 1-5.8 0c0-1.4.9-2.7 2.9-4.9Z"
      />
      <path d="M12 9.6v2.4" />
      <path {...tint(filled)} d="M9 12h6v8.5H9z" />
      <path d="M5.5 20.75h13" />
    </Glyph>
  );
}

/** A cog: eight teeth round a hub. Drawn from geometry, so the teeth are even. */
export function GearIcon({ className }: IconProps) {
  return (
    <Glyph className={className}>
      <path d="M9.84 4.92 L10.33 2.55 L13.67 2.55 L14.16 4.92 L15.47 5.47 L17.51 4.14 L19.86 6.49 L18.53 8.53 L19.08 9.84 L21.45 10.33 L21.45 13.67 L19.08 14.16 L18.53 15.47 L19.86 17.51 L17.51 19.86 L15.47 18.53 L14.16 19.08 L13.67 21.45 L10.33 21.45 L9.84 19.08 L8.53 18.53 L6.49 19.86 L4.14 17.51 L5.47 15.47 L4.92 14.16 L2.55 13.67 L2.55 10.33 L4.92 9.84 L5.47 8.53 L4.14 6.49 L6.49 4.14 L8.53 5.47Z" />
      <circle cx="12" cy="12" r="3" />
    </Glyph>
  );
}

export function MenuIcon({ className }: IconProps) {
  return (
    <Glyph className={className}>
      <path d="M3.5 6h17M3.5 12h17M3.5 18h17" />
    </Glyph>
  );
}

export function DatesIcon({ className }: IconProps) {
  return (
    <Glyph className={className}>
      <rect x="3.5" y="4.75" width="17" height="16" rx="2.5" />
      <path d="M3.5 9.75h17M8 2.75v4M16 2.75v4" />
      <path d="M8 13.75h.01M12 13.75h.01M16 13.75h.01M8 17h.01M12 17h.01" strokeWidth="2.25" />
    </Glyph>
  );
}

export function FamiliesIcon({ className }: IconProps) {
  return (
    <Glyph className={className}>
      <path d="m3 11 9-7.5 9 7.5" />
      <path d="M5.5 9.2v9.3a2 2 0 0 0 2 2h9a2 2 0 0 0 2-2V9.2" />
      <path d="M12 17.2c-1.9-1.3-2.9-2.3-2.9-3.5a1.5 1.5 0 0 1 2.9-.6 1.5 1.5 0 0 1 2.9.6c0 1.2-1 2.2-2.9 3.5Z" />
    </Glyph>
  );
}

export function MyDetailsIcon({ className }: IconProps) {
  return (
    <Glyph className={className}>
      <circle cx="12" cy="12" r="9.25" />
      <circle cx="12" cy="9.5" r="3" />
      <path d="M6.3 18.9c.8-2.5 2.9-3.9 5.7-3.9s4.9 1.4 5.7 3.9" />
    </Glyph>
  );
}

export function AccountsIcon({ className }: IconProps) {
  return (
    <Glyph className={className}>
      <circle cx="9" cy="8" r="3.5" />
      <path d="M2.5 19.5c.4-3.6 2.9-5.5 6.5-5.5s6.1 1.9 6.5 5.5" />
      <path d="M15.5 4.9a3.5 3.5 0 0 1 0 6.2M18 14.6c2 .8 3.2 2.5 3.5 4.9" />
    </Glyph>
  );
}

export function AuditIcon({ className }: IconProps) {
  return (
    <Glyph className={className}>
      <path d="M3.5 12a8.5 8.5 0 1 0 2.6-6.1L3.5 8.3" />
      <path d="M3.5 3.75v4.5H8M12 7.5V12l3.2 2" />
    </Glyph>
  );
}

export function ChurchIcon({ className }: IconProps) {
  return (
    <Glyph className={className}>
      <path d="M12 1.75v5.5M10 3.75h4" />
      <path d="M6.5 21v-8.5L12 7.25l5.5 5.25V21" />
      <path d="M6.5 15 3 17v4h18v-4l-3.5-2" />
      <path d="M10 21v-3.5a2 2 0 0 1 4 0V21" />
    </Glyph>
  );
}

/*
 * The controls in a phone's page header (see PhoneHeading): once on the button
 * beside its label, and again alone in the glass row once the page is scrolled.
 */
function ControlGlyph({ className = "h-[1.125rem] w-[1.125rem]", d }: IconProps & { d: string }) {
  return (
    <Glyph className={className} strokeWidth={2.3}>
      <path d={d} />
    </Glyph>
  );
}

export function PlusIcon({ className }: IconProps) {
  return <ControlGlyph className={className} d="M12 5v14M5 12h14" />;
}

export function SearchIcon({ className }: IconProps) {
  return (
    <ControlGlyph
      className={className}
      d="M4 10.5a6.5 6.5 0 1 0 13 0a6.5 6.5 0 1 0-13 0M15.5 15.5L21 21"
    />
  );
}

export function PinIcon({ className }: IconProps) {
  return (
    <ControlGlyph
      className={className}
      d="M12 21.5c-4.5-5-7-8.3-7-11.5a7 7 0 0 1 14 0c0 3.2-2.5 6.5-7 11.5zM9.5 10a2.5 2.5 0 1 0 5 0a2.5 2.5 0 1 0-5 0"
    />
  );
}

export function CandleIcon({ className }: IconProps) {
  return (
    <ControlGlyph
      className={className}
      d="M12 1.5c2 2.5 3 3.8 3 5.3a3 3 0 0 1-6 0c0-1.5 1-2.8 3-5.3zM9 12.5h6V21H9zM5 21.5h14"
    />
  );
}

export function FilterIcon({ className }: IconProps) {
  return <ControlGlyph className={className} d="M4 7h16M7 12h10M10 17h4" />;
}

export function PrintIcon({ className }: IconProps) {
  return <ControlGlyph className={className} d="M7 8V3h10v5M7 17H4V8h16v9h-3M7 14h10v7H7z" />;
}

export function JoinIcon({ className }: IconProps) {
  return (
    <ControlGlyph
      className={className}
      d="M5.5 8a4 4 0 1 0 8 0a4 4 0 1 0-8 0M2.5 20c.5-7 13.5-7 14 0M19 8v6M16 11h6"
    />
  );
}

export function CalendarIcon({ className }: IconProps) {
  return <ControlGlyph className={className} d="M4 5h16v16H4zM4 10h16M8 3v4M16 3v4" />;
}

export function ListIcon({ className }: IconProps) {
  return <ControlGlyph className={className} d="M9 6h12M9 12h12M9 18h12M4 6h.1M4 12h.1M4 18h.1" />;
}
