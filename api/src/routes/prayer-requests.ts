import { Hono, type Context } from "hono";
import { HTTPException } from "hono/http-exception";
import { requireOrganizationId, requireRole, type AppEnv } from "../auth";
import { one, type Queryable } from "../db";
import { audit } from "../audit";
import { deletePhoto, prayerRequestImagePrefix } from "../photos";
import {
  fanOutPrayerRequest,
  fanOutPrayerRequestForReview,
  unreadNotificationCounts,
} from "../services/notifications";
import { sendToUsers, type PushPayload } from "../services/push";
import {
  PRAYER_REQUEST_SELECT,
  PRAYER_REQUEST_WINDOW,
  canDeletePrayerRequest,
  canReactToPrayerRequest,
  loadPrayerRequestRow,
  toPrayerRequest,
  type PrayerRequestRow,
} from "../services/prayer-requests";
import {
  prayerRequestCreateSchema,
  prayerRequestRejectSchema,
  REACTION_MAX_EMOJI,
  reactionEmojiSchema,
  uuidSchema,
  type NotificationType,
  type PrayerRequestDto,
  type PrayerRequestsLiveDto,
} from "../types";
import { hasSubscribedFriends, queueFriendEmail } from "../services/friend-email";

/**
 * Prayer requests: writing one, reviewing one, and reading the page.
 *
 * Everything a member may see comes from `GET /` -- the posted requests plus
 * their own, in one response with per-row capability flags -- so the page needs
 * one query rather than three, and a member who is also a reviewer sees their
 * queue without a second round trip. `services/prayer-requests.ts` owns the
 * visibility rules; this file is about who may act.
 */
const routes = new Hono<AppEnv>();

/**
 * The push half of posting a request, for everyone the bell fan-out just told.
 *
 * Runs after the transaction has committed, deliberately. Inside it, this would
 * hold a database connection open across a few hundred HTTPS requests, and a
 * rollback could not un-send a notification anyway. So the durable half -- the
 * status change and the bell rows -- commits first, and this is the
 * best-effort half: `sendToUsers` swallows every failure, so a slow or
 * unreachable push service cannot turn a successful post into a 500 that
 * somebody retries.
 */
type PushKind = "posted" | "review";

/**
 * What each kind of notification says, and which notification it replaces.
 *
 * Separate tags, because the two must not displace one another: an approver
 * with a request waiting *and* something newly posted has two different things
 * to do and needs to see both. Separate counts for the same reason -- adding
 * them together would produce a number that is wrong about both.
 *
 * **The title must never be the app's name.** iOS composes the bold line itself
 * as "{title} from {app name}" and there is no way to suppress the "from" half,
 * so a title of "Parish Directory" rendered as "Parish Directory from
 * Directory" -- the app's name twice, which is what this used to do. Letting the
 * title say what the notification is *about* makes iOS read as a sentence
 * ("Prayer Requests from Directory") and loses nothing on Android, which shows
 * the app name on its own line above.
 *
 * Exported so the copy can be asserted: all four strings are user-facing, only
 * ever seen on a phone, and the one bug they had was invisible on a laptop.
 */
export const PUSH_KINDS: Record<
  PushKind,
  { type: NotificationType; tag: string; title: string; body: (count: number) => string }
> = {
  posted: {
    type: "PRAYER_REQUEST",
    tag: "prayer-requests",
    title: "Prayer Requests",
    body: (count) => `${count} new prayer request${count === 1 ? "" : "s"}`,
  },
  review: {
    type: "PRAYER_REQUEST_REVIEW",
    tag: "prayer-requests-review",
    title: "Approval Needed",
    // Two agreements, not one: "1 new prayer request needs approval" against
    // "3 new prayer requests need approval".
    body: (count) =>
      `${count} new prayer request${count === 1 ? "" : "s"} ` +
      `${count === 1 ? "needs" : "need"} approval`,
  },
};

async function pushToNotified(db: Queryable, notified: string[], kind: PushKind): Promise<void> {
  if (notified.length === 0) return;

  const { type, tag, title, body } = PUSH_KINDS[kind];
  const counts = await unreadNotificationCounts(db, notified, type);
  const payloads = new Map<string, PushPayload>(
    notified.map((appUserId) => {
      // At least one: the fan-out just inserted their row, so a zero here would
      // mean the count query and the insert disagree.
      const count = counts.get(appUserId) ?? 1;
      return [
        appUserId,
        {
          // The body is deliberately just a number, per the requirement -- a
          // prayer request can name somebody's illness, and a lock screen is
          // not where that should be legible to whoever picks the phone up. The
          // title is deliberately not the app's name; see PUSH_KINDS.
          title,
          body: body(count),
          url: "/prayer-requests",
          tag,
        },
      ];
    })
  );
  await sendToUsers(db, payloads);
}

/**
 * The page: approved requests from the last month, plus the caller's own
 * requests that are not yet posted (pending or declined). The author's own
 * *posted* requests age out with everyone else's -- the month applies to them too.
 *
 * Two lists in one query rather than two endpoints, because they are the same
 * rows with different reasons for being visible, and the SPA splits them on
 * `isMine` anyway. Ordered by `posted_at desc` with the caller's unposted rows
 * first: `posted_at` is null until approval, and `nulls first` on a descending
 * sort puts "waiting on a reviewer" at the top, which is where the author wants
 * to see it.
 */
routes.get("/", async (c) => {
  const caller = c.get("caller");
  const db = c.get("db");
  const organizationId = requireOrganizationId(c);

  const { rows } = await db.query<PrayerRequestRow>(
    `${PRAYER_REQUEST_SELECT}
      where pr.organization_id = $1
        and (
          (pr.status = 'APPROVED' and pr.posted_at > now() - interval '${PRAYER_REQUEST_WINDOW}')
          or (pr.author_person_id = $2::uuid and pr.status <> 'APPROVED')
        )
      order by pr.posted_at desc nulls first, pr.submitted_at desc`,
    [organizationId, caller.personId]
  );

  return c.json({ prayerRequests: rows.map((row) => toPrayerRequest(row, caller)) });
});

/**
 * The review queue. Oldest first, so nothing waits behind a later submission.
 *
 * A separate endpoint from `GET /` even though a reviewer could filter that
 * response, because a reviewer's own pending request is in both and the queue
 * is the one place it must not be actionable by them.
 */
routes.get("/pending", requireRole("PRAYER_REQUEST_ADMIN"), async (c) => {
  const caller = c.get("caller");
  const db = c.get("db");
  const organizationId = requireOrganizationId(c);

  const { rows } = await db.query<PrayerRequestRow>(
    `${PRAYER_REQUEST_SELECT}
      where pr.organization_id = $1 and pr.status = 'PENDING'
      order by pr.submitted_at`,
    [organizationId]
  );

  return c.json({ prayerRequests: rows.map((row) => toPrayerRequest(row, caller)) });
});

/**
 * The poll behind a live page -- see V28__prayer_request_reactions.sql. One
 * primary-key lookup, asked every couple of seconds while the page is open.
 */
routes.get("/live", async (c) => {
  const db = c.get("db");
  const organizationId = requireOrganizationId(c);

  const row = await one<{ activity_at: Date | string }>(
    db,
    "select prayer_requests_activity_at as activity_at from organizations where id = $1",
    [organizationId]
  );
  const body: PrayerRequestsLiveDto = {
    activityAt: new Date(row?.activity_at ?? 0).toISOString(),
  };
  return c.json(body);
});

routes.post("/", async (c) => {
  const caller = c.get("caller");
  const db = c.get("db");
  const organizationId = requireOrganizationId(c);
  const payload = prayerRequestCreateSchema.parse(await c.req.json());

  if (!caller.personId) {
    throw new HTTPException(400, { message: "Your own directory record is missing" });
  }

  // Every attached key must be one this caller was given by
  // POST /uploads/prayer-request-image. Without this, a key from another
  // member's upload -- or from another parish -- could be attached here and
  // the image would then be served to the whole parish under this request.
  const prefix = prayerRequestImagePrefix(organizationId, caller.personId);
  for (const image of payload.images) {
    if (!image.photoKey.startsWith(prefix)) {
      throw new HTTPException(400, { message: "That photo does not belong to this request" });
    }
  }

  /*
   * A reviewer's own request needs no review: they are the person who would
   * approve it, so routing it through PENDING would only ask them to press a
   * second button on their own words. The same reasoning as an admin's merge
   * request in routes/merges.ts, which merges on the spot rather than waiting
   * for permission the caller already has.
   *
   * The row is written APPROVED with its timestamps in one go, so it never
   * exists in a state where a CHECK constraint would object and never appears
   * in anyone's review queue.
   */
  const postDirectly = caller.canApprovePrayerRequests;
  // A checkbox ticked against a list that has since emptied is dropped rather
  // than refused: the request itself is what matters, and nothing could be sent.
  const sendToFriends = payload.sendToFriends && (await hasSubscribedFriends(db, organizationId));
  let notified: string[] = [];

  const created = await db.transaction(async (tx) => {
    const row = await one<{ id: string }>(
      tx,
      `insert into prayer_requests
         (organization_id, author_person_id, title, body,
          status, posted_at, decided_at, decided_by_person_id, send_to_friends)
       values ($1, $2, $3, $4,
               case when $5 then 'APPROVED' else 'PENDING' end,
               case when $5 then now() end,
               case when $5 then now() end,
               case when $5 then $2::uuid end,
               $6)
       returning id`,
      [organizationId, caller.personId, payload.title, payload.body, postDirectly, sendToFriends]
    );
    const id = row!.id;

    // One statement for all of them, with the array index as the position, so
    // the order the author arranged them in is the order everyone reads.
    if (payload.images.length > 0) {
      await tx.query(
        `insert into prayer_request_images
           (prayer_request_id, photo_key, width, height, email_copy, position)
         select $1, key, width, height, email_copy, position - 1
           from unnest($2::text[], $3::int[], $4::int[], $5::boolean[])
                with ordinality as t(key, width, height, email_copy, position)`,
        [
          id,
          payload.images.map((image) => image.photoKey),
          payload.images.map((image) => image.width),
          payload.images.map((image) => image.height),
          payload.images.map((image) => image.emailCopy ?? false),
        ]
      );
    }

    // In the same transaction as the insert, for the same reason the approval
    // path does it: a posted request nobody was told about is indistinguishable
    // from one nobody has approved yet, and there is no second signal to
    // reconcile the two from later.
    if (postDirectly) {
      notified = await fanOutPrayerRequest(tx, {
        prayerRequestId: id,
        organizationId,
        actingPersonId: caller.personId,
      });
      if (sendToFriends) {
        await queueFriendEmail(tx, {
          organizationId,
          prayerRequestId: id,
          createdByPersonId: caller.personId,
        });
      }
    } else {
      // Waiting for review, so the people who can review it are told. Same
      // transaction as the insert for the same reason: a request nobody was
      // told about is indistinguishable from one nobody has written, and there
      // is no second signal to reconcile them from later.
      notified = await fanOutPrayerRequestForReview(tx, {
        prayerRequestId: id,
        organizationId,
      });
    }

    return id;
  });

  await audit(db, caller, {
    action: postDirectly ? "prayerRequest.post" : "prayerRequest.create",
    entityType: "prayerRequest",
    entityId: created,
    changes: {
      title: payload.title,
      images: payload.images.length,
      ...(sendToFriends ? { sendToFriends: true } : {}),
    },
  });

  await pushToNotified(db, notified, postDirectly ? "posted" : "review");

  const row = await loadPrayerRequestRow(db, created, organizationId);
  const body: PrayerRequestDto = toPrayerRequest(row!, caller);
  return c.json(body, 201);
});

/**
 * Approve or reject, in one handler -- the same shape as the merge decision in
 * routes/merges.ts, because the two differ only in what approval does.
 *
 * Approving stamps `posted_at`, which is what makes the request visible and
 * where it sorts. A CHECK constraint ties the two together, so an approval that
 * somehow forgot the timestamp fails loudly rather than posting a request that
 * sits at the top of the page forever.
 */
routes.post("/:id/:decision{approve|reject}", requireRole("PRAYER_REQUEST_ADMIN"), async (c) => {
  const caller = c.get("caller");
  const db = c.get("db");
  const organizationId = requireOrganizationId(c);
  const id = uuidSchema.parse(c.req.param("id"));
  const approve = c.req.param("decision") === "approve";
  const payload = approve
    ? { reason: null }
    : prayerRequestRejectSchema.parse(await c.req.json().catch(() => ({})));

  const request = await loadPrayerRequestRow(db, id, organizationId);
  if (!request) throw new HTTPException(404, { message: "Prayer request not found" });
  if (request.status !== "PENDING") {
    throw new HTTPException(409, { message: "That request has already been reviewed" });
  }

  let notified: string[] = [];

  // The decision and the fan-out in one transaction, as on the create path.
  await db.transaction(async (tx) => {
    await tx.query(
      `update prayer_requests
          set status = $2,
              posted_at = case when $2 = 'APPROVED' then now() else null end,
              rejection_reason = $3,
              decided_at = now(),
              decided_by_person_id = $4
        where id = $1 and status = 'PENDING'`,
      [
        id,
        approve ? "APPROVED" : "REJECTED",
        approve ? null : (payload.reason ?? null),
        caller.personId,
      ]
    );

    if (approve) {
      // The author is included, and that is the point: being told your request
      // is now up is the most useful notification this app sends.
      notified = await fanOutPrayerRequest(tx, {
        prayerRequestId: id,
        organizationId,
        actingPersonId: caller.personId,
      });
      // The author asked for it to reach the Friends list too; it is posted
      // now, so now is when it goes. Never while it was still pending.
      if (request.send_to_friends) {
        if (await hasSubscribedFriends(tx, organizationId)) {
          await queueFriendEmail(tx, {
            organizationId,
            prayerRequestId: id,
            createdByPersonId: request.author_person_id,
          });
        } else {
          // The list emptied while it waited for review: say so on the card
          // rather than claim it was shared with nobody.
          await tx.query("update prayer_requests set send_to_friends = false where id = $1", [id]);
        }
      }
    }
  });

  await pushToNotified(db, notified, "posted");

  await audit(db, caller, {
    action: approve ? "prayerRequest.approve" : "prayerRequest.reject",
    entityType: "prayerRequest",
    entityId: id,
    changes: { title: request.title, ...(approve ? {} : { reason: payload.reason ?? null }) },
  });

  const updated = await loadPrayerRequestRow(db, id, organizationId);
  return c.json(toPrayerRequest(updated!, caller));
});

/**
 * Withdrawing a request. The author may do this at any point; an admin may do
 * it to any of them.
 *
 * A hard delete, unlike a person: a prayer request is a short-lived message
 * that already disappears from the page after a month, and an author who asks
 * for it to be taken down means taken down. The image rows go with it through
 * the FK cascade, and their bytes through `deletePhoto`.
 */
routes.delete("/:id", async (c) => {
  const caller = c.get("caller");
  const db = c.get("db");
  const organizationId = requireOrganizationId(c);
  const id = uuidSchema.parse(c.req.param("id"));

  const request = await loadPrayerRequestRow(db, id, organizationId);
  if (!request) throw new HTTPException(404, { message: "Prayer request not found" });
  if (!canDeletePrayerRequest(caller, request)) {
    throw new HTTPException(403, { message: "That request is not yours to remove" });
  }

  await db.query("delete from prayer_requests where id = $1", [id]);

  await audit(db, caller, {
    action: "prayerRequest.delete",
    entityType: "prayerRequest",
    entityId: id,
    changes: { title: request.title },
  });

  // After the row is gone, and best-effort: an S3 failure must not leave the
  // request undeletable. The same trade-off deletePhoto already makes for a
  // replaced person photo.
  for (const image of request.images ?? []) {
    await deletePhoto(image.photo_key);
  }

  return c.body(null, 204);
});

// ---------------------------------------------------------------------------
// Reactions
// ---------------------------------------------------------------------------

/**
 * The checks both reaction writes share, then the request's fresh DTO -- the
 * same shape as the group post reaction routes in routes/groups.ts. The emoji
 * travels in the path (percent-encoded; Hono hands it back decoded) so adding
 * and removing are one resource under PUT and DELETE, each safe to repeat.
 */
async function reactionWrite(
  c: Context<AppEnv>,
  write: (ctx: { db: Queryable; id: string; appUserId: string; emoji: string }) => Promise<void>
) {
  const caller = c.get("caller");
  const db = c.get("db");
  const organizationId = requireOrganizationId(c);
  const id = uuidSchema.parse(c.req.param("id"));
  const parsedEmoji = reactionEmojiSchema.safeParse(c.req.param("emoji"));
  if (!parsedEmoji.success) throw new HTTPException(400, { message: "That is not a single emoji" });

  const request = await loadPrayerRequestRow(db, id, organizationId);
  if (!request) throw new HTTPException(404, { message: "Prayer request not found" });
  if (!canReactToPrayerRequest(caller, request)) {
    throw new HTTPException(403, { message: "Only a posted prayer request can be reacted to" });
  }

  await write({ db, id, appUserId: caller.appUserId, emoji: parsedEmoji.data });

  const updated = await loadPrayerRequestRow(db, id, organizationId);
  return c.json(toPrayerRequest(updated!, caller));
}

routes.put("/:id/reactions/:emoji", (c) =>
  reactionWrite(c, async ({ db, id, appUserId, emoji }) => {
    // The cap is on *different* emoji: adding to a pill that exists is always fine.
    const existing = await db.query<{ emoji: string }>(
      "select distinct emoji from prayer_request_reactions where prayer_request_id = $1",
      [id]
    );
    const emojis = existing.rows.map((r) => r.emoji);
    if (!emojis.includes(emoji) && emojis.length >= REACTION_MAX_EMOJI) {
      throw new HTTPException(409, {
        message: `A prayer request can have at most ${REACTION_MAX_EMOJI} different reactions`,
      });
    }
    await db.query(
      `insert into prayer_request_reactions (prayer_request_id, app_user_id, emoji)
       values ($1, $2, $3)
       on conflict do nothing`,
      [id, appUserId, emoji]
    );
  })
);

routes.delete("/:id/reactions/:emoji", (c) =>
  reactionWrite(c, async ({ db, id, appUserId, emoji }) => {
    await db.query(
      `delete from prayer_request_reactions
        where prayer_request_id = $1 and app_user_id = $2 and emoji = $3`,
      [id, appUserId, emoji]
    );
  })
);

export default routes;
