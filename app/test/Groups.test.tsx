import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, screen, within } from "@testing-library/react";
import { Route, Routes } from "react-router";
import userEvent from "@testing-library/user-event";
import type { GroupSummaryDto, MeDto } from "@shared";
import { Groups } from "../src/pages/Groups";
import { Toaster } from "../src/components/ui";
import { SlotHost, renderWithProviders, scrollPageTo } from "./utils";

const apiMock = vi.fn();
const adminState = { isAdmin: false };
const meState = { personId: "person-me" as string | null };

vi.mock("../src/lib/api", async () => {
  const actual = await vi.importActual<typeof import("../src/lib/api")>("../src/lib/api");
  return { ...actual, api: (...args: unknown[]) => apiMock(...args) };
});

vi.mock("../src/context/MeContext", () => ({
  useMe: () => ({
    me: { appUser: { personId: meState.personId } } as unknown as MeDto,
    isAdmin: adminState.isAdmin,
    organizationId: "org-1",
  }),
}));

function group(overrides: Partial<GroupSummaryDto>): GroupSummaryDto {
  return {
    id: "g1",
    title: "Youth Group",
    description: null,
    visibility: "PUBLIC",
    memberCount: 3,
    archivedAt: null,
    myRole: "MEMBER",
    unreadCount: 0,
    hasUpdates: false,
    pendingJoinRequestId: null,
    pinned: false,
    parishWide: false,
    ...overrides,
  };
}

describe("Groups", () => {
  beforeEach(() => {
    adminState.isAdmin = false;
    meState.personId = "person-me";
    scrollPageTo(0);
    apiMock.mockReset();
    apiMock.mockImplementation((path: string) => {
      if (path === "/groups")
        return Promise.resolve({
          groups: [
            group({ id: "g1", title: "Youth Group" }),
            group({ id: "g2", title: "Choir", pinned: true }),
          ],
        });
      return Promise.resolve({ reports: [] });
    });
  });

  describe("once the phone's page is scrolled", () => {
    const row = () => within(screen.getByTestId("collapsed-actions"));
    const show = async () => {
      renderWithProviders(
        <SlotHost>
          <Groups />
        </SlotHost>
      );
      await screen.findByText("Youth Group");
      scrollPageTo(200);
    };

    it("searches and starts a group from the top row", async () => {
      await show();
      expect(row().getAllByRole("button")).toHaveLength(2);
      await userEvent.click(row().getByRole("button", { name: "Start a group" }));
      expect(await screen.findByRole("dialog")).toBeInTheDocument();
    });

    it("goes back to the top and into the search box", async () => {
      const scrollTo = vi.spyOn(window, "scrollTo").mockImplementation(() => {});
      await show();
      await userEvent.click(row().getByRole("button", { name: "Search" }));
      expect(scrollTo).toHaveBeenCalledWith(0, 0);
      expect(screen.getByRole("searchbox", { name: "Search groups" })).toHaveFocus();
    });

    it("offers no more there than the page itself does", async () => {
      meState.personId = null;
      await show();
      expect(row().getAllByRole("button")).toEqual([row().getByRole("button", { name: "Search" })]);
    });
  });

  it("marks the typed fragment inside a matching title", async () => {
    renderWithProviders(<Groups />, { initialEntries: ["/groups?q=yout"] });
    const mark = await screen.findByText("Yout", { selector: "mark" });
    expect(mark).toBeInTheDocument();
    expect(screen.queryByText("Choir")).not.toBeInTheDocument();
  });

  it("renders titles plainly when nothing is being searched", async () => {
    renderWithProviders(<Groups />);
    await screen.findByText("Youth Group");
    expect(document.querySelector("mark")).toBeNull();
  });

  it("shows each group's visibility and member count on one line, without its description", async () => {
    apiMock.mockImplementation((path: string) =>
      path === "/groups"
        ? Promise.resolve({
            groups: [
              group({ id: "g1", title: "Open", visibility: "PUBLIC", memberCount: 1 }),
              group({
                id: "g2",
                title: "Closed",
                visibility: "PRIVATE",
                memberCount: 12,
                description: "Not shown here",
              }),
              group({ id: "g3", title: "Hidden", visibility: "SECRET", memberCount: 4 }),
            ],
          })
        : Promise.resolve({ reports: [] })
    );
    renderWithProviders(<Groups />);
    const row = (title: string) => screen.getByText(title).closest("a")!;
    await screen.findByText("Open");
    expect(row("Open")).not.toHaveTextContent("Public group");
    expect(row("Open").querySelector("svg title, [title$='group']")).toBeNull();
    expect(row("Open")).toHaveTextContent(/1\s*member$/);
    expect(row("Closed")).toHaveTextContent("Private group");
    expect(row("Closed")).toHaveTextContent(/12\s*members$/);
    expect(row("Hidden")).toHaveTextContent("Secret group");
    expect(row("Hidden").querySelector(".text-primary svg")).not.toBeNull();
    expect(screen.queryByText("Not shown here")).not.toBeInTheDocument();
  });

  it("bolds a group with new activity instead of showing unread or admin badges", async () => {
    apiMock.mockImplementation((path: string) =>
      path === "/groups"
        ? Promise.resolve({
            groups: [
              group({ id: "g1", title: "Busy", unreadCount: 2, hasUpdates: true, myRole: "ADMIN" }),
              group({ id: "g2", title: "Quiet", unreadCount: 0 }),
              // A reaction, RSVP, vote or edit: no new post, but still bold.
              group({ id: "g3", title: "Reacted", unreadCount: 0, hasUpdates: true }),
            ],
          })
        : Promise.resolve({ reports: [] })
    );
    renderWithProviders(<Groups />);
    const busy = (await screen.findByText("Busy")).closest("h3")!;
    const quiet = screen.getByText("Quiet").closest("h3")!;
    expect(busy).toHaveClass("font-bold");
    expect(busy).toHaveTextContent("new activity");
    expect(screen.getByText("Reacted").closest("h3")!).toHaveClass("font-bold");
    expect(quiet).toHaveClass("font-normal");
    expect(quiet).not.toHaveClass("font-bold");
    expect(screen.queryByText("2 new")).not.toBeInTheDocument();
    expect(screen.queryByText("Admin")).not.toBeInTheDocument();
  });

  it("toggles a star from the row", async () => {
    renderWithProviders(<Groups />);
    const pinned = await screen.findByRole("button", { name: "Unstar Choir" });
    expect(pinned).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("button", { name: "Star Youth Group" })).toHaveAttribute(
      "aria-pressed",
      "false"
    );
    await userEvent.click(pinned);
    expect(apiMock).toHaveBeenCalledWith("/groups/g2/pin", { method: "DELETE" });
  });

  it("marks a parish-wide group with a badge", async () => {
    apiMock.mockImplementation((path: string) =>
      path === "/groups"
        ? Promise.resolve({
            groups: [
              group({ id: "g1", title: "Everyone", parishWide: true }),
              group({ id: "g2", title: "Choir" }),
            ],
          })
        : Promise.resolve({ reports: [] })
    );
    renderWithProviders(<Groups />);
    await screen.findByText("Everyone");
    expect(screen.getByText("Everyone").closest("a")).toHaveTextContent("Parish wide");
    expect(screen.getByText("Everyone").closest("a")).not.toHaveTextContent(/member/);
    expect(screen.getByText("Choir").closest("a")).not.toHaveTextContent("Parish wide");
    expect(screen.getByText("Choir").closest("a")).toHaveTextContent(/3\s*members$/);
  });

  describe("starting a group", () => {
    async function openCreate() {
      renderWithProviders(<Groups />);
      await screen.findByText("Youth Group");
      await userEvent.click(screen.getByRole("button", { name: "Start a group" }));
    }

    it("offers Parish wide to an admin, and sends it", async () => {
      adminState.isAdmin = true;
      await openCreate();
      await userEvent.type(await screen.findByRole("textbox", { name: "Title" }), "Everyone");
      await userEvent.click(screen.getByRole("checkbox", { name: /Parish wide/ }));
      await userEvent.click(screen.getByRole("button", { name: "Create" }));
      expect(apiMock).toHaveBeenCalledWith(
        "/groups",
        expect.objectContaining({
          method: "POST",
          body: expect.objectContaining({ parishWide: true }),
        })
      );
    });

    it("only offers Parish wide while the group is public", async () => {
      adminState.isAdmin = true;
      await openCreate();
      await userEvent.click(await screen.findByRole("radio", { name: /Private/ }));
      expect(screen.queryByRole("checkbox", { name: /Parish wide/ })).not.toBeInTheDocument();
    });

    it("does not offer Parish wide to anyone else", async () => {
      await openCreate();
      await screen.findByRole("textbox", { name: "Title" });
      expect(screen.queryByRole("checkbox", { name: /Parish wide/ })).not.toBeInTheDocument();
    });
  });

  describe("holding a group's name", () => {
    function renderList() {
      renderWithProviders(
        <>
          <Routes>
            <Route path="/groups" element={<Groups />} />
            <Route path="/groups/:id" element={<p>Group page</p>} />
          </Routes>
          <Toaster />
        </>,
        { initialEntries: ["/groups"] }
      );
    }

    it("copies the group's link and says so, without opening the group", async () => {
      const writeText = vi.fn().mockResolvedValue(undefined);
      Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
      renderList();
      const title = await screen.findByRole("link", { name: /^Youth Group/ });

      fireEvent.pointerDown(title, { pointerType: "touch", clientX: 5, clientY: 5 });
      expect(await screen.findByText("Link copied")).toBeInTheDocument();
      expect(writeText).toHaveBeenCalledWith(`${window.location.origin}/groups/g1`);

      // The lift that ends the hold is not also a tap on the group.
      fireEvent.pointerUp(title, { pointerType: "touch" });
      fireEvent.click(title);
      expect(screen.queryByText("Group page")).not.toBeInTheDocument();
    });

    it("turns off iOS's own link preview on the link itself, where iOS looks for it", async () => {
      renderList();
      const row = await screen.findByRole("link", { name: /^Youth Group/ });
      expect(row.className).toContain("[-webkit-touch-callout:none]");
    });

    it("still opens the group on a quick tap", async () => {
      const writeText = vi.fn().mockResolvedValue(undefined);
      Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
      renderList();
      const title = await screen.findByRole("link", { name: /^Youth Group/ });

      fireEvent.pointerDown(title, { pointerType: "touch", clientX: 5, clientY: 5 });
      fireEvent.pointerUp(title, { pointerType: "touch" });
      fireEvent.click(title);
      expect(await screen.findByText("Group page")).toBeInTheDocument();
      await new Promise((resolve) => setTimeout(resolve, 600));
      expect(writeText).not.toHaveBeenCalled();
    });

    it("does not copy when the finger moves off into a scroll", async () => {
      const writeText = vi.fn().mockResolvedValue(undefined);
      Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
      renderList();
      const title = await screen.findByRole("link", { name: /^Youth Group/ });

      fireEvent.pointerDown(title, { pointerType: "touch", clientX: 5, clientY: 5 });
      fireEvent.pointerMove(title, { pointerType: "touch", clientX: 5, clientY: 40 });
      await new Promise((resolve) => setTimeout(resolve, 600));
      expect(writeText).not.toHaveBeenCalled();
    });
  });
});
