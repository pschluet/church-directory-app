import { useEffect, useState } from "react";
import type { ReactNode } from "react";

/**
 * The day being read, for the small title in the phone's top row once its own
 * heading has scrolled up under the header.
 *
 * It is the last day whose section has started above the bottom of the header --
 * the sections run in order down the page, so the first one that starts below it
 * ends the search. Not "the one still on screen": there is a gap between one
 * day's section and the next, and while the header's edge crosses it no section
 * contains it, so the name went away and came back every time the list moved on
 * a day. Once a day has started, its name stays, and only changes. Before any
 * heading has gone under the header the `fallback` is shown: the headings are
 * still on screen.
 *
 * Measured on scroll, one frame at a time, from the same `--app-header-height`
 * AppShell publishes. A component of its own rather than a hook, so that a new
 * day re-renders one line of text and not the page's whole list.
 */
export function DayInView({
  days,
  label,
  fallback,
}: {
  /** Whatever the sections are drawn from: measured again when it changes. */
  days: unknown;
  /** Turns a section's `data-day`, a yyyy-mm-dd, into its heading's words. */
  label: (day: string) => string;
  fallback?: ReactNode;
}) {
  const [current, setCurrent] = useState<string | null>(null);

  // `days` because it is what puts the sections on the page.
  useEffect(() => {
    let frame = 0;
    const update = () => {
      frame = 0;
      const headerBottom =
        parseFloat(
          getComputedStyle(document.documentElement).getPropertyValue("--app-header-height")
        ) || 0;
      let found: string | null = null;
      for (const section of document.querySelectorAll<HTMLElement>("[data-day]")) {
        if (section.getBoundingClientRect().top > headerBottom) break;
        found = section.dataset.day ?? null;
      }
      setCurrent(found);
    };
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(update);
    };
    update();
    window.addEventListener("scroll", schedule, { passive: true });
    window.addEventListener("resize", schedule);
    return () => {
      if (frame) cancelAnimationFrame(frame);
      window.removeEventListener("scroll", schedule);
      window.removeEventListener("resize", schedule);
    };
  }, [days]);

  if (!current) return fallback;
  // Keyed, so a new day's name fades in rather than just changing.
  return (
    <span key={current} data-testid="day-in-view" className="section-label">
      {label(current)}
    </span>
  );
}
