import { useLayoutEffect, useRef, useState } from "react";
import { Outlet } from "react-router";
import { useAuth } from "../context/AuthContext";
import { useMe } from "../context/MeContext";
import { BackButton } from "./BackButton";
import { HOME_PATH } from "../lib/tabs";
import { NavLink } from "./nav";
import {
  AccountsIcon,
  AuditIcon,
  ChurchIcon,
  DatesIcon,
  FamiliesIcon,
  GearIcon,
  MyDetailsIcon,
} from "./navIcons";
import { HeaderSlotProvider } from "./HeaderSlot";
import { NotificationBell } from "./NotificationBell";
import { SettingsLink } from "./SettingsLink";
import { TabBar, type MenuEntry } from "./TabBar";
import { usePushRegistration } from "./usePushRegistration";
import { useRealtimeRefresh } from "./useRealtimeRefresh";
import { useAppBadge } from "./useAppBadge";
import { useResetClick } from "./useResetClick";
import { Select, Toaster } from "./ui";

/**
 * The frame every page sits in, following allsaintsorthodox.org's structure:
 * a thin red utility bar, the parish name, then the navigation, with a red
 * footer.
 *
 * Under `md` there is no header strip at all: a glass chevron and a glass bell
 * float over the top of the page, and the navigation is a glass bar along the
 * bottom (see TabBar). From `md` up it is the full horizontal bar, sticky on
 * scroll, as on the parish site.
 */

interface NavItem {
  to: string;
  label: string;
  adminOnly?: boolean;
}

const NAV_ITEMS: NavItem[] = [
  { to: "/groups", label: "Groups" },
  { to: "/directory", label: "Directory" },
  { to: "/dates", label: "Special Dates" },
  { to: "/prayer-requests", label: "Prayer Requests" },
  { to: "/families", label: "Families" },
  { to: "/me", label: "My Details" },
  { to: "/admin/users", label: "People & Accounts", adminOnly: true },
  { to: "/audit-log", label: "Audit Log", adminOnly: true },
  { to: "/admin/church", label: "Church Settings", adminOnly: true },
];

/** The phone's glass menu: what the bottom bar has no tab for. */
const MENU_ITEMS: (NavItem & MenuEntry)[] = [
  { to: "/dates", label: "Special Dates", Icon: DatesIcon },
  { to: "/families", label: "Families", Icon: FamiliesIcon },
  { to: "/me", label: "My Details", Icon: MyDetailsIcon },
  { to: "/settings", label: "Settings", Icon: GearIcon },
  { to: "/admin/users", label: "People & Accounts", Icon: AccountsIcon, adminOnly: true },
  { to: "/audit-log", label: "Audit Log", Icon: AuditIcon, adminOnly: true },
  { to: "/admin/church", label: "Church Settings", Icon: ChurchIcon, adminOnly: true },
];

export function AppShell() {
  const { me, isAdmin, isSuperAdmin, switchOrganization } = useMe();
  // Once, here: the bell below is rendered twice (phone and desktop copies),
  // so this cannot live inside it.
  useRealtimeRefresh();
  // Also once, and for the same reason: this device's push subscription has to
  // follow whoever is signed in. See usePushRegistration.
  usePushRegistration();
  // The home-screen icon's number, which follows the bell's.
  useAppBadge();
  const { signOut, email } = useAuth();
  const resetClick = useResetClick();
  // Where a page may put its own title in the phone's top row. See HeaderSlot.
  const [headerSlot, setHeaderSlot] = useState<HTMLElement | null>(null);
  const headerRef = useRef<HTMLElement>(null);

  /*
   * Publishes the sticky header's height as `--app-header-height`, for pages
   * that need to pin something directly beneath it -- the audit log's day
   * headings, which would otherwise slide under this and be unreadable.
   *
   * Measured rather than written down because it is not one number. The header
   * is 68px on a phone and well over twice that from `md` up, a little taller
   * for a super admin, whose organization switcher sits in the account row, and
   * taller again if a long parish name wraps. Every one of those is a real case,
   * and a hardcoded offset would be wrong in at least one of them.
   *
   * Before paint, because a phone heading is pulled up by this much into the row
   * and would otherwise be seen jumping there.
   */
  useLayoutEffect(() => {
    const header = headerRef.current;
    if (!header) return;

    const publish = () => {
      document.documentElement.style.setProperty(
        "--app-header-height",
        `${header.getBoundingClientRect().height}px`
      );
    };
    publish();

    // Signing out unmounts the shell, and the sign-in screen has no header --
    // so the value is withdrawn rather than left behind describing one that is
    // no longer on the page. theme.css reads it for scroll-padding-top too.
    const forget = () => document.documentElement.style.removeProperty("--app-header-height");

    // ResizeObserver catches the cases a window resize does not: the switcher
    // appearing, the name wrapping. Falling back to `resize` rather than doing
    // nothing keeps the breakpoint change right where it is missing.
    if (typeof ResizeObserver === "undefined") {
      window.addEventListener("resize", publish);
      return () => {
        window.removeEventListener("resize", publish);
        forget();
      };
    }
    const observer = new ResizeObserver(publish);
    observer.observe(header);
    return () => {
      observer.disconnect();
      forget();
    };
  }, []);

  const allowed = (item: NavItem) => !item.adminOnly || isAdmin;
  const items = NAV_ITEMS.filter(allowed);

  const organizationName = me?.organization?.name ?? "Parish Directory";

  /*
   * Rendered twice, like the bell: in the glass menu on a phone, and at the left of
   * the account row from `md` up, so on desktop it costs no row of its own.
   */
  const organizationSwitcher =
    isSuperAdmin && me && me.availableOrganizations.length > 0 ? (
      // biome-ignore lint/a11y/noLabelWithoutControl: the control is Select's button
      <label className="flex items-center gap-2 text-sm text-ink-muted">
        <span className="font-bold">Viewing</span>
        <Select
          compact
          className="flex-1 md:flex-none"
          value={me.organization?.id ?? ""}
          onChange={(value) => void switchOrganization(value)}
          options={me.availableOrganizations.map((org) => ({
            value: org.id,
            label: org.name,
          }))}
        />
      </label>
    ) : null;

  /*
   * `bg-surface` on the root rather than inheriting the body's: a view
   * transition snapshots this subtree, and the canvas background is not part of
   * it -- without a background of its own the outgoing page slides across as a
   * pane of glass.
   */
  return (
    <HeaderSlotProvider value={headerSlot}>
      <div className="flex min-h-screen flex-col bg-surface">
        {/* Utility bar: the organization's name, mirroring the parish site's
          address bar. Hidden on phones, where vertical space is precious.

          `data-app-utility-bar` takes it out of the sliding page snapshot, the
          same way the header does -- see theme.css. It is chrome, and chrome
          does not travel. */}
        <div
          data-app-utility-bar
          className="hidden bg-primary px-4 py-1.5 text-center text-sm text-white md:block"
        >
          {organizationName}
        </div>

        <header
          ref={headerRef}
          data-app-header
          /*
           * On a phone this is only a row for the chevron and the bell to sit in:
           * no fill, and transparent to taps as well as to the eye, so the page
           * scrolling under it can still be used between them. It stays `sticky`
           * rather than `fixed` so each page still starts below the two buttons.
           */
          className="pointer-events-none sticky top-0 z-40 pt-[env(safe-area-inset-top)] md:pointer-events-auto md:border-b md:border-line md:bg-surface md:shadow-sm"
        >
          <div className="relative mx-auto flex max-w-6xl items-center justify-between gap-3 px-4 py-2.5 md:flex-col md:gap-2 md:py-4">
            {/*
            Under `md` the group holds only the chevron: the parish name is hidden
            there. From `md` up `md:contents` dissolves the group: the name is a
            centred child of the column, and the chevron -- absolutely positioned
            against the `relative` container -- leaves the layout alone. That is
            what lets there be one button instead of the two the bell needs below.
          */}
            <div className="flex min-w-0 items-center gap-1 md:contents">
              <BackButton />
              <NavLink
                to={HOME_PATH}
                onClick={(event) => resetClick(event, HOME_PATH, "back")}
                className="hidden min-w-0 text-lg font-bold leading-tight text-ink transition hover:text-accent md:block md:text-center md:text-2xl"
              >
                {organizationName}
              </NavLink>
            </div>

            {/*
            The bell has to appear twice, because this row is not the same row at
            both sizes: from `md` up the container turns `md:flex-col` and
            centres, which would drop anything here underneath the title. So the
            phone copy sits here and the desktop copy lives in the account row
            below, each hidden at the other breakpoint.

            `ml-auto` because the chevron is often absent, leaving this the only
            child -- and `justify-between` puts a lone child on the left.
          */}
            <div ref={setHeaderSlot} className="pointer-events-none min-w-0 flex-1 md:hidden" />
            <div className="pointer-events-auto ml-auto shrink-0 md:hidden">
              <NotificationBell floating />
            </div>

            {/* From md up only. On a phone, TabBar is the navigation. */}
            <nav id="main-nav" aria-label="Main" data-testid="main-nav" className="hidden md:block">
              <ul className="flex flex-wrap justify-center gap-1">
                {items.map((item) => (
                  <li key={item.to}>
                    <NavLink
                      to={item.to}
                      className={({ isActive }) =>
                        `tap-target flex items-center rounded-md px-3 py-1.5 font-bold transition ${
                          isActive
                            ? "bg-primary/10 text-primary"
                            : "text-ink hover:bg-surface-muted hover:text-accent"
                        }`
                      }
                    >
                      {item.label}
                    </NavLink>
                  </li>
                ))}
              </ul>
            </nav>
          </div>

          {/* The desktop account row; on a phone this is in the glass menu.
            A super admin's organization switcher shares it, on the left, rather
            than taking a row of its own under the nav. */}
          <div
            data-testid="account-row"
            className="mx-auto hidden max-w-6xl items-center gap-4 px-4 pb-2 text-sm text-ink-muted md:flex"
          >
            {organizationSwitcher}
            <div className="ml-auto flex items-center gap-4">
              <NotificationBell />
              <SettingsLink />
              <span>{email ?? me?.appUser.email}</span>
              <button
                type="button"
                onClick={() => void signOut()}
                className="font-bold text-primary transition hover:text-accent"
              >
                Sign out
              </button>
            </div>
          </div>
        </header>

        {/* max-w keeps content readable rather than stretching across a wide
          monitor; px scales up with the viewport. */}
        <main className="mx-auto w-full max-w-6xl flex-1 px-4 pb-6 pt-2 md:px-6 md:py-10">
          <Outlet />
        </main>
        <Toaster />

        {/* The extra room under the text is for the bottom bar to float over. */}
        <footer className="mt-8 bg-primary px-4 pb-[calc(1.5rem+var(--app-tab-bar-clearance))] pt-6 text-center text-sm text-white/90">
          <p>{organizationName}</p>
          <p className="mt-1 text-white/70">
            Parish directory — please keep your details up to date.
          </p>
        </footer>

        <TabBar
          entries={MENU_ITEMS.filter(allowed)}
          footer={
            <div className="space-y-3 text-sm text-ink-muted">
              {organizationSwitcher}
              <div className="flex items-center justify-between gap-3">
                <p className="min-w-0 truncate">{email ?? me?.appUser.email}</p>
                <button
                  type="button"
                  onClick={() => void signOut()}
                  className="tap-target shrink-0 font-bold text-primary"
                >
                  Sign out
                </button>
              </div>
            </div>
          }
        />
      </div>
    </HeaderSlotProvider>
  );
}
