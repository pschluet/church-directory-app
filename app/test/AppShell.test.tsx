import { describe, expect, it, vi } from "vitest";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Link, MemoryRouter, Route, Routes, useNavigate } from "react-router";
import { NavStackProvider } from "../src/components/NavStack";
import { QueryClientProvider } from "@tanstack/react-query";
import type { MeDto, Role } from "@shared";
import { AppShell } from "../src/components/AppShell";
import { HeaderSlot } from "../src/components/HeaderSlot";
import { testQueryClient, chooseOption } from "./utils";

/*
 * The contexts are stubbed rather than exercised: this file is about the shell's
 * navigation and its breakpoint behaviour, and the real providers would pull in
 * Amplify and a live /api/me.
 */
const signOut = vi.fn();

/*
 * The shell now renders the notification bell, which fetches its own count.
 * Stubbed to an empty inbox: the bell's own behaviour is
 * test/NotificationBell.test.tsx, and here it only has to be renderable.
 */
vi.mock("../src/lib/api", async () => {
  const actual = await vi.importActual<typeof import("../src/lib/api")>("../src/lib/api");
  return { ...actual, api: vi.fn(() => Promise.resolve({ unreadCount: 0, notifications: [] })) };
});

vi.mock("../src/context/AuthContext", () => ({
  useAuth: () => ({ signOut, email: "paul@example.com" }),
}));

/*
 * Mounted here and nowhere else, so the shell is the only thing that can prove
 * it runs at all. Stubbed rather than exercised -- its own behaviour is
 * test/usePushRegistration.test.tsx.
 */
const usePushRegistration = vi.fn();

vi.mock("../src/components/usePushRegistration", () => ({
  usePushRegistration: () => usePushRegistration(),
}));

const meState = {
  role: "USER" as Role,
  availableOrganizations: [] as { id: string; name: string }[],
};
const switchOrganization = vi.fn();

vi.mock("../src/context/MeContext", () => ({
  useMe: () => ({
    me: {
      appUser: { email: "paul@example.com", roles: [meState.role] },
      organization: { id: "org-1", name: "All Saints" },
      availableOrganizations: meState.availableOrganizations,
    } as unknown as MeDto,
    isAdmin: meState.role === "ADMIN" || meState.role === "SUPER_ADMIN",
    isSuperAdmin: meState.role === "SUPER_ADMIN",
    canApprovePrayerRequests: meState.role !== "USER",
    switchOrganization,
  }),
}));

/** Stands in for the browser's own back button, which the chevron cannot
    intercept and which must animate correctly all the same. */
function BrowserBack() {
  const navigate = useNavigate();
  return (
    <button type="button" onClick={() => void navigate(-1)}>
      Browser back
    </button>
  );
}

function renderShell(
  role: Role = "USER",
  orgs: { id: string; name: string }[] = [],
  at = "/directory"
) {
  meState.role = role;
  meState.availableOrganizations = orgs;
  return render(
    <QueryClientProvider client={testQueryClient()}>
      <MemoryRouter initialEntries={[at]}>
        <Routes>
          {/*
            The shell reads the nav stack for its back chevron, so the provider
            has to be here too -- in the app it wraps the shell from the layout
            route (see App.tsx). A second page to navigate to, so cases about the
            chevron have somewhere to go.
          */}
          <Route
            element={
              <NavStackProvider>
                <AppShell />
                <BrowserBack />
              </NavStackProvider>
            }
          >
            {/* Where the app opens, a redirect away from Groups. */}
            <Route index element={<p>Opening</p>} />
            <Route
              path="directory"
              element={
                <>
                  <p>Directory page</p>
                  <input aria-label="Search" />
                  <input type="checkbox" aria-label="Filter" />
                  <Link to="/people/1">Open a person</Link>
                  {/* A push that only changes the query string, which is what
                      Directory's filter checkbox does. */}
                  <Link to="/directory?shown=all">Narrow the list</Link>
                </>
              }
            />
            <Route
              path="groups"
              element={
                <>
                  <p>Groups page</p>
                  <Link to="/groups/g1">Open a group</Link>
                </>
              }
            />
            <Route path="groups/:id" element={<p>Chat page</p>} />
            <Route path="groups/:id/threads/:postId" element={<p>Thread page</p>} />
            <Route path="groups/:id/files" element={<p>Files page</p>} />
            <Route path="prayer-requests" element={<p>Prayer page</p>} />
            <Route
              path="titled"
              element={
                <>
                  <HeaderSlot>
                    <button type="button">Group pill</button>
                  </HeaderSlot>
                  <p>Titled page</p>
                </>
              }
            />
            <Route path="families" element={<p>Families page</p>} />
            <Route
              path="people/:id"
              element={
                <>
                  <p>Person page</p>
                  {/* Same path, different query string -- what Directory's
                      filter and the audit log's do, and what the chevron has
                      to step over rather than treat as a page. */}
                  <Link to="/people/1?shown=all">Change a filter</Link>
                </>
              }
            />
          </Route>
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>
  );
}

const bar = () => screen.getByTestId("tab-bar");
const menu = () => screen.getByTestId("glass-menu");
const mainNav = () => screen.getByTestId("main-nav");
const names = (root: HTMLElement) =>
  within(root)
    .getAllByRole("link")
    .map((link) => link.textContent);

describe("AppShell navigation", () => {
  it("keeps this device's push subscription registered to the signed-in account", () => {
    // The shell is where usePushRegistration is mounted, once, for the same
    // reason useRealtimeRefresh is: the bell it would otherwise live in renders
    // twice, and this must not run twice.
    renderShell();
    expect(usePushRegistration).toHaveBeenCalled();
  });

  it("shows the parish name and the page", () => {
    renderShell();
    expect(screen.getAllByText("All Saints").length).toBeGreaterThan(0);
    expect(screen.getByText("Directory page")).toBeInTheDocument();
  });

  it("gives a member only the member pages", () => {
    renderShell("USER");
    expect(names(mainNav())).toEqual([
      "Groups",
      "Directory",
      "Special Dates",
      "Prayer Requests",
      "Families",
      "My Details",
    ]);
    expect(names(menu())).toEqual(["Special Dates", "Families", "My Details", "Settings"]);
  });

  it("has a bell at both sizes, and settings in the menu or beside the desktop bell", () => {
    renderShell();
    // Both are in the document; CSS hides one.
    expect(screen.getAllByRole("button", { name: "Notifications" })).toHaveLength(2);
    expect(screen.getAllByRole("link", { name: "Settings" })).toHaveLength(2);
    expect(within(menu()).getByRole("link", { name: "Settings" })).toBeInTheDocument();
  });

  it("lets taps between the floating buttons through to the page, on a phone", () => {
    const { container } = renderShell();
    const header = container.querySelector("[data-app-header]")!;
    expect(header).toHaveClass("pointer-events-none", "md:pointer-events-auto");
    const bell = screen.getAllByRole("button", { name: "Notifications" })[0]!;
    expect(bell.closest(".pointer-events-auto")).not.toBeNull();
  });

  it("keeps settings out of the main navigation", () => {
    // It is a page somebody visits once, reached from the gear. In the nav it
    // would sit alongside Directory and Families as though it were somewhere
    // people go.
    renderShell();
    const nav = screen.getByTestId("main-nav");
    expect(nav.textContent).not.toMatch(/settings/i);
  });

  it("gives an admin the accounts page and church settings", () => {
    renderShell("ADMIN");
    for (const nav of [mainNav(), menu()]) {
      expect(within(nav).getByRole("link", { name: /people & accounts/i })).toBeInTheDocument();
      expect(within(nav).getByRole("link", { name: "Audit Log" })).toBeInTheDocument();
      expect(within(nav).getByRole("link", { name: "Church Settings" })).toHaveAttribute(
        "href",
        "/admin/church"
      );
    }
  });

  it("gives a super admin everything, plus an organization switcher", async () => {
    renderShell("SUPER_ADMIN", [
      { id: "org-1", name: "All Saints" },
      { id: "org-2", name: "St. George" },
    ]);
    expect(within(mainNav()).getByRole("link", { name: "Church Settings" })).toBeInTheDocument();

    // Twice, like the bell: in the menu on a phone (hidden from md up), and
    // sharing the desktop account row with the bell rather than a row of its own.
    const selects = screen.getAllByLabelText(/viewing/i);
    expect(selects).toHaveLength(2);
    const accountRow = screen.getByTestId("account-row");
    const desktop = selects.find((s) => accountRow.contains(s))!;
    const phone = selects.find((s) => !accountRow.contains(s))!;
    expect(desktop).toBeDefined();
    expect(within(accountRow).getByRole("button", { name: "Notifications" })).toBeInTheDocument();
    expect(phone.closest(".md\\:hidden")).not.toBeNull();

    await chooseOption(desktop, "org-2");
    expect(switchOrganization).toHaveBeenCalledWith("org-2");
  });

  it("hides the switcher from everyone else", () => {
    renderShell("ADMIN", [{ id: "org-1", name: "All Saints" }]);
    expect(screen.queryByLabelText(/viewing/i)).not.toBeInTheDocument();
  });

  it("signs out", async () => {
    renderShell();
    // Two buttons exist -- one in the menu, one in the desktop row -- and
    // only one is visible at a time by breakpoint.
    await userEvent.click(screen.getAllByRole("button", { name: /sign out/i })[0]!);
    expect(signOut).toHaveBeenCalled();
  });
});

describe("the title slot", () => {
  it("tells a phone heading whether there is a chevron to start after", async () => {
    const root = document.documentElement;
    renderShell();
    expect(root).not.toHaveAttribute("data-back-button");
    await userEvent.click(screen.getByRole("link", { name: "Open a person" }));
    await screen.findByText("Person page");
    expect(root).toHaveAttribute("data-back-button", "shown");
    await userEvent.click(screen.getByRole("button", { name: "Back" }));
    await screen.findByText("Directory page");
    expect(root).not.toHaveAttribute("data-back-button");
  });

  it("puts a page's own title in the phone's top row, between the chevron and the bell", async () => {
    renderShell("USER", [], "/titled");
    const pill = await screen.findByRole("button", { name: "Group pill" });
    const header = pill.closest("[data-app-header]")!;
    expect(header).toBeInTheDocument();

    // The row's own children, in order: the back group, the slot, the bell's.
    const slot = pill.parentElement!;
    expect(slot).toHaveClass("md:hidden", "flex-1");
    const row = slot.parentElement!;
    const order = Array.from(row.children);
    const bell = within(header as HTMLElement).getAllByRole("button", {
      name: "Notifications",
    })[0]!;
    expect(order.indexOf(slot)).toBeLessThan(order.findIndex((child) => child.contains(bell)));
  });

  it("lets taps through the row except on what is in it", async () => {
    renderShell("USER", [], "/titled");
    const pill = await screen.findByRole("button", { name: "Group pill" });
    // The header and the slot are transparent to taps; a page's own control opts back in
    // (GroupHeader's pill carries pointer-events-auto), so the messages under the
    // row between the buttons stay scrollable.
    expect(pill.parentElement).toHaveClass("pointer-events-none");
    expect(pill.closest("[data-app-header]")).toHaveClass("pointer-events-none");
  });

  it("leaves the row empty on a page with no title of its own", () => {
    renderShell();
    const slot = document.querySelector("[data-app-header] .flex-1.md\\:hidden");
    expect(slot).toBeInTheDocument();
    expect(slot).toBeEmptyDOMElement();
  });
});

describe("the bottom bar", () => {
  /*
   * jsdom does not apply CSS, so a computed-style assertion would be
   * meaningless. What can be checked is the mechanism the stylesheet reads.
   */
  const openMenu = () => userEvent.click(screen.getByRole("button", { name: /open menu/i }));
  const lit = () => bar().querySelector('[aria-current="page"]')?.textContent;

  it("is for a phone, and the full navigation for everything wider", () => {
    renderShell();
    expect(bar().parentElement).toHaveClass("md:hidden");
    expect(mainNav()).toHaveClass("hidden", "md:block");
    expect(names(bar())).toEqual(["Groups", "Directory", "Prayer"]);
    for (const control of [
      ...within(bar()).getAllByRole("link"),
      within(bar()).getByRole("button"),
    ]) {
      expect(control).toHaveClass("tap-target");
    }
  });

  it("lights the tab a page belongs to, not only the tab's own page", () => {
    renderShell("USER", [], "/people/1");
    expect(lit()).toBe("Directory");
  });

  it("lights no tab for a page that lives in the menu", () => {
    renderShell("USER", [], "/families");
    expect(bar().querySelector("[aria-current]")).toBeNull();
    expect(within(menu()).getByRole("link", { name: "Families" })).toHaveAttribute(
      "aria-current",
      "page"
    );
  });

  it("starts a fresh stack from a tab, without sliding sideways", async () => {
    renderShell();
    await userEvent.click(screen.getByRole("link", { name: "Open a person" }));
    expect(screen.getByRole("button", { name: "Back" })).toBeInTheDocument();

    await userEvent.click(within(bar()).getByRole("link", { name: "Prayer" }));

    expect(await screen.findByText("Prayer page")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Back" })).not.toBeInTheDocument();
    expect(document.documentElement.dataset.nav).toBe("tab");
  });

  it("returns to the tab's first page when the lit tab is tapped", async () => {
    renderShell();
    await userEvent.click(screen.getByRole("link", { name: "Open a person" }));
    await userEvent.click(within(bar()).getByRole("link", { name: "Directory" }));

    expect(await screen.findByText("Directory page")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Back" })).not.toBeInTheDocument();
    expect(document.documentElement.dataset.nav).toBe("back");
  });

  it.each(["/groups/g1", "/groups/g1/threads/p1"])("gives its room up to a chat: %s", (at) => {
    renderShell("USER", [], at);
    expect(bar()).toHaveAttribute("data-hidden", "true");
    expect(bar()).toHaveAttribute("inert");
    expect(document.documentElement.dataset.tabBar).toBeUndefined();
  });

  it.each(["/groups", "/groups/g1/files"])("stays on a page that is not one: %s", (at) => {
    renderShell("USER", [], at);
    expect(bar()).toHaveAttribute("data-hidden", "false");
    expect(document.documentElement.dataset.tabBar).toBe("shown");
  });

  it("steps aside while a software keyboard is up", () => {
    const viewport = Object.assign(new EventTarget(), { height: 800, scale: 1 });
    vi.stubGlobal("visualViewport", viewport);
    vi.spyOn(document.documentElement, "clientHeight", "get").mockReturnValue(800);
    try {
      renderShell();
      expect(bar()).toHaveAttribute("data-hidden", "false");
      viewport.height = 460;
      act(() => void viewport.dispatchEvent(new Event("resize")));
      expect(bar()).toHaveAttribute("data-hidden", "true");
    } finally {
      vi.unstubAllGlobals();
    }
  });

  describe("while a field has focus", () => {
    const touch = (coarse: boolean) =>
      vi.spyOn(window, "matchMedia").mockReturnValue({ matches: coarse } as MediaQueryList);

    it("steps aside on a touch screen, and comes back when the field lets go", async () => {
      touch(true);
      renderShell();
      await userEvent.click(screen.getByLabelText("Search"));
      await waitFor(() => expect(bar()).toHaveAttribute("data-hidden", "true"));

      await userEvent.tab();
      await waitFor(() => expect(bar()).toHaveAttribute("data-hidden", "false"));
    });

    it("stays for a checkbox, which opens no keyboard", async () => {
      touch(true);
      renderShell();
      await userEvent.click(screen.getByLabelText("Filter"));
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(bar()).toHaveAttribute("data-hidden", "false");
    });

    it("stays with a mouse, where a field having focus says nothing about a keyboard", async () => {
      touch(false);
      renderShell();
      await userEvent.click(screen.getByLabelText("Search"));
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(bar()).toHaveAttribute("data-hidden", "false");
    });
  });

  it("opens the menu with no band of colour crossing it", async () => {
    renderShell();
    await openMenu();
    expect(menu().querySelector(".glass-sheen")).toBeNull();
    expect(menu().querySelector(".glass-pane")).not.toBeNull();
  });

  it("shows Settings as a gear, the same cog as the group card's Settings & Details", async () => {
    renderShell();
    const icon = within(menu()).getByRole("link", { name: "Settings" }).querySelector("svg")!;
    // A cog is one hub circle inside a toothed outline; the sliders it replaced had two circles.
    expect(icon.querySelectorAll("circle")).toHaveLength(1);
    expect(icon.querySelector("path")?.getAttribute("d")).toMatch(/^M9\.84 4\.92/);
  });

  it("scrolls without drawing a scrollbar, which Android would show as a stray line", async () => {
    renderShell();
    await openMenu();
    expect(menu().querySelector(".overflow-y-auto")).toHaveClass("no-scrollbar");
  });

  it("lights Groups, not Menu, while the app is still at / on its way there", () => {
    renderShell("USER", [], "/");
    expect(within(bar()).getByRole("link", { name: "Groups" })).toHaveAttribute(
      "aria-current",
      "page"
    );
    // The bar's highlight sits on the first tab, so it does not slide in from Menu.
    expect(bar().querySelector(".tab-lens")).toHaveStyle({ translate: "0% 0" });
  });

  it("opens the notifications the same way", async () => {
    renderShell();
    await userEvent.click(screen.getAllByRole("button", { name: "Notifications" })[0]!);
    const panel = await screen.findByRole("dialog", { name: "Notifications" });
    expect(panel.querySelector(".glass-sheen")).toBeNull();
    expect(panel.querySelector(".glass-pane")).not.toBeNull();
  });

  it("opens and closes the menu from its button", async () => {
    renderShell();
    expect(menu()).toHaveAttribute("data-open", "false");
    expect(menu()).toHaveAttribute("inert");

    await openMenu();
    const toggle = screen.getByRole("button", { name: /close menu/i });
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    expect(menu()).toHaveAttribute("data-open", "true");
    expect(menu()).not.toHaveAttribute("inert");

    // If the document listener took this for an outside tap it would close the
    // menu and the button's own handler would reopen it.
    await userEvent.click(toggle);
    expect(menu()).toHaveAttribute("data-open", "false");
  });

  it("keeps the same hamburger whether the menu is open or not", async () => {
    renderShell();
    const icon = () => bar().querySelector("button svg")!.outerHTML;
    const closed = icon();
    await openMenu();
    expect(icon()).toBe(closed);
  });

  it("closes the menu when the page behind it is tapped", async () => {
    renderShell();
    await openMenu();
    await userEvent.click(screen.getByText("Directory page"));
    expect(menu()).toHaveAttribute("data-open", "false");
  });

  it("closes the menu on Escape and hands focus back", async () => {
    renderShell();
    await openMenu();
    await userEvent.keyboard("{Escape}");
    expect(menu()).toHaveAttribute("data-open", "false");
    expect(screen.getByRole("button", { name: /open menu/i })).toHaveFocus();
  });

  it("closes the menu on going somewhere from it", async () => {
    renderShell();
    await openMenu();
    await userEvent.click(within(menu()).getByRole("link", { name: "Families" }));
    expect(await screen.findByText("Families page")).toBeInTheDocument();
    expect(menu()).toHaveAttribute("data-open", "false");
  });

  it("stays open while a church is picked in it", async () => {
    renderShell("SUPER_ADMIN", [
      { id: "org-1", name: "All Saints" },
      { id: "org-2", name: "St. George" },
    ]);
    await openMenu();
    // The list is portalled to the body, so by the DOM alone it is outside.
    await chooseOption(within(menu()).getByLabelText(/viewing/i), "org-2");
    expect(switchOrganization).toHaveBeenCalledWith("org-2");
    expect(menu()).toHaveAttribute("data-open", "true");
  });

  it("listens only while the menu is open", async () => {
    const addSpy = vi.spyOn(document, "addEventListener");
    const removeSpy = vi.spyOn(document, "removeEventListener");
    renderShell();

    const pointerListeners = () =>
      addSpy.mock.calls.filter(([type]) => type === "pointerdown").length;
    expect(pointerListeners()).toBe(0);

    await openMenu();
    expect(pointerListeners()).toBe(1);

    await userEvent.click(screen.getByRole("button", { name: /close menu/i }));
    expect(removeSpy.mock.calls.some(([type]) => type === "pointerdown")).toBe(true);
  });
});

describe("AppShell layout", () => {
  it("caps the content width so it does not stretch on a wide monitor", () => {
    renderShell();
    expect(document.querySelector("main")?.className).toContain("max-w-6xl");
  });
});

/*
 * The audit log pins its day headings directly beneath this header, so it needs
 * to know how tall the header is -- and that is not one number: it changes at
 * `md`, changes again when a super admin's organization switcher appears inside
 * it, and changes again if a long parish name wraps.
 */
describe("the published header height", () => {
  const readVar = () => document.documentElement.style.getPropertyValue("--app-header-height");

  function stubHeaderHeight(height: number) {
    // jsdom lays nothing out, so every box is 0x0 unless it is told otherwise.
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({
      height,
    } as unknown as DOMRect);
  }

  it("publishes the header's measured height on mount", () => {
    stubHeaderHeight(167);
    renderShell();
    expect(readVar()).toBe("167px");
  });

  /*
   * Signing out unmounts the shell, and `scroll-padding-top` in theme.css reads
   * this too -- so a value left behind would keep the sign-in screen, which has
   * no header, scrolling as though it had a tall one.
   */
  it("withdraws the value when the shell goes away", () => {
    stubHeaderHeight(167);
    const { unmount } = renderShell();
    expect(readVar()).toBe("167px");

    unmount();
    expect(readVar()).toBe("");
  });

  /*
   * jsdom has no ResizeObserver, which is also the fallback path in an older
   * browser: the height is still measured, and a window resize re-measures it.
   */
  it("re-measures when the window changes size", () => {
    stubHeaderHeight(70);
    renderShell();
    expect(readVar()).toBe("70px");

    stubHeaderHeight(232);
    window.dispatchEvent(new Event("resize"));
    expect(readVar()).toBe("232px");
  });
});

describe("the back chevron", () => {
  const chevron = () => screen.queryByRole("button", { name: "Back" });

  it("is not there where you started", () => {
    /*
     * The point of the whole nav stack: at the first entry there is nothing
     * behind it that belongs to the app, and offering to go back would either
     * do nothing or leave the app entirely. That is also the case for somebody
     * arriving on a deep link from outside.
     */
    renderShell();
    expect(chevron()).not.toBeInTheDocument();
  });

  it("leads out of a chat that was opened directly, as from a notification", async () => {
    // The bottom bar is hidden there, so without this it would be a dead end.
    renderShell("USER", [], "/groups/g1/threads/p1");
    await userEvent.click(chevron()!);
    expect(await screen.findByText("Chat page")).toBeInTheDocument();
    await userEvent.click(chevron()!);
    expect(await screen.findByText("Groups page")).toBeInTheDocument();
    expect(chevron()).not.toBeInTheDocument();
  });

  it("stays away when a filter pushed an entry for the same page", async () => {
    /*
     * Directory's "account holders only" pushes on purpose, so the browser's
     * back button undoes it. That is a history entry but it is not somewhere
     * you went: offering to go "back" from the directory to the directory is
     * the chevron claiming the page has a parent when it has not.
     */
    renderShell();
    await userEvent.click(screen.getByRole("link", { name: "Narrow the list" }));

    expect(chevron()).not.toBeInTheDocument();
  });

  it("appears once you have gone somewhere, as a full-size touch target", async () => {
    renderShell();
    await userEvent.click(screen.getByRole("link", { name: "Open a person" }));

    expect(await screen.findByText("Person page")).toBeInTheDocument();
    const back = chevron();
    expect(back).toBeInTheDocument();
    expect(back).toHaveClass("tap-target");
  });

  it("goes back to the page you came from", async () => {
    renderShell();
    await userEvent.click(screen.getByRole("link", { name: "Open a person" }));
    await screen.findByText("Person page");

    await userEvent.click(screen.getByRole("button", { name: "Back" }));

    expect(await screen.findByText("Directory page")).toBeInTheDocument();
    // And back at the start, it takes itself away again.
    expect(chevron()).not.toBeInTheDocument();
  });

  it("steps over entries that only changed the query string", async () => {
    /*
     * Directory's "account holders only" and each of the audit log's filters
     * push deliberately, so the browser's own back button undoes them. This is
     * the other half of that decision: the chevron is a *page* back button, so
     * two filter changes must not cost two taps and two full page slides.
     */
    renderShell();
    await userEvent.click(screen.getByRole("link", { name: "Open a person" }));
    await screen.findByText("Person page");
    await userEvent.click(screen.getByRole("link", { name: "Change a filter" }));
    await userEvent.click(screen.getByRole("link", { name: "Change a filter" }));

    await userEvent.click(screen.getByRole("button", { name: "Back" }));

    expect(await screen.findByText("Directory page")).toBeInTheDocument();
  });

  /*
   * The direction the CSS animates from. Asserted here because it is the only
   * part of the transition a test can see: jsdom has no
   * `document.startViewTransition`, so React Router takes its un-animated path
   * and the keyframes in theme.css never run.
   */
  it("tells the stylesheet which way the page should slide", async () => {
    renderShell();
    await userEvent.click(screen.getByRole("link", { name: "Open a person" }));
    await screen.findByText("Person page");
    expect(document.documentElement.dataset.nav).toBe("forward");

    await userEvent.click(screen.getByRole("button", { name: "Back" }));
    await screen.findByText("Directory page");
    expect(document.documentElement.dataset.nav).toBe("back");
  });

  it("does not slide the page sideways to apply or undo a filter", async () => {
    /*
     * The chevron steps over same-page entries, but the browser's own back
     * button cannot be made to -- so the direction has to say "none" and let the
     * stylesheet cross-fade instead. Sliding the whole directory off to the
     * right to untick a checkbox is the artefact this prevents, and it is only
     * reachable by the one control we do not own.
     */
    renderShell();

    await userEvent.click(screen.getByRole("link", { name: "Narrow the list" }));
    expect(document.documentElement.dataset.nav).toBe("none");

    await userEvent.click(screen.getByRole("button", { name: "Browser back" }));
    await waitFor(() => expect(document.documentElement.dataset.nav).toBe("none"));
  });

  it("starts over when the header title is clicked", async () => {
    /*
     * The title is not one more step deeper. Clicking it goes home *and*
     * discards the stack, so Groups becomes the start of the session
     * again -- which means the chevron has to go with it, and the page has to
     * slide away to the right rather than in from it.
     */
    renderShell();
    await userEvent.click(screen.getByRole("link", { name: "Open a person" }));
    await screen.findByText("Person page");
    expect(chevron()).toBeInTheDocument();

    await userEvent.click(screen.getAllByRole("link", { name: "All Saints" })[0] as HTMLElement);

    expect(await screen.findByText("Groups page")).toBeInTheDocument();
    expect(chevron()).not.toBeInTheDocument();
    expect(document.documentElement.dataset.nav).toBe("back");
  });

  it("keeps the title a real link for modified clicks", async () => {
    // It has to stay openable in a new tab, and announce itself as a link. Only
    // the plain left click is taken over.
    renderShell();
    await userEvent.click(screen.getByRole("link", { name: "Open a person" }));
    await screen.findByText("Person page");

    const title = screen.getAllByRole("link", { name: "All Saints" })[0] as HTMLElement;
    expect(title).toHaveAttribute("href", "/groups");

    /*
     * A cmd-click is the browser's business -- open in a new tab -- so neither
     * the reset nor the router should react to it, and the page must not move.
     *
     * One `userEvent` instance for all three steps, deliberately: the top-level
     * `userEvent.click` sets itself up afresh each call and would drop the held
     * modifier, sending a plain click and testing the opposite of this.
     */
    const user = userEvent.setup();
    await user.keyboard("{Meta>}");
    await user.click(title);
    await user.keyboard("{/Meta}");

    expect(screen.getByText("Person page")).toBeInTheDocument();
    expect(chevron()).toBeInTheDocument();
  });

  it("marks the chrome that must not slide with the page", () => {
    /*
     * Both of these are siblings of the page content, so without a transition
     * name of their own they are captured as part of the sliding snapshot and
     * travel off to the right with it -- which the red utility bar visibly did.
     * The names themselves live in theme.css and jsdom applies no CSS, so what
     * is worth pinning here is that the hooks the stylesheet needs are present.
     */
    const { container } = renderShell();
    expect(container.querySelector("[data-app-header]")).toBeInTheDocument();
    expect(container.querySelector("[data-app-utility-bar]")).toBeInTheDocument();
  });

  it("leaves no direction behind when the shell goes away", async () => {
    // Signing out unmounts the shell, and a stale attribute would describe a
    // navigation that is over -- the same reason the header height is withdrawn.
    const { unmount } = renderShell();
    await userEvent.click(screen.getByRole("link", { name: "Open a person" }));
    await screen.findByText("Person page");

    unmount();
    expect(document.documentElement.dataset.nav).toBeUndefined();
  });
});
