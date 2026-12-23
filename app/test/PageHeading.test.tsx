import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router";
import type { PhoneHeadingOptions } from "../src/components/PhoneHeading";
import { PageHeading } from "../src/components/ui";
import { SlotHost, atDesktopWidth, scrollPageTo } from "./utils";

/**
 * The page heading's three layouts.
 *
 * Worth pinning because it is shared by every page and the markup became a grid
 * to make room for `titleAction`. The two older arrangements have to come out
 * unchanged, and none of what matters is visible to a DOM assertion -- so these
 * cases check the structural facts the CSS depends on: what is a sibling of
 * what, and what spans the row.
 */
describe("PageHeading", () => {
  it("stacks the title and the actions by default", () => {
    render(<PageHeading title="Directory" actions={<button type="button">Do it</button>} />);
    // One column on a phone; `md:flex` spreads them from md up.
    const row = screen.getByRole("heading", { name: "Directory" }).parentElement?.parentElement;
    expect(row?.className).toContain("grid-cols-1");
  });

  it("keeps compact actions beside the title on a phone", () => {
    // A lone three-dots menu, which would otherwise get a row of its own and
    // open a page about saving space by wasting some.
    render(
      <PageHeading title="Haddad" compactActions actions={<button type="button">More</button>} />
    );
    const row = screen.getByRole("heading", { name: "Haddad" }).parentElement?.parentElement;
    expect(row?.className).toContain("grid-cols-[minmax(0,1fr)_auto]");
  });

  it("puts a titleAction level with the title, and drops actions to their own row", () => {
    render(
      <PageHeading
        title="Directory"
        titleAction={<a href="/map">Map View</a>}
        actions={<input type="search" aria-label="Search" />}
      />
    );

    const heading = screen.getByRole("heading", { name: "Directory" });
    const row = heading.parentElement?.parentElement;
    // Two columns, so the title and the action share the first line.
    expect(row?.className).toContain("grid-cols-[minmax(0,1fr)_auto]");

    // And the actions cell spans both columns, which is what wraps the search
    // box onto a full-width row underneath rather than squeezing it beside.
    const search = screen.getByRole("searchbox");
    expect(search.parentElement?.className).toContain("col-span-2");
  });

  it("does not nest a titleAction inside the actions row", () => {
    // The whole point: nested under the search box it would read as part of the
    // search, and it is a way to another page.
    render(
      <PageHeading
        title="Directory"
        titleAction={<a href="/map">Map View</a>}
        actions={<input type="search" aria-label="Search" />}
      />
    );
    const link = screen.getByRole("link", { name: "Map View" });
    const search = screen.getByRole("searchbox");
    expect(link.parentElement?.contains(search)).toBe(false);
    expect(search.parentElement?.contains(link)).toBe(false);
  });

  it("needs no second column when there is nothing to put in it", () => {
    render(<PageHeading title="Directory" />);
    const row = screen.getByRole("heading", { name: "Directory" }).parentElement?.parentElement;
    expect(row?.className).toContain("grid-cols-1");
  });

  it("still gives filters a row of their own under the title", () => {
    render(
      <PageHeading
        title="Directory"
        titleAction={<a href="/map">Map View</a>}
        filters={<span>Show account holders only</span>}
      />
    );
    const filter = screen.getByText("Show account holders only");
    // Outside the heading row entirely, so it stays left-aligned under the
    // title rather than being pulled right with the actions.
    const row = screen.getByRole("heading", { name: "Directory" }).parentElement?.parentElement;
    expect(row?.contains(filter)).toBe(false);
  });
});

/*
 * The phone's own heading, which a page opts in to: at rest it shares the top
 * row with the chevron and the bell, and once scrolled it collapses into it.
 */
describe("PageHeading on a phone", () => {
  const onAdd = vi.fn();
  const add = { label: "Add", icon: <svg />, tone: "solid" as const, onSelect: onAdd };
  const map = { label: "Map View", icon: <svg />, tone: "clear" as const, to: "/map" };

  function show(phone: PhoneHeadingOptions = {}) {
    return render(
      <MemoryRouter>
        <SlotHost>
          <PageHeading
            title="Directory"
            subtitle="Two people, by last name"
            actions={<button type="button">Wide action</button>}
            phone={{
              controls: <button type="button">Phone action</button>,
              collapsedSubtitle: "Two people",
              ...phone,
            }}
          />
        </SlotHost>
      </MemoryRouter>
    );
  }
  const slot = () => screen.getByTestId("header-slot");
  const collapsed = () => screen.getByTestId("collapsed-header");
  const actions = () => screen.getByTestId("collapsed-actions");

  beforeEach(() => {
    onAdd.mockReset();
    scrollPageTo(0);
  });

  it("has the phone's controls, and the wide ones only from md up", () => {
    const { unmount } = show();
    expect(screen.getByRole("button", { name: "Phone action" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Wide action" })).not.toBeInTheDocument();
    unmount();

    atDesktopWidth();
    show({ collapsedActions: [add] });
    expect(screen.getByRole("button", { name: "Wide action" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Phone action" })).not.toBeInTheDocument();
    expect(slot()).toBeEmptyDOMElement();
  });

  it("leaves a page that has not opted in as it was", () => {
    render(
      <SlotHost>
        <PageHeading title="Haddad" actions={<button type="button">Wide action</button>} />
      </SlotHost>
    );
    expect(screen.getByRole("button", { name: "Wide action" })).toBeInTheDocument();
    expect(slot()).toBeEmptyDOMElement();
  });

  it("keeps the collapsed controls out of reach until the page is scrolled", () => {
    show({ collapsedActions: [add] });
    expect(collapsed()).toHaveAttribute("data-shown", "false");
    expect(actions()).toHaveAttribute("inert");

    scrollPageTo(100);
    expect(collapsed()).toHaveAttribute("data-shown", "true");
    expect(actions()).not.toHaveAttribute("inert");

    scrollPageTo(0);
    expect(actions()).toHaveAttribute("inert");
  });

  it("repeats the title there for the eye only", () => {
    show();
    expect(slot()).toHaveTextContent("DirectoryTwo people");
    expect(within(slot()).getByText("Directory").closest("[aria-hidden='true']")).not.toBeNull();
    expect(screen.getAllByRole("heading", { name: "Directory" })).toHaveLength(1);
  });

  it("names each control, and does what it is for", async () => {
    show({ collapsedActions: [map, add] });
    scrollPageTo(100);
    expect(within(actions()).getByRole("link", { name: "Map View" })).toHaveAttribute(
      "href",
      "/map"
    );
    await userEvent.click(within(actions()).getByRole("button", { name: "Add" }));
    expect(onAdd).toHaveBeenCalledOnce();
  });

  it("puts one control on its own glass and shares one pane between several", () => {
    const { unmount } = show({ collapsedActions: [add] });
    const alone = within(actions()).getByRole("button", { name: "Add" });
    expect(alone.querySelector(".glass-pane")).not.toBeNull();
    unmount();

    show({ collapsedActions: [map, add] });
    const panes = actions().querySelectorAll(".glass-pane");
    expect(panes).toHaveLength(1);
    expect(panes[0]?.parentElement).toBe(actions());
  });

  it("moves what does not fit in the row below it, rather than cutting it off", () => {
    // jsdom lays nothing out: every row is 200px wide, every line of text 300px.
    vi.spyOn(Element.prototype, "clientWidth", "get").mockReturnValue(200);
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (
      this: Element
    ) {
      return { width: this.tagName === "P" ? 300 : 100 } as DOMRect;
    });
    show();
    const title = screen.getByRole("heading", { name: "Directory" });
    const subtitle = screen.getByText("Two people, by last name");
    // The title stays up in the row; the subtitle is a sibling of the row.
    expect(subtitle.parentElement).toBe(title.closest("header"));
    expect(title.parentElement?.parentElement).not.toBe(title.closest("header"));
  });
});
