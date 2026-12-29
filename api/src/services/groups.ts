import { HTTPException } from "hono/http-exception";
import type { Caller } from "../auth";
import { one, type Queryable } from "../db";
import { photoUrls } from "../photos";
import {
  canConvertGroupVisibility,
  fullName,
  type GroupMemberRole,
  type GroupNotificationPref,
  type GroupRsvpResponse,
  type GroupVisibility,
  type PublicEventRsvpDto,
} from "../types";

/**
 * Groups: a second permission axis.
 *
 * Every other feature in this app asks one question -- "what can this role do
 * across the parish" (see services/access.ts). A group adds a second,
 * independent one -- "what can this account do *inside this one group*" -- and
 * the two combine rather than nest: a parish ADMIN is not automatically a
 * group admin, and being a group's creator does not touch their parish role at
 * all. `groupAccess` below is where the two are combined into one set of
 * capability flags, the same shape `canEditFamily` already is for families,
 * just wider.
 *
 * See requirements/groups.md for the product rules and
 * requirements/groups-plan.md for why each of these was decided the way it was.
 */

export interface GroupRow {
  id: string;
  organization_id: string;
  title: string;
  description: string | null;
  visibility: GroupVisibility;
  posting_restricted: boolean;
  invites_restricted: boolean;
  replies_restricted: boolean;
  reactions_restricted: boolean;
  parish_wide: boolean;
  archived_at: Date | string | null;
  created_by_person_id: string | null;
  created_at: Date | string;
  updated_at: Date | string;
}

export const GROUP_COLUMNS = `
  g.id, g.organization_id, g.title, g.description, g.visibility, g.posting_restricted, g.invites_restricted,
  g.replies_restricted, g.reactions_restricted, g.parish_wide, g.archived_at, g.created_by_person_id, g.created_at, g.updated_at
`;

export async function loadGroupRow(
  q: Queryable,
  groupId: string,
  organizationId: string
): Promise<GroupRow> {
  const row = await one<GroupRow>(
    q,
    `select ${GROUP_COLUMNS} from groups g where g.id = $1 and g.organization_id = $2`,
    [groupId, organizationId]
  );
  if (!row) throw new HTTPException(404, { message: "Group not found" });
  return row;
}

/**
 * A SQL boolean: has anyone *other than the caller* done anything in this group
 * since `lastRead` (null = the member has never opened it)? "Anything" is every
 * write a reader would want to come back for -- a post or reply, an edit, a
 * delete, an emoji reaction, a member or public RSVP, a poll vote. This is what
 * bolds a group's name in the list; `unreadCount` stays the narrower "new
 * posts" figure.
 *
 * Taking something back (un-reacting, withdrawing a vote or RSVP) is a hard
 * delete with no row left to date, so it does not count. Edits are attributed
 * to the post's author, deletes to `deleted_by_person_id`.
 *
 * The arguments are SQL expressions (column references or `$n` placeholders),
 * interpolated as-is -- never pass user input.
 */
export function unseenGroupActivitySql(
  groupId: string,
  lastRead: string,
  appUserId: string,
  personId: string
): string {
  const after = (col: string) => `(${lastRead} is null or ${col} > ${lastRead})`;
  return `(
    exists (
      select 1 from group_posts gp
       where gp.group_id = ${groupId}
         and (
           (${after("gp.created_at")} and gp.author_person_id is distinct from ${personId}::uuid)
           or (gp.edited_at is not null and ${after("gp.edited_at")}
               and gp.author_person_id is distinct from ${personId}::uuid)
           or (gp.deleted_at is not null and ${after("gp.deleted_at")}
               and gp.deleted_by_person_id is distinct from ${personId}::uuid)
         )
    )
    or exists (
      select 1 from group_post_reactions r join group_posts gp on gp.id = r.post_id
       where gp.group_id = ${groupId} and ${after("r.created_at")}
         and r.app_user_id is distinct from ${appUserId}::uuid
    )
    or exists (
      select 1 from group_event_rsvps r join group_posts gp on gp.id = r.post_id
       where gp.group_id = ${groupId} and ${after("r.updated_at")}
         and r.responded_by_app_user_id is distinct from ${appUserId}::uuid
    )
    or exists (
      select 1 from group_event_public_rsvps r join group_posts gp on gp.id = r.post_id
       where gp.group_id = ${groupId} and ${after("r.updated_at")}
    )
    or exists (
      select 1 from group_poll_votes v join group_posts gp on gp.id = v.post_id
       where gp.group_id = ${groupId} and ${after("v.created_at")}
         and v.app_user_id is distinct from ${appUserId}::uuid
    )
  )`;
}

export interface MembershipRow {
  role: GroupMemberRole;
  /** Null when the member follows their account-wide default. */
  notification_pref: GroupNotificationPref | null;
  last_read_at: Date | string | null;
}

export async function loadMembership(
  q: Queryable,
  groupId: string,
  appUserId: string | null
): Promise<MembershipRow | null> {
  if (!appUserId) return null;
  return one<MembershipRow>(
    q,
    `select role, notification_pref, last_read_at
       from group_members where group_id = $1 and app_user_id = $2`,
    [groupId, appUserId]
  );
}

export interface GroupAccess {
  /** The caller's own row, or null when they are not a member. */
  membership: MembershipRow | null;
  isMember: boolean;
  /**
   * `membership.role` when the caller is a member; a parish ADMIN or SUPER_ADMIN
   * who is not a member is treated as an ADMIN here too -- "admins and super
   * admins ... can also do anything group admins can"
   * (requirements/groups.md). This is the one place that combines the two
   * permission axes; nothing downstream re-derives it.
   */
  effectiveRole: GroupMemberRole | null;
  /**
   * True when a parish admin reaches a Private or Secret group they are not a
   * member of -- what the UI discloses and the route audits. False for Public
   * groups, whose content every parishioner can already see, even though
   * `effectiveRole` still comes from parish authority there.
   */
  viewingAsAdmin: boolean;
  /** Whether the group's existence/metadata is visible to this caller at all. */
  canRead: boolean;
  /** Whether messages, files, events and the member list are visible. */
  canReadContent: boolean;
  canPost: boolean;
  canReply: boolean;
  /**
   * Voting in polls and filling in sign-ups. Any member, whatever the group
   * restricts to its admins, but not a parish admin only looking in
   * (`viewingAsAdmin`): that view is read-only, and a vote would put their name
   * in front of a group that never admitted them.
   */
  canParticipate: boolean;
  /** Emoji reactions: as `canParticipate`, unless the group keeps them to its admins. */
  canReact: boolean;
  canInvite: boolean;
  /** Group-admin powers: delete any post, remove members, restrict, promote, archive. */
  canModerate: boolean;
  /** Legal visibility targets from here, or an empty list if the caller cannot convert. */
  canConvertTo: GroupVisibility[];
  /** Hard delete. Parish-admin only, regardless of group role -- see loadGroupRow. */
  canDelete: boolean;
  canRequestToJoin: boolean;
  /** Nobody leaves a parish-wide group. */
  canLeave: boolean;
  /** Nobody is removed from a parish-wide group. */
  canRemoveMembers: boolean;
}

export function groupAccess(
  caller: Caller,
  group: GroupRow,
  membership: MembershipRow | null
): GroupAccess {
  const isMember = membership !== null;
  const viewingAsAdmin = !isMember && caller.isAdmin && group.visibility !== "PUBLIC";
  const effectiveRole: GroupMemberRole | null =
    membership?.role ?? (caller.isAdmin ? "ADMIN" : null);
  const isAdminRole = effectiveRole === "ADMIN";
  const isArchived = group.archived_at !== null;

  const canRead = group.visibility !== "SECRET" || isMember || caller.isAdmin;
  const canReadContent = group.visibility === "PUBLIC" || isMember || caller.isAdmin;

  const canPost =
    !isArchived &&
    canReadContent &&
    (isAdminRole || (effectiveRole === "MEMBER" && !group.posting_restricted));
  const canReply =
    !isArchived &&
    canReadContent &&
    (isAdminRole || (effectiveRole === "MEMBER" && !group.replies_restricted));
  const canParticipate = !isArchived && canReadContent && effectiveRole !== null && !viewingAsAdmin;
  // Everyone in a parish-wide group is already in, so there is no one to add.
  const canInvite =
    !isArchived &&
    !group.parish_wide &&
    canReadContent &&
    (isAdminRole || (effectiveRole === "MEMBER" && !group.invites_restricted));

  return {
    membership,
    isMember,
    effectiveRole,
    viewingAsAdmin,
    canRead,
    canReadContent,
    canPost,
    canReply,
    canParticipate,
    canReact: canParticipate && (isAdminRole || !group.reactions_restricted),
    canInvite,
    canModerate: isAdminRole,
    // A parish-wide group stays public for as long as it is parish wide.
    canConvertTo:
      isAdminRole && !group.parish_wide ? [...GROUP_VISIBILITY_TARGETS[group.visibility]] : [],
    canDelete: caller.isAdmin,
    canRequestToJoin:
      !isMember &&
      !isArchived &&
      !group.parish_wide &&
      group.visibility === "PRIVATE" &&
      caller.personId !== null,
    canLeave: isMember && !group.parish_wide,
    canRemoveMembers: isAdminRole && !group.parish_wide,
  };
}

/** Re-exported shape of the legal-conversion table, for `canConvertTo` above. */
const GROUP_VISIBILITY_TARGETS: Record<GroupVisibility, GroupVisibility[]> = {
  PUBLIC: ["PRIVATE", "SECRET"],
  PRIVATE: ["SECRET"],
  SECRET: ["PRIVATE"],
};

export function assertCanReadGroup(access: GroupAccess): void {
  // 404, not 403: a Secret group's existence is itself the thing being hidden
  // from a non-member, so a 403 ("exists, but you may not see it") would leak
  // exactly what the visibility rule withholds.
  if (!access.canRead) throw new HTTPException(404, { message: "Group not found" });
}

export function assertCanReadGroupContent(access: GroupAccess): void {
  if (!access.canReadContent) {
    throw new HTTPException(403, { message: "Only members of this group can see this" });
  }
}

export function assertCanPost(access: GroupAccess): void {
  if (!access.canPost) {
    throw new HTTPException(403, { message: "You cannot post in this group" });
  }
}

export function assertCanReply(access: GroupAccess): void {
  if (!access.canReply) {
    throw new HTTPException(403, { message: "You cannot reply in this group" });
  }
}

export function assertCanParticipate(access: GroupAccess): void {
  if (!access.canParticipate) {
    throw new HTTPException(403, { message: "You cannot take part in this group" });
  }
}

export function assertCanReact(access: GroupAccess): void {
  if (!access.canReact) {
    throw new HTTPException(403, { message: "You cannot react in this group" });
  }
}

export function assertCanInvite(access: GroupAccess): void {
  if (!access.canInvite) {
    throw new HTTPException(403, { message: "You cannot add members to this group" });
  }
}

export function assertCanModerate(access: GroupAccess): void {
  if (!access.canModerate) {
    throw new HTTPException(403, { message: "Only a group admin can do that" });
  }
}

export function assertCanConvertVisibility(access: GroupAccess, to: GroupVisibility): void {
  if (!access.canModerate) {
    throw new HTTPException(403, { message: "Only a group admin can change who can join" });
  }
  if (!access.canConvertTo.includes(to)) {
    throw new HTTPException(409, { message: "That visibility change is not allowed" });
  }
}

export function assertCanSetParishWide(caller: Caller): void {
  if (!caller.isAdmin) {
    throw new HTTPException(403, {
      message: "Only a parish administrator can make a group parish wide",
    });
  }
}

export function assertNotParishWide(group: GroupRow): void {
  if (group.parish_wide) {
    throw new HTTPException(409, { message: "Everyone in the parish belongs to this group" });
  }
}

/**
 * Adds every account in the parish to a group -- the one-off half of making a
 * group parish wide; the trigger in V35 covers accounts that arrive later.
 * There are no join requests to settle: only a Public group can be parish wide,
 * and nobody asks to join a Public group.
 */
export async function addEveryoneToGroup(
  q: Queryable,
  groupId: string,
  organizationId: string
): Promise<void> {
  await q.query(
    `insert into group_members (group_id, app_user_id, person_id)
     select $1, p.app_user_id, p.id
       from persons p
      where p.organization_id = $2 and p.app_user_id is not null and p.deleted_at is null
     on conflict (group_id, app_user_id) do nothing`,
    [groupId, organizationId]
  );
}

export function assertCanDeleteGroup(access: GroupAccess): void {
  if (!access.canDelete) {
    throw new HTTPException(403, { message: "Only a parish administrator can delete a group" });
  }
}

/** Recomputes visibility, kept as one function so the rule lives in one place. */
export { canConvertGroupVisibility };

/**
 * Every mentioned app_user_id must already be a member -- "you can only
 * mention people who are already in the group" (requirements/groups.md). Done
 * as a set-difference query rather than N lookups.
 */
export async function assertMentionsAreMembers(
  q: Queryable,
  groupId: string,
  appUserIds: string[]
): Promise<void> {
  if (appUserIds.length === 0) return;
  const { rows } = await q.query<{ app_user_id: string }>(
    `select app_user_id from group_members where group_id = $1 and app_user_id = any($2::uuid[])`,
    [groupId, appUserIds]
  );
  const found = new Set(rows.map((r) => r.app_user_id));
  if (appUserIds.some((id) => !found.has(id))) {
    throw new HTTPException(400, { message: "You can only mention members of this group" });
  }
}

/**
 * Threading is exactly one level: a reply's parent must itself be a root.
 * Postgres CHECK constraints cannot consult another row, so this -- like the
 * inheritance invariants in V1__init.sql -- is a service-layer rule rather
 * than a database one. Also confirms the parent belongs to the same group,
 * which stops a reply from being filed against a post in a different group
 * entirely.
 */
export async function assertValidReplyParent(
  q: Queryable,
  groupId: string,
  parentPostId: string
): Promise<void> {
  const parent = await one<{
    group_id: string;
    parent_post_id: string | null;
    deleted_at: Date | null;
  }>(q, `select group_id, parent_post_id, deleted_at from group_posts where id = $1`, [
    parentPostId,
  ]);
  if (!parent || parent.group_id !== groupId) {
    throw new HTTPException(404, { message: "That post was not found" });
  }
  if (parent.parent_post_id !== null) {
    throw new HTTPException(400, { message: "You can only reply to a top-level post" });
  }
  if (parent.deleted_at !== null) {
    throw new HTTPException(409, { message: "That post has been deleted" });
  }
}

export interface GroupMemberNameRow {
  person_id: string;
  app_user_id: string;
  first_name: string;
  last_name: string | null;
  photo_key: string | null;
  role: GroupMemberRole;
  joined_at: Date | string;
}

export async function loadGroupMembers(
  q: Queryable,
  groupId: string
): Promise<GroupMemberNameRow[]> {
  const { rows } = await q.query<GroupMemberNameRow>(
    `select gm.person_id, gm.app_user_id, p.first_name, p.last_name, p.photo_key,
            gm.role, gm.joined_at
       from group_members gm
       join persons_resolved p on p.id = gm.person_id
      where gm.group_id = $1
      order by gm.role, p.first_name, p.last_name`,
    [groupId]
  );
  return rows;
}

export function toGroupMemberDto(row: GroupMemberNameRow) {
  return {
    personId: row.person_id,
    appUserId: row.app_user_id,
    name: fullName({ firstName: row.first_name, lastName: row.last_name }),
    thumbUrl: photoUrls(row.photo_key).thumbUrl,
    role: row.role,
    joinedAt: new Date(row.joined_at).toISOString(),
  };
}

export interface GroupEventRsvpRow {
  person_id: string;
  first_name: string;
  last_name: string | null;
  photo_key: string | null;
  response: GroupRsvpResponse;
  guest_count: number;
  responded_by_person_id: string | null;
  responded_by_first_name: string | null;
  responded_by_last_name: string | null;
}

/**
 * The full RSVP roster for one event post, with names -- what backs the "who
 * said yes, and how many guests" view, since `rsvpCounts` on the post itself
 * is only ever a headcount. Keyed by person (V41): a parent's RSVP for a child
 * without an account is the child's row, with the parent as who answered.
 */
export async function loadGroupEventRsvps(
  q: Queryable,
  postId: string
): Promise<GroupEventRsvpRow[]> {
  const { rows } = await q.query<GroupEventRsvpRow>(
    `select p.id as person_id, p.first_name, p.last_name, p.photo_key, r.response, r.guest_count,
            bp.id as responded_by_person_id, bp.first_name as responded_by_first_name,
            bp.last_name as responded_by_last_name
       from group_event_rsvps r
       join persons_resolved p on p.id = r.person_id
       left join persons_resolved bp on bp.app_user_id = r.responded_by_app_user_id
      where r.post_id = $1
      order by r.response, p.first_name, p.last_name`,
    [postId]
  );
  return rows;
}

export function toGroupRsvpDto(row: GroupEventRsvpRow) {
  const byOther =
    row.responded_by_person_id !== null &&
    row.responded_by_person_id !== row.person_id &&
    row.responded_by_first_name !== null;
  return {
    personId: row.person_id,
    name: fullName({ firstName: row.first_name, lastName: row.last_name }),
    thumbUrl: photoUrls(row.photo_key).thumbUrl,
    response: row.response,
    guestCount: row.guest_count,
    respondedByName: byOther
      ? fullName({ firstName: row.responded_by_first_name!, lastName: row.responded_by_last_name })
      : null,
  };
}

/**
 * Who an RSVP or sign-up entry is for: the caller, unless they named someone
 * else. That someone must be in the parish, and either in the caller's own
 * family or -- when `canManage`, i.e. the caller is the event's or sign-up's
 * author, a group admin or a parish admin -- anyone at all.
 */
export async function resolveAnswerFor(
  q: Queryable,
  caller: Caller,
  organizationId: string,
  personId: string | undefined,
  canManage: boolean
): Promise<string> {
  const target = personId ?? caller.personId;
  if (!target) {
    throw new HTTPException(400, { message: "Choose who this is for" });
  }
  if (target === caller.personId) return target;
  await assertCanAnswerFor(q, caller, organizationId, target, canManage);
  return target;
}

/** The check behind resolveAnswerFor, also used to change or remove someone's answer. */
export async function assertCanAnswerFor(
  q: Queryable,
  caller: Caller,
  organizationId: string,
  personId: string,
  canManage: boolean
): Promise<void> {
  if (personId === caller.personId) return;
  const person = await one<{ family_id: string | null }>(
    q,
    `select family_id from persons
      where id = $1 and organization_id = $2 and deleted_at is null`,
    [personId, organizationId]
  );
  if (!person) throw new HTTPException(404, { message: "Person not found" });
  if (canManage) return;
  if (caller.familyId !== null && person.family_id === caller.familyId) return;
  throw new HTTPException(403, {
    message: "You can only answer for yourself and your family",
  });
}

export interface PublicEventRsvpRow {
  id: string;
  first_name: string;
  last_name: string;
  email: string;
  guest_count: number;
  created_at: Date | string;
}

/** Everyone who RSVP'd through the event's public share page, in the order they did. */
export async function loadPublicEventRsvps(
  q: Queryable,
  postId: string
): Promise<PublicEventRsvpRow[]> {
  const { rows } = await q.query<PublicEventRsvpRow>(
    `select id, first_name, last_name, email::text as email, guest_count, created_at
       from group_event_public_rsvps
      where post_id = $1
      order by created_at, id`,
    [postId]
  );
  return rows;
}

/**
 * `showEmail` is for the event's author and the group's moderators only: they
 * are the ones who might need to follow up with a stranger, and nobody else in
 * the group has any business collecting the address.
 */
export function toPublicEventRsvpDto(
  row: PublicEventRsvpRow,
  showEmail: boolean
): PublicEventRsvpDto {
  return {
    id: row.id,
    firstName: row.first_name,
    lastName: row.last_name,
    guestCount: row.guest_count,
    createdAt: new Date(row.created_at).toISOString(),
    email: showEmail ? row.email : null,
  };
}
