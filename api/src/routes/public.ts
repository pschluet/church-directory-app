import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import type { AppEnv } from "../auth";
import { timingSafeEqual } from "node:crypto";
import { one, type Queryable } from "../db";
import {
  createSignupEntry,
  deleteSignupEntry,
  hashEditToken,
  loadEntry,
  lockSignup,
  newEditToken,
  signupSlotsSubselect,
  toPublicSignupSlotDto,
  updateSignupEntry,
  type SignupSlotRow,
} from "../services/group-signups";
import {
  PUBLIC_RSVP_MAX_PER_EVENT,
  PUBLIC_SIGNUP_MAX_ENTRIES,
  publicSignupEntryCreateSchema,
  publicSignupEntryDeleteSchema,
  publicSignupEntryUpdateSchema,
  type PublicSignupDto,
  type PublicSignupEntryCreatedDto,
  type SignupNoteMode,
  type SignupTemplate,
  publicEventRsvpSchema,
  publicJoinRequestSchema,
  type GroupVisibility,
  type PublicEventDto,
} from "../types";
import { submitDirectoryRequest } from "./directory-requests";
import {
  EMAIL_COPY_OBJECT,
  GROUP_ATTACHMENT_FILE_OBJECT,
  photoVariantKeys,
  presignDownload,
} from "../photos";

/**
 * An event's public share page -- /e/<token> in the SPA, for somebody with no
 * session. Every route here is listed in PUBLIC_PREFIXES in api.ts and opted
 * out of the authorizer in infra/lib/church-directory-stack.ts. There is no
 * `caller`: the share token is the only authorization, and the organization
 * always comes out of the event's row, never the request.
 *
 * All three answer only for an event whose organizer ticked "Allow Public
 * RSVP". Otherwise they 404 -- the same 404, byte for byte, as a token nobody
 * ever issued -- so a valid link to a private event cannot be told apart from
 * a made-up one. 404 and never 403: a page that was never opened to the public
 * should not confirm the event exists.
 *
 * Signed-in readers do not come through here at all. The SPA resolves the
 * token with /api/events/by-token (routes/events.ts) and sends them into the
 * app, where the group's own access rules apply.
 *
 * Not audited: `audit()` records a `Caller`, and there is none. The RSVP and
 * request rows are their own record; removing an RSVP is audited.
 */
const routes = new Hono<AppEnv>();

interface PublicEventRow {
  post_id: string;
  title: string;
  description: string | null;
  event_date: Date | string;
  start_time: string | null;
  end_time: string | null;
  location: string | null;
  deleted_at: Date | string | null;
  public_rsvp_enabled: boolean;
  organization_id: string;
  organization_name: string;
  group_title: string;
  group_visibility: GroupVisibility;
  /** Whether the event's day is over everywhere on earth -- see the query. */
  is_past: boolean;
  rsvp_yes: number;
  rsvp_no: number;
  rsvp_maybe: number;
  attending: number;
}

const NOT_FOUND = "Not found";

/**
 * The guard every route here shares, so none of them can forget it: an
 * unknown token and an event that is not public are the same 404.
 */
async function loadPublicEvent(db: Queryable, token: string): Promise<PublicEventRow> {
  // ULIDs are 26 characters and the backfilled tokens 32; anything far off
  // that is not worth a query.
  if (token.length < 16 || token.length > 64) throw new HTTPException(404, { message: NOT_FOUND });

  const row = await one<PublicEventRow>(
    db,
    `select ge.post_id,
            ge.title,
            ge.description,
            ge.event_date,
            ge.start_time,
            ge.end_time,
            ge.location,
            p.deleted_at,
            ge.public_rsvp_enabled,
            g.organization_id,
            o.name as organization_name,
            g.title as group_title,
            g.visibility as group_visibility,
            -- event_date is the parish's own naive local date, and there is no
            -- timezone to read it in (V16__groups.sql). So "past" is judged
            -- generously: only once that date is over in UTC-12, the last
            -- place on earth for any date to end. A late RSVP is harmless; a
            -- refused one on the evening of the event is not.
            ge.event_date < (now() at time zone 'UTC' - interval '12 hours')::date as is_past,
            (select count(*) filter (where r.response = 'YES')::int
               from group_event_rsvps r where r.post_id = ge.post_id) as rsvp_yes,
            (select count(*) filter (where r.response = 'NO')::int
               from group_event_rsvps r where r.post_id = ge.post_id) as rsvp_no,
            (select count(*) filter (where r.response = 'MAYBE')::int
               from group_event_rsvps r where r.post_id = ge.post_id) as rsvp_maybe,
            -- Everyone coming, guests included: what a flyer's reader wants
            -- to know, and the roster's "total attending".
            (select coalesce(sum(1 + r.guest_count), 0)::int
               from group_event_rsvps r
              where r.post_id = ge.post_id and r.response = 'YES')
              + (select coalesce(sum(1 + pr.guest_count), 0)::int
                   from group_event_public_rsvps pr where pr.post_id = ge.post_id)
              as attending
       from group_events ge
       join group_posts p on p.id = ge.post_id
       join groups g on g.id = p.group_id
       join organizations o on o.id = g.organization_id
      where ge.share_token = $1`,
    [token]
  );
  // The single most important line in this file: with the checkbox off,
  // nothing about the event reaches an anonymous caller.
  if (!row?.public_rsvp_enabled) throw new HTTPException(404, { message: NOT_FOUND });
  return row;
}

function toIsoDate(value: Date | string): string {
  if (typeof value === "string") return value.slice(0, 10);
  return value.toISOString().slice(0, 10);
}

function toHm(value: string | null): string | null {
  return value ? value.slice(0, 5) : null;
}

/**
 * What the public page shows. No names, ever -- not the members', not other
 * strangers' -- which is exactly what the checkbox's warning promises. No
 * photos either: /photos/* needs signed cookies a visitor does not have.
 */
function toPublicEventDto(row: PublicEventRow): PublicEventDto {
  return {
    title: row.title,
    description: row.description,
    eventDate: toIsoDate(row.event_date),
    startTime: toHm(row.start_time),
    endTime: toHm(row.end_time),
    location: row.location,
    cancelled: row.deleted_at !== null,
    publicRsvpEnabled: row.public_rsvp_enabled,
    organizationName: row.organization_name,
    // A private or secret group's event can be advertised without naming the
    // group it came from; a secret group's existence must not leak at all.
    groupName: row.group_visibility === "PUBLIC" ? row.group_title : null,
    // A headcount is an event detail, and the organizer opted into showing
    // the event's details by ticking the box.
    rsvpCounts: {
      yes: row.rsvp_yes,
      no: row.rsvp_no,
      maybe: row.rsvp_maybe,
      attending: row.attending,
    },
  };
}

routes.get("/events/:token", async (c) => {
  const row = await loadPublicEvent(c.get("db"), c.req.param("token"));
  return c.json(toPublicEventDto(row));
});

/**
 * RSVP without an account. Always "going". A second submission from the same
 * address replaces the first rather than adding to it, which is what lets the
 * one confirmation message be right either way.
 *
 * Nothing is emailed to the address given: an unauthenticated endpoint that
 * sends mail to a caller-supplied address is a spam relay. The page confirms
 * on screen instead.
 */
routes.post("/events/:token/rsvp", async (c) => {
  const db = c.get("db");
  const row = await loadPublicEvent(db, c.req.param("token"));
  const payload = publicEventRsvpSchema.parse(await c.req.json());

  if (row.deleted_at) throw new HTTPException(409, { message: "That event was cancelled" });
  if (row.is_past) throw new HTTPException(409, { message: "That event has already happened" });

  // The cap counts rows, not people: a correction from an address already on
  // the list is always allowed, so an event at the cap can still be fixed.
  const capacity = await one<{ total: number; mine: boolean }>(
    db,
    `select count(*)::int as total, bool_or(email = $2) as mine
       from group_event_public_rsvps where post_id = $1`,
    [row.post_id, payload.email]
  );
  if (capacity && capacity.total >= PUBLIC_RSVP_MAX_PER_EVENT && !capacity.mine) {
    throw new HTTPException(429, { message: "This event is not taking more RSVPs online" });
  }

  await db.query(
    `insert into group_event_public_rsvps (post_id, first_name, last_name, email, guest_count)
     values ($1, $2, $3, $4, $5)
     on conflict (post_id, email) do update
       set first_name = excluded.first_name,
           last_name = excluded.last_name,
           guest_count = excluded.guest_count`,
    [row.post_id, payload.firstName, payload.lastName, payload.email, payload.guestCount]
  );

  // Nothing echoed back: the response must say nothing about anyone else.
  return c.body(null, 204);
});

/**
 * "Request to join" from the share page. Gated on the checkbox like the other
 * two: the option only ever appears on a public page, and an ungated endpoint
 * here would be an anonymous write any valid token could reach, whatever the
 * organizer chose.
 *
 * Lands in the same queue as the sign-in page's "Request to be added", in the
 * event's own parish. 204 whatever happened, so it cannot be used to find out
 * who already asked or who already has an account.
 */
routes.post("/events/:token/join-request", async (c) => {
  const db = c.get("db");
  const row = await loadPublicEvent(db, c.req.param("token"));
  const payload = publicJoinRequestSchema.parse(await c.req.json());

  await submitDirectoryRequest(db, {
    organizationId: row.organization_id,
    firstName: payload.firstName,
    lastName: payload.lastName,
    email: payload.email,
  });

  return c.body(null, 204);
});

// ---------------------------------------------------------------------------
// Sign-up share pages -- /s/<token>. The same rules as an event's: the token is
// the only authorization, a sign-up that is not public is the same 404 as a
// made-up token, and nothing here ever names a person.
// ---------------------------------------------------------------------------

interface PublicSignupRow {
  post_id: string;
  title: string;
  description: string | null;
  template: SignupTemplate;
  important_info: string | null;
  note_mode: SignupNoteMode;
  note_prompt: string | null;
  write_ins_enabled: boolean;
  write_in_max: number | null;
  public_enabled: boolean;
  closes_on: Date | string | null;
  past_close: boolean;
  deleted_at: Date | string | null;
  organization_name: string;
  group_title: string;
  group_visibility: GroupVisibility;
  slots: SignupSlotRow[];
}

async function loadPublicSignup(db: Queryable, token: string): Promise<PublicSignupRow> {
  if (token.length < 16 || token.length > 64) throw new HTTPException(404, { message: NOT_FOUND });
  const row = await one<PublicSignupRow>(
    db,
    `select gsu.post_id, gsu.title, gsu.description, gsu.template, gsu.important_info,
            gsu.note_mode, gsu.note_prompt, gsu.write_ins_enabled, gsu.write_in_max,
            gsu.public_enabled, gsu.closes_on,
            coalesce(gsu.closes_on < (now() at time zone 'UTC' - interval '12 hours')::date, false)
              as past_close,
            p.deleted_at,
            o.name as organization_name,
            g.title as group_title,
            g.visibility as group_visibility,
            ${signupSlotsSubselect("gsu.post_id")} as slots
       from group_signups gsu
       join group_posts p on p.id = gsu.post_id
       join groups g on g.id = p.group_id
       join organizations o on o.id = g.organization_id
      where gsu.share_token = $1`,
    [token]
  );
  // As for events: with public sign-up off, nothing reaches an anonymous caller.
  if (!row?.public_enabled) throw new HTTPException(404, { message: NOT_FOUND });
  return row;
}

function toPublicSignupDto(row: PublicSignupRow): PublicSignupDto {
  const cancelled = row.deleted_at !== null;
  const closed = cancelled || row.past_close;
  return {
    title: row.title,
    description: row.description,
    template: row.template,
    importantInfo: row.important_info,
    noteMode: row.note_mode,
    notePrompt: row.note_prompt,
    writeInsEnabled: row.write_ins_enabled,
    writeInMax: row.write_in_max,
    writeInCount: row.slots.filter((s) => s.isWriteIn).length,
    closesOn: row.closes_on === null ? null : toIsoDate(row.closes_on),
    closed,
    cancelled,
    organizationName: row.organization_name,
    groupName: row.group_visibility === "PUBLIC" ? row.group_title : null,
    slots: row.slots.map((slot) => toPublicSignupSlotDto(slot, closed)),
  };
}

routes.get("/signups/:token", async (c) => {
  const row = await loadPublicSignup(c.get("db"), c.req.param("token"));
  return c.json(toPublicSignupDto(row));
});

/**
 * Signing up without an account. The response carries the edit token -- the
 * only time it is ever seen, since only its hash is stored. The page keeps it
 * and shows it as a link; nothing is emailed (see the RSVP route above).
 */
routes.post("/signups/:token/entries", async (c) => {
  const db = c.get("db");
  const row = await loadPublicSignup(db, c.req.param("token"));
  const payload = publicSignupEntryCreateSchema.parse(await c.req.json());

  const count = await one<{ n: number }>(
    db,
    "select count(*)::int as n from group_signup_entries where post_id = $1 and person_id is null",
    [row.post_id]
  );
  if ((count?.n ?? 0) >= PUBLIC_SIGNUP_MAX_ENTRIES) {
    throw new HTTPException(429, { message: "This sign-up is not taking more entries online" });
  }

  const { token, hash } = newEditToken();
  const entryId = await db.transaction(async (tx) => {
    const signup = await lockSignup(tx, row.post_id);
    return createSignupEntry(tx, signup, payload, {
      firstName: payload.firstName,
      lastName: payload.lastName,
      email: payload.email,
      editTokenHash: hash,
    });
  });
  const body: PublicSignupEntryCreatedDto = { entryId, editToken: token };
  return c.json(body, 201);
});

/** The edit token must match the entry's -- compared in constant time. */
function assertEditToken(stored: string | null, given: string): void {
  const expected = Buffer.from(stored ?? "", "hex");
  const actual = Buffer.from(hashEditToken(given), "hex");
  if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) {
    // 404, not 403: a wrong token learns nothing about whether the entry exists.
    throw new HTTPException(404, { message: NOT_FOUND });
  }
}

const UUID_PARAM = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function entryIdParam(value: string): string {
  if (!UUID_PARAM.test(value)) throw new HTTPException(404, { message: NOT_FOUND });
  return value;
}

routes.patch("/signups/:token/entries/:entryId", async (c) => {
  const db = c.get("db");
  const row = await loadPublicSignup(db, c.req.param("token"));
  const entryId = entryIdParam(c.req.param("entryId"));
  const payload = publicSignupEntryUpdateSchema.parse(await c.req.json());

  await db.transaction(async (tx) => {
    const signup = await lockSignup(tx, row.post_id);
    const entry = await loadEntry(tx, row.post_id, entryId);
    assertEditToken(entry.edit_token_hash, payload.editToken);
    await updateSignupEntry(tx, signup, entry, payload);
  });
  return c.body(null, 204);
});

routes.delete("/signups/:token/entries/:entryId", async (c) => {
  const db = c.get("db");
  const row = await loadPublicSignup(db, c.req.param("token"));
  const entryId = entryIdParam(c.req.param("entryId"));
  const payload = publicSignupEntryDeleteSchema.parse(await c.req.json());

  await db.transaction(async (tx) => {
    const signup = await lockSignup(tx, row.post_id);
    const entry = await loadEntry(tx, row.post_id, entryId);
    assertEditToken(entry.edit_token_hash, payload.editToken);
    if (signup.closed) throw new HTTPException(409, { message: "This sign-up is closed" });
    await deleteSignupEntry(tx, entry);
  });
  return c.body(null, 204);
});

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * One-click unsubscribe from notification emails -- the RFC 8058 target a mail
 * client's "Unsubscribe" button POSTs to (`List-Unsubscribe-Post`), and what
 * the SPA's /unsubscribe page calls when its button is pressed.
 *
 * POST only. A GET that changed anything would be fired by every link scanner
 * that pre-opens URLs in mail, unsubscribing people who never asked; the
 * footer link opens a page with a button instead.
 *
 * The token is the only credential (see V37__email_notifications.sql). 204
 * whatever happened -- unknown token, already off -- so the route cannot be used
 * to find out whether a token is real. It only ever turns email *off*, which is
 * what makes a credential-in-a-link acceptable here: the worst a leaked link can
 * do is stop some emails, which the owner can switch back on in Settings.
 *
 * Not audited: `audit()` records a `Caller`, and there is none.
 */
routes.post("/email-unsubscribe", async (c) => {
  const token = c.req.query("token") ?? "";
  if (UUID.test(token)) {
    await c.get("db").query(
      `update notification_preferences
            set email_enabled = false,
                -- Shown to administrators on People & Accounts, so a bulk
                -- "all on" does not undo it (V47__email_unsubscribed_at.sql).
                email_unsubscribed_at = now()
          where email_unsubscribe_token = $1 and email_enabled`,
      [token]
    );
  }
  return c.body(null, 204);
});

/**
 * One-click unsubscribe from the Friends email list -- the same shape and the
 * same reasoning as `/email-unsubscribe` above, for addresses that have no
 * account. Stamped rather than deleted, so the address cannot be pasted back
 * onto the list by an admin (see V42__friends_email_list.sql).
 */
routes.post("/friend-unsubscribe", async (c) => {
  const token = c.req.query("token") ?? "";
  if (UUID.test(token)) {
    await c.get("db").query(
      `update friend_emails
            set unsubscribed_at = now()
          where unsubscribe_token = $1 and unsubscribed_at is null`,
      [token]
    );
  }
  return c.body(null, 204);
});

/**
 * A photo or file in a Friends list email -- see
 * V43__friend_attachment_links.sql. The reader has no account, so the token is
 * the only authorization, and it opens the object only while what it belongs
 * to still stands: a group message that was sent to the Friends list and not
 * deleted (or expired), or a prayer request that was sent to it and is still
 * approved. A deleted request takes its images, and their tokens, with it.
 *
 * Answers with a redirect to a link that lasts minutes, never the bytes: a
 * file can be bigger than a Lambda response may be. Every miss is the same
 * 404, so a token for a deleted message cannot be told from a made-up one.
 */
routes.get("/friend-attachments/:token", async (c) => {
  const token = c.req.param("token");
  if (!UUID.test(token)) return c.notFound();
  const row = await one<{
    photo_key: string;
    kind: "IMAGE" | "FILE";
    filename: string | null;
    content_type: string | null;
    email_copy: boolean;
  }>(
    c.get("db"),
    `select a.photo_key, a.kind, a.filename, a.content_type, a.email_copy
       from group_post_attachments a
       join group_posts gp on gp.id = a.post_id
      where a.public_token = $1
        and gp.deleted_at is null
        and exists (select 1 from friend_email_sends s where s.group_post_id = gp.id)
     union all
     select i.photo_key, 'IMAGE', null, null, i.email_copy
       from prayer_request_images i
       join prayer_requests pr on pr.id = i.prayer_request_id
      where i.public_token = $1
        and pr.status = 'APPROVED'
        and pr.send_to_friends
        and exists (select 1 from friend_email_sends s where s.prayer_request_id = pr.id)
     limit 1`,
    [token]
  );
  if (!row) return c.notFound();

  const url =
    row.kind === "FILE"
      ? await presignDownload(`${row.photo_key}${GROUP_ATTACHMENT_FILE_OBJECT}`, {
          contentType: row.content_type ?? "application/octet-stream",
          filename: row.filename ?? "file",
        })
      : row.email_copy
        ? // The JPEG copy where there is one: every mail app can show it.
          await presignDownload(`${row.photo_key}${EMAIL_COPY_OBJECT}`, {
            contentType: "image/jpeg",
          })
        : await presignDownload(photoVariantKeys(row.photo_key).full, {});
  c.header("Cache-Control", "private, max-age=300");
  return c.redirect(url, 302);
});

export default routes;
