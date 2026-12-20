import { useEffect, useState } from "react";
import type { LookupAddressDto, LookupChurchDto, PersonLookupDto } from "@shared";
import { api } from "../lib/api";
import { formatSingleLineAddress, memberPreview } from "../lib/format";

/**
 * A place in the parish an event can be at: the church, or somebody's home.
 *
 * Offered in the event Location field above Google's suggestions, so "Smith"
 * finds the Smiths' house without anybody having to look the address up.
 */
export interface TaggedLocation {
  key: string;
  kind: "church" | "home";
  /** "All Saints", or "Schlueter Home". */
  title: string;
  /** Who matched, and the address. */
  subtitle: string;
  /** What goes in the box on a pick: the title, then the address. */
  fill: string;
}

/** Two letters is enough to tell names apart in a parish of a few hundred. */
const MIN_QUERY = 2;
const DEBOUNCE_MS = 200;
/** People, not households: several in one house collapse into one row. */
const LOOKUP_LIMIT = 12;
const MAX_HOMES = 5;

/**
 * The church and parishioners' homes matching `query`, or nothing for an empty
 * one -- the caller passes "" whenever it does not want to search, which also
 * clears a list left over from before.
 *
 * A plain debounced effect rather than React Query: this is a type-ahead whose
 * every keystroke is a new question, and nothing else on the page reads it.
 * A failed lookup offers nothing rather than an error -- the field still takes
 * whatever is typed, and Google's suggestions are unaffected.
 */
export function useTaggedLocations(query: string, maxLength?: number): TaggedLocation[] {
  const [found, setFound] = useState<TaggedLocation[]>([]);

  useEffect(() => {
    if (query.length < MIN_QUERY) {
      setFound([]);
      return;
    }
    const controller = new AbortController();
    const timer = setTimeout(async () => {
      try {
        const { people, church } = await api<{
          people: PersonLookupDto[];
          church: LookupChurchDto | null;
        }>("/directory/lookup", {
          signal: controller.signal,
          query: { q: query, withAddress: "true", limit: LOOKUP_LIMIT },
        });
        setFound(toTaggedLocations(people, church, maxLength));
      } catch {
        if (!controller.signal.aborted) setFound([]);
      }
    }, DEBOUNCE_MS);
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [query, maxLength]);

  return found;
}

/**
 * The lookup's rows as location suggestions: the church first, then one row per
 * household.
 *
 * A household is a family name at an address, so a couple and their children
 * are one "Schlueter Home" rather than four identical rows. Two families at the
 * same address stay two rows -- each is somebody's home, and the name is what
 * a reader of the event will recognise.
 */
export function toTaggedLocations(
  people: PersonLookupDto[],
  church: LookupChurchDto | null,
  maxLength?: number
): TaggedLocation[] {
  const locations: TaggedLocation[] = [];

  if (church) {
    const address = oneLine(church.address);
    locations.push({
      key: "church",
      kind: "church",
      title: church.name,
      subtitle: address,
      fill: clip(`${church.name}, ${address}`, maxLength),
    });
  }

  const homes = new Map<string, { title: string; address: string; names: string[] }>();
  for (const person of people) {
    if (!person.address) continue;
    const address = oneLine(person.address);
    const title = person.familyName ? `${person.familyName} Home` : `${person.name}'s Home`;
    const key = `${title}|${address.toLowerCase()}`;
    // The title already says "Schlueter", so the row needs only "Paul, Maria".
    const suffix = person.familyName ? ` ${person.familyName}` : "";
    const name =
      suffix && person.name.endsWith(suffix) ? person.name.slice(0, -suffix.length) : person.name;
    const home = homes.get(key);
    if (home) home.names.push(name);
    else homes.set(key, { title, address, names: [name] });
  }

  for (const [key, home] of [...homes].slice(0, MAX_HOMES)) {
    locations.push({
      key,
      kind: "home",
      title: home.title,
      subtitle: `${memberPreview(home.names, home.names.length)} · ${home.address}`,
      fill: clip(`${home.title}, ${home.address}`, maxLength),
    });
  }

  return locations;
}

function oneLine(address: LookupAddressDto): string {
  return formatSingleLineAddress(address);
}

function clip(text: string, maxLength?: number): string {
  return maxLength === undefined ? text : text.slice(0, maxLength);
}
