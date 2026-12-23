import { useCallback, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import type { ReactNode, RefObject } from "react";
import { GlassPane } from "./GlassPane";
import { HeaderSlot } from "./HeaderSlot";
import { Link } from "./nav";
import { SearchIcon } from "./navIcons";

/**
 * A page's heading on a phone. At rest the title shares the top row with the
 * chevron and the bell; once the page scrolls it goes away with it, and a small
 * title and the page's controls, as icons, fade into that row instead.
 *
 * Pages reach this through `PageHeading`'s `phone` prop. The person page, whose
 * heading is a photo, draws its own and uses `CollapsedHeader` directly.
 */

/** One of the page's controls, as an icon in the glass row. */
export interface HeaderAction {
  /** The accessible name; there is no text beside the icon. */
  label: string;
  icon: ReactNode;
  /** `solid` is the page's main action, `clear` a secondary one, `plain` neither. */
  tone: "solid" | "clear" | "plain";
  onSelect?: () => void;
  /** For a way to another page rather than something done on this one. */
  to?: string;
  disabled?: boolean;
}

/** What a page's heading does differently on a phone. */
export interface PhoneHeadingOptions {
  /** Instead of the heading's own subtitle, where that is too long for the row. */
  subtitle?: ReactNode;
  /** The row of controls under the title: search, and the page's buttons. */
  controls?: ReactNode;
  /** Whatever narrows the list, in a row of its own under the controls. */
  filters?: ReactNode;
  /** Under the small title, once the page is scrolled. */
  collapsedSubtitle?: ReactNode;
  /** The controls again, as icons, in the order they stand beside the bell. */
  collapsedActions?: HeaderAction[];
  /** A three-dots menu (see `HEADER_MENU`), beside the bell scrolled or not. */
  menu?: ReactNode;
}

/** What makes a `MenuButton` a round glass one, to stand beside the bell. */
export const HEADER_MENU = {
  buttonClassName:
    "relative isolate inline-flex h-12 w-12 items-center justify-center rounded-full text-ink transition hover:text-primary",
  trigger: (
    <>
      <GlassPane />
      <svg aria-hidden="true" viewBox="0 0 20 20" className="h-5 w-5 fill-current">
        <circle cx="10" cy="4" r="1.75" />
        <circle cx="10" cy="10" r="1.75" />
        <circle cx="10" cy="16" r="1.75" />
      </svg>
    </>
  ),
};

/** How far the page scrolls before the large title has gone. */
const COLLAPSE_AFTER = 36;

function subscribeToScroll(onChange: () => void): () => void {
  window.addEventListener("scroll", onChange, { passive: true });
  return () => window.removeEventListener("scroll", onChange);
}

function useScrolledPast(distance: number): boolean {
  return useSyncExternalStore(subscribeToScroll, () => window.scrollY > distance);
}

/**
 * The collapsed search: back to the top, where the box is, and into it. At once
 * rather than smoothly, and in the tap itself, or iOS keeps the keyboard down.
 */
export function searchAction(inputRef: RefObject<HTMLInputElement | null>): HeaderAction {
  return {
    label: "Search",
    icon: <SearchIcon className={ICON} />,
    tone: "plain",
    onSelect: () => {
      window.scrollTo(0, 0);
      inputRef.current?.focus({ preventScroll: true });
    },
  };
}

/** The size of an icon in the glass row. */
export const ICON = "h-[1.3125rem] w-[1.3125rem]";

function ActionButton({ action, alone }: { action: HeaderAction; alone: boolean }) {
  const solid = action.tone === "solid";
  const className = `relative isolate flex shrink-0 items-center justify-center rounded-full transition disabled:opacity-50 ${
    alone ? "h-12 w-12" : "header-action h-10 w-10"
  } ${solid ? "text-white" : action.tone === "clear" ? "text-primary" : "text-ink"} ${
    solid && !alone ? "bg-primary" : ""
  }`;
  const content = (
    <>
      {alone && <GlassPane className={solid ? "glass-tint" : ""} />}
      {/* Its own box, so that alone it fades without taking the glass along. */}
      <span className={alone ? "header-action" : ""}>{action.icon}</span>
    </>
  );

  if (action.to !== undefined) {
    return (
      <Link to={action.to} aria-label={action.label} className={className}>
        {content}
      </Link>
    );
  }
  return (
    <button
      type="button"
      aria-label={action.label}
      disabled={action.disabled}
      onClick={action.onSelect}
      className={className}
    >
      {content}
    </button>
  );
}

/**
 * The top row once the page is scrolled. The title is hidden from screen
 * readers, since the page's own heading is still there; the controls are `inert`
 * until they show, so nobody can tab to something they cannot see.
 */
export function CollapsedHeader({
  title,
  subtitle,
  actions = [],
  collapseAfter = COLLAPSE_AFTER,
  children,
}: {
  title: string;
  subtitle?: ReactNode;
  actions?: HeaderAction[];
  collapseAfter?: number;
  /** A control that is in the row at rest too, beside the bell. */
  children?: ReactNode;
}) {
  const shown = useScrolledPast(collapseAfter);

  return (
    <HeaderSlot>
      <div aria-hidden="true" className="header-fade" data-shown={shown} />
      <div data-testid="collapsed-header" className="header-collapsed" data-shown={shown}>
        <div aria-hidden="true" className="header-title min-w-0 flex-1">
          <span className="block truncate font-bold leading-5 text-ink">{title}</span>
          {subtitle && (
            <span className="block truncate text-xs leading-[0.9375rem] text-ink-muted">
              {subtitle}
            </span>
          )}
        </div>
        {actions.length > 0 && (
          <div
            inert={!shown}
            data-testid="collapsed-actions"
            className={`header-actions relative isolate flex shrink-0 rounded-full ${
              actions.length > 1 ? "gap-1 p-1" : ""
            }`}
          >
            {actions.length > 1 && <GlassPane />}
            {actions.map((action) => (
              <ActionButton key={action.label} action={action} alone={actions.length === 1} />
            ))}
          </div>
        )}
        {children && <div className="pointer-events-auto shrink-0">{children}</div>}
      </div>
    </HeaderSlot>
  );
}

/** The width an element would take on one line, whatever it is wrapped to now. */
function naturalWidth(element: HTMLElement): number {
  const { whiteSpace, width } = element.style;
  element.style.whiteSpace = "nowrap";
  element.style.width = "max-content";
  const natural = element.getBoundingClientRect().width;
  element.style.whiteSpace = whiteSpace;
  element.style.width = width;
  return natural;
}

export function PhoneHeading({
  title,
  titleAdornment,
  subtitle,
  options,
}: {
  title: string;
  titleAdornment?: ReactNode;
  subtitle?: ReactNode;
  options: PhoneHeadingOptions;
}) {
  const rowRef = useRef<HTMLDivElement>(null);
  const titleRef = useRef<HTMLDivElement>(null);
  const subtitleRef = useRef<HTMLParagraphElement>(null);
  /*
   * What does not fit between the chevron and the bell goes under the row, at
   * full width, rather than being cut off. Measured, because it depends on the
   * phone, on the font and on whether there is a chevron.
   */
  const [below, setBelow] = useState({ title: false, subtitle: false });

  const measure = useCallback(() => {
    const row = rowRef.current;
    if (!row) return;
    const style = getComputedStyle(row);
    const room =
      row.clientWidth -
      (parseFloat(style.paddingLeft) || 0) -
      (parseFloat(style.paddingRight) || 0);
    // Half a pixel, for widths that only differ by rounding.
    const tooWide = (element: HTMLElement | null) =>
      element !== null && naturalWidth(element) > room + 0.5;
    const nextTitle = tooWide(titleRef.current);
    // A subtitle never stays up in the row when its title has left it.
    const nextSubtitle = nextTitle || tooWide(subtitleRef.current);
    setBelow((was) =>
      was.title === nextTitle && was.subtitle === nextSubtitle
        ? was
        : { title: nextTitle, subtitle: nextSubtitle }
    );
  }, []);

  // `title` and `subtitle` because what they say is what is measured.
  useLayoutEffect(measure, [measure, title, subtitle]);

  useLayoutEffect(() => {
    // The chevron arriving changes the padding, not the row's own width, so it
    // is the content box this watches -- which is the default.
    const observer =
      typeof ResizeObserver === "undefined" ? null : new ResizeObserver(() => measure());
    if (rowRef.current) observer?.observe(rowRef.current);
    document.fonts?.addEventListener("loadingdone", measure);
    return () => {
      observer?.disconnect();
      document.fonts?.removeEventListener("loadingdone", measure);
    };
  }, [measure]);

  const heading = (
    <div ref={titleRef} className="flex items-center gap-0.5">
      <h1 className="min-w-0 break-words text-[1.625rem] font-bold leading-[1.875rem] tracking-[-0.025rem] text-ink">
        {title}
      </h1>
      {/* A full-size target that does not make the line any taller. */}
      {titleAdornment && <span className="-my-[0.4375rem] flex shrink-0">{titleAdornment}</span>}
    </div>
  );
  const line = subtitle ? (
    <p
      ref={subtitleRef}
      className={
        below.subtitle && !below.title
          ? "mt-2 leading-[1.4375rem] text-ink-muted"
          : "mt-px text-[0.9375rem] leading-[1.125rem] text-ink-muted"
      }
    >
      {subtitle}
    </p>
  ) : null;

  return (
    <header className="mb-5 -mt-[var(--app-header-overlap)] pt-[calc(env(safe-area-inset-top)+0.375rem)]">
      <div
        ref={rowRef}
        className={`flex min-h-14 flex-col justify-center pl-[var(--app-header-start)] ${
          options.menu ? "pr-28" : "pr-14"
        }`}
      >
        {!below.title && heading}
        {!below.subtitle && line}
      </div>
      {below.title && heading}
      {below.subtitle && line}
      {options.controls && <div className="mt-4 flex flex-wrap gap-2.5">{options.controls}</div>}
      {options.filters && <div className="mt-2.5">{options.filters}</div>}
      <CollapsedHeader
        title={title}
        subtitle={options.collapsedSubtitle}
        actions={options.collapsedActions}
      >
        {options.menu}
      </CollapsedHeader>
    </header>
  );
}
