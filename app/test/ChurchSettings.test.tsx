import { beforeEach, describe, expect, it, vi } from "vitest";
import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { MeDto, OrganizationDto } from "@shared";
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
