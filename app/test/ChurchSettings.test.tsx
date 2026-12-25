import { beforeEach, describe, expect, it, vi } from "vitest";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { FriendEmailDto, MeDto, OrganizationDto } from "@shared";
import { ChurchSettings } from "../src/pages/ChurchSettings";
import { chooseOption, renderWithProviders } from "./utils";

/**
 * Church Settings: one page, two roles. An administrator sets the address of
 * their own church and only reads Map View; a super administrator switches
 * churches, adds them, and edits everything including Map View.
 */

const apiMock = vi.fn();

vi.mock("../src/lib/api", async () => {
  const actual = await vi.importActual<typeof import("../src/lib/api")>("../src/lib/api");
  return { ...actual, api: (...args: unknown[]) => apiMock(...args) };
});

const switchOrganization = vi.fn(() => Promise.resolve());
const reload = vi.fn(() => Promise.resolve());
const meState = { isSuperAdmin: false, mapViewEnabled: true };

vi.mock("../src/context/MeContext", () => ({
  useMe: () => ({
    me: {
      organization: { id: "org-1", name: "All Saints" },
      availableOrganizations: [
        { id: "org-1", name: "All Saints" },
        { id: "org-2", name: "St. George" },
      ],
    } as unknown as MeDto,
    isAdmin: true,
    isSuperAdmin: meState.isSuperAdmin,
    organizationId: "org-1",
    mapViewEnabled: meState.mapViewEnabled,
    maps: null,
    switchOrganization,
    reload,
  }),
}));

const ADDRESS = {
  addressLine1: "1 Church St",
  addressLine2: null,
  city: "Springfield",
  state: "IL",
  postalCode: "62701",
  country: "US",
  placeId: null,
  latitude: 39.8,
  longitude: -89.6,
};

const ORG: OrganizationDto = {
  id: "org-1",
  name: "All Saints",
  slug: "all-saints",
  personCount: 12,
  familyCount: 4,
  mapViewEnabled: false,
  ...ADDRESS,
};

beforeEach(() => {
  apiMock.mockReset();
  switchOrganization.mockClear();
  reload.mockClear();
});

const LOADING_SCREENS = {
  selection: { kind: "PRESET", preset: "PASCHA" },
  seconds: 3,
  exit: "FADE",
  screens: [],
};

describe("The loading screen section", () => {
  it.each([false, true])(
    "is there for every administrator (super admin: %s)",
    async (superAdmin) => {
      meState.isSuperAdmin = superAdmin;
      apiMock.mockImplementation((path: string) => {
        if (path === "/organizations/current/loading-screens") {
          return Promise.resolve(LOADING_SCREENS);
        }
        if (path === "/organizations") return Promise.resolve({ organizations: [ORG] });
        if (path === "/organizations/current") return Promise.resolve(ADDRESS);
        return Promise.resolve({ friendEmails: [] });
      });
      renderWithProviders(<ChurchSettings />);
      expect(await screen.findByText("Pascha", { selector: "strong" })).toBeInTheDocument();
      await userEvent.click(screen.getByRole("button", { name: "Choose loading screen" }));
      expect(screen.getByRole("dialog", { name: "Loading screen" })).toBeInTheDocument();
    }
  );
});

describe("Church Settings for an administrator", () => {
  beforeEach(() => {
    meState.isSuperAdmin = false;
    apiMock.mockImplementation((path: string, options?: { method?: string }) => {
      if (path === "/organizations/current" && options?.method === "PATCH") {
        return Promise.resolve({ organization: ADDRESS, geocodeWarning: null });
      }
      if (path === "/organizations/current") return Promise.resolve(ADDRESS);
      return Promise.reject(new Error(`unexpected ${path}`));
    });
  });

  it("sets the address of their own church", async () => {
    renderWithProviders(<ChurchSettings />);
    const city = await screen.findByLabelText("City");
    expect(city).toHaveValue("Springfield");

    await userEvent.clear(city);
    await userEvent.type(city, "Shelbyville");
    await userEvent.click(screen.getByRole("button", { name: "Save church address" }));

    await waitFor(() =>
      expect(apiMock).toHaveBeenCalledWith(
        "/organizations/current",
        expect.objectContaining({
          method: "PATCH",
          body: expect.objectContaining({ city: "Shelbyville", placeId: null }),
        })
      )
    );
    expect(await screen.findByText("Saved, and placed on the map.")).toBeInTheDocument();
  });

  it("shows Map View without letting them change it, and no church switcher", async () => {
    renderWithProviders(<ChurchSettings />);
    await screen.findByLabelText("City");
    expect(screen.getByRole("heading", { name: "Map View" })).toBeInTheDocument();
    expect(screen.getByText("On")).toBeInTheDocument();
    expect(screen.getByText(/only a super administrator can change this/i)).toBeInTheDocument();
    expect(screen.queryByRole("checkbox")).not.toBeInTheDocument();
    expect(screen.queryByLabelText("Name")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Add a church" })).not.toBeInTheDocument();
    expect(apiMock).not.toHaveBeenCalledWith("/organizations", expect.anything());
  });
});

describe("Church Settings for a super administrator", () => {
  beforeEach(() => {
    meState.isSuperAdmin = true;
    apiMock.mockImplementation((path: string, options?: { method?: string }) => {
      if (path === "/organizations" && options?.method === "POST") {
        return Promise.resolve({ ...ORG, id: "org-3", name: "St. Mark", slug: "st-mark" });
      }
      if (path === "/organizations") return Promise.resolve({ organizations: [ORG] });
      if (path === "/organizations/org-1") return Promise.resolve({ ...ORG, mapViewEnabled: true });
      return Promise.reject(new Error(`unexpected ${path}`));
    });
  });

  it("edits the name, address and Map View of the church being viewed", async () => {
    renderWithProviders(<ChurchSettings />);
    const name = await screen.findByLabelText("Name");
    expect(name).toHaveValue("All Saints");

    await userEvent.clear(name);
    await userEvent.type(name, "All Saints Parish");
    await userEvent.click(screen.getByRole("checkbox", { name: /map of its parish/i }));
    await userEvent.click(screen.getByRole("button", { name: "Save church settings" }));

    await waitFor(() =>
      expect(apiMock).toHaveBeenCalledWith(
        "/organizations/org-1",
        expect.objectContaining({
          method: "PATCH",
          body: expect.objectContaining({
            name: "All Saints Parish",
            slug: "all-saints",
            mapViewEnabled: true,
            city: "Springfield",
          }),
        })
      )
    );
    await waitFor(() => expect(reload).toHaveBeenCalled());
  });

  it("switches churches from the dropdown at the top", async () => {
    renderWithProviders(<ChurchSettings />);
    await screen.findByLabelText("Name");
    await chooseOption(screen.getByLabelText("Church"), "org-2");
    expect(switchOrganization).toHaveBeenCalledWith("org-2");
  });

  it("adds a church and switches to it", async () => {
    renderWithProviders(<ChurchSettings />);
    await screen.findByLabelText("Name");
    await userEvent.click(screen.getByRole("button", { name: "Add a church" }));

    const dialog = await screen.findByRole("dialog");
    const name = dialog.querySelector("input")!;
    await userEvent.type(name, "St. Mark");
    await userEvent.click(screen.getByRole("button", { name: "Add church" }));

    await waitFor(() =>
      expect(apiMock).toHaveBeenCalledWith(
        "/organizations",
        expect.objectContaining({
          method: "POST",
          body: expect.objectContaining({ name: "St. Mark", slug: "st-mark" }),
        })
      )
    );
    await waitFor(() => expect(switchOrganization).toHaveBeenCalledWith("org-3"));
  });
});

describe("the Friends email list", () => {
  const FRIENDS = "/organizations/current/friend-emails";
  let friends: FriendEmailDto[];

  beforeEach(() => {
    meState.isSuperAdmin = false;
    friends = [
      {
        id: "f1",
        email: "ann@x.org",
        firstName: "Ann",
        lastName: "Smith",
        createdAt: "2026-12-01T00:00:00Z",
        unsubscribedAt: null,
      },
      {
        id: "f2",
        email: "gone@x.org",
        firstName: null,
        lastName: null,
        createdAt: "2026-12-01T00:00:00Z",
        unsubscribedAt: "2026-12-02T00:00:00Z",
      },
    ];
    apiMock.mockImplementation(
      (path: string, options?: { method?: string; body?: { friends: { email: string }[] } }) => {
        if (path === "/organizations/current") return Promise.resolve(ADDRESS);
        if (path === FRIENDS && options?.method === "POST") {
          const emails = (options.body?.friends ?? []).map((f) => f.email);
          return Promise.resolve({
            added: emails.filter((e) => e.includes("@") && e !== "ann@x.org"),
            alreadyOnList: emails.filter((e) => e === "ann@x.org"),
            unsubscribed: [],
            invalid: emails.filter((e) => !e.includes("@")),
          });
        }
        if (path === FRIENDS) return Promise.resolve({ friendEmails: friends });
        if (path.startsWith(`${FRIENDS}/`)) return Promise.resolve(null);
        return Promise.reject(new Error(`unexpected ${path}`));
      }
    );
  });

  const toggle = () => screen.findByRole("button", { name: /Friends email list/ });

  it("is collapsed, with the count of subscribed addresses in its heading", async () => {
    renderWithProviders(<ChurchSettings />);
    const button = await toggle();
    expect(button).toHaveAttribute("aria-expanded", "false");
    await waitFor(() => expect(button).toHaveTextContent("1 address"));
    expect(screen.queryByText("ann@x.org")).toBeNull();

    await userEvent.click(button);
    expect(button).toHaveAttribute("aria-expanded", "true");
    // A name, with the address beneath; an address alone when there is no name.
    expect(screen.getByText("Ann Smith")).toBeInTheDocument();
    expect(screen.getByText("ann@x.org")).toBeInTheDocument();
    expect(screen.getByText("gone@x.org")).toBeInTheDocument();
    expect(screen.getByText("Unsubscribed")).toBeInTheDocument();
    // Somebody who unsubscribed stays, as the record of it: no Remove.
    expect(screen.queryByRole("button", { name: "Remove gone@x.org" })).toBeNull();
  });

  it("adds one person, with an optional name", async () => {
    renderWithProviders(<ChurchSettings />);
    await userEvent.click(await toggle());
    const add = screen.getByRole("button", { name: "Add" });
    await userEvent.type(screen.getByLabelText("First name"), "Bob");
    // The email is the one thing needed.
    expect(add).toBeDisabled();
    await userEvent.type(screen.getByLabelText("Email"), "bob@x.org");
    await userEvent.click(add);

    await waitFor(() =>
      expect(apiMock).toHaveBeenCalledWith(FRIENDS, {
        method: "POST",
        body: { friends: [{ firstName: "Bob", lastName: "", email: "bob@x.org" }] },
      })
    );
    expect(await screen.findByText("Added 1 address.")).toBeInTheDocument();
    expect(screen.getByLabelText("Email")).toHaveValue("");
    expect(screen.getByLabelText("First name")).toHaveValue("");
    // The composer and prayer form offer the list by its count, held on /me.
    expect(reload).toHaveBeenCalled();
  });

  it("adds many at once, and names what it could not read", async () => {
    renderWithProviders(<ChurchSettings />);
    await userEvent.click(await toggle());
    await userEvent.click(screen.getByRole("button", { name: "Add many at once…" }));
    const box = screen.getByLabelText(/^Add many at once/);
    await userEvent.type(box, "ann@x.org, bob@x.org; nope{Enter}cy@x.org");
    await userEvent.click(screen.getByRole("button", { name: "Add 4 addresses" }));

    await waitFor(() =>
      expect(apiMock).toHaveBeenCalledWith(FRIENDS, {
        method: "POST",
        body: {
          friends: ["ann@x.org", "bob@x.org", "nope", "cy@x.org"].map((email) => ({
            email,
            firstName: null,
            lastName: null,
          })),
        },
      })
    );
    expect(
      await screen.findByText("Added 2 addresses. 1 was already on the list.")
    ).toBeInTheDocument();
    expect(screen.getByText("Not an email address: nope")).toBeInTheDocument();
    // What could not be added stays in the box to be fixed.
    expect(box).toHaveValue("nope");
  });

  it("reads a name from each pasted line", async () => {
    renderWithProviders(<ChurchSettings />);
    await userEvent.click(await toggle());
    await userEvent.click(screen.getByRole("button", { name: "Add many at once…" }));
    await userEvent.type(
      screen.getByLabelText(/^Add many at once/),
      "Bob, Jones, bob@x.org{Enter}Cy Brown <cy@x.org>"
    );
    await userEvent.click(screen.getByRole("button", { name: "Add 2 addresses" }));
    await waitFor(() =>
      expect(apiMock).toHaveBeenCalledWith(FRIENDS, {
        method: "POST",
        body: {
          friends: [
            { email: "bob@x.org", firstName: "Bob", lastName: "Jones" },
            { email: "Cy Brown <cy@x.org>", firstName: "Cy", lastName: "Brown" },
          ],
        },
      })
    );
  });

  it("changes the name on an address", async () => {
    renderWithProviders(<ChurchSettings />);
    await userEvent.click(await toggle());
    await userEvent.click(screen.getByRole("button", { name: "Edit the name for gone@x.org" }));
    const row = screen.getByRole("button", { name: "Save" }).closest("li")!;
    await userEvent.type(within(row).getByLabelText("First name"), "Gwen");
    await userEvent.click(within(row).getByRole("button", { name: "Save" }));
    await waitFor(() =>
      expect(apiMock).toHaveBeenCalledWith(`${FRIENDS}/f2`, {
        method: "PATCH",
        body: { firstName: "Gwen", lastName: "" },
      })
    );
    await waitFor(() => expect(screen.queryByRole("button", { name: "Save" })).toBeNull());
  });

  it("removes an address", async () => {
    renderWithProviders(<ChurchSettings />);
    await userEvent.click(await toggle());
    await userEvent.click(screen.getByRole("button", { name: "Remove ann@x.org" }));
    await waitFor(() =>
      expect(apiMock).toHaveBeenCalledWith(`${FRIENDS}/f1`, { method: "DELETE" })
    );
  });
});
