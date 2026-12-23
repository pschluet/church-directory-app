import { useLayoutEffect } from "react";
import { useLocation } from "react-router";
import { conversationParent } from "../lib/tabs";
import { GlassPane } from "./GlassPane";
import { useNavStack } from "./NavStack";

/**
 * The chevron in the top left, and nothing until there is somewhere to go.
 *
 * On a phone it is a round pane of glass floating over the page, opposite the
 * bell. From `md` up it is deliberately the quietest control in the header:
 * `text-ink-muted`, and no border or fill of its own, because drawing it at the
 * weight of the parish name would put it in competition with the page's title.
 *
 * A conversation always has one, even with nothing behind it: the bottom bar is
 * hidden there, so a chat opened from a notification would otherwise be a dead
 * end. It leads to the page above instead -- see `conversationParent`.
 *
 * A real history pop rather than a `Link` back to the parent, which is what
 * makes the previous page come back *as it was* -- its scroll offset, its open
 * filters, the month you had paged the calendar to. A link would push a third
 * entry and rebuild that page from its defaults.
 *
 * Inline SVG, per the convention in SettingsLink and SearchField -- the app
 * ships no icon package.
 */
export function BackButton() {
  const { canGoBack, goBack, resetTo } = useNavStack();
  const { pathname } = useLocation();
  const parent = conversationParent(pathname);

  const shown = canGoBack || parent !== null;

  // Said on the root as well, so a phone heading sharing this row knows whether
  // to start after the chevron or at the margin -- `--app-header-start`.
  useLayoutEffect(() => {
    if (!shown) return;
    document.documentElement.dataset.backButton = "shown";
    return () => {
      delete document.documentElement.dataset.backButton;
    };
  }, [shown]);

  if (!shown) return null;

  return (
    <button
      type="button"
      aria-label="Back"
      onClick={() => (canGoBack || !parent ? goBack() : resetTo(parent, "back"))}
      data-app-back
      /*
       * From `md` up the header turns into a centred column, so the button
       * leaves the flow and pins itself to the corner instead -- see the
       * `md:contents` group in AppShell for why that is enough.
       */
      className="glass-in tap-target isolate relative pointer-events-auto inline-flex h-12 w-12 shrink-0 items-center justify-center rounded-full text-ink transition hover:text-primary md:absolute md:h-auto md:w-auto md:left-2 md:top-2 md:rounded-md md:text-ink-muted md:hover:bg-surface-muted"
    >
      <GlassPane className="md:hidden" />
      <svg aria-hidden="true" viewBox="0 0 20 20" className="h-5 w-5 fill-current">
        <path d="M12.71 4.29a1 1 0 0 1 0 1.42L8.42 10l4.29 4.29a1 1 0 0 1-1.42 1.42l-5-5a1 1 0 0 1 0-1.42l5-5a1 1 0 0 1 1.42 0Z" />
      </svg>
    </button>
  );
}
