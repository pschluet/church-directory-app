import { Hono } from "hono";
import { requireOrganizationId, type AppEnv } from "../auth";
import { parseLimit } from "./paging";
import { PERSON_COLUMNS, PERSON_ORDER, toSummaries, type PersonRow } from "../services/persons";
import type { Queryable } from "../db";
import {
  fullName,
  searchTerms,
  uuidSchema,
  type LookupAddressDto,
  type LookupChurchDto,
  type PersonLookupDto,
} from "../types";

/**
 * Browsing and searching the directory.
 *
 * Both are organization-scoped, which is also what keeps search cheap: the
 * `persons_browse_idx` index narrows to one parish first, and the ILIKE then
 * runs over a few hundred rows. That is why "search anything in any data
 * field" can be a single ILIKE against the resolved view's `search_text`
 * rather than a maintained tsvector or trigram index -- there is no scale here
 * that would justify the write-side machinery.
 */
const routes = new Hono<AppEnv>();

const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 200;

/** A dropdown nobody scrolls, so the picker's ceiling is far lower than browse's. */
const DEFAULT_LOOKUP_LIMIT = 20;
const MAX_LOOKUP_LIMIT = 50;

const DEFAULT_OCCUPATION_LIMIT = 10;
const MAX_OCCUPATION_LIMIT = 25;

/** A query string has no booleans; anything but an explicit "true" means off. */
function parseFlag(raw: string | undefined): boolean {
  return raw === "true";
}

/**
 * "Show account holders only" -- the directory holds family members who have no
 * account of their own (children, a spouse without a login), and this hides
 * them.
 *
 * `app_user_id is not null` counts an invited-but-never-signed-in or a disabled
 * user as an account holder. That is deliberate: it is the same condition
 * behind the "No account" badge on a person card, so the checkbox means exactly
 * "hide the cards showing that badge" and needs no further explanation.
 *
 * Interpolated rather than bound, and empty when off, so it adds nothing to the
 * `params` array -- both routes below number their placeholders by hand and
 * would break if this shifted them.
 */
const ACCOUNT_HOLDER_FILTER = "and r.app_user_id is not null";

/**
 * "Scrollable view of the entire directory, sorted by last name."
 *
 * Keyset pagination on (last_name, first_name, id) rather than OFFSET, so
 * scrolling cannot skip or repeat someone when a record is edited mid-scroll.
 * The cursor is the last row of the previous page.
 */
routes.get("/", async (c) => {
  const caller = c.get("caller");
  const db = c.get("db");
  const organizationId = requireOrganizationId(c);
  const limit = parseLimit(c.req.query("limit"), DEFAULT_LIMIT, MAX_LIMIT);
  const accountHoldersOnly = parseFlag(c.req.query("accountHoldersOnly"));

  const cursorLastName = c.req.query("cursorLastName") ?? null;
  const cursorFirstName = c.req.query("cursorFirstName") ?? null;
  const cursorId = c.req.query("cursorId") ?? null;

  // `nulls last` in the ordering means the keyset comparison has to treat a
  // missing last name as larger than any present one, which is what the
  // coalesce to U+FFFF does.
  const keyset = cursorId
    ? `and (coalesce(r.last_name, chr(65535)), r.first_name, r.id)
         > (coalesce($2, chr(65535)), $3, $4::uuid)`
    : "";

  const params: unknown[] = [organizationId];
  if (cursorId) params.push(cursorLastName, cursorFirstName ?? "", cursorId);
  params.push(limit + 1);

  // The page header counts the whole directory, not the pages loaded so far.
  // Counted on the first page only: the client reads it from there, and a
  // "Show more" click should not pay for the same number again.
  const [{ rows }, total] = await Promise.all([
    db.query<PersonRow>(
      `select ${PERSON_COLUMNS}
         from persons_resolved r
        where r.organization_id = $1
          and r.deleted_at is null
          ${accountHoldersOnly ? ACCOUNT_HOLDER_FILTER : ""}
          ${keyset}
        ${PERSON_ORDER}
        limit $${params.length}`,
      params
    ),
    cursorId
      ? null
      : db
          .query<{ total: number }>(
            `select count(*)::int as total
               from persons_resolved r
              where r.organization_id = $1
                and r.deleted_at is null
                ${accountHoldersOnly ? ACCOUNT_HOLDER_FILTER : ""}`,
            [organizationId]
          )
          .then((result) => result.rows[0]?.total ?? 0),
  ]);

  const hasMore = rows.length > limit;
  const page = hasMore ? rows.slice(0, limit) : rows;
  const last = page[page.length - 1];

  return c.json({
    people: toSummaries(caller, page),
    total,
    nextCursor:
      hasMore && last
        ? { lastName: last.last_name, firstName: last.first_name, id: last.id }
        : null,
  });
});

/** "Search for users where the search contents match anything in any data field." */
routes.get("/search", async (c) => {
  const caller = c.get("caller");
  const db = c.get("db");
  const organizationId = requireOrganizationId(c);
  const q = (c.req.query("q") ?? "").trim();
  const accountHoldersOnly = parseFlag(c.req.query("accountHoldersOnly"));

  if (q.length === 0) return c.json({ people: [], query: "" });

  // Every whitespace-separated term must match somewhere, so "smith chicago"
  // narrows rather than widens. `%` and `_` are escaped so a typed wildcard is
  // treated as a literal. The split itself is `searchTerms`, shared with the
  // directory UI so that what gets highlighted is exactly what was filtered on.
  const terms = searchTerms(q);
  const conditions = terms.map((_, i) => `r.search_text ilike $${i + 2}`).join(" and ");
  const params = [organizationId, ...terms.map((term) => `%${escapeLike(term)}%`)];

  const { rows } = await db.query<PersonRow>(
    `select ${PERSON_COLUMNS}
       from persons_resolved r
      where r.organization_id = $1
        and r.deleted_at is null
        ${accountHoldersOnly ? ACCOUNT_HOLDER_FILTER : ""}
        and ${conditions}
      ${PERSON_ORDER}
      limit ${MAX_LIMIT}`,
    params
  );

  return c.json({ people: toSummaries(caller, rows), query: q });
});

/**
 * The type-ahead picker behind "Married to", and anywhere else one person has
 * to be chosen out of the parish.
 *
 * Separate from `/search` on purpose. That one matches "anything in any data
 * field", which is right for the directory's search box and wrong here: typing "Newport"
 * into a spouse picker should not offer everyone who lives on that street. So
 * this matches names only, returns a slim row rather than the whole resolved
 * record, and caps hard -- a dropdown nobody scrolls past 20 rows of.
 *
 * It reads `persons_resolved` rather than `persons` because `last_name` is
 * inheritable: a child who takes the family surname has a null of their own
 * and would otherwise be unfindable by it.
 */
routes.get("/lookup", async (c) => {
  const db = c.get("db");
  const organizationId = requireOrganizationId(c);
  const q = (c.req.query("q") ?? "").trim();
  const limit = parseLimit(c.req.query("limit"), DEFAULT_LOOKUP_LIMIT, MAX_LOOKUP_LIMIT);

  const excludeRaw = c.req.query("exclude");
  const exclude = excludeRaw ? uuidSchema.safeParse(excludeRaw) : null;

  const params: unknown[] = [organizationId];
  const conditions: string[] = [];

  if (exclude?.success) {
    params.push(exclude.data);
    conditions.push(`r.id <> $${params.length}::uuid`);
  }

  // Leaves out everyone already in one family, which is what "add someone to
  // this family" needs. People with no family stay in: `is distinct from`, not
  // `<>`, which would drop them along with the null.
  const excludeFamilyRaw = c.req.query("excludeFamily");
  const excludeFamily = excludeFamilyRaw ? uuidSchema.safeParse(excludeFamilyRaw) : null;
  if (excludeFamily?.success) {
    params.push(excludeFamily.data);
    conditions.push(`r.family_id is distinct from $${params.length}::uuid`);
  }

  // Narrows the picker to one side of the account divide, which is what the two
  // merge forms need: "who am I really?" can only be an account holder, and
  // "which duplicate is me?" can only be someone without one. Unlike the browse
  // and search routes above, this one collects its placeholders as it goes, so
  // this is an ordinary condition rather than an interpolated constant -- and it
  // binds nothing, because both halves are literal SQL. Anything but these two
  // values means no filter, the same way parseFlag treats anything but "true".
  const accounts = c.req.query("accounts");
  if (accounts === "only") conditions.push("r.app_user_id is not null");
  else if (accounts === "none") conditions.push("r.app_user_id is null");

  // Tagging somebody's house as an event's location: only people with a street
  // line are any use, and each row then carries the address it would fill in.
  const withAddress = parseFlag(c.req.query("withAddress"));
  if (withAddress) conditions.push("nullif(trim(r.address_line1), '') is not null");

  // Every term must match, so "mar sch" narrows the way it does on the search
  // page. An empty q falls through with no name condition, which leaves the
  // first page showing -- the one thing a plain <select> did well was let you
  // browse before you knew what you were looking for.
  for (const term of q.split(/\s+/).filter(Boolean).slice(0, 8)) {
    params.push(`%${escapeLike(term)}%`);
    conditions.push(
      `(coalesce(r.first_name, '') || ' ' || coalesce(r.last_name, '')) ilike $${params.length}`
    );
  }

  params.push(limit);

  const terms = q.split(/\s+/).filter(Boolean).slice(0, 8);
  const [{ rows }, church] = await Promise.all([
    db.query<
      AddressColumns & {
        id: string;
        first_name: string;
        last_name: string | null;
        family_name: string | null;
      }
    >(
      `select r.id, r.first_name, r.last_name, r.family_name,
              r.address_line1, r.address_line2, r.city, r.state, r.postal_code, r.country
         from persons_resolved r
        where r.organization_id = $1
          and r.deleted_at is null
          ${conditions.map((condition) => `and ${condition}`).join("\n          ")}
        ${PERSON_ORDER}
        limit $${params.length}`,
      params
    ),
    withAddress ? lookupChurch(db, organizationId, terms) : null,
  ]);

  const people: PersonLookupDto[] = rows.map((row) => ({
    id: row.id,
    name: fullName({ firstName: row.first_name, lastName: row.last_name }),
    familyName: row.family_name,
    ...(withAddress && row.address_line1 ? { address: toLookupAddress(row) } : {}),
  }));
  return c.json(withAddress ? { people, church } : { people });
});

interface AddressColumns {
  address_line1: string | null;
  address_line2: string | null;
  city: string | null;
  state: string | null;
  postal_code: string | null;
  country: string | null;
}

function toLookupAddress(row: AddressColumns): LookupAddressDto {
  return {
    addressLine1: row.address_line1 ?? "",
    addressLine2: row.address_line2,
    city: row.city,
    state: row.state,
    postalCode: row.postal_code,
    country: row.country,
  };
}

/**
 * The caller's own church, when the query names it.
 *
 * Every term has to be found in "church" or in the parish's name, so "chu",
 * "church" and "all saints" all offer it and "smith" does not. Matched on the
 * server because the church's address is otherwise readable only by admins
 * (`GET /organizations/current`), and any member can post an event. An empty
 * query offers nothing: the list should not lead with the church before anybody
 * has typed.
 */
async function lookupChurch(
  db: Queryable,
  organizationId: string,
  terms: string[]
): Promise<LookupChurchDto | null> {
  if (terms.length === 0) return null;
  const { rows } = await db.query<AddressColumns & { name: string }>(
    `select name, address_line1, address_line2, city, state, postal_code, country
       from organizations
      where id = $1
        and nullif(trim(address_line1), '') is not null`,
    [organizationId]
  );
  const row = rows[0];
  if (!row) return null;
  const haystack = `church ${row.name}`.toLowerCase();
  if (!terms.every((term) => haystack.includes(term.toLowerCase()))) return null;
  return { name: row.name, address: toLookupAddress(row) };
}

/**
 * The type-ahead behind the Occupation field: what other members of this parish
 * have already entered, so spellings converge on one another.
 *
 * Grouped case-insensitively -- "teacher" and "Teacher" are one suggestion --
 * and shown as whichever spelling is most used. Prefix matches come first, then
 * the most common, then alphabetical. Scoped to the caller's organization like
 * every other read: another parish's professions are not this parish's business.
 */
routes.get("/occupations", async (c) => {
  const db = c.get("db");
  const organizationId = requireOrganizationId(c);
  const q = (c.req.query("q") ?? "").trim();
  const limit = parseLimit(c.req.query("limit"), DEFAULT_OCCUPATION_LIMIT, MAX_OCCUPATION_LIMIT);

  const { rows } = await db.query<{ occupation: string }>(
    `select mode() within group (order by occupation) as occupation
       from persons
      where organization_id = $1
        and deleted_at is null
        and occupation is not null
        and occupation ilike $2
      group by lower(occupation)
      order by (lower(occupation) like $3) desc, count(*) desc, lower(occupation) asc
      limit $4`,
    [organizationId, `%${escapeLike(q)}%`, `${escapeLike(q.toLowerCase())}%`, limit]
  );

  return c.json({ occupations: rows.map((row) => row.occupation) });
});

export function escapeLike(input: string): string {
  return input.replace(/[\\%_]/g, (match) => `\\${match}`);
}

export default routes;
