import { Hono, type Context } from "hono";
import { HTTPException } from "hono/http-exception";
import { ulid } from "ulid";
import { requireOrganizationId, requireRole, type AppEnv } from "../auth";
import { one, type Queryable } from "../db";
import { audit } from "../audit";
import {
  deleteGroupAttachmentFile,
  deletePhoto,
  groupAttachmentFileUrl,
  groupAttachmentPrefix,
  photoUrls,
} from "../photos";
import { parseLimit } from "./paging";
import {
  addEveryoneToGroup,
  assertCanConvertVisibility,
  assertCanDeleteGroup,
  assertCanInvite,
  assertCanModerate,
  assertCanPost,
  assertCanParticipate,
  assertCanReact,
  assertCanReadGroup,
  assertCanReadGroupContent,
  assertCanReply,
  assertCanSetParishWide,
  assertMentionsAreMembers,
  assertNotParishWide,
  assertValidReplyParent,
  groupAccess,
  GROUP_COLUMNS,
  unseenGroupActivitySql,
  loadGroupEventRsvps,
  assertCanAnswerFor,
  resolveAnswerFor,
  loadGroupMembers,
  loadGroupRow,
  loadMembership,
  loadPublicEventRsvps,
  toGroupMemberDto,
  toGroupRsvpDto,
  toPublicEventRsvpDto,
  type GroupAccess,
  type GroupRow,
} from "../services/groups";
import {
  GROUP_POST_SELECT,
  loadGroupPostRow,
  toGroupPostDto,
  type GroupPostRow,
} from "../services/group-posts";
import {
  createSignupEntry,
  deleteSignupEntry,
  insertSignup,
  loadEntry,
  lockSignup,
  updateSignup,
  updateSignupEntry,
} from "../services/group-signups";
import {
  isFeedbackEmoji,
  loadFeedbackChannel,
  loadFeedbackSessions,
  sendFeedbackThread,
  setFeedbackChannel,
} from "../services/group-feedback";
import { clearTyping, loadActivityAt, loadTypingNames, markTyping } from "../services/group-live";
import {
  loadGroupNotificationDefault,
  setGroupNotificationPref,
  fanOutGroupEventChange,
  fanOutGroupJoinRequest,
  fanOutGroupMention,
  fanOutGroupPost,
  fanOutGroupPostReport,
} from "../services/group-notifications";
import { unreadGroupMessageCounts } from "../services/notifications";
import {
  FRIEND_EMAIL_GRACE_MS,
  assertCanSendToFriends,
  queueFriendEmail,
} from "../services/friend-email";
import { messagePath, withArrival } from "../notification-links";
import { sendToUsers, type PushPayload } from "../services/push";
import {
  groupCreateSchema,
  groupFeedbackChannelSchema,
  groupParishWideSchema,
  groupMemberAddSchema,
  groupNotificationPrefUpdateSchema,
  groupPostCreateSchema,
  groupPostReportSchema,
  groupPostUpdateSchema,
  reactionEmojiSchema,
  groupPollVoteSchema,
  groupRsvpSchema,
  signupEntryCreateSchema,
  signupEntryUpdateSchema,
  groupSettingsSchema,
  groupUpdateSchema,
  groupVisibilityChangeSchema,
  GROUP_POST_MAX_ATTACHMENTS,
  REACTION_MAX_EMOJI,
  fullName,
  uuidSchema,
  type GroupDto,
  type GroupPostKind,
  type GroupFileDto,
  type GroupJoinRequestDto,
  type GroupLiveDto,
  type GroupMemberRole,
  type GroupPostAttachment,
  type GroupPostDto,
  type GroupPostReportDto,
  type GroupSummaryDto,
} from "../types";

/**
 * Groups: browsing, membership, posts, events and moderation.
 *
 * `services/groups.ts` owns the visibility and permission rules; this file is
 * about which route checks which capability flag before doing anything. See
 * requirements/groups.md for the product rules this is built from.
 */
const routes = new Hono<AppEnv>();

// ---------------------------------------------------------------------------
// Shared loaders
// ---------------------------------------------------------------------------

async function loadAccess(
  q: Queryable,
  caller: { appUserId: string; isAdmin: boolean; personId: string | null },
  group: GroupRow
): Promise<GroupAccess> {
  const membership = await loadMembership(q, group.id, caller.appUserId);
  return groupAccess(caller as never, group, membership);
}

function toGroupSummary(
  row: GroupRow & {
    member_count: string;
    unread_count: string;
    has_updates: boolean;
    pending_join_request_id: string | null;
    pinned_at: Date | string | null;
  },
  access: GroupAccess
): GroupSummaryDto {
  return {
    id: row.id,
    title: row.title,
    description: row.description,
    visibility: row.visibility,
    memberCount: Number(row.member_count),
    archivedAt: row.archived_at ? new Date(row.archived_at).toISOString() : null,
    myRole: access.effectiveRole && access.isMember ? access.membership!.role : null,
    unreadCount: Number(row.unread_count),
    hasUpdates: row.has_updates,
    pendingJoinRequestId: row.pending_join_request_id,
    pinned: row.pinned_at !== null,
    parishWide: row.parish_wide,
  };
}

// ---------------------------------------------------------------------------
// Browsing and creating
// ---------------------------------------------------------------------------

/**
 * Every group the caller may know exists: Public and Private groups parish-
 * wide, Secret groups only if the caller is a member or a parish admin, and
 * archived groups only if the caller is a member of that one -- "hidden from
 * browse" (requirements/groups-plan.md) for everyone else.
 */
routes.get("/", async (c) => {
  const caller = c.get("caller");
  const db = c.get("db");
  const organizationId = requireOrganizationId(c);

  const { rows } = await db.query<
    GroupRow & {
      member_count: string;
      unread_count: string;
      has_updates: boolean;
      pending_join_request_id: string | null;
      my_role: GroupMemberRole | null;
      pinned_at: Date | string | null;
    }
  >(
    `select ${GROUP_COLUMNS},
            (select count(*) from group_members gm2 where gm2.group_id = g.id) as member_count,
            my.role as my_role,
            -- Only a member has a reading position to be behind on -- a
            -- non-member of a Private group can see that it exists but has no
            -- "unread" of something they were never shown in the first place.
            (case when my.app_user_id is null then 0 else (
              select count(*) from group_posts gp
                where gp.group_id = g.id
                  and gp.parent_post_id is null
                  and (my.last_read_at is null or gp.created_at > my.last_read_at)
                  and gp.author_person_id is distinct from $3::uuid
            ) end) as unread_count,
            -- What bolds the name: any activity by anyone else, not just new
            -- posts. Members only, for the same reason as unread_count.
            (my.app_user_id is not null
              and ${unseenGroupActivitySql("g.id", "my.last_read_at", "$2", "$3")}) as has_updates,
            (select jr.id from group_join_requests jr
              where jr.group_id = g.id and jr.person_id = $3 and jr.status = 'PENDING') as pending_join_request_id,
            pin.pinned_at
       from groups g
       left join group_members my on my.group_id = g.id and my.app_user_id = $2
       -- A pin is tracked independently of membership -- see
       -- V17__group_pins.sql -- so this joins by caller directly rather than
       -- riding along with the membership join above.
       left join group_pins pin on pin.group_id = g.id and pin.app_user_id = $2
      where g.organization_id = $1
        and (g.visibility <> 'SECRET' or my.app_user_id is not null or $4)
        and (g.archived_at is null or my.app_user_id is not null)
      order by (pin.pinned_at is null), g.title`,
    [organizationId, caller.appUserId, caller.personId, caller.isAdmin]
  );

  const groups: GroupSummaryDto[] = rows.map((row) => {
    const access: GroupAccess = groupAccess(
      caller,
      row,
      row.my_role ? { role: row.my_role, notification_pref: null, last_read_at: null } : null
    );
    return toGroupSummary(row, access);
  });
  return c.json({ groups });
});

routes.post("/", async (c) => {
  const caller = c.get("caller");
  const db = c.get("db");
  const organizationId = requireOrganizationId(c);
  const payload = groupCreateSchema.parse(await c.req.json());

  if (!caller.personId) {
    throw new HTTPException(400, { message: "Your own directory record is missing" });
  }

  if (payload.parishWide) assertCanSetParishWide(caller);

  const groupId = await db.transaction(async (tx) => {
    const created = await one<{ id: string }>(
      tx,
      `insert into groups (organization_id, title, description, visibility, parish_wide, created_by_person_id)
       values ($1, $2, $3, $4, $5, $6)
       returning id`,
      [
        organizationId,
        payload.title,
        payload.description,
        payload.visibility,
        payload.parishWide,
        caller.personId,
      ]
    );
    if (!created) throw new HTTPException(500, { message: "Could not create that group" });

    await tx.query(
      `insert into group_members (group_id, app_user_id, person_id, role)
       values ($1, $2, $3, 'ADMIN')`,
      [created.id, caller.appUserId, caller.personId]
    );
    if (payload.parishWide) await addEveryoneToGroup(tx, created.id, organizationId);
    return created.id;
  });

  await audit(db, caller, {
    action: "group.create",
    entityType: "group",
    entityId: groupId,
    changes: {
      title: payload.title,
      visibility: payload.visibility,
      parishWide: payload.parishWide,
    },
  });

  return c.json({ id: groupId }, 201);
});

// ---------------------------------------------------------------------------
// One group
// ---------------------------------------------------------------------------

routes.get("/:id", async (c) => {
  const caller = c.get("caller");
  const db = c.get("db");
  const organizationId = requireOrganizationId(c);
  const id = uuidSchema.parse(c.req.param("id"));

  const group = await loadGroupRow(db, id, organizationId);
  const access = await loadAccess(db, caller, group);
  assertCanReadGroup(access);

  const [members, pendingJoinRequests, memberCount, creator, pin] = await Promise.all([
    access.canReadContent ? loadGroupMembers(db, id) : Promise.resolve([]),
    access.canModerate
      ? db
          .query<{
            id: string;
            person_id: string;
            first_name: string;
            last_name: string | null;
            status: GroupJoinRequestDto["status"];
            requested_at: Date | string;
            decided_at: Date | string | null;
          }>(
            `select jr.id, jr.person_id, p.first_name, p.last_name, jr.status, jr.requested_at, jr.decided_at
               from group_join_requests jr
               join persons_resolved p on p.id = jr.person_id
              where jr.group_id = $1 and jr.status = 'PENDING'
              order by jr.requested_at`,
            [id]
          )
          .then(({ rows }) =>
            rows.map(
              (row): GroupJoinRequestDto => ({
                id: row.id,
                groupId: id,
                groupTitle: group.title,
                personId: row.person_id,
                personName: fullName({ firstName: row.first_name, lastName: row.last_name }),
                status: row.status,
                requestedAt: new Date(row.requested_at).toISOString(),
                decidedAt: row.decided_at ? new Date(row.decided_at).toISOString() : null,
              })
            )
          )
      : Promise.resolve<GroupJoinRequestDto[]>([]),
    one<{ count: string }>(db, "select count(*) as count from group_members where group_id = $1", [
      id,
    ]),
    group.created_by_person_id
      ? one<{ first_name: string; last_name: string | null }>(
          db,
          "select first_name, last_name from persons_resolved where id = $1",
          [group.created_by_person_id]
        )
      : Promise.resolve(null),
    one<{ group_id: string }>(
      db,
      "select group_id from group_pins where group_id = $1 and app_user_id = $2",
      [id, caller.appUserId]
    ),
  ]);

  const pendingJoinRequestId = await one<{ id: string }>(
    db,
    `select id from group_join_requests where group_id = $1 and person_id = $2 and status = 'PENDING'`,
    [id, caller.personId]
  );

  // Only a member has a reading position to be behind on -- see the matching
  // comment on GET / for why a non-member's count is not computed at all.
  const unread = access.isMember
    ? await one<{ count: string; has_updates: boolean }>(
        db,
        `select count(*) as count,
                ${unseenGroupActivitySql("$1::uuid", "$2::timestamptz", "$4", "$3")} as has_updates
           from group_posts gp
          where gp.group_id = $1
            and gp.parent_post_id is null
            and ($2::timestamptz is null or gp.created_at > $2::timestamptz)
            and gp.author_person_id is distinct from $3::uuid`,
        [id, access.membership?.last_read_at ?? null, caller.personId, caller.appUserId]
      )
    : null;

  const body: GroupDto = {
    id: group.id,
    title: group.title,
    description: group.description,
    visibility: group.visibility,
    memberCount: Number(memberCount?.count ?? 0),
    archivedAt: group.archived_at ? new Date(group.archived_at).toISOString() : null,
    myRole: access.membership?.role ?? null,
    unreadCount: Number(unread?.count ?? 0),
    hasUpdates: unread?.has_updates ?? false,
    pendingJoinRequestId: pendingJoinRequestId?.id ?? null,
    pinned: pin !== null,
    organizationId: group.organization_id,
    feedbackChannel: caller.isSuperAdmin ? await loadFeedbackChannel(db, id) : null,
    postingRestricted: group.posting_restricted,
    invitesRestricted: group.invites_restricted,
    repliesRestricted: group.replies_restricted,
    reactionsRestricted: group.reactions_restricted,
    parishWide: group.parish_wide,
    createdByPersonId: group.created_by_person_id,
    createdByName: creator
      ? fullName({ firstName: creator.first_name, lastName: creator.last_name })
      : null,
    createdAt: new Date(group.created_at).toISOString(),
    members: members.map(toGroupMemberDto),
    pendingJoinRequests,
    notificationPref: access.membership?.notification_pref ?? null,
    notificationPrefDefault: await loadGroupNotificationDefault(db, caller.appUserId),
    canPost: access.canPost,
    canInvite: access.canInvite,
    canReply: access.canReply,
    canLeave: access.canLeave,
    canRemoveMembers: access.canRemoveMembers,
    canParticipate: access.canParticipate,
    canReact: access.canReact,
    canModerate: access.canModerate,
    canConvertVisibility: access.canConvertTo,
    canArchive: access.canModerate && !group.archived_at,
    canRequestToJoin: access.canRequestToJoin,
    viewingAsAdmin: access.viewingAsAdmin,
  };
  return c.json(body);
});

routes.patch("/:id", async (c) => {
  const caller = c.get("caller");
  const db = c.get("db");
  const organizationId = requireOrganizationId(c);
  const id = uuidSchema.parse(c.req.param("id"));
  const payload = groupUpdateSchema.parse(await c.req.json());

  const group = await loadGroupRow(db, id, organizationId);
  const access = await loadAccess(db, caller, group);
  assertCanModerate(access);

  await db.query("update groups set title = $2, description = $3 where id = $1", [
    id,
    payload.title,
    payload.description,
  ]);
  await audit(db, caller, {
    action: "group.update",
    entityType: "group",
    entityId: id,
    changes: payload,
  });
  return c.body(null, 204);
});

routes.post("/:id/visibility", async (c) => {
  const caller = c.get("caller");
  const db = c.get("db");
  const organizationId = requireOrganizationId(c);
  const id = uuidSchema.parse(c.req.param("id"));
  const { visibility } = groupVisibilityChangeSchema.parse(await c.req.json());

  const group = await loadGroupRow(db, id, organizationId);
  const access = await loadAccess(db, caller, group);
  assertCanConvertVisibility(access, visibility);

  await db.query("update groups set visibility = $2 where id = $1", [id, visibility]);
  await audit(db, caller, {
    action: "group.convertVisibility",
    entityType: "group",
    entityId: id,
    changes: { from: group.visibility, to: visibility },
  });
  return c.json({ visibility });
});

/** Parish administrators only: unlike the other settings, a group admin cannot do this. */
routes.post("/:id/parish-wide", async (c) => {
  const caller = c.get("caller");
  const db = c.get("db");
  const organizationId = requireOrganizationId(c);
  const id = uuidSchema.parse(c.req.param("id"));
  const { parishWide } = groupParishWideSchema.parse(await c.req.json());

  assertCanSetParishWide(caller);
  const group = await loadGroupRow(db, id, organizationId);
  if (parishWide && group.archived_at) {
    throw new HTTPException(409, { message: "This group is archived" });
  }
  if (parishWide && group.visibility !== "PUBLIC") {
    throw new HTTPException(409, { message: "Only a public group can be parish wide" });
  }

  await db.transaction(async (tx) => {
    await tx.query("update groups set parish_wide = $2 where id = $1", [id, parishWide]);
    if (parishWide) await addEveryoneToGroup(tx, id, organizationId);
  });
  await audit(db, caller, {
    action: "group.setParishWide",
    entityType: "group",
    entityId: id,
    changes: { from: group.parish_wide, to: parishWide },
  });
  return c.json({ parishWide });
});

/** Super admins only: it decides whose words are sent to Claude. */
routes.post("/:id/feedback-channel", requireRole("SUPER_ADMIN"), async (c) => {
  const caller = c.get("caller");
  const db = c.get("db");
  const organizationId = requireOrganizationId(c);
  const id = uuidSchema.parse(c.req.param("id"));
  const { enabled } = groupFeedbackChannelSchema.parse(await c.req.json());

  const group = await loadGroupRow(db, id, organizationId);
  if (enabled && group.archived_at) {
    throw new HTTPException(409, { message: "This group is archived" });
  }

  await setFeedbackChannel(db, id, enabled);
  await audit(db, caller, {
    action: "group.setFeedbackChannel",
    entityType: "group",
    entityId: id,
    changes: { enabled },
  });
  return c.json(await loadFeedbackChannel(db, id));
});

routes.post("/:id/settings", async (c) => {
  const caller = c.get("caller");
  const db = c.get("db");
  const organizationId = requireOrganizationId(c);
  const id = uuidSchema.parse(c.req.param("id"));
  const payload = groupSettingsSchema.parse(await c.req.json());

  const group = await loadGroupRow(db, id, organizationId);
  const access = await loadAccess(db, caller, group);
  assertCanModerate(access);

  await db.query(
    `update groups
        set posting_restricted = $2, invites_restricted = $3, replies_restricted = $4,
            reactions_restricted = coalesce($5, reactions_restricted)
      where id = $1`,
    [
      id,
      payload.postingRestricted,
      payload.invitesRestricted,
      payload.repliesRestricted,
      payload.reactionsRestricted ?? null,
    ]
  );
  await audit(db, caller, {
    action: "group.update",
    entityType: "group",
    entityId: id,
    changes: payload,
  });
  return c.body(null, 204);
});

routes.post("/:id/archive", async (c) => {
  const caller = c.get("caller");
  const db = c.get("db");
  const organizationId = requireOrganizationId(c);
  const id = uuidSchema.parse(c.req.param("id"));

  const group = await loadGroupRow(db, id, organizationId);
  const access = await loadAccess(db, caller, group);
  assertCanModerate(access);

  await db.query("update groups set archived_at = coalesce(archived_at, now()) where id = $1", [
    id,
  ]);
  await audit(db, caller, {
    action: "group.archive",
    entityType: "group",
    entityId: id,
    changes: { title: group.title },
  });
  return c.body(null, 204);
});

/** Hard delete. Parish-admin only -- see assertCanDeleteGroup. */
routes.delete("/:id", async (c) => {
  const caller = c.get("caller");
  const db = c.get("db");
  const organizationId = requireOrganizationId(c);
  const id = uuidSchema.parse(c.req.param("id"));

  const group = await loadGroupRow(db, id, organizationId);
  const access = await loadAccess(db, caller, group);
  assertCanDeleteGroup(access);

  const { rows: attachments } = await db.query<{ photo_key: string; kind: "IMAGE" | "FILE" }>(
    `select a.photo_key, a.kind
       from group_post_attachments a
       join group_posts p on p.id = a.post_id
      where p.group_id = $1`,
    [id]
  );

  await db.transaction(async (tx) => {
    // What a message that # mentions this group still needs once it is gone:
    // its name, and who could see it. See V40__group_mentions.sql.
    await tx.query(
      `insert into deleted_groups (id, organization_id, title, visibility, member_app_user_ids)
       select g.id, g.organization_id, g.title, g.visibility,
              array(select gm.app_user_id from group_members gm where gm.group_id = g.id)
         from groups g
        where g.id = $1
       on conflict (id) do nothing`,
      [id]
    );
    await tx.query("delete from groups where id = $1", [id]);
  });
  await audit(db, caller, {
    action: "group.delete",
    entityType: "group",
    entityId: id,
    changes: { title: group.title },
  });

  for (const attachment of attachments) {
    if (attachment.kind === "IMAGE") await deletePhoto(attachment.photo_key);
    else await deleteGroupAttachmentFile(attachment.photo_key);
  }

  return c.body(null, 204);
});

routes.put("/:id/notification-preference", async (c) => {
  const caller = c.get("caller");
  const db = c.get("db");
  const organizationId = requireOrganizationId(c);
  const id = uuidSchema.parse(c.req.param("id"));
  const { notificationPref } = groupNotificationPrefUpdateSchema.parse(await c.req.json());

  await loadGroupRow(db, id, organizationId);
  const membership = await loadMembership(db, id, caller.appUserId);
  if (!membership) throw new HTTPException(403, { message: "You are not a member of this group" });

  await setGroupNotificationPref(db, caller.appUserId, id, notificationPref);
  return c.json({ notificationPref });
});

/** Marks everything posted so far as read, for the per-group unread badge. */
routes.post("/:id/read", async (c) => {
  const caller = c.get("caller");
  const db = c.get("db");
  const organizationId = requireOrganizationId(c);
  const id = uuidSchema.parse(c.req.param("id"));

  await loadGroupRow(db, id, organizationId);
  await db.query(
    "update group_members set last_read_at = now() where group_id = $1 and app_user_id = $2",
    [id, caller.appUserId]
  );
  return c.body(null, 204);
});

// ---------------------------------------------------------------------------
// Membership
// ---------------------------------------------------------------------------

/** Join a Public group outright, or add someone else -- the instant-add invite. */
routes.post("/:id/members", async (c) => {
  const caller = c.get("caller");
  const db = c.get("db");
  const organizationId = requireOrganizationId(c);
  const id = uuidSchema.parse(c.req.param("id"));
  const { personId } = groupMemberAddSchema.parse(await c.req.json());

  const group = await loadGroupRow(db, id, organizationId);
  const access = await loadAccess(db, caller, group);

  const selfJoin = personId === caller.personId;
  if (selfJoin) {
    if (group.visibility !== "PUBLIC") {
      throw new HTTPException(403, { message: "Ask to join or get invited to this group" });
    }
    if (group.archived_at) throw new HTTPException(409, { message: "This group is archived" });
  } else {
    assertCanInvite(access);
  }

  const person = await one<{ app_user_id: string | null; organization_id: string }>(
    db,
    "select app_user_id, organization_id from persons where id = $1 and deleted_at is null",
    [personId]
  );
  if (!person || person.organization_id !== organizationId) {
    throw new HTTPException(404, { message: "That person was not found" });
  }
  if (!person.app_user_id) {
    throw new HTTPException(400, { message: "Only people with an account can join a group" });
  }

  const existing = await one<{ app_user_id: string }>(
    db,
    "select app_user_id from group_members where group_id = $1 and app_user_id = $2",
    [id, person.app_user_id]
  );
  if (existing) throw new HTTPException(409, { message: "They are already in this group" });

  await db.transaction(async (tx) => {
    await tx.query(
      "insert into group_members (group_id, app_user_id, person_id) values ($1, $2, $3)",
      [id, person.app_user_id, personId]
    );
    await tx.query(
      `update group_join_requests
          set status = 'APPROVED', decided_at = now(), decided_by_person_id = $3
        where group_id = $1 and person_id = $2 and status = 'PENDING'`,
      [id, personId, caller.personId]
    );
  });

  await audit(db, caller, {
    action: "group.addMember",
    entityType: "group",
    entityId: id,
    changes: { personId, selfJoin },
  });
  return c.body(null, 204);
});

/** Leaving the group yourself -- separate from removal, for the sole-admin guard below. */
routes.post("/:id/leave", async (c) => {
  const caller = c.get("caller");
  const db = c.get("db");
  const organizationId = requireOrganizationId(c);
  const id = uuidSchema.parse(c.req.param("id"));

  const group = await loadGroupRow(db, id, organizationId);
  const membership = await loadMembership(db, id, caller.appUserId);
  if (!membership) throw new HTTPException(404, { message: "You are not a member of this group" });
  assertNotParishWide(group);

  if (membership.role === "ADMIN") {
    const otherAdmin = await one<{ app_user_id: string }>(
      db,
      "select app_user_id from group_members where group_id = $1 and role = 'ADMIN' and app_user_id <> $2",
      [id, caller.appUserId]
    );
    if (!otherAdmin) {
      throw new HTTPException(409, {
        message: "Promote another admin before you leave — a group needs at least one",
      });
    }
  }

  await db.query("delete from group_members where group_id = $1 and app_user_id = $2", [
    id,
    caller.appUserId,
  ]);
  await audit(db, caller, {
    action: "group.leave",
    entityType: "group",
    entityId: id,
    changes: { personId: caller.personId },
  });
  return c.body(null, 204);
});

/**
 * Pinning is personal and independent of membership -- gated on
 * `assertCanReadGroup`, the same bar `GET /` already applies, rather than
 * requiring membership, since a Public group is readable without joining it.
 * Not audited: a pin changes nothing about the group itself, only where it
 * sits on the caller's own groups page, the same reasoning
 * PUT /:id/notification-preference gives for not logging that either.
 */
routes.post("/:id/pin", async (c) => {
  const caller = c.get("caller");
  const db = c.get("db");
  const organizationId = requireOrganizationId(c);
  const id = uuidSchema.parse(c.req.param("id"));

  const group = await loadGroupRow(db, id, organizationId);
  const access = await loadAccess(db, caller, group);
  assertCanReadGroup(access);

  await db.query(
    `insert into group_pins (app_user_id, group_id) values ($1, $2)
     on conflict (app_user_id, group_id) do nothing`,
    [caller.appUserId, id]
  );
  return c.body(null, 204);
});

routes.delete("/:id/pin", async (c) => {
  const caller = c.get("caller");
  const db = c.get("db");
  const organizationId = requireOrganizationId(c);
  const id = uuidSchema.parse(c.req.param("id"));

  await loadGroupRow(db, id, organizationId);
  await db.query("delete from group_pins where app_user_id = $1 and group_id = $2", [
    caller.appUserId,
    id,
  ]);
  return c.body(null, 204);
});

/** Removing somebody else. Use POST /:id/leave to remove yourself. */
routes.delete("/:id/members/:personId", async (c) => {
  const caller = c.get("caller");
  const db = c.get("db");
  const organizationId = requireOrganizationId(c);
  const id = uuidSchema.parse(c.req.param("id"));
  const personId = uuidSchema.parse(c.req.param("personId"));

  if (personId === caller.personId) {
    throw new HTTPException(400, { message: "Use the leave action to remove yourself" });
  }

  const group = await loadGroupRow(db, id, organizationId);
  const access = await loadAccess(db, caller, group);
  assertCanModerate(access);
  assertNotParishWide(group);

  const member = await one<{ app_user_id: string }>(
    db,
    "select app_user_id from group_members where group_id = $1 and person_id = $2",
    [id, personId]
  );
  if (!member) throw new HTTPException(404, { message: "That person is not in this group" });

  await db.query("delete from group_members where group_id = $1 and app_user_id = $2", [
    id,
    member.app_user_id,
  ]);
  await audit(db, caller, {
    action: "group.removeMember",
    entityType: "group",
    entityId: id,
    changes: { personId },
  });
  return c.body(null, 204);
});

routes.post("/:id/members/:personId/role", async (c) => {
  const caller = c.get("caller");
  const db = c.get("db");
  const organizationId = requireOrganizationId(c);
  const id = uuidSchema.parse(c.req.param("id"));
  const personId = uuidSchema.parse(c.req.param("personId"));
  const role = (await c.req.json().then((b) => b.role)) as GroupMemberRole;
  if (role !== "ADMIN" && role !== "MEMBER") {
    throw new HTTPException(400, { message: "role must be ADMIN or MEMBER" });
  }

  const group = await loadGroupRow(db, id, organizationId);
  const access = await loadAccess(db, caller, group);
  assertCanModerate(access);

  const member = await one<{ app_user_id: string; role: GroupMemberRole }>(
    db,
    "select app_user_id, role from group_members where group_id = $1 and person_id = $2",
    [id, personId]
  );
  if (!member) throw new HTTPException(404, { message: "That person is not in this group" });

  if (role === "MEMBER" && member.role === "ADMIN") {
    const otherAdmin = await one<{ app_user_id: string }>(
      db,
      "select app_user_id from group_members where group_id = $1 and role = 'ADMIN' and app_user_id <> $2",
      [id, member.app_user_id]
    );
    if (!otherAdmin) {
      throw new HTTPException(409, { message: "A group needs at least one admin" });
    }
  }

  await db.query("update group_members set role = $3 where group_id = $1 and app_user_id = $2", [
    id,
    member.app_user_id,
    role,
  ]);
  const promoting = role === "ADMIN";
  await audit(db, caller, {
    action: promoting ? "group.promoteAdmin" : "group.demoteAdmin",
    entityType: "group",
    entityId: id,
    changes: { personId },
  });
  return c.body(null, 204);
});

// ---------------------------------------------------------------------------
// Join requests (Private groups)
// ---------------------------------------------------------------------------

routes.post("/:id/join-requests", async (c) => {
  const caller = c.get("caller");
  const db = c.get("db");
  const organizationId = requireOrganizationId(c);
  const id = uuidSchema.parse(c.req.param("id"));

  const group = await loadGroupRow(db, id, organizationId);
  const access = await loadAccess(db, caller, group);
  if (!access.canRequestToJoin) {
    throw new HTTPException(400, { message: "You cannot request to join this group" });
  }

  const created = await one<{ id: string }>(
    db,
    `insert into group_join_requests (organization_id, group_id, person_id)
     values ($1, $2, $3)
     on conflict do nothing
     returning id`,
    [organizationId, id, caller.personId]
  );
  if (!created)
    throw new HTTPException(409, { message: "You have already asked to join this group" });

  const notified = await fanOutGroupJoinRequest(db, { groupId: id, organizationId });
  await pushGroupActivity(db, notified, group.title, id, "join-request");

  return c.json({ status: "PENDING" as const, id: created.id }, 201);
});

routes.post("/:id/join-requests/:requestId/:decision{approve|deny}", async (c) => {
  const caller = c.get("caller");
  const db = c.get("db");
  const organizationId = requireOrganizationId(c);
  const id = uuidSchema.parse(c.req.param("id"));
  const requestId = uuidSchema.parse(c.req.param("requestId"));
  const approve = c.req.param("decision") === "approve";

  const group = await loadGroupRow(db, id, organizationId);
  const access = await loadAccess(db, caller, group);
  assertCanModerate(access);

  const request = await one<{ id: string; person_id: string; status: string }>(
    db,
    "select id, person_id, status from group_join_requests where id = $1 and group_id = $2",
    [requestId, id]
  );
  if (!request) throw new HTTPException(404, { message: "Request not found" });
  if (request.status !== "PENDING")
    throw new HTTPException(409, { message: "That request has already been decided" });

  await db.transaction(async (tx) => {
    await tx.query(
      `update group_join_requests set status = $2, decided_at = now(), decided_by_person_id = $3 where id = $1`,
      [requestId, approve ? "APPROVED" : "DENIED", caller.personId]
    );
    if (approve) {
      const person = await one<{ app_user_id: string | null }>(
        tx,
        "select app_user_id from persons where id = $1",
        [request.person_id]
      );
      if (person?.app_user_id) {
        await tx.query(
          "insert into group_members (group_id, app_user_id, person_id) values ($1, $2, $3) on conflict do nothing",
          [id, person.app_user_id, request.person_id]
        );
      }
    }
  });

  await audit(db, caller, {
    action: approve ? "group.approveJoinRequest" : "group.denyJoinRequest",
    entityType: "group",
    entityId: id,
    changes: { personId: request.person_id },
  });
  return c.json({ status: approve ? "APPROVED" : "DENIED" });
});

// ---------------------------------------------------------------------------
// Posts
// ---------------------------------------------------------------------------

const DEFAULT_POST_LIMIT = 30;
const MAX_POST_LIMIT = 100;

routes.get("/:id/posts", async (c) => {
  const caller = c.get("caller");
  const db = c.get("db");
  const organizationId = requireOrganizationId(c);
  const id = uuidSchema.parse(c.req.param("id"));
  const limit = parseLimit(c.req.query("limit"), DEFAULT_POST_LIMIT, MAX_POST_LIMIT);

  const group = await loadGroupRow(db, id, organizationId);
  const access = await loadAccess(db, caller, group);
  assertCanReadGroupContent(access);

  const params: unknown[] = [caller.appUserId, id];
  let cursorClause = "";
  const cursorCreatedAt = c.req.query("cursorCreatedAt");
  const cursorId = c.req.query("cursorId");
  if (cursorCreatedAt && cursorId) {
    params.push(cursorCreatedAt, cursorId);
    cursorClause = `and (p.created_at, p.id) < ($${params.length - 1}::timestamptz, $${params.length}::uuid)`;
  }
  params.push(limit + 1);

  const { rows } = await db.query<GroupPostRow>(
    `${GROUP_POST_SELECT}
      where p.group_id = $2 and p.parent_post_id is null
      ${cursorClause}
      order by p.created_at desc, p.id desc
      limit $${params.length}`,
    params
  );

  const hasMore = rows.length > limit;
  const page = hasMore ? rows.slice(0, limit) : rows;
  const last = page[page.length - 1];

  return c.json({
    posts: page.map((row) => toGroupPostDto(row, access, caller.personId)),
    nextCursor:
      hasMore && last ? { createdAt: new Date(last.created_at).toISOString(), id: last.id } : null,
  });
});

/**
 * The poll behind "live" -- see V20__group_live.sql. Same gate as reading the
 * content.
 */
routes.get("/:id/live", async (c) => {
  const caller = c.get("caller");
  const db = c.get("db");
  const organizationId = requireOrganizationId(c);
  const id = uuidSchema.parse(c.req.param("id"));

  const group = await loadGroupRow(db, id, organizationId);
  const access = await loadAccess(db, caller, group);
  // 404 first for a Secret group, so even this endpoint does not confirm it exists.
  assertCanReadGroup(access);
  assertCanReadGroupContent(access);

  const body: GroupLiveDto = {
    activityAt: await loadActivityAt(db, id),
    typing: await loadTypingNames(db, id, caller.appUserId),
  };
  c.header("Cache-Control", "no-store");
  return c.json(body);
});

/** "I am typing", sent by the message bar. Not audited: it is presence, not a change. */
routes.post("/:id/typing", async (c) => {
  const caller = c.get("caller");
  const db = c.get("db");
  const organizationId = requireOrganizationId(c);
  const id = uuidSchema.parse(c.req.param("id"));

  const group = await loadGroupRow(db, id, organizationId);
  const access = await loadAccess(db, caller, group);
  assertCanReadGroup(access);
  assertCanReadGroupContent(access);
  // Somebody who cannot post or reply has nothing to type.
  if (!access.canPost && !access.canReply) {
    throw new HTTPException(403, { message: "You cannot post in this group" });
  }

  await markTyping(db, id, caller.appUserId);
  return c.body(null, 204);
});

/**
 * One post, for the thread page. Any post in the group -- a reply too, so the
 * page can send somebody who followed a link to a reply on to its thread.
 */
routes.get("/:id/posts/:postId", async (c) => {
  const caller = c.get("caller");
  const db = c.get("db");
  const organizationId = requireOrganizationId(c);
  const id = uuidSchema.parse(c.req.param("id"));
  const postId = uuidSchema.parse(c.req.param("postId"));

  const group = await loadGroupRow(db, id, organizationId);
  const access = await loadAccess(db, caller, group);
  assertCanReadGroup(access);
  assertCanReadGroupContent(access);

  const row = await loadGroupPostRow(db, caller.appUserId, postId, id);
  if (!row) throw new HTTPException(404, { message: "Post not found" });
  return c.json(toGroupPostDto(row, access, caller.personId));
});

routes.get("/:id/posts/:postId/replies", async (c) => {
  const caller = c.get("caller");
  const db = c.get("db");
  const organizationId = requireOrganizationId(c);
  const id = uuidSchema.parse(c.req.param("id"));
  const postId = uuidSchema.parse(c.req.param("postId"));

  const group = await loadGroupRow(db, id, organizationId);
  const access = await loadAccess(db, caller, group);
  assertCanReadGroupContent(access);

  const { rows } = await db.query<GroupPostRow>(
    `${GROUP_POST_SELECT}
      where p.group_id = $2 and p.parent_post_id = $3
      order by p.created_at asc
      limit 500`,
    [caller.appUserId, id, postId]
  );

  const replies: GroupPostDto[] = rows.map((row) => toGroupPostDto(row, access, caller.personId));
  return c.json({ replies });
});

/** The Claude sessions a thread was sent to. Super admins only, links and all. */
routes.get("/:id/posts/:postId/feedback-sessions", requireRole("SUPER_ADMIN"), async (c) => {
  const db = c.get("db");
  const organizationId = requireOrganizationId(c);
  const id = uuidSchema.parse(c.req.param("id"));
  const postId = uuidSchema.parse(c.req.param("postId"));

  await loadGroupRow(db, id, organizationId);
  return c.json({ sessions: await loadFeedbackSessions(db, id, postId) });
});

routes.get("/:id/files", async (c) => {
  const caller = c.get("caller");
  const db = c.get("db");
  const organizationId = requireOrganizationId(c);
  const id = uuidSchema.parse(c.req.param("id"));
  const limit = parseLimit(c.req.query("limit"), DEFAULT_POST_LIMIT, MAX_POST_LIMIT);

  const group = await loadGroupRow(db, id, organizationId);
  const access = await loadAccess(db, caller, group);
  assertCanReadGroupContent(access);

  const { rows } = await db.query<{
    post_id: string;
    post_created_at: Date | string;
    author_person_id: string;
    author_first_name: string;
    author_last_name: string | null;
    id: string;
    kind: "IMAGE" | "FILE";
    filename: string;
    content_type: string;
    byte_size: number;
    photo_key: string;
    width: number | null;
    height: number | null;
  }>(
    `select p.id as post_id, p.created_at as post_created_at, p.author_person_id,
            a.first_name as author_first_name, a.last_name as author_last_name,
            att.id, att.kind, att.filename, att.content_type, att.byte_size, att.photo_key, att.width, att.height
       from group_post_attachments att
       join group_posts p on p.id = att.post_id
       join persons_resolved a on a.id = p.author_person_id
      where p.group_id = $1 and p.deleted_at is null
      order by p.created_at desc, att.position
      limit $2`,
    [id, limit]
  );

  const files: GroupFileDto[] = rows.map((row) => {
    const isImage = row.kind === "IMAGE";
    const { thumbUrl, fullUrl } = isImage
      ? photoUrls(row.photo_key)
      : { thumbUrl: null, fullUrl: null };
    return {
      postId: row.post_id,
      postCreatedAt: new Date(row.post_created_at).toISOString(),
      authorPersonId: row.author_person_id,
      authorName: fullName({ firstName: row.author_first_name, lastName: row.author_last_name }),
      attachment: {
        id: row.id,
        kind: row.kind,
        filename: row.filename,
        contentType: row.content_type,
        byteSize: row.byte_size,
        thumbUrl,
        fullUrl,
        width: row.width,
        height: row.height,
        downloadUrl: isImage ? null : groupAttachmentFileUrl(row.photo_key),
      },
    };
  });
  return c.json({ files });
});

routes.get("/:id/events", async (c) => {
  const caller = c.get("caller");
  const db = c.get("db");
  const organizationId = requireOrganizationId(c);
  const id = uuidSchema.parse(c.req.param("id"));

  const group = await loadGroupRow(db, id, organizationId);
  const access = await loadAccess(db, caller, group);
  assertCanReadGroupContent(access);

  const { rows } = await db.query<GroupPostRow>(
    `${GROUP_POST_SELECT}
      -- Cancelled events are listed too: the page shows what was cancelled,
      -- with its RSVP side removed (see the client's EventBlock).
      where p.group_id = $2 and p.kind = 'EVENT'
      order by (select ge2.event_date from group_events ge2 where ge2.post_id = p.id) desc
      limit 200`,
    [caller.appUserId, id]
  );

  const events = rows.map((row) => toGroupPostDto(row, access, caller.personId));
  return c.json({ events });
});

/** The group's sign-ups, for the Sign-ups tab: newest first, deleted ones left out. */
routes.get("/:id/signups", async (c) => {
  const caller = c.get("caller");
  const db = c.get("db");
  const organizationId = requireOrganizationId(c);
  const id = uuidSchema.parse(c.req.param("id"));

  const group = await loadGroupRow(db, id, organizationId);
  const access = await loadAccess(db, caller, group);
  assertCanReadGroupContent(access);

  const { rows } = await db.query<GroupPostRow>(
    `${GROUP_POST_SELECT}
      where p.group_id = $2 and p.kind = 'SIGNUP' and p.deleted_at is null
      order by p.created_at desc
      limit 200`,
    [caller.appUserId, id]
  );

  const signups = rows.map((row) => toGroupPostDto(row, access, caller.personId));
  return c.json({ signups });
});

/** Appends attachments to a post, numbering them from `startPosition`. */
async function insertAttachments(
  tx: Queryable,
  postId: string,
  attachments: GroupPostAttachment[],
  startPosition: number
): Promise<void> {
  if (attachments.length === 0) return;
  await tx.query(
    `insert into group_post_attachments
       (post_id, photo_key, kind, filename, content_type, byte_size, width, height, email_copy,
        position)
     select $1, key, kind, filename, content_type, byte_size, width, height, email_copy,
            position - 1 + $9
       from unnest($2::text[], $3::text[], $4::text[], $5::text[], $6::int[], $7::int[], $8::int[],
                   $10::boolean[])
            with ordinality as t(key, kind, filename, content_type, byte_size, width, height,
                                 email_copy, position)`,
    [
      postId,
      attachments.map((a) => a.photoKey),
      attachments.map((a) => a.kind),
      attachments.map((a) => a.filename),
      attachments.map((a) => a.contentType),
      attachments.map((a) => a.byteSize),
      attachments.map((a) => a.width ?? null),
      attachments.map((a) => a.height ?? null),
      startPosition,
      // Only an image has one; a FILE claiming a copy is simply not believed.
      attachments.map((a) => a.kind === "IMAGE" && (a.emailCopy ?? false)),
    ]
  );
}

/** Removes the stored files behind attachment rows that have already been deleted. */
async function purgeAttachmentFiles(
  attachments: { photo_key: string; kind: "IMAGE" | "FILE" }[]
): Promise<void> {
  for (const attachment of attachments) {
    if (attachment.kind === "IMAGE") await deletePhoto(attachment.photo_key);
    else await deleteGroupAttachmentFile(attachment.photo_key);
  }
}

/** Every attached key must be one this caller uploaded via POST /uploads/group-attachment. */
function assertAttachmentsBelongToCaller(
  organizationId: string,
  personId: string,
  photoKey: string
): void {
  const prefix = groupAttachmentPrefix(organizationId, personId);
  if (!photoKey.startsWith(prefix)) {
    throw new HTTPException(400, { message: "That attachment does not belong to this post" });
  }
}

/** A sign-up's recipient has to be somebody in the caller's own parish. */
async function assertPersonInOrganization(
  q: Queryable,
  personId: string,
  organizationId: string
): Promise<void> {
  const found = await one<{ id: string }>(
    q,
    "select id from persons where id = $1 and organization_id = $2 and deleted_at is null",
    [personId, organizationId]
  );
  if (!found) throw new HTTPException(400, { message: "That person is not in this directory" });
}

routes.post("/:id/posts", async (c) => {
  const caller = c.get("caller");
  const db = c.get("db");
  const organizationId = requireOrganizationId(c);
  const id = uuidSchema.parse(c.req.param("id"));
  const payload = groupPostCreateSchema.parse(await c.req.json());

  if (!caller.personId)
    throw new HTTPException(400, { message: "Your own directory record is missing" });

  const group = await loadGroupRow(db, id, organizationId);
  const access = await loadAccess(db, caller, group);

  if (payload.parentPostId) {
    assertCanReply(access);
    await assertValidReplyParent(db, id, payload.parentPostId);
  } else {
    assertCanPost(access);
  }

  for (const attachment of payload.attachments) {
    assertAttachmentsBelongToCaller(organizationId, caller.personId, attachment.photoKey);
  }
  await assertMentionsAreMembers(db, id, payload.mentionedAppUserIds);
  if (payload.kind === "SIGNUP" && payload.signup?.recipientPersonId) {
    await assertPersonInOrganization(db, payload.signup.recipientPersonId, organizationId);
  }
  if (payload.sendToFriends) await assertCanSendToFriends(db, caller, organizationId);

  let notifiedPost: string[] = [];
  let notifiedMention: string[] = [];

  const postId = await db.transaction(async (tx) => {
    const created = await one<{ id: string }>(
      tx,
      `insert into group_posts (group_id, author_person_id, parent_post_id, kind, body, mentions_everyone)
       values ($1, $2, $3, $4, $5, $6)
       returning id`,
      [
        id,
        caller.personId,
        payload.parentPostId ?? null,
        payload.kind,
        payload.body ?? null,
        payload.mentionsEveryone,
      ]
    );
    if (!created) throw new HTTPException(500, { message: "Could not create that post" });

    if (payload.kind === "EVENT" && payload.event) {
      // The share token is a ULID: 26 characters of uppercase Crockford
      // base32, which survives being printed on a flyer and typed back in,
      // and packs into a QR code more densely than mixed case. Set once here
      // and never again (see V30__event_share_and_public_rsvp.sql).
      await tx.query(
        `insert into group_events
           (post_id, title, description, event_date, start_time, end_time, location,
            share_token, public_rsvp_enabled)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
        [
          created.id,
          payload.event.eventTitle,
          payload.event.eventDescription,
          payload.event.eventDate,
          payload.event.startTime ?? null,
          payload.event.endTime ?? null,
          payload.event.location,
          ulid(),
          payload.event.publicRsvpEnabled ?? false,
        ]
      );
    }

    if (payload.kind === "POLL" && payload.poll) {
      await tx.query(
        "insert into group_polls (post_id, question, allows_multiple) values ($1, $2, $3)",
        [created.id, payload.poll.question, payload.poll.allowsMultiple]
      );
      await tx.query(
        `insert into group_poll_options (post_id, label, position)
         select $1, label, position - 1
           from unnest($2::text[]) with ordinality as t(label, position)`,
        [created.id, payload.poll.options]
      );
    }

    if (payload.kind === "SIGNUP" && payload.signup) {
      // A ULID share token, set once and never rotated -- as for an event.
      await insertSignup(tx, created.id, payload.signup, ulid());
    }

    await insertAttachments(tx, created.id, payload.attachments, 0);

    if (payload.mentionedAppUserIds.length > 0) {
      await tx.query(
        `insert into group_post_mentions (post_id, app_user_id)
         select $1, u from unnest($2::uuid[]) as u`,
        [created.id, payload.mentionedAppUserIds]
      );
    }

    notifiedPost = await fanOutGroupPost(tx, {
      groupId: id,
      groupPostId: created.id,
      organizationId,
      actingAppUserId: caller.appUserId,
      mentionedAppUserIds: payload.mentionedAppUserIds,
      everyone: payload.mentionsEveryone,
    });
    notifiedMention = await fanOutGroupMention(tx, {
      groupId: id,
      groupPostId: created.id,
      organizationId,
      actingAppUserId: caller.appUserId,
      mentionedAppUserIds: payload.mentionedAppUserIds,
      everyone: payload.mentionsEveryone,
    });

    if (payload.sendToFriends) {
      await queueFriendEmail(tx, {
        organizationId,
        groupPostId: created.id,
        createdByPersonId: caller.personId,
        delayMs: FRIEND_EMAIL_GRACE_MS,
      });
    }

    // Their message is here; "typing" ends now rather than after the window.
    await clearTyping(tx, id, caller.appUserId);

    return created.id;
  });

  await pushGroupActivity(
    db,
    [...notifiedPost, ...notifiedMention],
    group.title,
    id,
    "post",
    postId
  );

  const row = await loadGroupPostRow(db, caller.appUserId, postId, id);
  return c.json(toGroupPostDto(row!, access, caller.personId), 201);
});

routes.patch("/:id/posts/:postId", async (c) => {
  const caller = c.get("caller");
  const db = c.get("db");
  const organizationId = requireOrganizationId(c);
  const id = uuidSchema.parse(c.req.param("id"));
  const postId = uuidSchema.parse(c.req.param("postId"));
  const payload = groupPostUpdateSchema.parse(await c.req.json());

  const group = await loadGroupRow(db, id, organizationId);
  const access = await loadAccess(db, caller, group);
  const row = await loadGroupPostRow(db, caller.appUserId, postId, id);
  if (!row) throw new HTTPException(404, { message: "Post not found" });
  if (row.deleted_at) throw new HTTPException(409, { message: "That post has been deleted" });
  if (row.author_person_id !== caller.personId) {
    throw new HTTPException(403, { message: "You can only edit your own posts" });
  }
  // Changing an option under somebody's vote would change what they voted for.
  if (row.kind === "POLL") throw new HTTPException(400, { message: "A poll cannot be edited" });

  if (payload.mentionedAppUserIds) {
    await assertMentionsAreMembers(db, id, payload.mentionedAppUserIds);
  }

  const removeIds = payload.removeAttachmentIds ?? [];
  const addAttachments = payload.addAttachments ?? [];
  const changesAttachments = removeIds.length > 0 || addAttachments.length > 0;
  let removedAttachments: { photo_key: string; kind: "IMAGE" | "FILE" }[] = [];

  if (row.kind === "MESSAGE") {
    const { rows: current } = await db.query<{ id: string }>(
      "select id from group_post_attachments where post_id = $1",
      [postId]
    );
    const currentIds = new Set(current.map((a) => a.id));
    if (!removeIds.every((attachmentId) => currentIds.has(attachmentId))) {
      throw new HTTPException(400, { message: "That attachment is not on this post" });
    }
    for (const attachment of addAttachments) {
      assertAttachmentsBelongToCaller(organizationId, caller.personId, attachment.photoKey);
    }
    const remaining = currentIds.size - new Set(removeIds).size + addAttachments.length;
    if (remaining > GROUP_POST_MAX_ATTACHMENTS) {
      throw new HTTPException(400, {
        message: `A message can have at most ${GROUP_POST_MAX_ATTACHMENTS} attachments`,
      });
    }
    const resultingBody = payload.body !== undefined ? payload.body : row.body;
    if (!resultingBody && remaining === 0) {
      throw new HTTPException(400, { message: "Say something, or attach a picture or file" });
    }
  } else if (changesAttachments) {
    throw new HTTPException(400, { message: "An event cannot have attachments" });
  }
  if (payload.signup && row.kind === "SIGNUP" && payload.signup.recipientPersonId) {
    await assertPersonInOrganization(db, payload.signup.recipientPersonId, organizationId);
  }

  let notifiedMention: string[] = [];

  await db.transaction(async (tx) => {
    if (payload.body !== undefined || changesAttachments) {
      await tx.query("update group_posts set body = $2, edited_at = now() where id = $1", [
        postId,
        payload.body !== undefined ? payload.body : row.body,
      ]);
    }
    if (removeIds.length > 0) {
      const { rows } = await tx.query<{ photo_key: string; kind: "IMAGE" | "FILE" }>(
        `delete from group_post_attachments
          where post_id = $1 and id = any($2::uuid[])
          returning photo_key, kind`,
        [postId, removeIds]
      );
      removedAttachments = rows;
    }
    if (addAttachments.length > 0) {
      const { rows } = await tx.query<{ next: number }>(
        "select coalesce(max(position) + 1, 0) as next from group_post_attachments where post_id = $1",
        [postId]
      );
      await insertAttachments(tx, postId, addAttachments, Number(rows[0]?.next ?? 0));
    }
    if (payload.event && row.kind === "EVENT") {
      // Never the share token: a printed flyer has to keep working. An
      // absent publicRsvpEnabled leaves the flag as it was.
      await tx.query(
        `update group_events
            set title = $2, description = $3, event_date = $4, start_time = $5, end_time = $6,
                location = $7, public_rsvp_enabled = coalesce($8, public_rsvp_enabled)
          where post_id = $1`,
        [
          postId,
          payload.event.eventTitle,
          payload.event.eventDescription,
          payload.event.eventDate,
          payload.event.startTime ?? null,
          payload.event.endTime ?? null,
          payload.event.location,
          payload.event.publicRsvpEnabled ?? null,
        ]
      );
      await tx.query("update group_posts set edited_at = now() where id = $1", [postId]);
    }

    if (payload.signup && row.kind === "SIGNUP") {
      // Never the share token: a printed flyer has to keep working.
      await updateSignup(tx, postId, payload.signup);
      await tx.query("update group_posts set edited_at = now() where id = $1", [postId]);
    }

    /*
     * Mentions are reconciled against what the edited text now says. Only the
     * *newly* mentioned are notified -- someone already mentioned has had their
     * notification, and an edit that merely fixes a typo must not ring them
     * again. `edited_at` is not touched here: the client always sends the body
     * alongside, and that is what marks the post edited.
     */
    if (payload.mentionedAppUserIds !== undefined) {
      const wanted = payload.mentionedAppUserIds;
      const { rows: before } = await tx.query<{ app_user_id: string }>(
        "select app_user_id from group_post_mentions where post_id = $1",
        [postId]
      );
      const had = new Set(before.map((r) => r.app_user_id));
      const added = wanted.filter((u) => !had.has(u));

      // `<> all('{}')` is true, so an empty list correctly removes every mention.
      await tx.query(
        "delete from group_post_mentions where post_id = $1 and app_user_id <> all($2::uuid[])",
        [postId, wanted]
      );

      if (added.length > 0) {
        await tx.query(
          `insert into group_post_mentions (post_id, app_user_id)
           select $1, u from unnest($2::uuid[]) as u
           on conflict do nothing`,
          [postId, added]
        );
        // The more specific notification wins (see group-notifications.ts): an
        // unread "new post" for someone this edit now mentions is retracted so
        // they get one notification about the post, not two.
        await tx.query(
          `delete from notifications
            where group_post_id = $1 and type = 'GROUP_POST'
              and app_user_id = any($2::uuid[]) and read_at is null`,
          [postId, added]
        );
        notifiedMention = await fanOutGroupMention(tx, {
          groupId: id,
          groupPostId: postId,
          organizationId,
          actingAppUserId: caller.appUserId,
          mentionedAppUserIds: added,
          everyone: false,
        });
      }
    }

    /*
     * @everyone follows the same rule: only turning it on notifies, and only
     * those not already told about this post by a mention -- the unique index
     * behind `on conflict do nothing` sees to that. Every unread "new post" is
     * retracted, since everyone now has (or already had) the mention instead.
     */
    if (
      payload.mentionsEveryone !== undefined &&
      payload.mentionsEveryone !== row.mentions_everyone
    ) {
      await tx.query("update group_posts set mentions_everyone = $2 where id = $1", [
        postId,
        payload.mentionsEveryone,
      ]);
      if (payload.mentionsEveryone) {
        await tx.query(
          `delete from notifications
            where group_post_id = $1 and type = 'GROUP_POST' and read_at is null`,
          [postId]
        );
        const notifiedEveryone = await fanOutGroupMention(tx, {
          groupId: id,
          groupPostId: postId,
          organizationId,
          actingAppUserId: caller.appUserId,
          mentionedAppUserIds: [],
          everyone: true,
        });
        notifiedMention = [...new Set([...notifiedMention, ...notifiedEveryone])];
      }
    }
  });

  await purgeAttachmentFiles(removedAttachments);

  await pushGroupActivity(db, notifiedMention, group.title, id, "post", postId);

  if (payload.event && row.kind === "EVENT") {
    const notified = await fanOutGroupEventChange(db, {
      groupId: id,
      groupPostId: postId,
      organizationId,
      actingAppUserId: caller.appUserId,
    });
    await pushGroupActivity(db, notified, group.title, id, "event-change", postId);
  }

  const updated = await loadGroupPostRow(db, caller.appUserId, postId, id);
  return c.json(toGroupPostDto(updated!, access, caller.personId));
});

routes.delete("/:id/posts/:postId", async (c) => {
  const caller = c.get("caller");
  const db = c.get("db");
  const organizationId = requireOrganizationId(c);
  const id = uuidSchema.parse(c.req.param("id"));
  const postId = uuidSchema.parse(c.req.param("postId"));

  const group = await loadGroupRow(db, id, organizationId);
  const access = await loadAccess(db, caller, group);
  const row = await loadGroupPostRow(db, caller.appUserId, postId, id);
  if (!row) throw new HTTPException(404, { message: "Post not found" });
  if (row.deleted_at) return c.body(null, 204);

  const isMine = row.author_person_id === caller.personId;
  if (!isMine && !access.canModerate) {
    throw new HTTPException(403, { message: "That post is not yours to remove" });
  }

  // Attachments are purged immediately, not held for the 5-year retention
  // sweep -- the tombstone says "message deleted", and a still-live file URL
  // behind that text would make the delete a lie. Collected before the
  // update since nothing downstream needs these rows once the post itself is
  // gone from view.
  const { rows: attachments } = await db.query<{ photo_key: string; kind: "IMAGE" | "FILE" }>(
    "select photo_key, kind from group_post_attachments where post_id = $1",
    [postId]
  );

  await db.query(
    "update group_posts set deleted_at = now(), deleted_by_person_id = $2 where id = $1",
    [postId, caller.personId]
  );
  await db.query("delete from group_post_attachments where post_id = $1", [postId]);
  await purgeAttachmentFiles(attachments);

  if (!isMine) {
    await audit(db, caller, {
      action: "group.post.adminDelete",
      entityType: "groupPost",
      entityId: postId,
      changes: { groupId: id, authorPersonId: row.author_person_id },
    });
  }

  return c.body(null, 204);
});

/**
 * Un-cancel an event. Only by the person who posted it, and only if they were
 * the one who cancelled it: an admin who removed it for moderation reasons is a
 * decision its author cannot quietly undo. Everything the event had -- its
 * details and its RSVPs -- was kept while it was cancelled (see
 * toGroupPostDto), so this only clears the cancellation. Not audited: it is the
 * author's own event, like cancelling it is.
 */
routes.post("/:id/posts/:postId/restore", async (c) => {
  const caller = c.get("caller");
  const db = c.get("db");
  const organizationId = requireOrganizationId(c);
  const id = uuidSchema.parse(c.req.param("id"));
  const postId = uuidSchema.parse(c.req.param("postId"));

  const group = await loadGroupRow(db, id, organizationId);
  const access = await loadAccess(db, caller, group);
  assertCanReadGroup(access);
  assertCanReadGroupContent(access);
  // An archived group is read-only, and that includes un-cancelling.
  if (group.archived_at) throw new HTTPException(409, { message: "This group is archived" });

  const row = await loadGroupPostRow(db, caller.appUserId, postId, id);
  if (row?.kind !== "EVENT") throw new HTTPException(404, { message: "Event not found" });
  if (!row.deleted_at) throw new HTTPException(409, { message: "That event is not cancelled" });
  if (row.author_person_id !== caller.personId || row.deleted_by_self !== true) {
    throw new HTTPException(403, {
      message: "Only the person who cancelled this event can restore it",
    });
  }

  await db.query(
    "update group_posts set deleted_at = null, deleted_by_person_id = null where id = $1",
    [postId]
  );

  const updated = await loadGroupPostRow(db, caller.appUserId, postId, id);
  return c.json(toGroupPostDto(updated!, access, caller.personId));
});

/**
 * Answering an event -- for yourself, or, with `personId`, for someone else:
 * anyone may answer for their own family, and the event's author, a group
 * admin or a parish admin for anyone in the parish (see resolveAnswerFor).
 */
routes.put("/:id/posts/:postId/rsvp", async (c) => {
  const caller = c.get("caller");
  const db = c.get("db");
  const organizationId = requireOrganizationId(c);
  const id = uuidSchema.parse(c.req.param("id"));
  const postId = uuidSchema.parse(c.req.param("postId"));
  const payload = groupRsvpSchema.parse(await c.req.json());

  const group = await loadGroupRow(db, id, organizationId);
  const access = await loadAccess(db, caller, group);
  assertCanReadGroupContent(access);

  const row = await loadGroupPostRow(db, caller.appUserId, postId, id);
  if (row?.kind !== "EVENT") throw new HTTPException(404, { message: "Event not found" });
  // A cancelled event keeps its details so people can see what was cancelled,
  // but nobody can RSVP to it any more.
  if (row.deleted_at) throw new HTTPException(409, { message: "That event was cancelled" });

  const personId = await resolveAnswerFor(
    db,
    caller,
    organizationId,
    payload.personId,
    canManagePublicRsvps(row, access, caller.personId)
  );

  await db.query(
    `insert into group_event_rsvps (post_id, person_id, responded_by_app_user_id, response, guest_count)
     values ($1, $2, $3, $4, $5)
     on conflict (post_id, person_id) do update
       set response = excluded.response, guest_count = excluded.guest_count,
           responded_by_app_user_id = excluded.responded_by_app_user_id, updated_at = now()`,
    [postId, personId, caller.appUserId, payload.response, payload.guestCount]
  );

  const updated = await loadGroupPostRow(db, caller.appUserId, postId, id);
  return c.json(toGroupPostDto(updated!, access, caller.personId));
});

/**
 * Taking back an RSVP -- your own, or with `?personId=` someone you may answer
 * for. Having none already is fine -- the end state is the same.
 */
routes.delete("/:id/posts/:postId/rsvp", async (c) => {
  const caller = c.get("caller");
  const db = c.get("db");
  const organizationId = requireOrganizationId(c);
  const id = uuidSchema.parse(c.req.param("id"));
  const postId = uuidSchema.parse(c.req.param("postId"));
  const requested = c.req.query("personId");
  const forPersonId = requested ? uuidSchema.parse(requested) : undefined;

  const group = await loadGroupRow(db, id, organizationId);
  const access = await loadAccess(db, caller, group);
  assertCanReadGroupContent(access);

  const row = await loadGroupPostRow(db, caller.appUserId, postId, id);
  if (row?.kind !== "EVENT") throw new HTTPException(404, { message: "Event not found" });
  if (row.deleted_at) throw new HTTPException(409, { message: "That event was cancelled" });

  const personId = await resolveAnswerFor(
    db,
    caller,
    organizationId,
    forPersonId,
    canManagePublicRsvps(row, access, caller.personId)
  );

  await db.query("delete from group_event_rsvps where post_id = $1 and person_id = $2", [
    postId,
    personId,
  ]);

  const updated = await loadGroupPostRow(db, caller.appUserId, postId, id);
  return c.json(toGroupPostDto(updated!, access, caller.personId));
});

/**
 * Casting, changing or taking back a vote. The body is the caller's whole
 * ballot, which replaces whatever they had in one transaction -- that is what
 * holds a single-choice poll to one vote each (see V31__group_polls.sql).
 * Any member may vote, whatever the group restricts to its admins; that rules
 * out an archived group and a parish admin looking into a group they are not in.
 */
routes.put("/:id/posts/:postId/vote", async (c) => {
  const caller = c.get("caller");
  const db = c.get("db");
  const organizationId = requireOrganizationId(c);
  const id = uuidSchema.parse(c.req.param("id"));
  const postId = uuidSchema.parse(c.req.param("postId"));
  const payload = groupPollVoteSchema.parse(await c.req.json());

  const group = await loadGroupRow(db, id, organizationId);
  const access = await loadAccess(db, caller, group);
  assertCanReadGroupContent(access);
  assertCanParticipate(access);

  const row = await loadGroupPostRow(db, caller.appUserId, postId, id);
  if (row?.kind !== "POLL") throw new HTTPException(404, { message: "Poll not found" });
  if (row.deleted_at) throw new HTTPException(409, { message: "That poll was deleted" });

  const optionIds = [...new Set(payload.optionIds)];
  const onPoll = new Set(row.poll_options.map((option) => option.id));
  if (!optionIds.every((optionId) => onPoll.has(optionId))) {
    throw new HTTPException(400, { message: "That option is not on this poll" });
  }
  if (optionIds.length > 1 && !row.poll_allows_multiple) {
    throw new HTTPException(400, { message: "This poll takes only one choice" });
  }

  await db.transaction(async (tx) => {
    await tx.query("delete from group_poll_votes where post_id = $1 and app_user_id = $2", [
      postId,
      caller.appUserId,
    ]);
    if (optionIds.length > 0) {
      await tx.query(
        `insert into group_poll_votes (post_id, option_id, app_user_id)
         select $1, o, $3 from unnest($2::uuid[]) as o`,
        [postId, optionIds, caller.appUserId]
      );
    }
  });

  const updated = await loadGroupPostRow(db, caller.appUserId, postId, id);
  return c.json(toGroupPostDto(updated!, access, caller.personId));
});

/**
 * The full RSVP roster, names and guest counts included -- what the post's
 * own `rsvpCounts` can't say, since that's a headcount only. Gated exactly
 * like the RSVP write above: same group content access, same "is this
 * actually an event" check.
 *
 * `publicRsvps` are the strangers who answered through the share page. Their
 * addresses go only to the event's author and the group's moderators.
 */
routes.get("/:id/posts/:postId/rsvps", async (c) => {
  const caller = c.get("caller");
  const db = c.get("db");
  const organizationId = requireOrganizationId(c);
  const id = uuidSchema.parse(c.req.param("id"));
  const postId = uuidSchema.parse(c.req.param("postId"));

  const group = await loadGroupRow(db, id, organizationId);
  const access = await loadAccess(db, caller, group);
  assertCanReadGroupContent(access);

  const row = await loadGroupPostRow(db, caller.appUserId, postId, id);
  if (row?.kind !== "EVENT") throw new HTTPException(404, { message: "Event not found" });

  const rsvps = await loadGroupEventRsvps(db, postId);
  const publicRsvps = await loadPublicEventRsvps(db, postId);
  const showEmail = canManagePublicRsvps(row, access, caller.personId);
  return c.json({
    rsvps: rsvps.map(toGroupRsvpDto),
    publicRsvps: publicRsvps.map((r) => toPublicEventRsvpDto(r, showEmail)),
    // Whether the caller may see addresses and remove a public RSVP -- what
    // the roster's delete buttons render off, rather than guessing from them.
    canManagePublicRsvps: showEmail,
  });
});

/** The event's author, or anyone who can moderate the group. */
function canManagePublicRsvps(
  row: GroupPostRow,
  access: GroupAccess,
  callerPersonId: string | null
): boolean {
  return (callerPersonId !== null && row.author_person_id === callerPersonId) || access.canModerate;
}

/**
 * Takes a public RSVP off an event -- the organizer's answer to a bogus one.
 * Not optional: without it, a single spam row on a printed event would be
 * permanent. Audited, since the person it removes has no account to notice.
 */
routes.delete("/:id/posts/:postId/public-rsvps/:rsvpId", async (c) => {
  const caller = c.get("caller");
  const db = c.get("db");
  const organizationId = requireOrganizationId(c);
  const id = uuidSchema.parse(c.req.param("id"));
  const postId = uuidSchema.parse(c.req.param("postId"));
  const rsvpId = uuidSchema.parse(c.req.param("rsvpId"));

  const group = await loadGroupRow(db, id, organizationId);
  const access = await loadAccess(db, caller, group);
  assertCanReadGroupContent(access);

  const row = await loadGroupPostRow(db, caller.appUserId, postId, id);
  if (row?.kind !== "EVENT") throw new HTTPException(404, { message: "Event not found" });
  if (!canManagePublicRsvps(row, access, caller.personId)) {
    throw new HTTPException(403, { message: "Only the organizer can remove that" });
  }

  const removed = await one<{ first_name: string; last_name: string; email: string }>(
    db,
    `delete from group_event_public_rsvps where id = $1 and post_id = $2
     returning first_name, last_name, email::text as email`,
    [rsvpId, postId]
  );
  if (!removed) throw new HTTPException(404, { message: "That RSVP is not on this event" });

  await audit(db, caller, {
    action: "group.publicRsvp.delete",
    entityType: "groupPost",
    entityId: postId,
    changes: {
      groupId: id,
      name: `${removed.first_name} ${removed.last_name}`,
      email: removed.email,
    },
  });

  return c.body(null, 204);
});

// ---------------------------------------------------------------------------
// Sign-up entries
// ---------------------------------------------------------------------------

/**
 * The checks every member's entry write shares: gated like a poll vote --
 * anyone who can react may sign up, which rules out an archived group and a
 * parish admin looking in on a group they are not in. Returns the post row.
 */
async function signupEntryContext(c: Context<AppEnv>) {
  const caller = c.get("caller");
  const db = c.get("db");
  const organizationId = requireOrganizationId(c);
  const id = uuidSchema.parse(c.req.param("id"));
  const postId = uuidSchema.parse(c.req.param("postId"));

  const group = await loadGroupRow(db, id, organizationId);
  const access = await loadAccess(db, caller, group);
  assertCanReadGroupContent(access);

  const row = await loadGroupPostRow(db, caller.appUserId, postId, id);
  if (row?.kind !== "SIGNUP") throw new HTTPException(404, { message: "Sign-up not found" });
  if (row.deleted_at) throw new HTTPException(409, { message: "That sign-up was deleted" });
  const canManage =
    (caller.personId !== null && row.author_person_id === caller.personId) || access.canModerate;
  return { caller, db, id, postId, organizationId, group, access, canManage };
}

/**
 * Whether the caller may write entries at all: any member, or -- so
 * a parish admin looking in can still fill in a sign-up for someone -- anyone
 * who can manage it, as long as the group is not archived.
 */
function assertCanWriteEntries(ctx: Awaited<ReturnType<typeof signupEntryContext>>): void {
  if (ctx.access.canParticipate) return;
  if (ctx.canManage && !ctx.group.archived_at) return;
  assertCanParticipate(ctx.access);
}

async function signupResponse(
  c: Context<AppEnv>,
  ctx: Awaited<ReturnType<typeof signupEntryContext>>
) {
  const updated = await loadGroupPostRow(ctx.db, ctx.caller.appUserId, ctx.postId, ctx.id);
  return c.json(toGroupPostDto(updated!, ctx.access, ctx.caller.personId));
}

routes.post("/:id/posts/:postId/signup/entries", async (c) => {
  const ctx = await signupEntryContext(c);
  assertCanWriteEntries(ctx);
  const payload = signupEntryCreateSchema.parse(await c.req.json());
  const personId = await resolveAnswerFor(
    ctx.db,
    ctx.caller,
    ctx.organizationId,
    payload.personId,
    ctx.canManage
  );

  await ctx.db.transaction(async (tx) => {
    const signup = await lockSignup(tx, ctx.postId);
    await createSignupEntry(tx, signup, payload, {
      personId,
      signedUpByAppUserId: ctx.caller.appUserId,
    });
  });
  return signupResponse(c, ctx);
});

routes.patch("/:id/posts/:postId/signup/entries/:entryId", async (c) => {
  const ctx = await signupEntryContext(c);
  assertCanWriteEntries(ctx);
  const entryId = uuidSchema.parse(c.req.param("entryId"));
  const payload = signupEntryUpdateSchema.parse(await c.req.json());

  await ctx.db.transaction(async (tx) => {
    const signup = await lockSignup(tx, ctx.postId);
    const entry = await loadEntry(tx, ctx.postId, entryId);
    // Whoever could have signed this person up may change it: themselves,
    // their family, or the organizer. A stranger's public entry is changed
    // only through its own edit link.
    if (entry.person_id === null) {
      throw new HTTPException(403, { message: "That entry can only be changed from its own link" });
    }
    await assertCanAnswerFor(tx, ctx.caller, ctx.organizationId, entry.person_id, ctx.canManage);
    await updateSignupEntry(tx, signup, entry, payload);
  });
  return signupResponse(c, ctx);
});

/**
 * Taking an entry off. Your own while the sign-up is open; the organizer or a
 * moderator any entry at any time -- a stranger's bogus entry on a printed
 * sign-up must not be permanent. Removing somebody else's is audited.
 */
routes.delete("/:id/posts/:postId/signup/entries/:entryId", async (c) => {
  const ctx = await signupEntryContext(c);
  const entryId = uuidSchema.parse(c.req.param("entryId"));

  await ctx.db.transaction(async (tx) => {
    const signup = await lockSignup(tx, ctx.postId);
    const entry = await loadEntry(tx, ctx.postId, entryId);
    const isMine = entry.person_id !== null && entry.person_id === ctx.caller.personId;
    const isFamily =
      !isMine &&
      entry.person_id !== null &&
      ctx.caller.familyId !== null &&
      (await one(
        tx,
        "select 1 from persons where id = $1 and family_id = $2 and deleted_at is null",
        [entry.person_id, ctx.caller.familyId]
      )) !== null;
    if (!isMine && !isFamily && !ctx.canManage) {
      throw new HTTPException(403, { message: "Only the organizer can remove that" });
    }
    if (!ctx.canManage && signup.closed) {
      throw new HTTPException(409, { message: "This sign-up is closed" });
    }
    await deleteSignupEntry(tx, entry);
    // Somebody else's entry, taken off by the organizer: on the record.
    if (!isMine && !isFamily) {
      await audit(tx, ctx.caller, {
        action: "group.signupEntry.delete",
        entityType: "groupPost",
        entityId: ctx.postId,
        changes: { groupId: ctx.id, entryId },
      });
    }
  });
  return signupResponse(c, ctx);
});

// ---------------------------------------------------------------------------
// Reactions
// ---------------------------------------------------------------------------

/**
 * The checks both reaction writes share, then the post's fresh DTO. The emoji
 * travels in the path (percent-encoded; Hono hands it back decoded) so that
 * adding and removing are the same resource under PUT and DELETE, each safe to
 * repeat: a double-tap or a retried request leaves the same state.
 */
async function reactionWrite(
  c: Context<AppEnv>,
  write: (ctx: {
    db: Queryable;
    groupId: string;
    postId: string;
    appUserId: string;
    emoji: string;
  }) => Promise<void>
) {
  const caller = c.get("caller");
  const db = c.get("db");
  const organizationId = requireOrganizationId(c);
  const id = uuidSchema.parse(c.req.param("id"));
  const postId = uuidSchema.parse(c.req.param("postId"));
  const parsedEmoji = reactionEmojiSchema.safeParse(c.req.param("emoji"));
  if (!parsedEmoji.success) throw new HTTPException(400, { message: "That is not a single emoji" });

  const group = await loadGroupRow(db, id, organizationId);
  const access = await loadAccess(db, caller, group);
  assertCanReadGroupContent(access);
  assertCanReact(access);

  const row = await loadGroupPostRow(db, caller.appUserId, postId, id);
  if (!row) throw new HTTPException(404, { message: "Post not found" });
  if (row.deleted_at) throw new HTTPException(409, { message: "That post was deleted" });

  await write({ db, groupId: id, postId, appUserId: caller.appUserId, emoji: parsedEmoji.data });

  const updated = await loadGroupPostRow(db, caller.appUserId, postId, id);
  return c.json(toGroupPostDto(updated!, access, caller.personId));
}

routes.put("/:id/posts/:postId/reactions/:emoji", (c) =>
  reactionWrite(c, async ({ db, groupId, postId, appUserId, emoji }) => {
    // The cap is on *different* emoji: adding to a pill that exists is always fine.
    const existing = await db.query<{ emoji: string }>(
      "select distinct emoji from group_post_reactions where post_id = $1",
      [postId]
    );
    const emojis = existing.rows.map((r) => r.emoji);
    if (!emojis.includes(emoji) && emojis.length >= REACTION_MAX_EMOJI) {
      throw new HTTPException(409, {
        message: `A post can have at most ${REACTION_MAX_EMOJI} different reactions`,
      });
    }
    const { rows: added } = await db.query(
      `insert into group_post_reactions (post_id, app_user_id, emoji)
       values ($1, $2, $3)
       on conflict do nothing
       returning post_id`,
      [postId, appUserId, emoji]
    );

    // Only a reaction that was not there before counts, so a repeated request
    // cannot send a thread twice.
    const caller = c.get("caller");
    if (added.length > 0 && caller.isSuperAdmin && isFeedbackEmoji(emoji)) {
      const outcome = await sendFeedbackThread(db, { groupId, postId, appUserId });
      if (outcome) {
        // Parish administrators read the audit log: say which message it was
        // sent from, and nothing about the session or what the thread says.
        await audit(db, caller, {
          action: "group.sendFeedback",
          entityType: "groupPost",
          entityId: postId,
          changes: { outcome },
        });
      }
    }
  })
);

routes.delete("/:id/posts/:postId/reactions/:emoji", (c) =>
  reactionWrite(c, async ({ db, postId, appUserId, emoji }) => {
    await db.query(
      "delete from group_post_reactions where post_id = $1 and app_user_id = $2 and emoji = $3",
      [postId, appUserId, emoji]
    );
  })
);

// ---------------------------------------------------------------------------
// Reporting
// ---------------------------------------------------------------------------

routes.post("/:id/posts/:postId/report", async (c) => {
  const caller = c.get("caller");
  const db = c.get("db");
  const organizationId = requireOrganizationId(c);
  const id = uuidSchema.parse(c.req.param("id"));
  const postId = uuidSchema.parse(c.req.param("postId"));
  const payload = groupPostReportSchema.parse(await c.req.json());

  const group = await loadGroupRow(db, id, organizationId);
  const access = await loadAccess(db, caller, group);
  assertCanReadGroupContent(access);

  const row = await loadGroupPostRow(db, caller.appUserId, postId, id);
  if (!row || row.deleted_at) throw new HTTPException(404, { message: "Post not found" });
  if (row.author_person_id === caller.personId) {
    throw new HTTPException(400, { message: "You cannot report your own post" });
  }

  // A message of only pictures or files has no text to quote, so name what was
  // attached; an empty excerpt would leave the moderation queue showing nothing.
  let excerpt: string;
  if (row.kind === "EVENT") {
    excerpt = `[Event] ${row.event_title ?? ""}`;
  } else if (row.kind === "POLL") {
    excerpt = `[Poll] ${row.poll_question ?? ""}`.slice(0, 280);
  } else if (row.kind === "SIGNUP") {
    excerpt = `[Sign-up] ${row.signup_title ?? ""}`.slice(0, 280);
  } else if (row.body) {
    excerpt = row.body.slice(0, 280);
  } else {
    const { rows: attached } = await db.query<{ filename: string }>(
      "select filename from group_post_attachments where post_id = $1 order by position",
      [postId]
    );
    excerpt = `[Attachment] ${attached.map((a) => a.filename).join(", ")}`.slice(0, 280);
  }

  const created = await one<{ id: string }>(
    db,
    `insert into group_post_reports
       (group_id, post_id, post_excerpt, reporter_app_user_id, reporter_person_id, reason)
     values ($1, $2, $3, $4, $5, $6)
     on conflict do nothing
     returning id`,
    [id, postId, excerpt, caller.appUserId, caller.personId, payload.reason]
  );
  if (!created) throw new HTTPException(409, { message: "You have already reported this post" });

  await audit(db, caller, {
    action: "group.post.report",
    entityType: "groupPost",
    entityId: postId,
    changes: { groupId: id },
  });

  const notified = await fanOutGroupPostReport(db, {
    groupId: id,
    groupPostId: postId,
    organizationId,
    reporterAppUserId: caller.appUserId,
  });
  await pushGroupActivity(db, notified, group.title, id, "report", postId);

  return c.body(null, 204);
});

interface ReportRow {
  id: string;
  group_id: string;
  group_title: string;
  post_id: string | null;
  post_excerpt: string;
  reporter_first_name: string | null;
  reporter_last_name: string | null;
  reason: string | null;
  status: GroupPostReportDto["status"];
  created_at: Date | string;
}

const REPORT_SELECT = `
  select r.id, r.group_id, g.title as group_title, r.post_id, r.post_excerpt,
         p.first_name as reporter_first_name, p.last_name as reporter_last_name,
         r.reason, r.status, r.created_at
    from group_post_reports r
    join groups g on g.id = r.group_id
    left join persons_resolved p on p.id = r.reporter_person_id
`;

function toReportDto(row: ReportRow): GroupPostReportDto {
  return {
    id: row.id,
    groupId: row.group_id,
    groupTitle: row.group_title,
    postId: row.post_id,
    postExcerpt: row.post_excerpt,
    reporterName:
      row.reporter_first_name !== null
        ? fullName({ firstName: row.reporter_first_name, lastName: row.reporter_last_name })
        : null,
    reason: row.reason,
    status: row.status,
    createdAt: new Date(row.created_at).toISOString(),
  };
}

routes.get("/:id/reports", async (c) => {
  const caller = c.get("caller");
  const db = c.get("db");
  const organizationId = requireOrganizationId(c);
  const id = uuidSchema.parse(c.req.param("id"));

  const group = await loadGroupRow(db, id, organizationId);
  const access = await loadAccess(db, caller, group);
  assertCanModerate(access);

  const { rows } = await db.query<ReportRow>(
    `${REPORT_SELECT} where r.group_id = $1 and r.status = 'PENDING' order by r.created_at`,
    [id]
  );
  return c.json({ reports: rows.map(toReportDto) });
});

/** Every open report parish-wide, for the admin-only moderation queue. */
routes.get("/reports", requireRole("ADMIN"), async (c) => {
  const db = c.get("db");
  const organizationId = requireOrganizationId(c);

  const { rows } = await db.query<ReportRow>(
    `${REPORT_SELECT} where g.organization_id = $1 and r.status = 'PENDING' order by r.created_at`,
    [organizationId]
  );
  return c.json({ reports: rows.map(toReportDto) });
});

routes.post("/:id/reports/:reportId/:decision{dismiss|delete}", async (c) => {
  const caller = c.get("caller");
  const db = c.get("db");
  const organizationId = requireOrganizationId(c);
  const id = uuidSchema.parse(c.req.param("id"));
  const reportId = uuidSchema.parse(c.req.param("reportId"));
  const deletePost = c.req.param("decision") === "delete";

  const group = await loadGroupRow(db, id, organizationId);
  const access = await loadAccess(db, caller, group);
  assertCanModerate(access);

  const report = await one<{ id: string; post_id: string | null; status: string }>(
    db,
    "select id, post_id, status from group_post_reports where id = $1 and group_id = $2",
    [reportId, id]
  );
  if (!report) throw new HTTPException(404, { message: "Report not found" });
  if (report.status !== "PENDING")
    throw new HTTPException(409, { message: "That report was already resolved" });

  await db.transaction(async (tx) => {
    if (deletePost && report.post_id) {
      await tx.query(
        "update group_posts set deleted_at = now(), deleted_by_person_id = $2 where id = $1 and deleted_at is null",
        [report.post_id, caller.personId]
      );
    }
    await tx.query(
      `update group_post_reports
          set status = $2, decided_at = now(), decided_by_person_id = $3
        where id = $1`,
      [reportId, deletePost ? "RESOLVED" : "DISMISSED", caller.personId]
    );
  });

  await audit(db, caller, {
    action: deletePost ? "group.post.resolveReport" : "group.post.dismissReport",
    entityType: "groupPost",
    entityId: report.post_id,
    changes: { groupId: id, reportId },
  });

  return c.body(null, 204);
});

// ---------------------------------------------------------------------------
// Push
// ---------------------------------------------------------------------------

/**
 * The push for group activity. The body is a count and the group's title, never
 * the message -- a Secret group's text must not reach a lock screen.
 *
 * Messages (`post`, which covers new posts and new mentions) share one tag,
 * "group-messages", so there is a single lock-screen notification for them and
 * each new one replaces it: its text and its link are always about the newest
 * message, and it says how many are unread in that group and, when other
 * groups have some too, in all of them. The other kinds keep one tag per group
 * ("group-{id}"), so a group's own notice replaces its own previous one without
 * displacing Prayer Requests' -- the reasoning PUSH_KINDS gives in
 * routes/prayer-requests.ts.
 *
 * With a `postId` the tap lands on that message, scrolled to and lit, exactly
 * where the bell entry for it goes (`messagePath`, shared with the bell and the
 * email), plus `from=push`. Landing on it shows it, and being seen is what
 * marks it read (useMarkReadWhenSeen in the SPA).
 */
async function pushGroupActivity(
  db: Queryable,
  notified: string[],
  groupTitle: string,
  groupId: string,
  kind: "post" | "join-request" | "report" | "event-change",
  postId: string | null = null
): Promise<void> {
  if (notified.length === 0) return;

  let url = `/groups/${groupId}`;
  if (postId) {
    const post = await one<{ parent_post_id: string | null; parent_kind: GroupPostKind | null }>(
      db,
      `select gp.parent_post_id, parent.kind as parent_kind
         from group_posts gp
         left join group_posts parent on parent.id = gp.parent_post_id
        where gp.id = $1`,
      [postId]
    );
    url = withArrival(
      messagePath(
        groupId,
        { id: postId, parentPostId: post?.parent_post_id ?? null },
        post?.parent_kind
      ),
      "push"
    );
  }

  if (kind === "post") {
    const counts = await unreadGroupMessageCounts(db, notified, groupId);
    const payloads = new Map<string, PushPayload>(
      notified.map((appUserId) => {
        const counted = counts.get(appUserId);
        // At least the message this push is about, even if it was read in the
        // moment between the insert and the count.
        const inGroup = Math.max(1, counted?.inGroup ?? 0);
        const total = Math.max(inGroup, counted?.total ?? 0);
        const here = `${inGroup} new message${inGroup === 1 ? "" : "s"} in ${groupTitle}`;
        return [
          appUserId,
          {
            title: "Groups",
            body: total > inGroup ? `${here} · ${total} unread total` : here,
            url,
            tag: "group-messages",
          },
        ];
      })
    );
    await sendToUsers(db, payloads);
    return;
  }

  const BODY: Record<Exclude<typeof kind, "post">, string> = {
    "join-request": `Someone wants to join ${groupTitle}`,
    report: `A post in ${groupTitle} was reported`,
    "event-change": `An event in ${groupTitle} changed`,
  };
  const payloads = new Map<string, PushPayload>(
    notified.map((appUserId) => [
      appUserId,
      { title: "Groups", body: BODY[kind], url, tag: `group-${groupId}` },
    ])
  );
  await sendToUsers(db, payloads);
}

export default routes;
