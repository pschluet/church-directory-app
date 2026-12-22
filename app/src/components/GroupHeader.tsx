import { useEffect, useId, useRef, useState } from "react";
import type { MouseEvent, ReactNode } from "react";
import { createPortal } from "react-dom";
import { GlassPane } from "./GlassPane";
import { HeaderSlot } from "./HeaderSlot";
import { Link } from "./nav";
import { usePresence } from "./usePresence";

/**
 * A group's title on a phone, laid out the way Slack does a channel: a glass
 * pill in the top row -- the name, and under it how many members -- that opens
 * into a card of everything the group has.
 *
 * It replaces the heading, the members link and the section button that used to
 * sit in a block of their own above the messages. All of that is still here;
 * it only moved into one tap, and the messages got the room back.
 */

export interface GroupSection {
  key: string;
  label: string;
  icon: ReactNode;
}

const PILL =
  "pointer-events-auto relative isolate flex h-11 w-full min-w-0 items-center gap-2 rounded-full pr-4 pl-4 text-left";

function Titles({ title, subtitle }: { title: string; subtitle: string }) {
  return (
    <span className="min-w-0 flex-1">
      <span className="block truncate text-[0.9375rem] font-bold leading-tight text-ink">
        {title}
      </span>
      <span className="block truncate text-xs leading-tight text-ink-muted">{subtitle}</span>
    </span>
  );
}

function ChevronDown({ open }: { open: boolean }) {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 20 20"
      className={`h-4 w-4 shrink-0 fill-current text-ink-muted transition-transform duration-300 ${
        open ? "rotate-180" : ""
      }`}
    >
      <path d="M5.3 7.3a1 1 0 0 1 1.4 0L10 10.6l3.3-3.3a1 1 0 1 1 1.4 1.4l-4 4a1 1 0 0 1-1.4 0l-4-4a1 1 0 0 1 0-1.4Z" />
    </svg>
  );
}

export function GroupHeader({
  title,
  subtitle,
  sections,
  current,
  onPick,
  memberCount,
  onMembers,
}: {
  title: string;
  subtitle: string;
  sections: GroupSection[];
  current: string;
  onPick: (key: string) => void;
  memberCount: number;
  /** Opens the members sheet, which holds the member list, notifications and leaving. */
  onMembers: () => void;
}) {
  const [open, setOpen] = useState(false);
  // Still rendered for as long as `.glass-pop` takes to close.
  const mounted = usePresence(open, 260);
  const pillRef = useRef<HTMLButtonElement>(null);
  const cardRef = useRef<HTMLDivElement>(null);
  const cardId = useId();

  useEffect(() => {
    if (!open) return;
    // Listened for on the document rather than with a backdrop, so the tap that
    // closes it still reaches whatever was under it.
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (!target) return;
      if (cardRef.current?.contains(target) || pillRef.current?.contains(target)) return;
      setOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      setOpen(false);
      // Or focus lands on <body> and the next Tab starts from the top.
      pillRef.current?.focus();
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  return (
    <>
      <HeaderSlot>
        <button
          ref={pillRef}
          type="button"
          aria-haspopup="dialog"
          aria-expanded={open}
          aria-controls={cardId}
          onClick={() => setOpen((was) => !was)}
          className={PILL}
        >
          <GlassPane />
          <Titles title={title} subtitle={subtitle} />
          <ChevronDown open={open} />
        </button>
      </HeaderSlot>

      {mounted &&
        createPortal(
          <div
            ref={cardRef}
            id={cardId}
            role="dialog"
            aria-label={`${title} menu`}
            data-testid="group-card"
            data-open={open}
            inert={!open}
            className="glass-pop glass-group fixed z-50 flex flex-col text-left"
          >
            <GlassPane sheen />
            <div className="min-h-0 overflow-y-auto overscroll-contain p-2">
              <div
                className="glass-pop-item flex items-center gap-1 pb-2"
                style={{ "--i": 0 } as object}
              >
                <button
                  type="button"
                  aria-label="Close"
                  onClick={() => {
                    setOpen(false);
                    pillRef.current?.focus();
                  }}
                  className="tap-target inline-flex shrink-0 items-center justify-center rounded-full text-ink active:bg-white/60"
                >
                  <svg
                    aria-hidden="true"
                    viewBox="0 0 24 24"
                    className="h-6 w-6"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.75"
                    strokeLinecap="round"
                  >
                    <path d="M6 6l12 12M18 6 6 18" />
                  </svg>
                </button>
                <Titles title={title} subtitle={subtitle} />
              </div>

              <nav aria-label="Group sections">
                <ul>
                  {sections.map((section, index) => {
                    const isCurrent = section.key === current;
                    return (
                      <li
                        key={section.key}
                        className="glass-pop-item"
                        style={{ "--i": index + 1 } as object}
                      >
                        <button
                          type="button"
                          aria-current={isCurrent ? "page" : undefined}
                          onClick={() => {
                            setOpen(false);
                            if (!isCurrent) onPick(section.key);
                          }}
                          className={`tap-target flex w-full items-center gap-3 rounded-full px-4 py-2 text-left font-bold transition-colors ${
                            isCurrent ? "bg-white/70 text-primary" : "text-ink active:bg-white/60"
                          }`}
                        >
                          <span className={isCurrent ? "text-primary" : "text-ink-muted"}>
                            {section.icon}
                          </span>
                          {section.label}
                        </button>
                      </li>
                    );
                  })}
                </ul>
              </nav>

              <div
                className="glass-pop-item mt-1 border-t border-ink/10 pt-1"
                style={{ "--i": sections.length + 1 } as object}
              >
                <button
                  type="button"
                  onClick={() => {
                    setOpen(false);
                    onMembers();
                  }}
                  className="tap-target flex w-full items-center gap-3 rounded-full px-4 py-2 text-left font-bold text-ink active:bg-white/60"
                >
                  <svg
                    aria-hidden="true"
                    viewBox="0 0 24 24"
                    className="h-5 w-5 shrink-0 text-ink-muted"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.75"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  >
                    <circle cx="9" cy="8" r="3.5" />
                    <path d="M2.5 19.5c.4-3.6 2.9-5.5 6.5-5.5s6.1 1.9 6.5 5.5" />
                    <path d="M15.5 4.9a3.5 3.5 0 0 1 0 6.2M18 14.6c2 .8 3.2 2.5 3.5 4.9" />
                  </svg>
                  <span className="flex-1">Members</span>
                  <span className="font-normal text-ink-muted">{memberCount}</span>
                  <svg
                    aria-hidden="true"
                    viewBox="0 0 20 20"
                    className="h-4 w-4 shrink-0 fill-current text-ink-muted"
                  >
                    <path d="M7.3 4.3a1 1 0 0 1 1.4 0l5 5a1 1 0 0 1 0 1.4l-5 5a1 1 0 0 1-1.4-1.4L11.6 10 7.3 5.7a1 1 0 0 1 0-1.4Z" />
                  </svg>
                </button>
              </div>
            </div>
          </div>,
          document.body
        )}
    </>
  );
}

/**
 * The same pill on a thread, where there is no card: it names the thread and
 * leads back to the group, which is what the link under the old heading did.
 */
export function GroupHeaderLink({
  title,
  subtitle,
  to,
  onClick,
}: {
  title: string;
  subtitle: string;
  to: string;
  onClick: (event: MouseEvent<HTMLAnchorElement>) => void;
}) {
  return (
    <HeaderSlot>
      <Link to={to} replace viewTransition onClick={onClick} className={PILL}>
        <GlassPane />
        <Titles title={title} subtitle={subtitle} />
      </Link>
    </HeaderSlot>
  );
}
