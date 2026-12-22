import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { ComponentType, ReactNode } from "react";
import { useLocation } from "react-router";
import { activeTab, conversationParent, type TabKey } from "../lib/tabs";
import { GlassPane } from "./GlassPane";
import { Link, NavLink } from "./nav";
import { isTouchScreen } from "./useFillViewport";
import { DirectoryIcon, GroupsIcon, MenuIcon, PrayerIcon } from "./navIcons";
import { useResetClick } from "./useResetClick";

/**
 * The phone's navigation: a floating glass bar along the bottom, whose last tab
 * opens a glass menu of everything else. From `md` up the header has room for
 * the full list, and both of these are hidden.
 *
 * The look and every animation are in theme.css, under "Glass".
 */

const TABS: {
  key: TabKey;
  to: string;
  label: string;
  Icon: ComponentType<{ className?: string; filled?: boolean }>;
}[] = [
  { key: "groups", to: "/groups", label: "Groups", Icon: GroupsIcon },
  { key: "directory", to: "/directory", label: "Directory", Icon: DirectoryIcon },
  { key: "prayer", to: "/prayer-requests", label: "Prayer", Icon: PrayerIcon },
];

const KEYS: TabKey[] = [...TABS.map((tab) => tab.key), "menu"];

export interface MenuEntry {
  to: string;
  label: string;
  Icon: ComponentType<{ className?: string }>;
}

/** Input types that open a keyboard, as opposed to a checkbox or a button. */
const TEXT_INPUT_TYPES = new Set([
  "text",
  "search",
  "email",
  "tel",
  "url",
  "password",
  "number",
  "date",
  "time",
  "datetime-local",
  "month",
  "week",
]);

function textFieldFocused(): boolean {
  const active = document.activeElement;
  if (active instanceof HTMLTextAreaElement) return true;
  if (active instanceof HTMLInputElement) return TEXT_INPUT_TYPES.has(active.type);
  return active instanceof HTMLElement && active.isContentEditable;
}

/**
 * Whether a software keyboard is probably up, when the bar should give way.
 *
 * Two signals, because neither is dependable alone. A keyboard covers the
 * bottom of the visual viewport without moving `position: fixed`, so the bar
 * would otherwise ride up over it -- but the viewport is not always told (an
 * iPad with a hardware keyboard, a simulator whose keyboard is not drawn), and
 * a field with focus on a touch screen is the keyboard's cause, not its effect.
 */
function useKeyboardOpen(): boolean {
  const [covered, setCovered] = useState(false);
  const [typing, setTyping] = useState(false);

  useEffect(() => {
    const viewport = window.visualViewport;
    if (!viewport) return;
    const measure = () => {
      // Pinched in, the visible part is smaller too, and that is not a keyboard.
      const visible = viewport.height * (viewport.scale ?? 1);
      // More than any browser toolbar, less than any keyboard.
      setCovered(document.documentElement.clientHeight - visible > 150);
    };
    measure();
    viewport.addEventListener("resize", measure);
    return () => viewport.removeEventListener("resize", measure);
  }, []);

  useEffect(() => {
    // After a tick on the way out: focus moving from one field to the next
    // passes through nothing, and the bar should not flicker between them.
    let settle: ReturnType<typeof setTimeout> | undefined;
    const update = () => {
      clearTimeout(settle);
      settle = setTimeout(() => setTyping(isTouchScreen() && textFieldFocused()), 0);
    };
    document.addEventListener("focusin", update);
    document.addEventListener("focusout", update);
    return () => {
      clearTimeout(settle);
      document.removeEventListener("focusin", update);
      document.removeEventListener("focusout", update);
    };
  }, []);

  return covered || typing;
}

export function TabBar({ entries, footer }: { entries: MenuEntry[]; footer: ReactNode }) {
  const { pathname } = useLocation();
  const resetClick = useResetClick();
  const [menuOpen, setMenuOpen] = useState(false);
  const panelRef = useRef<HTMLDivElement>(null);
  const toggleRef = useRef<HTMLButtonElement>(null);

  const inConversation = conversationParent(pathname) !== null;
  const keyboardOpen = useKeyboardOpen();
  const hidden = inConversation || keyboardOpen;

  const current = activeTab(pathname);
  // The highlight goes to the menu while it is open, and back when it closes.
  const lit = menuOpen ? "menu" : current;
  const litIndex = KEYS.indexOf(lit);

  // Navigating always closes the menu, including via the back button.
  useEffect(() => setMenuOpen(false), [pathname]);

  /*
   * Tells theme.css to keep room for the bar (`--app-tab-bar-clearance`). A
   * layout effect, so a page that sizes itself to the window in its own effect
   * (useFillViewport) already sees the answer. The keyboard is deliberately not
   * part of it: the page should not re-flow as one opens.
   */
  useLayoutEffect(() => {
    if (inConversation) return;
    document.documentElement.dataset.tabBar = "shown";
    return () => {
      delete document.documentElement.dataset.tabBar;
    };
  }, [inConversation]);

  /*
   * Tapping the page dismisses the menu. Listened for on the document rather
   * than with a backdrop, so the tap still reaches whatever was under it.
   *
   * pointerdown rather than click so it closes as the finger lands. The toggle
   * is excluded because its own handler already flips the state, and a listbox
   * because the church switcher's list is portalled out of the panel.
   */
  useEffect(() => {
    if (!menuOpen) return;

    function handlePointerDown(event: PointerEvent) {
      const target = event.target as Element | null;
      if (!target) return;
      if (panelRef.current?.contains(target) || toggleRef.current?.contains(target)) return;
      if (target.closest?.('[role="listbox"]')) return;
      setMenuOpen(false);
    }
    function handleKeyDown(event: KeyboardEvent) {
      if (event.key !== "Escape") return;
      setMenuOpen(false);
      // Or focus is left on something inert and the next Tab starts from the top.
      toggleRef.current?.focus();
    }

    document.addEventListener("pointerdown", handlePointerDown);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("pointerdown", handlePointerDown);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [menuOpen]);

  const tabClass = (isLit: boolean) =>
    `tap-target relative flex h-full min-w-0 flex-col items-center justify-center gap-0.5 rounded-full text-[0.6875rem] font-bold leading-none transition-colors duration-200 ${
      isLit ? "text-primary" : "text-ink"
    }`;

  return (
    <div className="md:hidden">
      <nav
        aria-label="Tabs"
        data-testid="tab-bar"
        data-hidden={hidden}
        inert={hidden}
        className="tab-bar fixed z-40 grid h-16 grid-cols-4 rounded-full p-1"
      >
        <GlassPane />

        {/* The highlight. Outer: slides between tabs. Inner: re-keyed on every
            move, so its stretch plays again. */}
        <span
          aria-hidden="true"
          className="tab-lens absolute inset-y-1 left-1 w-[calc((100%-0.5rem)/4)]"
          style={{ translate: `${litIndex * 100}% 0` }}
        >
          <span key={litIndex} className="tab-lens-body block h-full w-full rounded-full" />
        </span>

        {TABS.map(({ key, to, label, Icon }) => (
          <Link
            key={key}
            to={to}
            /*
             * As iOS tabs do: each starts a fresh stack, and tapping the one you
             * are in returns to its first page. Closed here as well as in the
             * effect above, so it is in the same commit as the navigation rather
             * than caught open in the transition's snapshot.
             */
            onClick={(event) => {
              setMenuOpen(false);
              resetClick(event, to, key === current ? "back" : "tab");
            }}
            aria-current={key === current ? "page" : undefined}
            className={tabClass(lit === key)}
          >
            <span className={lit === key ? "tab-icon-pop" : ""}>
              <Icon filled={lit === key} />
            </span>
            {label}
          </Link>
        ))}

        <button
          ref={toggleRef}
          type="button"
          aria-expanded={menuOpen}
          aria-controls="glass-menu"
          aria-label={menuOpen ? "Close menu" : "Open menu"}
          onClick={() => setMenuOpen((open) => !open)}
          className={tabClass(lit === "menu")}
        >
          <MenuIcon />
          Menu
        </button>
      </nav>

      {/* Always rendered, so it can animate closed; `inert` while it is. */}
      <div
        ref={panelRef}
        id="glass-menu"
        data-testid="glass-menu"
        data-open={menuOpen && !hidden}
        inert={!menuOpen || hidden}
        className="glass-menu glass-pop fixed z-40 flex flex-col"
      >
        <GlassPane />
        <div className="no-scrollbar min-h-0 overflow-y-auto overscroll-contain p-2">
          <nav aria-label="More">
            <ul>
              {entries.map(({ to, label, Icon }, index) => (
                <li key={to} className="glass-pop-item" style={{ "--i": index } as object}>
                  <NavLink
                    to={to}
                    onClick={() => setMenuOpen(false)}
                    className={({ isActive }) =>
                      `tap-target flex items-center gap-3 rounded-full px-4 py-2 font-bold transition-colors ${
                        isActive ? "bg-white/70 text-primary" : "text-ink active:bg-white/60"
                      }`
                    }
                  >
                    <Icon className="h-5 w-5" />
                    {label}
                  </NavLink>
                </li>
              ))}
            </ul>
          </nav>
          <div
            className="glass-pop-item mx-2 mt-2 border-t border-ink/10 px-2 pb-1 pt-3"
            style={{ "--i": entries.length } as object}
          >
            {footer}
          </div>
        </div>
      </div>
    </div>
  );
}
