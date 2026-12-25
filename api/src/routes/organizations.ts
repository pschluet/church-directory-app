import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { requireOrganizationId, requireRole, type AppEnv } from "../auth";
import { one, type Queryable } from "../db";
import { audit } from "../audit";
import {
  friendEmailsAddSchema,
  friendEmailUpdateSchema,
  LOADING_SCREEN_ANIMATION_LABELS,
  LOADING_SCREEN_ARTWORK_LABELS,
  LOADING_SCREEN_BACKGROUND_LABELS,
  LOADING_SCREEN_EXIT_LABELS,
  LOADING_SCREEN_PRESETS,
  loadingScreenSecondsLabel,
  loadingScreenSelectionSchema,
  loadingScreenTimingSchema,
  loadingScreenWriteSchema,
  normalizeFriendEmail,
  organizationAddressSchema,
  organizationWriteSchema,
  uuidSchema,
  type FriendEmailDto,
  type FriendEmailsAddResultDto,
  type LoadingScreensDto,
  type LoadingScreenSelection,
  type LoadingScreenWrite,
  type OrganizationAddressDto,
  type OrganizationDto,
} from "../types";
import { addressToLine, resolveAddress } from "../services/addresses";
import { deletePhoto, loadingScreenImagePrefix } from "../photos";
import {
  LOADING_SCREEN_COLUMNS,
  loadingScreenSettings,
  toSavedLoadingScreen,
  type LoadingScreenRow,
} from "../services/loading-screens";

/**
 * Organizations -- the tenants. A super admin creates them, renames them and
 * decides whether each one has Map View; everyone else only ever sees the one
 * they belong to, which they get from GET /api/me.
 *
 * The one exception is `PATCH /current`, which an admin may call to set their
 * own parish's church address. It exists because the map warns admins that the
 * address is missing, and a warning about something only a super admin can fix
 * is a dead end. It is deliberately a *narrower* schema rather than this file's
 * main one: an admin who could post `mapViewEnabled` through it could switch on
 * a billable Google integration for their parish.
 *
 * There is no blanket `routes.use("/*", requireRole("SUPER_ADMIN"))` for that
 * reason. Each route states its own floor, which is longer and is the only way
 * `/current` can sit beside the rest.
 */
const routes = new Hono<AppEnv>();

interface OrganizationRow {
  id: string;
  name: string;
  slug: string;
  person_count: string;
  family_count: string;
  map_view_enabled: boolean;
  address_line1: string | null;
  address_line2: string | null;
  city: string | null;
  state: string | null;
  postal_code: string | null;
  country: string | null;
  place_id: string | null;
  latitude: number | null;
  longitude: number | null;
}

const ORGANIZATION_SELECT = `
  select o.id,
         o.name,
         o.slug::text as slug,
         o.map_view_enabled,
         o.address_line1,
         o.address_line2,
         o.city,
         o.state,
         o.postal_code,
         o.country,
         o.place_id,
         g.latitude,
         g.longitude,
         (select count(*) from persons p
           where p.organization_id = o.id and p.deleted_at is null) as person_count,
         (select count(*) from families f where f.organization_id = o.id) as family_count
    from organizations o
    left join geocoded_addresses g on g.place_id = o.place_id
`;

function toOrganization(row: OrganizationRow): OrganizationDto {
  return {
    id: row.id,
    name: row.name,
    slug: row.slug,
    personCount: Number(row.person_count),
    familyCount: Number(row.family_count),
    mapViewEnabled: row.map_view_enabled,
    addressLine1: row.address_line1,
    addressLine2: row.address_line2,
    city: row.city,
    state: row.state,
    postalCode: row.postal_code,
    country: row.country,
    placeId: row.place_id,
    latitude: row.latitude,
    longitude: row.longitude,
  };
}

/** Just the church address, for the routes an administrator may call. */
function toOrganizationAddress(row: OrganizationRow): OrganizationAddressDto {
  return {
    addressLine1: row.address_line1,
    addressLine2: row.address_line2,
    city: row.city,
    state: row.state,
    postalCode: row.postal_code,
    country: row.country,
    placeId: row.place_id,
    latitude: row.latitude,
    longitude: row.longitude,
  };
}

/** The six address columns plus the resolved `place_id`, as a SET clause. */
const ADDRESS_SET = `
      address_line1 = $2,
      address_line2 = $3,
      city          = $4,
      state         = $5,
      postal_code   = $6,
      country       = $7,
      place_id      = $8
`;

type AddressPayload = Record<string, unknown> & {
  addressLine1?: string | null;
  addressLine2?: string | null;
  city?: string | null;
  state?: string | null;
  postalCode?: string | null;
  country?: string | null;
};

function addressParams(payload: AddressPayload, placeId: string | null): unknown[] {
  return [
    payload.addressLine1 ?? null,
    payload.addressLine2 ?? null,
    payload.city ?? null,
    payload.state ?? null,
    payload.postalCode ?? null,
    payload.country ?? null,
    placeId,
  ];
}

routes.get("/", requireRole("SUPER_ADMIN"), async (c) => {
  const { rows } = await c
    .get("db")
    .query<OrganizationRow>(`${ORGANIZATION_SELECT} order by o.name`);
  return c.json({ organizations: rows.map(toOrganization) });
});

routes.post("/", requireRole("SUPER_ADMIN"), async (c) => {
  const caller = c.get("caller");
  const db = c.get("db");
  const payload = organizationWriteSchema.parse(await c.req.json());

  const clash = await one<{ id: string }>(db, "select id from organizations where slug = $1", [
    payload.slug,
  ]);
  if (clash) throw new HTTPException(409, { message: "That short name is already taken" });

  const mapViewEnabled = payload.mapViewEnabled ?? false;
  // Geocoded before the insert so the foreign key has a row to point at, and
  // only when the parish is being created with a map -- see `resolveAddress`.
  const geocode = await resolveAddress(db, {
    placeId: payload.placeId ?? null,
    text: addressToLine(payload),
    mapViewEnabled,
  });

  const created = await one<{ id: string }>(
    db,
    `insert into organizations
       (name, slug, map_view_enabled, address_line1, address_line2, city, state,
        postal_code, country, place_id)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
     returning id`,
    [payload.name, payload.slug, mapViewEnabled, ...addressParams(payload, geocode.placeId)]
  );
  if (!created) throw new HTTPException(500, { message: "Could not create that organization" });

  await audit(db, caller, {
    action: "organization.create",
    entityType: "organization",
    entityId: created.id,
    changes: payload,
  });

  const row = await one<OrganizationRow>(db, `${ORGANIZATION_SELECT} where o.id = $1`, [
    created.id,
  ]);
  return c.json(row ? toOrganization(row) : { id: created.id }, 201);
});

/**
 * The church address, read by an admin for their own parish.
 *
 * Separate from `GET /` because that one is a super administrator's list of
 * every tenant. Without this an administrator's own settings page could not
 * show them the address it is asking them to fix.
 */
routes.get("/current", requireRole("ADMIN"), async (c) => {
  const organizationId = requireOrganizationId(c);
  const row = await one<OrganizationRow>(c.get("db"), `${ORGANIZATION_SELECT} where o.id = $1`, [
    organizationId,
  ]);
  if (!row) throw new HTTPException(404, { message: "Organization not found" });
  return c.json(toOrganizationAddress(row));
});

/**
 * The church address, set by an admin for their own parish.
 *
 * Registered before `/:id` so the static segment wins, and scoped to
 * `requireOrganizationId` so an admin cannot name somebody else's parish --
 * there is no id in the path to name one with.
 *
 * `organizationAddressSchema` and not `organizationWriteSchema`: name, slug and
 * `mapViewEnabled` are not an admin's to change, and leaving them out of the
 * schema is stronger than leaving them out of the SQL.
 */
routes.patch("/current", requireRole("ADMIN"), async (c) => {
  const caller = c.get("caller");
  const db = c.get("db");
  const organizationId = requireOrganizationId(c);
  const payload = organizationAddressSchema.parse(await c.req.json());

  const existing = await one<{ map_view_enabled: boolean }>(
    db,
    "select map_view_enabled from organizations where id = $1",
    [organizationId]
  );
  if (!existing) throw new HTTPException(404, { message: "Organization not found" });

  const geocode = await resolveAddress(db, {
    placeId: payload.placeId ?? null,
    text: addressToLine(payload),
    mapViewEnabled: existing.map_view_enabled,
  });

  await db.query(`update organizations set ${ADDRESS_SET} where id = $1`, [
    organizationId,
    ...addressParams(payload, geocode.placeId),
  ]);
  await audit(db, caller, {
    action: "organization.updateAddress",
    entityType: "organization",
    entityId: organizationId,
    changes: { ...payload, placeId: geocode.placeId },
  });

  const row = await one<OrganizationRow>(db, `${ORGANIZATION_SELECT} where o.id = $1`, [
    organizationId,
  ]);
  return c.json({
    organization: row ? toOrganizationAddress(row) : null,
    geocodeWarning: geocode.warning,
  });
});

/**
 * The Friends email list: addresses outside the app that a group message or a
 * prayer request may also be emailed to (see V42__friends_email_list.sql).
 *
 * Kept by administrators for the parish they are acting in -- a super admin
 * included, for whichever church they have chosen -- so `/current`, like the
 * church address, with no id in the path to name another parish with.
 */
interface FriendEmailRow {
  id: string;
  email: string;
  first_name: string | null;
  last_name: string | null;
  created_at: Date;
  unsubscribed_at: Date | null;
}

function toFriendEmail(row: FriendEmailRow): FriendEmailDto {
  return {
    id: row.id,
    email: row.email,
    firstName: row.first_name,
    lastName: row.last_name,
    createdAt: row.created_at.toISOString(),
    unsubscribedAt: row.unsubscribed_at?.toISOString() ?? null,
  };
}

const FRIEND_EMAIL_COLUMNS =
  "id, email::text as email, first_name, last_name, created_at, unsubscribed_at";

routes.get("/current/friend-emails", requireRole("ADMIN"), async (c) => {
  const organizationId = requireOrganizationId(c);
  const { rows } = await c.get("db").query<FriendEmailRow>(
    `select ${FRIEND_EMAIL_COLUMNS}
       from friend_emails
      where organization_id = $1
      order by unsubscribed_at is not null,
               lower(last_name) nulls last, lower(first_name) nulls last, email`,
    [organizationId]
  );
  return c.json({ friendEmails: rows.map(toFriendEmail) });
});

/**
 * Adds one address or a pasted batch. Every entry is answered for: added,
 * already there, unsubscribed, or not an address at all -- so a paste of two
 * hundred with three typos adds the rest and names the three.
 *
 * An address that unsubscribed stays unsubscribed. Re-adding it from an old
 * spreadsheet must not undo what its owner asked for; the admin is told
 * instead.
 */
routes.post("/current/friend-emails", requireRole("ADMIN"), async (c) => {
  const caller = c.get("caller");
  const db = c.get("db");
  const organizationId = requireOrganizationId(c);
  const payload = friendEmailsAddSchema.parse(await c.req.json());

  // The first time an address appears in the batch is the one that counts.
  const invalid: string[] = [];
  const people = new Map<string, { firstName: string | null; lastName: string | null }>();
  for (const entry of payload.friends) {
    if (entry.email.trim() === "") continue;
    const email = normalizeFriendEmail(entry.email);
    if (!email) invalid.push(entry.email.trim());
    else if (!people.has(email)) {
      people.set(email, { firstName: entry.firstName, lastName: entry.lastName });
    }
  }

  const wanted = [...people.keys()];
  const firstNames = wanted.map((email) => people.get(email)!.firstName);
  const lastNames = wanted.map((email) => people.get(email)!.lastName);
  const { rows: inserted } = await db.query<{ email: string }>(
    `insert into friend_emails (organization_id, email, first_name, last_name, added_by_person_id)
     select $1, e, f, l, $5
       from unnest($2::text[], $3::text[], $4::text[]) as t (e, f, l)
     on conflict (organization_id, email) do nothing
     returning email::text as email`,
    [organizationId, wanted, firstNames, lastNames, caller.personId]
  );
  // An address already on the list keeps any name it has -- perhaps corrected
  // by hand -- but one it lacks is filled in from the batch.
  await db.query(
    `update friend_emails f
        set first_name = coalesce(f.first_name, t.f),
            last_name  = coalesce(f.last_name, t.l)
       from unnest($2::text[], $3::text[], $4::text[]) as t (e, f, l)
      where f.organization_id = $1
        and f.email = t.e::citext
        and ((f.first_name is null and t.f is not null) or (f.last_name is null and t.l is not null))`,
    [organizationId, wanted, firstNames, lastNames]
  );
  const added = new Set(inserted.map((row) => row.email));
  const { rows: existing } = await db.query<{ email: string; unsubscribed: boolean }>(
    `select email::text as email, unsubscribed_at is not null as unsubscribed
       from friend_emails
      where organization_id = $1 and email = any($2::citext[])`,
    [organizationId, wanted.filter((email) => !added.has(email))]
  );

  const result: FriendEmailsAddResultDto = {
    added: wanted.filter((email) => added.has(email)),
    alreadyOnList: existing.filter((row) => !row.unsubscribed).map((row) => row.email),
    unsubscribed: existing.filter((row) => row.unsubscribed).map((row) => row.email),
    invalid,
  };

  if (result.added.length > 0) {
    await audit(db, caller, {
      action: "organization.addFriendEmails",
      entityType: "organization",
      entityId: organizationId,
      changes: { added: result.added },
    });
  }
  return c.json(result);
});

/**
 * Changes the name on an address. The address itself is not editable: a
 * different address is a different person, removed and added.
 */
routes.patch("/current/friend-emails/:id", requireRole("ADMIN"), async (c) => {
  const caller = c.get("caller");
  const db = c.get("db");
  const organizationId = requireOrganizationId(c);
  const id = uuidSchema.parse(c.req.param("id"));
  const payload = friendEmailUpdateSchema.parse(await c.req.json());

  const before = await one<{ first_name: string | null; last_name: string | null }>(
    db,
    `select first_name, last_name from friend_emails where id = $1 and organization_id = $2`,
    [id, organizationId]
  );
  if (!before) throw new HTTPException(404, { message: "That address is not on the list" });
  const updated = await one<FriendEmailRow>(
    db,
    `update friend_emails set first_name = $3, last_name = $4
      where id = $1 and organization_id = $2
      returning ${FRIEND_EMAIL_COLUMNS}`,
    [id, organizationId, payload.firstName, payload.lastName]
  );
  if (!updated) throw new HTTPException(404, { message: "That address is not on the list" });

  if (before.first_name !== updated.first_name || before.last_name !== updated.last_name) {
    await audit(db, caller, {
      action: "organization.updateFriendEmail",
      entityType: "organization",
      entityId: organizationId,
      changes: { email: updated.email, firstName: updated.first_name, lastName: updated.last_name },
    });
  }
  return c.json(toFriendEmail(updated));
});

routes.delete("/current/friend-emails/:id", requireRole("ADMIN"), async (c) => {
  const caller = c.get("caller");
  const db = c.get("db");
  const organizationId = requireOrganizationId(c);
  const id = uuidSchema.parse(c.req.param("id"));

  const existing = await one<{ unsubscribed: boolean }>(
    db,
    `select unsubscribed_at is not null as unsubscribed
       from friend_emails where id = $1 and organization_id = $2`,
    [id, organizationId]
  );
  if (!existing) throw new HTTPException(404, { message: "That address is not on the list" });
  // Its row is the record that they asked to stop. Deleting it would let the
  // next paste of an old spreadsheet put them straight back on the list.
  if (existing.unsubscribed) {
    throw new HTTPException(409, {
      message: "They unsubscribed themselves, so the address is kept to stop it being added back",
    });
  }
  const removed = await one<{ email: string }>(
    db,
    `delete from friend_emails
      where id = $1 and organization_id = $2
      returning email::text as email`,
    [id, organizationId]
  );
  if (!removed) throw new HTTPException(404, { message: "That address is not on the list" });

  await audit(db, caller, {
    action: "organization.removeFriendEmail",
    entityType: "organization",
    entityId: organizationId,
    changes: { email: removed.email },
  });
  return c.body(null, 204);
});

/**
 * Loading screens: what the church's members see while the app opens (see
 * V49__loading_screens.sql). The library is kept by administrators for the
 * parish they are acting in, so `/current`, like the two above.
 */

/** The caller has already checked that a custom screen is this church's. */
async function selectLoadingScreen(
  db: Queryable,
  organizationId: string,
  selection: LoadingScreenSelection
): Promise<void> {
  await db.query(
    `update organizations set loading_screen_preset = $2, loading_screen_id = $3 where id = $1`,
    [
      organizationId,
      selection.kind === "PRESET" ? selection.preset : null,
      selection.kind === "CUSTOM" ? selection.id : null,
    ]
  );
}

/** The key names the church, so nobody can show -- or delete -- another's picture. */
function assertLoadingScreenImage(organizationId: string, photoKey: string | null): void {
  if (photoKey === null) return;
  const prefix = loadingScreenImagePrefix(organizationId);
  if (!photoKey.startsWith(prefix) || !/^[0-9A-Z]+\/$/.test(photoKey.slice(prefix.length))) {
    throw new HTTPException(400, { message: "That image does not belong to this church" });
  }
}

/** For the audit log, in the words the page uses. */
function loadingScreenChanges(payload: LoadingScreenWrite): Record<string, unknown> {
  return {
    name: payload.name,
    text: payload.greeting,
    picture: LOADING_SCREEN_ARTWORK_LABELS[payload.artwork],
    animation: LOADING_SCREEN_ANIMATION_LABELS[payload.animation],
    background: LOADING_SCREEN_BACKGROUND_LABELS[payload.background],
    ...(payload.use ? { inUse: true } : {}),
  };
}

/** Removes a picture no loading screen shows any more. After the commit, never before. */
async function discardLoadingScreenImage(db: Queryable, photoKey: string | null): Promise<void> {
  if (!photoKey) return;
  const stillUsed = await one<{ id: string }>(
    db,
    "select id from loading_screens where photo_key = $1 limit 1",
    [photoKey]
  );
  if (!stillUsed) await deletePhoto(photoKey);
}

routes.get("/current/loading-screens", requireRole("ADMIN"), async (c) => {
  const db = c.get("db");
  const organizationId = requireOrganizationId(c);
  const [settings, { rows }] = await Promise.all([
    loadingScreenSettings(db, organizationId),
    db.query<LoadingScreenRow>(
      `select ${LOADING_SCREEN_COLUMNS} from loading_screens
        where organization_id = $1 order by created_at, id`,
      [organizationId]
    ),
  ]);
  const body: LoadingScreensDto = { ...settings, screens: rows.map(toSavedLoadingScreen) };
  return c.json(body);
});

routes.put("/current/loading-screen", requireRole("ADMIN"), async (c) => {
  const db = c.get("db");
  const organizationId = requireOrganizationId(c);
  const selection = loadingScreenSelectionSchema.parse(await c.req.json());

  let name = "Default";
  if (selection.kind === "PRESET") name = LOADING_SCREEN_PRESETS[selection.preset].name;
  if (selection.kind === "CUSTOM") {
    const row = await one<{ name: string }>(
      db,
      "select name from loading_screens where id = $1 and organization_id = $2",
      [selection.id, organizationId]
    );
    if (!row) throw new HTTPException(404, { message: "Loading screen not found" });
    name = row.name;
  }

  await selectLoadingScreen(db, organizationId, selection);
  await audit(db, c.get("caller"), {
    action: "organization.chooseLoadingScreen",
    entityType: "organization",
    entityId: organizationId,
    changes: { loadingScreen: name },
  });
  return c.json(selection);
});

/** How long it stays and how it goes, for whichever screen is in use. */
routes.put("/current/loading-screen-timing", requireRole("ADMIN"), async (c) => {
  const db = c.get("db");
  const organizationId = requireOrganizationId(c);
  const { seconds, exit } = loadingScreenTimingSchema.parse(await c.req.json());

  await db.query(
    `update organizations
        set loading_screen_seconds = coalesce($2, loading_screen_seconds),
            loading_screen_exit = coalesce($3, loading_screen_exit)
      where id = $1`,
    [organizationId, seconds ?? null, exit ?? null]
  );
  await audit(db, c.get("caller"), {
    action: "organization.setLoadingScreenTiming",
    entityType: "organization",
    entityId: organizationId,
    changes: {
      ...(seconds === undefined ? {} : { duration: loadingScreenSecondsLabel(seconds) }),
      ...(exit === undefined ? {} : { endingAnimation: LOADING_SCREEN_EXIT_LABELS[exit] }),
    },
  });
  return c.json({ seconds, exit });
});

routes.post("/current/loading-screens", requireRole("ADMIN"), async (c) => {
  const caller = c.get("caller");
  const organizationId = requireOrganizationId(c);
  const payload = loadingScreenWriteSchema.parse(await c.req.json());
  assertLoadingScreenImage(organizationId, payload.photoKey);

  const row = await c.get("db").transaction(async (tx) => {
    const created = await one<LoadingScreenRow>(
      tx,
      `insert into loading_screens
         (organization_id, name, artwork, photo_key, greeting, animation, background,
          created_by_person_id)
       values ($1, $2, $3, $4, $5, $6, $7, $8)
       returning ${LOADING_SCREEN_COLUMNS}`,
      [
        organizationId,
        payload.name,
        payload.artwork,
        payload.photoKey,
        payload.greeting,
        payload.animation,
        payload.background,
        caller.personId,
      ]
    );
    if (!created) throw new HTTPException(500, { message: "Could not save that loading screen" });
    if (payload.use) {
      await selectLoadingScreen(tx, organizationId, { kind: "CUSTOM", id: created.id });
    }
    await audit(tx, caller, {
      action: "organization.createLoadingScreen",
      entityType: "organization",
      entityId: organizationId,
      changes: loadingScreenChanges(payload),
    });
    return created;
  });
  return c.json(toSavedLoadingScreen(row), 201);
});

routes.patch("/current/loading-screens/:id", requireRole("ADMIN"), async (c) => {
  const caller = c.get("caller");
  const db = c.get("db");
  const organizationId = requireOrganizationId(c);
  const id = uuidSchema.parse(c.req.param("id"));
  const payload = loadingScreenWriteSchema.parse(await c.req.json());
  assertLoadingScreenImage(organizationId, payload.photoKey);

  const { row, previousKey } = await db.transaction(async (tx) => {
    const before = await one<{ photo_key: string | null }>(
      tx,
      `select photo_key from loading_screens
        where id = $1 and organization_id = $2 for update`,
      [id, organizationId]
    );
    const updated = await one<LoadingScreenRow>(
      tx,
      `update loading_screens
          set name = $3, artwork = $4, photo_key = $5, greeting = $6, animation = $7,
              background = $8, updated_at = now()
        where id = $1 and organization_id = $2
        returning ${LOADING_SCREEN_COLUMNS}`,
      [
        id,
        organizationId,
        payload.name,
        payload.artwork,
        payload.photoKey,
        payload.greeting,
        payload.animation,
        payload.background,
      ]
    );
    if (!before || !updated) throw new HTTPException(404, { message: "Loading screen not found" });
    if (payload.use) await selectLoadingScreen(tx, organizationId, { kind: "CUSTOM", id });
    await audit(tx, caller, {
      action: "organization.updateLoadingScreen",
      entityType: "organization",
      entityId: organizationId,
      changes: loadingScreenChanges(payload),
    });
    return { row: updated, previousKey: before.photo_key };
  });
  if (previousKey !== row.photo_key) await discardLoadingScreenImage(db, previousKey);
  return c.json(toSavedLoadingScreen(row));
});

/** If it is the one in use, the foreign key puts the church back on the default. */
routes.delete("/current/loading-screens/:id", requireRole("ADMIN"), async (c) => {
  const db = c.get("db");
  const organizationId = requireOrganizationId(c);
  const id = uuidSchema.parse(c.req.param("id"));

  const removed = await one<{ name: string; photo_key: string | null }>(
    db,
    `delete from loading_screens where id = $1 and organization_id = $2
     returning name, photo_key`,
    [id, organizationId]
  );
  if (!removed) throw new HTTPException(404, { message: "Loading screen not found" });

  await audit(db, c.get("caller"), {
    action: "organization.deleteLoadingScreen",
    entityType: "organization",
    entityId: organizationId,
    changes: { name: removed.name },
  });
  await discardLoadingScreenImage(db, removed.photo_key);
  return c.body(null, 204);
});

routes.patch("/:id", requireRole("SUPER_ADMIN"), async (c) => {
  const caller = c.get("caller");
  const db = c.get("db");
  const id = uuidSchema.parse(c.req.param("id"));
  const payload = organizationWriteSchema.parse(await c.req.json());

  const existing = await one<{ id: string; map_view_enabled: boolean }>(
    db,
    "select id, map_view_enabled from organizations where id = $1",
    [id]
  );
  if (!existing) throw new HTTPException(404, { message: "Organization not found" });

  const clash = await one<{ id: string }>(
    db,
    "select id from organizations where slug = $1 and id <> $2",
    [payload.slug, id]
  );
  if (clash) throw new HTTPException(409, { message: "That short name is already taken" });

  /*
   * Absent means "leave it alone" rather than "switch it off", because this
   * schema is not `.partial()` and a caller written before the map existed
   * sends neither field. Read against the value being *set* rather than the
   * stored one, so enabling the map and giving the church an address in one
   * request geocodes it.
   */
  const mapViewEnabled = payload.mapViewEnabled ?? existing.map_view_enabled;
  const geocode = await resolveAddress(db, {
    placeId: payload.placeId ?? null,
    text: addressToLine(payload),
    mapViewEnabled,
  });

  await db.query(
    `update organizations
        set name = $9,
            slug = $10,
            map_view_enabled = $11,
            ${ADDRESS_SET}
      where id = $1`,
    [id, ...addressParams(payload, geocode.placeId), payload.name, payload.slug, mapViewEnabled]
  );
  await audit(db, caller, {
    action: "organization.update",
    entityType: "organization",
    entityId: id,
    changes: { ...payload, mapViewEnabled, placeId: geocode.placeId },
  });

  const row = await one<OrganizationRow>(db, `${ORGANIZATION_SELECT} where o.id = $1`, [id]);
  return c.json(row ? toOrganization(row) : { id });
});

export default routes;
