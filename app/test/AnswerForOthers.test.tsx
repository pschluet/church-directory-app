import { beforeEach, describe, expect, it, vi } from "vitest";
import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { GroupPostDto, MeDto } from "@shared";
import { HouseholdRsvpStrip } from "../src/components/AnswerForOthers";
import { renderWithProviders } from "./utils";

const apiMock = vi.fn();
vi.mock("../src/lib/api", async () => {
  const actual = await vi.importActual<typeof import("../src/lib/api")>("../src/lib/api");
  return { ...actual, api: (...args: unknown[]) => apiMock(...args) };
});
vi.mock("../src/context/MeContext", () => ({
  useMe: () => ({
    me: { person: { id: "person-me" } } as unknown as MeDto,
    isAdmin: false,
    organizationId: "org-1",
    maps: null,
  }),
}));

type EventDto = NonNullable<GroupPostDto["event"]>;

function event(overrides: Partial<EventDto> = {}): EventDto {
  return {
    title: "Parish Picnic",
    description: null,
    eventDate: "2099-06-01",
    startTime: null,
    endTime: null,
    location: null,
    rsvpCounts: { yes: 1, no: 0, maybe: 0, publicAttending: 0 },
    myRsvp: null,
    shareToken: "01JSHARETOKEN0000000000000",
    publicRsvpEnabled: false,
    household: [
      {
        personId: "person-kit",
        name: "Kit Lee",
        thumbUrl: null,
        rsvp: { response: "YES", guestCount: 0 },
      },
      { personId: "person-sal", name: "Sal Lee", thumbUrl: null, rsvp: null },
    ],
    canRsvpForAnyone: false,
    ...overrides,
  };
}

function renderStrip(value: EventDto, compact = false) {
  const onChanged = vi.fn().mockResolvedValue(undefined);
  renderWithProviders(
    <HouseholdRsvpStrip
      event={value}
      groupId="g1"
      postId="p1"
      onChanged={onChanged}
      compact={compact}
    />
  );
  return { onChanged };
}

describe("HouseholdRsvpStrip", () => {
  beforeEach(() => {
    apiMock.mockReset();
    apiMock.mockResolvedValue({ rsvps: [], publicRsvps: [], canManagePublicRsvps: false });
  });

  it("shows nothing to someone with no family who cannot answer for anyone", () => {
    renderStrip(event({ household: [] }));
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });

  it("summarises the family's answers and answers for one of them", async () => {
    const { onChanged } = renderStrip(event());
    const open = screen.getByRole("button", { name: /RSVP for family/ });
    expect(open).toHaveAccessibleName(/Kit Lee: Going, Sal Lee: no answer yet/);
    expect(screen.getByText("1 of 2 answered")).toBeInTheDocument();

    await userEvent.click(open);
    const dialog = screen.getByRole("dialog", { name: "RSVP for your family" });
    // A plain member gets no search for the rest of the parish.
    expect(within(dialog).queryByRole("combobox", { name: "Add someone" })).not.toBeInTheDocument();

    await userEvent.click(within(dialog).getByRole("combobox", { name: "RSVP for Sal Lee" }));
    await userEvent.click(screen.getByRole("option", { name: "Maybe" }));
    expect(apiMock).toHaveBeenCalledWith("/groups/g1/posts/p1/rsvp", {
      method: "PUT",
      body: { response: "MAYBE", guestCount: 0, personId: "person-sal" },
    });
    expect(onChanged).toHaveBeenCalled();

    // "No answer" takes an answer back.
    const kit = within(dialog).getByRole("combobox", { name: "RSVP for Kit Lee" });
    expect(kit).toHaveTextContent("Going");
    await userEvent.click(kit);
    await userEvent.click(screen.getByRole("option", { name: "No answer" }));
    expect(apiMock).toHaveBeenCalledWith("/groups/g1/posts/p1/rsvp", {
      method: "DELETE",
      query: { personId: "person-kit" },
    });
  });

  it("shows at most seven faces, then how many more, while still naming everyone", () => {
    const household = Array.from({ length: 9 }, (_, i) => ({
      personId: `person-${i}`,
      name: `Kid${i} Lee`,
      thumbUrl: null,
      rsvp: null,
    }));
    renderStrip(event({ household }));
    expect(screen.getByText("+3")).toHaveAttribute("title", "Kid6 Lee, Kid7 Lee, Kid8 Lee");
    expect(screen.getAllByText("KL")).toHaveLength(6);
    expect(screen.getByRole("button", { name: /RSVP for family/ })).toHaveAccessibleName(
      /Kid8 Lee: no answer yet/
    );
  });

  it("sets guests for a family member who is going, and only then", async () => {
    renderStrip(event());
    await userEvent.click(screen.getByRole("button", { name: /RSVP for family/ }));
    const dialog = screen.getByRole("dialog", { name: "RSVP for your family" });
    // Sal has not answered, so has no guests to set.
    expect(
      within(dialog).queryByRole("group", { name: "Guests for Sal Lee" })
    ).not.toBeInTheDocument();

    const kit = within(dialog).getByRole("group", { name: "Guests for Kit Lee" });
    expect(within(kit).getByRole("button", { name: "Fewer guests for Kit Lee" })).toBeDisabled();
    await userEvent.click(within(kit).getByRole("button", { name: "More guests for Kit Lee" }));
    expect(apiMock).toHaveBeenCalledWith("/groups/g1/posts/p1/rsvp", {
      method: "PUT",
      body: { response: "YES", guestCount: 1, personId: "person-kit" },
    });
  });

  it("offers the organizer a search for anyone in the parish", async () => {
    renderStrip(event({ household: [], canRsvpForAnyone: true }));
    await userEvent.click(screen.getByRole("button", { name: "RSVP for someone else" }));
    const dialog = screen.getByRole("dialog", { name: "RSVP for others" });
    expect(within(dialog).getByRole("combobox", { name: "Add someone" })).toBeInTheDocument();
  });

  it("is a link-sized button on a card, opening the same dialog", async () => {
    renderStrip(event(), true);
    expect(screen.queryByText(/answered/)).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: /RSVP for family/ }));
    expect(screen.getByRole("dialog", { name: "RSVP for your family" })).toBeInTheDocument();
  });
});
