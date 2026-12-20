import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import { useState } from "react";
import userEvent from "@testing-library/user-event";
import { AddressAutocomplete, LocationAutocomplete } from "../src/components/AddressAutocomplete";

/**
 * Address suggestions, and the session token that makes them free.
 *
 * The billing claim this file exists to pin: autocomplete requests carrying a
 * session token are billed under the session SKU, which is free without limit,
 * and only the single `fetchFields` that closes the session costs anything. A
 * token that is not shared, or is reused across sessions, silently moves the
 * typing onto the per-request SKU -- which would work perfectly and cost money.
 * Nothing about the UI would look different, so only a test notices.
 */

const maps = vi.fn();
vi.mock("../src/context/MeContext", () => ({
  useMe: () => maps(),
}));

/** `/directory/lookup`, behind the event Location field's parishioner suggestions. */
const apiMock = vi.fn();
vi.mock("../src/lib/api", async () => {
  const actual = await vi.importActual<typeof import("../src/lib/api")>("../src/lib/api");
  return { ...actual, api: (...args: unknown[]) => apiMock(...args) };
});

/*
 * The library's loader stands in for itself: `APIProvider` renders its children
 * and `useMapsLibrary` hands back whatever `stubPlaces` put on the global. The
 * component no longer loads the script itself -- two races came out of doing
 * that by hand -- so what is left to test is everything after it is loaded.
 */
vi.mock("@vis.gl/react-google-maps", () => ({
  APIProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  useMapsLibrary: () =>
    (globalThis as { google?: { maps?: { __places?: unknown } } }).google?.maps?.__places ?? null,
}));

/** Every session token minted, so the sharing can be asserted. */
let tokens: object[] = [];
let fetchSuggestions: ReturnType<typeof vi.fn>;
let fetchFields: ReturnType<typeof vi.fn>;
/** The `{ id }` each `new Place(...)` was constructed with. */
let placeConstructions: { id: string }[] = [];

const COMPONENTS = [
  { types: ["street_number"], longText: "4129", shortText: "4129" },
  { types: ["route"], longText: "West Newport Avenue", shortText: "W Newport Ave" },
  { types: ["locality"], longText: "Chicago", shortText: "Chicago" },
  { types: ["administrative_area_level_1"], longText: "Illinois", shortText: "IL" },
  { types: ["postal_code"], longText: "60641", shortText: "60641" },
  { types: ["country"], longText: "United States", shortText: "US" },
];

/**
 * Types into the box the way a person would. The field asks Google nothing about
 * a value it was handed -- that is the saved address, not a search -- so every
 * test that wants suggestions has to type first.
 */
async function typeIn(text: string): Promise<void> {
  await userEvent.type(screen.getByRole("combobox"), text);
}

function stubPlaces(): void {
  fetchSuggestions = vi.fn(async () => ({
    suggestions: [
      {
        placePrediction: {
          placeId: "ChIJnewport",
          text: { toString: () => "4129 W Newport Ave, Chicago, IL 60641, USA" },
        },
      },
    ],
  }));

  fetchFields = vi.fn(async function (this: { id: string }) {
    Object.assign(this, {
      addressComponents: COMPONENTS,
      formattedAddress: "4129 W Newport Ave, Chicago, IL 60641, USA",
    });
    return { place: this };
  });

  class AutocompleteSessionToken {
    constructor() {
      tokens.push(this);
    }
  }

  class Place {
    id: string;
    fetchFields = fetchFields;
    constructor(options: { id: string }) {
      this.id = options.id;
      placeConstructions.push(options);
    }
  }

  const places = {
    AutocompleteSessionToken,
    Place,
    AutocompleteSuggestion: { fetchAutocompleteSuggestions: fetchSuggestions },
  };

  vi.stubGlobal("google", {
    maps: { importLibrary: vi.fn(async () => places), __places: places },
  });
}

describe("AddressAutocomplete", () => {
  beforeEach(() => {
    tokens = [];
    placeConstructions = [];
    maps.mockReturnValue({ maps: { browserKey: "browser-key", mapId: "map-id" } });
    stubPlaces();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  async function setup(onPick = vi.fn(), onChange = vi.fn(), text = "4129 W New") {
    function Harness() {
      const [value, setValue] = useState("");
      return (
        <AddressAutocomplete
          value={value}
          onChange={(next) => {
            setValue(next);
            onChange(next);
          }}
          onPick={onPick}
        />
      );
    }
    render(<Harness />);
    await typeIn(text);
    return { onPick, onChange };
  }

  it("renders a plain input when this parish has no key", () => {
    // Map View off, or no Google project. The field is still a field -- the
    // same shape as the absent-IntersectionObserver path in useInfiniteScroll.
    maps.mockReturnValue({ maps: null });
    render(<AddressAutocomplete value="4129 W New" onChange={() => {}} onPick={() => {}} />);
    expect(screen.getByRole("textbox")).toBeInTheDocument();
    expect(screen.queryByRole("combobox")).not.toBeInTheDocument();
  });

  it("asks Google once the field has enough to go on", async () => {
    await setup();
    await waitFor(() => expect(fetchSuggestions).toHaveBeenCalled());
    expect(fetchSuggestions.mock.calls[0]![0]).toMatchObject({ input: "4129 W New" });
  });

  it("asks for addresses rather than businesses", async () => {
    // Nobody lives at a dry cleaner, and a list of shops is noise in a field
    // asking where somebody lives.
    await setup();
    await waitFor(() => expect(fetchSuggestions).toHaveBeenCalled());
    expect(fetchSuggestions.mock.calls[0]![0].includedPrimaryTypes).toEqual([
      "street_address",
      "premise",
      "subpremise",
    ]);
  });

  it("says nothing to Google for a query too short to mean anything", async () => {
    await setup(vi.fn(), vi.fn(), "41");
    await new Promise((resolve) => setTimeout(resolve, 350));
    expect(fetchSuggestions).not.toHaveBeenCalled();
  });

  it("leaves a saved address alone until somebody types in it", async () => {
    // Settings opens on the church's saved street line. Asking Google about it
    // dropped the list open over the field on page load, and opened a session
    // nothing would close -- billed per request.
    function Prefilled() {
      const [value, setValue] = useState("4129 W Newport Ave");
      return <AddressAutocomplete value={value} onChange={setValue} onPick={() => {}} />;
    }
    render(<Prefilled />);
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(fetchSuggestions).not.toHaveBeenCalled();
    expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
    expect(screen.getByRole("combobox")).toHaveAttribute("aria-expanded", "false");

    await typeIn("{Backspace}");
    expect(await screen.findByRole("option", { name: /4129 W Newport Ave/ })).toBeInTheDocument();
  });

  it("offers what Google returned", async () => {
    await setup();
    expect(
      await screen.findByRole("option", { name: /4129 W Newport Ave, Chicago/ })
    ).toBeInTheDocument();
  });

  it("fills every address field from the suggestion that was picked", async () => {
    const { onPick } = await setup();
    const option = await screen.findByRole("option", { name: /4129 W Newport Ave/ });
    await userEvent.click(option);

    await waitFor(() => expect(onPick).toHaveBeenCalled());
    expect(onPick.mock.calls[0]![0]).toEqual({
      addressLine1: "4129 West Newport Avenue",
      city: "Chicago",
      // Short form for the state, because a directory says IL rather than
      // Illinois and so does the postal service.
      state: "IL",
      postalCode: "60641",
      country: "United States",
      placeId: "ChIJnewport",
    });
  });

  it("shares one session token across the typing and the lookup that ends it", async () => {
    // The whole reason this feature is affordable. One token, passed to both.
    const { onPick } = await setup();
    const option = await screen.findByRole("option", { name: /4129 W Newport Ave/ });
    await userEvent.click(option);
    await waitFor(() => expect(onPick).toHaveBeenCalled());

    expect(tokens).toHaveLength(1);
    expect(fetchSuggestions.mock.calls[0]![0].sessionToken).toBe(tokens[0]);
  });

  it("asks only for Essentials-tier fields", async () => {
    // Anything from a higher tier moves the closing call to a dearer SKU for
    // data this app never displays.
    const { onPick } = await setup();
    await userEvent.click(await screen.findByRole("option", { name: /4129 W Newport Ave/ }));
    await waitFor(() => expect(onPick).toHaveBeenCalled());
    expect(fetchFields.mock.calls[0]![0].fields).toEqual([
      "addressComponents",
      "formattedAddress",
      "location",
      "id",
    ]);
  });

  it("closes the session against the place that was picked", async () => {
    const { onPick } = await setup();
    await userEvent.click(await screen.findByRole("option", { name: /4129 W Newport Ave/ }));
    await waitFor(() => expect(onPick).toHaveBeenCalled());
    expect(placeConstructions).toEqual([{ id: "ChIJnewport" }]);
  });

  it("keeps the field usable when Google refuses", async () => {
    fetchSuggestions.mockRejectedValue(new Error("REQUEST_DENIED"));
    await setup();
    await waitFor(() => expect(fetchSuggestions).toHaveBeenCalled());
    // No list, no crash, and the box still takes typing.
    expect(screen.queryByRole("option")).not.toBeInTheDocument();
    expect(screen.getByRole("combobox")).toBeInTheDocument();
  });

  it("falls back to the text Google showed when the lookup fails", async () => {
    fetchFields.mockRejectedValue(new Error("timeout"));
    const { onPick, onChange } = await setup();
    await userEvent.click(await screen.findByRole("option", { name: /4129 W Newport Ave/ }));

    await waitFor(() => expect(onChange).toHaveBeenCalled());
    expect(onChange).toHaveBeenCalledWith("4129 W Newport Ave, Chicago, IL 60641, USA");
    expect(onPick).not.toHaveBeenCalled();
  });

  it("moves through the list with the arrow keys", async () => {
    fetchSuggestions.mockResolvedValue({
      suggestions: [
        { placePrediction: { placeId: "a", text: { toString: () => "4129 A St" } } },
        { placePrediction: { placeId: "b", text: { toString: () => "4129 B St" } } },
      ],
    });
    await setup();
    const input = screen.getByRole("combobox");
    await screen.findByRole("option", { name: "4129 A St" });

    expect(screen.getByRole("option", { name: "4129 A St" })).toHaveAttribute(
      "aria-selected",
      "true"
    );
    await userEvent.type(input, "{ArrowDown}");
    expect(screen.getByRole("option", { name: "4129 B St" })).toHaveAttribute(
      "aria-selected",
      "true"
    );
  });
});

/**
 * What happens after a suggestion is picked.
 *
 * Picking one changes the value in the box, and the effect that fetches
 * suggestions watches that value -- so the list reopened on its own the instant
 * it closed, and an address had to be picked twice. The billing consequence was
 * the worse half: that second request arrived after `fetchFields` had closed
 * the session and the token had been thrown away, so it opened a fresh session
 * nothing ever closed, which is how autocomplete stops being free.
 */
describe("AddressAutocomplete after a pick", () => {
  beforeEach(() => {
    tokens = [];
    placeConstructions = [];
    maps.mockReturnValue({ maps: { browserKey: "browser-key", mapId: "map-id" } });
    stubPlaces();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  /** A harness that behaves like PersonForm: the pick writes back to `value`. */
  function Controlled({ onPick }: { onPick: (v: string) => void }) {
    const [value, setValue] = useState("");
    return (
      <AddressAutocomplete
        value={value}
        onChange={setValue}
        onPick={(picked) => {
          setValue(picked.addressLine1);
          onPick(picked.addressLine1);
        }}
      />
    );
  }

  it("does not reopen the list over the address it just filled in", async () => {
    const onPick = vi.fn();
    render(<Controlled onPick={onPick} />);
    await typeIn("4129 W New");

    await userEvent.click(await screen.findByRole("option", { name: /4129 W Newport Ave/ }));
    await waitFor(() => expect(onPick).toHaveBeenCalledWith("4129 West Newport Avenue"));

    // Long enough for the 250ms debounce to have fired had it been going to.
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(screen.queryByRole("option")).not.toBeInTheDocument();
  });

  it("asks Google nothing more, so the closed session stays closed", async () => {
    const onPick = vi.fn();
    render(<Controlled onPick={onPick} />);
    await typeIn("4129 W New");

    await userEvent.click(await screen.findByRole("option", { name: /4129 W Newport Ave/ }));
    await waitFor(() => expect(onPick).toHaveBeenCalled());
    const callsAfterPick = fetchSuggestions.mock.calls.length;

    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(fetchSuggestions.mock.calls.length).toBe(callsAfterPick);
    // And no second session was minted to pay for.
    expect(tokens).toHaveLength(1);
  });

  it("starts suggesting again as soon as the address is edited", async () => {
    // The guard is by value, not a flag, so it cannot get stuck shut.
    const onPick = vi.fn();
    render(<Controlled onPick={onPick} />);
    await typeIn("4129 W New");

    await userEvent.click(await screen.findByRole("option", { name: /4129 W Newport Ave/ }));
    await waitFor(() => expect(onPick).toHaveBeenCalled());

    await userEvent.type(screen.getByRole("combobox"), "nue");
    expect(await screen.findByRole("option", { name: /4129 W Newport Ave/ })).toBeInTheDocument();
  });
});

describe("LocationAutocomplete", () => {
  beforeEach(() => {
    tokens = [];
    placeConstructions = [];
    apiMock.mockReset();
    apiMock.mockResolvedValue({ people: [], church: null });
    maps.mockReturnValue({ maps: { browserKey: "browser-key", mapId: "map-id" } });
    stubPlaces();
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("stays a combobox, with no Google, when this parish has no key", () => {
    // Map View off: no places to suggest, but parishioners and the church still
    // are, so the field keeps its list.
    maps.mockReturnValue({ maps: null });
    render(<LocationAutocomplete value="Hall" onChange={() => {}} maxLength={200} />);
    expect(screen.getByRole("combobox")).toHaveAttribute("maxlength", "200");
    expect(fetchSuggestions).not.toHaveBeenCalled();
  });

  function Location({ onChange = () => {} }: { onChange?: (value: string) => void }) {
    const [value, setValue] = useState("");
    return (
      <LocationAutocomplete
        value={value}
        onChange={(next) => {
          setValue(next);
          onChange(next);
        }}
      />
    );
  }

  it("suggests venues, not just street addresses", async () => {
    render(<Location />);
    await typeIn("St. Mary");
    await waitFor(() => expect(fetchSuggestions).toHaveBeenCalled());
    expect(fetchSuggestions.mock.calls[0]![0]).not.toHaveProperty("includedPrimaryTypes");
  });

  it("keeps the text Google showed, and closes the session with Essentials fields only", async () => {
    const onChange = vi.fn();
    render(<Location onChange={onChange} />);
    await typeIn("4129 W New");
    await userEvent.click(await screen.findByRole("option", { name: /4129 W Newport Ave/ }));

    expect(onChange).toHaveBeenCalledWith("4129 W Newport Ave, Chicago, IL 60641, USA");
    await waitFor(() => expect(fetchFields).toHaveBeenCalledTimes(1));
    const { fields } = fetchFields.mock.calls[0]![0];
    // displayName is a Place Details Pro field: never asked for.
    expect(fields).not.toContain("displayName");
    expect(fields).toEqual(["formattedAddress", "location", "id"]);
  });
});

describe("LocationAutocomplete: tagging the church or a parishioner's home", () => {
  const SCHLUETER = {
    addressLine1: "4129 W Newport Ave",
    addressLine2: null,
    city: "Chicago",
    state: "IL",
    postalCode: "60641",
    country: null,
  };

  beforeEach(() => {
    tokens = [];
    placeConstructions = [];
    stubPlaces();
    maps.mockReturnValue({ maps: { browserKey: "browser-key", mapId: "map-id" } });
    apiMock.mockReset();
    apiMock.mockImplementation(async (_path: string, options: { query: { q: string } }) => {
      if (options.query.q.toLowerCase().startsWith("chu")) {
        return {
          people: [],
          church: {
            name: "All Saints",
            address: { ...SCHLUETER, addressLine1: "100 Church St", postalCode: "60601" },
          },
        };
      }
      return {
        people: [
          { id: "1", name: "Paul Schlueter", familyName: "Schlueter", address: SCHLUETER },
          { id: "2", name: "Anna Schlueter", familyName: "Schlueter", address: SCHLUETER },
          {
            id: "3",
            name: "Ivan Schluet",
            familyName: null,
            address: { ...SCHLUETER, addressLine1: "1 Elm St" },
          },
        ],
        church: null,
      };
    });
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  function Location({ onChange = () => {} }: { onChange?: (value: string) => void }) {
    const [value, setValue] = useState("");
    return (
      <LocationAutocomplete
        value={value}
        maxLength={200}
        onChange={(next) => {
          setValue(next);
          onChange(next);
        }}
      />
    );
  }

  it("asks the directory for people with an address", async () => {
    render(<Location />);
    await typeIn("schl");
    await screen.findByRole("option", { name: /Schlueter Home/ });
    const [path, options] = apiMock.mock.calls.at(-1)!;
    expect(path).toBe("/directory/lookup");
    expect(options.query).toMatchObject({ q: "schl", withAddress: "true" });
  });

  it("lists one row per household, above Google's suggestions", async () => {
    render(<Location />);
    await typeIn("schl");
    await screen.findByRole("option", { name: /Schlueter Home/ });
    await waitFor(() => expect(screen.getAllByRole("option")).toHaveLength(3));
    const options = screen.getAllByRole("option");
    expect(options[0]).toHaveTextContent(
      "Schlueter Home Paul, Anna · 4129 W Newport Ave, Chicago IL 60641"
    );
    // Nobody in a family: their own name.
    expect(options[1]).toHaveTextContent("Ivan Schluet's Home");
    expect(options[2]).toHaveTextContent("4129 W Newport Ave, Chicago, IL 60641, USA");
  });

  it("fills the box with the home's name and address, and asks Google nothing", async () => {
    const onChange = vi.fn();
    render(<Location onChange={onChange} />);
    await typeIn("schl");
    await userEvent.click(await screen.findByRole("option", { name: /Schlueter Home/ }));

    expect(onChange).toHaveBeenLastCalledWith(
      "Schlueter Home, 4129 W Newport Ave, Chicago IL 60641"
    );
    expect(screen.getByRole("combobox")).toHaveValue(
      "Schlueter Home, 4129 W Newport Ave, Chicago IL 60641"
    );
    expect(fetchFields).not.toHaveBeenCalled();
    // And the list does not reopen over the pick.
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
  });

  it("offers the church for 'church'", async () => {
    const onChange = vi.fn();
    render(<Location onChange={onChange} />);
    await typeIn("church");
    await userEvent.click(await screen.findByRole("option", { name: /All Saints/ }));
    expect(onChange).toHaveBeenLastCalledWith("All Saints, 100 Church St, Chicago IL 60601");
  });

  it("picks a highlighted home with Enter", async () => {
    const onChange = vi.fn();
    render(<Location onChange={onChange} />);
    await typeIn("schl");
    await screen.findByRole("option", { name: /Schlueter Home/ });
    await userEvent.keyboard("{ArrowDown}{Enter}");
    expect(onChange).toHaveBeenLastCalledWith("Ivan Schluet's Home, 1 Elm St, Chicago IL 60641");
  });

  it("works with Map View off", async () => {
    maps.mockReturnValue({ maps: null });
    const onChange = vi.fn();
    render(<Location onChange={onChange} />);
    await typeIn("schl");
    await userEvent.click(await screen.findByRole("option", { name: /Schlueter Home/ }));
    expect(onChange).toHaveBeenLastCalledWith(
      "Schlueter Home, 4129 W Newport Ave, Chicago IL 60641"
    );
    expect(fetchSuggestions).not.toHaveBeenCalled();
  });

  it("does not search a saved location nobody has typed in", async () => {
    render(<LocationAutocomplete value="Schlueter Home" onChange={() => {}} />);
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(apiMock).not.toHaveBeenCalled();
  });
});
