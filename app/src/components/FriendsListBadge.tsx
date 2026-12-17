/**
 * The envelope used wherever something goes to -- or went to -- the parish's
 * Friends email list: the composer's reminder, a posted message, a prayer
 * request. One mark everywhere, so it reads the same in each place.
 */
export function EnvelopeIcon({ className = "h-3.5 w-3.5" }: { className?: string }) {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 20 20"
      className={`${className} shrink-0`}
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinejoin="round"
    >
      <rect x="2.5" y="4.5" width="15" height="11" rx="1.5" />
      <path d="m3 5.5 7 5.5 7-5.5" strokeLinecap="round" />
    </svg>
  );
}

/**
 * "Sent to Friends list", as a small pill. A caller can change the words (say,
 * while it is still going out) and give a tooltip (how many it reached).
 */
export function FriendsListBadge({
  label = "Sent to Friends list",
  title,
}: {
  label?: string;
  title?: string;
}) {
  return (
    <span
      title={title}
      className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full bg-accent/10 px-2 py-0.5 text-xs font-bold text-accent ring-1 ring-accent/30"
    >
      <EnvelopeIcon />
      {label}
    </span>
  );
}
