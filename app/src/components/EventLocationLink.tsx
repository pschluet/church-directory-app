import { mapsQueryFor } from "../lib/maps";
import { AddressLink } from "./AddressLink";

/**
 * An event's location, opening whichever maps app this person uses -- the same
 * choice, and the same Apple/Google sheet, as an address in the directory.
 *
 * The text shown is the location as written; the map is asked for the address
 * part only, because "Schlueter Home" is not a place any map has heard of. See
 * `mapsQueryFor`.
 */
export function EventLocationLink({ location }: { location: string }) {
  return (
    <AddressLink
      address={location}
      query={mapsQueryFor(location)}
      linkClassName="text-accent underline-offset-2 hover:underline"
    />
  );
}
