import { useCallback, useEffect, useId, useRef, useState } from "react";
import { APIProvider, useMapsLibrary } from "@vis.gl/react-google-maps";
import { useMe } from "../context/MeContext";
import { inputClass } from "./ui";
import { ChurchGlyphPaths, FamilyGlyphPaths } from "./mapGlyphs";
import { useTaggedLocations, type TaggedLocation } from "./useTaggedLocations";

/**
 * The street line, with Google's suggestions under it.
 *
 * This exists so that an address is mappable *before* it is saved. The
 * alternative -- geocode on save and warn on failure -- is still here as the
 * fallback, because somebody will always paste an address or edit one field of
 * six, but it puts the discovery after the decision: you find out the address
 * cannot be placed once you have already typed it out.
 *
 * Costing, since the requirement guessed this would be too expensive. It is
 * not, and the reason is the session token below. Autocomplete requests carrying
 * one are billed under the *session* SKU, which is free without limit, and the
 * single `fetchFields` call that closes the session is Place Details Essentials
 * -- 10,000 free per month against a parish's few dozen address edits a year.
 * Without the token the same keystrokes are billed per request. So the token is
 * not an optimisation, it is the whole reason this is affordable, and it has to
 * be minted fresh after each selection or the next session silently reverts to
 * per-request billing.
 *
 * Degrades to a plain text input in four cases: this parish has Map View off,
 * the deployment has no key, the script is blocked, or the browser cannot run
 * it. The house style is to lose the enhancement and keep the field -- the same
 * shape as the absent-IntersectionObserver path in useInfiniteScroll.
 */

export interface PickedAddress {
  addressLine1: string;
  city: string;
  state: string;
  postalCode: string;
  country: string;
  placeId: string;
}

interface Suggestion {
  placeId: string;
  /** The whole address on one line, as Google formats it for a dropdown. */
  text: string;
  /** The name part ("St. Mary's Parish Hall"), when Google splits it out. */
  mainText?: string | undefined;
  /** What follows it ("123 Main St, Chicago, IL"). */
  secondaryText?: string | undefined;
}

/** Minimum characters before asking Google anything. */
const MIN_QUERY = 3;
const DEBOUNCE_MS = 250;

/**
 * The combobox both fields share: Google's suggestions under a text input, with
 * the session-token discipline that keeps the typing free.
 *
 * What differs between an address and an event's location is only what is asked
 * for and what happens on a pick, so those are the parameters. Everything the
 * header comment above is about -- one token across the keystrokes, closed by one
 * `fetchFields`, discarded after -- lives here once, so the two cannot drift
 * apart into one that bills per request.
 */
function PlaceCombobox({
  places,
  value,
  onChange,
  onSelect,
  tagLocations = false,
  id,
  autoComplete = "address-line1",
  includedPrimaryTypes,
  fields,
  commitBeforeFetch = false,
  maxLength,
  listLabel = "Address suggestions",
}: {
  value: string;
  /** A keystroke. The caller clears its stored `placeId` on one of these. */
  onChange: (value: string) => void;
  /**
   * A suggestion was chosen. `place` carries `fields` once the details call has
   * returned, or is null when it failed (or, with `commitBeforeFetch`, has not
   * been made yet). Returns the text now in the box, so the list does not
   * reopen over it.
   */
  onSelect: (place: google.maps.places.Place | null, suggestion: Suggestion) => string;
  id?: string;
  autoComplete?: string;
  /** Google place types to suggest; unset suggests everything, venues included. */
  includedPrimaryTypes?: string[];
  /** Essentials-tier Place Details fields only -- see the header comment. */
  fields: string[];
  /**
   * Fill the box straight away and make the details call afterwards. For a field
   * that only wants the text Google already showed: the call exists to close the
   * billing session, and nobody should wait on it.
   */
  commitBeforeFetch?: boolean;
  maxLength?: number;
  listLabel?: string;
  /**
   * The Places library, or null when there is none -- no key, a blocked script,
   * or a parish with Map View off. Passed in rather than loaded here so the
   * event-location field can still be a combobox without Google, offering
   * parishioners and the church on their own.
   */
  places: google.maps.PlacesLibrary | null;
  /**
   * Offer the church and parishioners' homes above Google's suggestions -- an
   * event at somebody's house, tagged by typing their name. Picking one fills
   * the box with its name and address and asks Google nothing, so it opens and
   * closes no billing session.
   */
  tagLocations?: boolean;
}) {
  const [suggestions, setSuggestions] = useState<Suggestion[]>([]);
  const [open, setOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(0);
  const listId = useId();
  const optionId = (index: number) => `${listId}-option-${index}`;
  const boxRef = useRef<HTMLDivElement>(null);

  /*
   * One token spans the keystrokes and the `fetchFields` that ends them, which
   * is what makes the typing free. Held in a ref rather than state because
   * changing it must not re-render, and replaced only after a selection.
   */
  const sessionToken = useRef<google.maps.places.AutocompleteSessionToken | null>(null);

  /**
   * The value this component itself last put in the box.
   *
   * Picking a suggestion changes `value`, which changes `query`, which re-runs
   * the effect below -- so the list reopened on its own the moment it closed,
   * and the address had to be picked twice. Worse than the annoyance: that
   * second request came after `fetchFields` had already closed the session and
   * the token had been discarded, so it opened a *new* session that nothing
   * ever closed. Autocomplete requests are only free inside a session that ends
   * in a Place Details call, so the bug quietly moved them onto the
   * per-request SKU -- the exact thing the session token is there to avoid.
   *
   * Compared by value rather than tracked with a boolean, so a flag cannot get
   * stuck: anything typed makes `query` differ from this and suggestions
   * resume on their own.
   */
  const pickedValue = useRef<string | null>(null);

  /**
   * Whether anybody has typed in the box yet.
   *
   * A form that opens on a saved address hands this the address as `value`, and
   * without this the effect below treated it as a query: the list dropped open
   * over the field on page load, and the request opened a session that no pick
   * would ever close -- billed per request. A value that arrived from the server
   * is not a question, so nothing is asked until a keystroke. A ref, not a value
   * comparison, so a form that fills itself in after mounting is covered too.
   */
  const edited = useRef(false);

  const query = value.trim();

  // The same two rules as Google's suggestions below: nothing for a value nobody
  // typed, and nothing for the text a pick just put in the box.
  const tagged = useTaggedLocations(
    tagLocations && edited.current && pickedValue.current !== query ? query : "",
    maxLength
  );

  useEffect(() => {
    if (!places || query.length < MIN_QUERY) {
      setSuggestions([]);
      return;
    }

    // Nobody has typed: this is the saved address, not a search.
    if (!edited.current) {
      setSuggestions([]);
      return;
    }

    // Our own answer coming back round. Nothing to suggest about it.
    if (pickedValue.current === query) {
      setSuggestions([]);
      return;
    }

    let cancelled = false;
    const timer = setTimeout(async () => {
      try {
        sessionToken.current ??= new places.AutocompleteSessionToken();
        const { suggestions: found } =
          await places.AutocompleteSuggestion.fetchAutocompleteSuggestions({
            input: query,
            sessionToken: sessionToken.current,
            ...(includedPrimaryTypes ? { includedPrimaryTypes } : {}),
          });
        if (cancelled) return;
        setSuggestions(
          found
            .map((suggestion): Suggestion | null => {
              const prediction = suggestion.placePrediction;
              if (!prediction?.placeId) return null;
              return {
                placeId: prediction.placeId,
                text: prediction.text?.toString() ?? "",
                mainText: prediction.mainText?.toString(),
                secondaryText: prediction.secondaryText?.toString(),
              };
            })
            .filter((s): s is Suggestion => s !== null)
        );
        setOpen(true);
      } catch {
        // A blocked script, a refused key, a quota. Leave the field alone --
        // the address still saves and the server still tries to geocode it.
        if (!cancelled) setSuggestions([]);
      }
    }, DEBOUNCE_MS);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [places, query, includedPrimaryTypes]);

  // Clicking away closes the list. A document listener rather than a backdrop,
  // the way AppShell's nav drawer does it -- a backdrop over a form field would
  // swallow the next click on the next field.
  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      if (!boxRef.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", onPointerDown);
    return () => document.removeEventListener("pointerdown", onPointerDown);
  }, [open]);

  const choose = useCallback(
    async (suggestion: Suggestion) => {
      setOpen(false);
      if (!places) return;
      if (commitBeforeFetch) {
        pickedValue.current = onSelect(null, suggestion);
      }
      try {
        const place = new places.Place({ id: suggestion.placeId });
        await place.fetchFields({ fields });
        if (!commitBeforeFetch) {
          // Recorded before handing it over, because the caller changes `value`
          // and the effect that watches it runs before anything here would.
          pickedValue.current = onSelect(place, suggestion);
        }
      } catch {
        // The session is spent either way, so fall back to the text Google
        // already showed rather than leaving the field half-filled -- and
        // record it, or the list reopens over the top of it.
        if (!commitBeforeFetch) pickedValue.current = onSelect(null, suggestion);
      } finally {
        // Spent. A reused token bills the next session per request.
        sessionToken.current = null;
      }
    },
    [places, onSelect, fields, commitBeforeFetch]
  );

  /**
   * A parishioner's home or the church. The text is already known, so it goes
   * straight in -- and the Google session, if one is open, is left alone for
   * the next search rather than closed with a details call nobody needs.
   */
  function chooseTagged(location: TaggedLocation): void {
    setOpen(false);
    pickedValue.current = location.fill.trim();
    onChange(location.fill);
  }

  // Tagged locations come first in the list, so they take the first indexes.
  const optionCount = tagged.length + suggestions.length;

  function onKeyDown(event: React.KeyboardEvent<HTMLInputElement>): void {
    if (!open || optionCount === 0) return;
    if (event.key === "ArrowDown") {
      event.preventDefault();
      setActiveIndex((index) => (index + 1) % optionCount);
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      setActiveIndex((index) => (index - 1 + optionCount) % optionCount);
    } else if (event.key === "Enter") {
      const taggedLocation = tagged[activeIndex];
      const suggestion = suggestions[activeIndex - tagged.length];
      if (taggedLocation || suggestion) {
        // Otherwise Enter submits the form around this field, saving the
        // half-typed address instead of the one just highlighted.
        event.preventDefault();
        if (taggedLocation) chooseTagged(taggedLocation);
        else if (suggestion) void choose(suggestion);
      }
    } else if (event.key === "Escape") {
      // Stopped here so it closes the list rather than the Modal the form is
      // usually inside -- the same reason LookupPicker stops it.
      event.stopPropagation();
      setOpen(false);
    }
  }

  if (!places && !tagLocations) {
    return (
      <input
        id={id}
        type="text"
        className={inputClass}
        value={value}
        maxLength={maxLength}
        autoComplete={autoComplete}
        onChange={(event) => onChange(event.target.value)}
      />
    );
  }

  const showList = open && optionCount > 0;
  const activeOptionIndex = activeIndex < optionCount ? activeIndex : 0;

  return (
    <div ref={boxRef} className="relative">
      <input
        id={id}
        role="combobox"
        type="text"
        // Off, because the browser's own address dropdown would sit on top of
        // this one and offer a different answer.
        autoComplete="off"
        className={inputClass}
        value={value}
        maxLength={maxLength}
        aria-expanded={showList}
        aria-controls={listId}
        aria-autocomplete="list"
        aria-activedescendant={showList ? optionId(activeOptionIndex) : undefined}
        onFocus={() => setOpen(true)}
        onChange={(event) => {
          edited.current = true;
          onChange(event.target.value);
          setOpen(true);
          setActiveIndex(0);
        }}
        onKeyDown={onKeyDown}
      />

      {showList && (
        <div
          id={listId}
          role="listbox"
          aria-label={listLabel}
          className="absolute inset-x-0 z-20 mt-1 max-h-60 overflow-y-auto rounded-md border border-line bg-surface shadow-lg"
        >
          {tagged.map((location, index) => (
            // biome-ignore lint/a11y/useFocusableInteractive: see the Google options below
            <div
              key={location.key}
              id={optionId(index)}
              role="option"
              aria-selected={index === activeOptionIndex}
              className={`tap-target flex cursor-pointer items-center gap-2 px-3 py-2 text-sm text-ink ${
                index === activeOptionIndex ? "bg-surface-muted" : ""
              }`}
              onMouseDown={(event) => {
                event.preventDefault();
                chooseTagged(location);
              }}
              onMouseEnter={() => setActiveIndex(index)}
            >
              <svg
                viewBox="0 0 24 24"
                aria-hidden="true"
                className="h-5 w-5 shrink-0 fill-current text-primary"
              >
                {location.kind === "church" ? <ChurchGlyphPaths /> : <FamilyGlyphPaths />}
              </svg>
              <span className="min-w-0">
                <span className="font-bold">{location.title}</span>{" "}
                <span className="text-ink-muted">{location.subtitle}</span>
              </span>
            </div>
          ))}
          {suggestions.map((suggestion, googleIndex) => {
            const index = tagged.length + googleIndex;
            return (
              // An option must not be focusable: focus stays on the input and
              // aria-activedescendant points here, per the WAI-ARIA combobox
              // pattern -- the same as LookupPicker, for the same reason.
              // biome-ignore lint/a11y/useFocusableInteractive: see above
              <div
                key={suggestion.placeId}
                id={optionId(index)}
                role="option"
                aria-selected={index === activeOptionIndex}
                className={`tap-target flex cursor-pointer items-center px-3 py-2 text-sm text-ink ${
                  index === activeOptionIndex ? "bg-surface-muted" : ""
                }`}
                // On mousedown, not click: click fires after blur, by which point
                // the list has closed and there is nothing left to hit.
                onMouseDown={(event) => {
                  event.preventDefault();
                  void choose(suggestion);
                }}
                onMouseEnter={() => setActiveIndex(index)}
              >
                {suggestion.mainText && suggestion.secondaryText ? (
                  <span className="min-w-0">
                    <span className="font-bold">{suggestion.mainText}</span>{" "}
                    <span className="text-ink-muted">{suggestion.secondaryText}</span>
                  </span>
                ) : (
                  suggestion.text
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

/** The address field: street addresses only, and every address column filled on a pick. */
function AutocompleteField({
  value,
  onChange,
  onPick,
  id,
  autoComplete = "address-line1",
}: {
  value: string;
  onChange: (value: string) => void;
  onPick: (address: PickedAddress) => void;
  id?: string;
  autoComplete?: string;
}) {
  const onSelect = useCallback(
    (place: google.maps.places.Place | null, suggestion: Suggestion): string => {
      if (!place) {
        onChange(suggestion.text);
        return suggestion.text.trim();
      }
      const picked = toPickedAddress(place, suggestion);
      onPick(picked);
      return picked.addressLine1.trim();
    },
    [onChange, onPick]
  );
  const places = useMapsLibrary("places");
  return (
    <PlaceCombobox
      places={places}
      value={value}
      onChange={onChange}
      onSelect={onSelect}
      id={id}
      autoComplete={autoComplete}
      // Addresses, not businesses: nobody lives at a dry cleaner, and a list of
      // shops is noise in a field asking where somebody lives.
      includedPrimaryTypes={ADDRESS_TYPES}
      fields={ADDRESS_FIELDS}
    />
  );
}

// Essentials-tier fields only. `addressComponents` is what fills the other five
// inputs; asking for anything from a higher tier would move this call to a
// dearer SKU for data nobody displays.
const ADDRESS_TYPES = ["street_address", "premise", "subpremise"];
const ADDRESS_FIELDS = ["addressComponents", "formattedAddress", "location", "id"];

/**
 * Google's address components, flattened into the six columns this app stores.
 *
 * `street_number` and `route` arrive separately and are the two halves of a
 * street line. `long_name` for most things and `short_name` for the state,
 * because a directory says "IL" rather than "Illinois" and the postal service
 * agrees.
 */
function toPickedAddress(place: google.maps.places.Place, suggestion: Suggestion): PickedAddress {
  const parts = new Map<string, { long: string; short: string }>();
  for (const component of place.addressComponents ?? []) {
    for (const type of component.types) {
      if (!parts.has(type)) {
        parts.set(type, { long: component.longText ?? "", short: component.shortText ?? "" });
      }
    }
  }
  const long = (type: string) => parts.get(type)?.long ?? "";
  const short = (type: string) => parts.get(type)?.short ?? "";

  const streetNumber = long("street_number");
  const route = long("route");
  const line1 = [streetNumber, route].filter(Boolean).join(" ");

  return {
    // If Google gives no street parts, keep what it showed in the dropdown
    // rather than blanking a field the user was happy with.
    addressLine1: line1 || (place.formattedAddress ?? suggestion.text).split(",")[0] || "",
    city: long("locality") || long("postal_town") || long("sublocality") || "",
    state: short("administrative_area_level_1"),
    postalCode: long("postal_code"),
    country: long("country"),
    placeId: place.id ?? suggestion.placeId,
  };
}

/**
 * Loads the Places library once and hands it back, or null.
 *
 * Hand-rolled rather than `@vis.gl/react-google-maps`'s `useMapsLibrary`,
 * because that hook requires an `<APIProvider>` ancestor and this component
 * lives inside person and organization forms -- wrapping the whole app in a
 * provider to autocomplete one field would load the Maps script on every page,
 * including for parishes with the map switched off.
 *
 * Null until it is ready, and null forever if it fails, which is what the
 * caller renders a plain input for.
 */
/**
 * The address field, with Google's suggestions when this parish has a key.
 *
 * Two components because the loader is a hook and hooks cannot be conditional:
 * the outer one decides whether there is a key at all, and only then mounts the
 * provider that fetches the API. A parish with Map View switched off therefore
 * loads no Google script from this field, which is half of what that switch is
 * for.
 */
export function AddressAutocomplete(props: {
  value: string;
  onChange: (value: string) => void;
  onPick: (address: PickedAddress) => void;
  id?: string;
  autoComplete?: string;
}) {
  const { maps } = useMe();

  if (!maps) {
    return (
      <input
        id={props.id}
        type="text"
        className={inputClass}
        value={props.value}
        autoComplete={props.autoComplete ?? "address-line1"}
        onChange={(event) => props.onChange(event.target.value)}
      />
    );
  }

  return (
    <APIProvider apiKey={maps.browserKey}>
      <AutocompleteField {...props} />
    </APIProvider>
  );
}

/*
 * The same two cheap fields, for the field that keeps only a string. No
 * `displayName` -- that is a Place Details Pro field, and the venue name is
 * already in the prediction text, which is free.
 */
const LOCATION_FIELDS = ["formattedAddress", "location", "id"];

function LocationField(props: {
  value: string;
  onChange: (value: string) => void;
  maxLength?: number;
  id?: string;
}) {
  /*
   * The library's loader, not one of ours. Two separate races came out of a
   * hand-rolled one -- a missed `load` event that left the field a plain input
   * forever, and a `load` that fired before `importLibrary` was assigned -- and
   * both looked exactly like a deployment with no key. `useMapsLibrary` is the
   * same loader the map page already depends on, and it is shared, so a form
   * open on top of the map costs no second script.
   */
  return <LocationCombobox {...props} places={useMapsLibrary("places")} />;
}

function LocationCombobox({
  value,
  onChange,
  maxLength,
  id,
  places,
}: {
  value: string;
  onChange: (value: string) => void;
  maxLength?: number;
  id?: string;
  places: google.maps.PlacesLibrary | null;
}) {
  const onSelect = useCallback(
    (_place: google.maps.places.Place | null, suggestion: Suggestion): string => {
      const text = suggestion.text.slice(0, maxLength);
      onChange(text);
      return text.trim();
    },
    [onChange, maxLength]
  );
  return (
    <PlaceCombobox
      places={places}
      value={value}
      onChange={onChange}
      onSelect={onSelect}
      tagLocations
      id={id}
      autoComplete="off"
      // No type filter: an event is as likely to be at a hall or a park as at a
      // street address, and a venue's name is the point.
      fields={LOCATION_FIELDS}
      commitBeforeFetch
      maxLength={maxLength}
      listLabel="Location suggestions"
    />
  );
}

/**
 * Where an event is, with Google's suggestions when this parish has a key.
 *
 * Stores one string -- the text Google showed for the suggestion, which leads
 * with the place's name -- rather than a structured address: an event's location
 * is read by people, not geocoded. Costs the same as the address field and for
 * the same reason (see the header): the keystrokes ride a session token, and one
 * Essentials-tier details call closes it.
 *
 * Also offers the church and parishioners' homes, by name, above Google's
 * suggestions -- "Smith" finds the Smiths' house, "church" finds the church --
 * and those keep working without Google: a parish with Map View off still gets
 * a combobox, just one with no places in it.
 */
export function LocationAutocomplete(props: {
  value: string;
  onChange: (value: string) => void;
  maxLength?: number;
  id?: string;
}) {
  const { maps } = useMe();

  if (!maps) return <LocationCombobox {...props} places={null} />;

  return (
    <APIProvider apiKey={maps.browserKey}>
      <LocationField {...props} />
    </APIProvider>
  );
}
