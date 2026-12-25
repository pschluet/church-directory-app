/**
 * Request/response contracts, as Zod schemas so validation and TypeScript
 * types come from one definition. The SPA imports this module through the
 * `@shared` alias (see app/vite.config.ts) so both sides agree on the shape of
 * every payload and the client can validate forms before submitting.
 */
import { z } from "zod";

// ---------------------------------------------------------------------------
// Enums -- these mirror the CHECK constraints in db/migrations/V1__init.sql
// (and, for the role list, V7__prayer_request_admin_role.sql and
// V45__multiple_roles.sql).
// ---------------------------------------------------------------------------
export const ROLES = [
  "SUPER_ADMIN",
  "ADMIN",
  "PRAYER_REQUEST_ADMIN",
  "FRIEND_LIST_SENDER",
  "USER",
] as const;
export const roleSchema = z.enum(ROLES);
export type Role = z.infer<typeof roleSchema>;

/**
 * The role hierarchy, as a rank -- because it is a hierarchy and not a set of
 * independent permissions. A Super Admin can do everything an Admin can, an
 * Admin everything a User can. A Prayer Request Admin and a Friends List
 * Sender are each a User with one extra privilege, so they share the rung in
 * between -- and, being on the same rung, neither implies the other.
 *
 * Written once here and shared, because the same question is asked in three
 * places -- `requireRole` on the server, the nav and route guards in the SPA,
 * and `MeContext` -- and a hierarchy spelled out separately in each is a
 * hierarchy that will eventually disagree with itself.
 */
const ROLE_RANK: Record<Role, number> = {
  USER: 0,
  PRAYER_REQUEST_ADMIN: 1,
  FRIEND_LIST_SENDER: 1,
  ADMIN: 2,
  SUPER_ADMIN: 3,
};

/**
 * The roles that can be held together: the middle rung. Everywhere else one
 * role says it all -- an admin already has both privileges, and "a member and
 * a prayer request admin" is just a prayer request admin. The same rule is the
 * `app_users_roles_valid` CHECK constraint in V45__multiple_roles.sql.
 */
export const COMBINABLE_ROLES: readonly Role[] = ["PRAYER_REQUEST_ADMIN", "FRIEND_LIST_SENDER"];

/** Whether an account may hold exactly this set of roles. */
export function isValidRoleSet(roles: readonly Role[]): boolean {
  if (roles.length === 0) return false;
  if (new Set(roles).size !== roles.length) return false;
  if (roles.length === 1) return true;
  return roles.every((role) => COMBINABLE_ROLES.includes(role));
}

/** A role set in the one order everything shows and stores it in: ROLES order, no repeats. */
export function normalizeRoles(roles: readonly Role[]): Role[] {
  return ROLES.filter((role) => roles.includes(role));
}

export const rolesSchema = z
  .array(roleSchema)
  .min(1)
  .transform(normalizeRoles)
  .refine(isValidRoleSet, {
    message: "Only prayer request administrator and Friends list sender can be combined",
  });

/** Whether a single role grants `required`: it is that role, or a rung above it. */
function grants(role: Role, required: Role): boolean {
  return role === required || ROLE_RANK[role] > ROLE_RANK[required];
}

/** Whether an account holding `roles` has the privileges of `required`. */
export function hasRole(roles: readonly Role[], required: Role): boolean {
  return roles.some((role) => grants(role, required));
}

/**
 * Every role that grants `required`, for the queries that have to ask the
 * question in SQL (`u.roles && $1::text[]`).
 *
 * Derived rather than written out, so `ROLE_RANK` stays the only ladder. The
 * alternative -- a role list in a WHERE clause -- is a second copy of the
 * hierarchy in a language where nobody will notice it drifting, which is the
 * whole thing `hasRole` exists to prevent.
 */
export function rolesGranting(required: Role): Role[] {
  return ROLES.filter((role) => grants(role, required));
}

const ROLE_LABELS: Record<Role, string> = {
  SUPER_ADMIN: "Super administrator",
  ADMIN: "Administrator",
  PRAYER_REQUEST_ADMIN: "Prayer request administrator",
  FRIEND_LIST_SENDER: "Friends list sender",
  USER: "Member",
};

/**
 * A human label for a role, falling back to the raw string.
 *
 * Shared with the audit log, which finds `role` sitting in a payload next to
 * values the admin screen already has a name for -- `AdminUsers` used to
 * declare this label set for itself alone.
 */
export function roleLabel(role: string): string {
  return ROLE_LABELS[role as Role] ?? role;
}

export const USER_STATUSES = ["INVITED", "ACTIVE", "DISABLED"] as const;
export const userStatusSchema = z.enum(USER_STATUSES);
export type UserStatus = z.infer<typeof userStatusSchema>;

const USER_STATUS_LABELS: Record<UserStatus, string> = {
  ACTIVE: "Active",
  INVITED: "Invited",
  DISABLED: "Disabled",
};

/** A human label for an account status, falling back to the raw string. */
export function userStatusLabel(status: string): string {
  return USER_STATUS_LABELS[status as UserStatus] ?? status;
}

export const SPECIAL_DATE_TYPES = ["BIRTHDAY", "ANNIVERSARY", "FEAST_DAY"] as const;
export const specialDateTypeSchema = z.enum(SPECIAL_DATE_TYPES);
export type SpecialDateType = z.infer<typeof specialDateTypeSchema>;

/**
 * The reference feasts a name day can be set relative to. Pascha is reckoned
 * by the Orthodox (Julian) Paschalion, rendered on the Gregorian calendar;
 * Nativity and Theophany are fixed New Calendar dates, per Antiochian
 * practice. The other three are pure offsets from Pascha -- see
 * `moveableFeastDate` below.
 */
export const MOVEABLE_FEASTS = [
  "PASCHA",
  "PALM_SUNDAY",
  "ASCENSION",
  "PENTECOST",
  "NATIVITY",
  "THEOPHANY",
] as const;
export const moveableFeastSchema = z.enum(MOVEABLE_FEASTS);
export type MoveableFeast = z.infer<typeof moveableFeastSchema>;

export const MOVEABLE_FEAST_LABELS: Record<MoveableFeast, string> = {
  PASCHA: "Pascha",
  PALM_SUNDAY: "Palm Sunday",
  ASCENSION: "Ascension",
  PENTECOST: "Pentecost",
  NATIVITY: "Nativity",
  THEOPHANY: "Theophany",
};

export function moveableFeastLabel(feast: MoveableFeast): string {
  return MOVEABLE_FEAST_LABELS[feast];
}

export const RULE_DIRECTIONS = ["BEFORE", "AFTER"] as const;
export const ruleDirectionSchema = z.enum(RULE_DIRECTIONS);
export type RuleDirection = z.infer<typeof ruleDirectionSchema>;

export const RULE_UNITS = ["DAYS", "WEEKDAY"] as const;
export const ruleUnitSchema = z.enum(RULE_UNITS);
export type RuleUnit = z.infer<typeof ruleUnitSchema>;

/** Index 0 = Sunday .. 6 = Saturday, matching `special_dates.rule_weekday`. */
export const WEEKDAY_NAMES = [
  "Sunday",
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
] as const;

/**
 * Every `entity_type` the audit log records. Unlike the enums above this one
 * mirrors no CHECK constraint -- `audit_log.entity_type` is plain text, for the
 * reason V13__audit_log_browse.sql explains -- so it is a label list, not a
 * gate. Nothing validates an incoming filter against it.
 */
export const AUDIT_ENTITY_TYPES = [
  "person",
  "family",
  "appUser",
  "organization",
  "prayerRequest",
  "specialDate",
  "group",
  "groupPost",
  "directoryRequest",
] as const;
export type AuditEntityType = (typeof AUDIT_ENTITY_TYPES)[number];

/**
 * Every `action` the audit log currently records, in the order the log's filter
 * should offer them: grouped by what they act on, and within a group roughly by
 * lifecycle rather than alphabetically, because "create, update, delete" is how
 * somebody scans a list like this.
 *
 * This is for labels and for ordering only. It is emphatically **not** the set
 * of actions the API will filter by, and the read path never checks an action
 * against it -- see the note on `auditActionLabel` below. The list is kept
 * honest by api/test/audit-actions.test.ts, which reads the route sources and
 * fails when one of them writes an action that is missing here.
 */
export const AUDIT_ACTIONS = [
  "person.create",
  "person.update",
  "person.delete",
  "person.photo",
  "person.merge",
  "person.mergeRequest",
  "person.mergeRequest.approve",
  "person.mergeRequest.deny",

  "family.create",
  "family.update",
  "family.photo",
  "family.delete",
  "family.join",
  "family.joinRequest",
  "family.joinRequest.approve",
  "family.joinRequest.deny",
  "family.addMember",
  "family.removeMember",
  "family.reorderMembers",

  "user.invite",
  "user.update",
  "user.delete",
  "user.changeEmail",
  "user.changeNotifications",
  "user.signOutEverywhere",
  "user.adoptParish",
  "user.changeParish",
  "user.agreeGroupGuidelines",

  "directoryRequest.approve",
  "directoryRequest.decline",

  "organization.create",
  "organization.update",
  "organization.updateAddress",
  "organization.addFriendEmails",
  "organization.removeFriendEmail",
  "organization.updateFriendEmail",
  "organization.chooseLoadingScreen",
  "organization.setLoadingScreenTiming",
  "organization.createLoadingScreen",
  "organization.updateLoadingScreen",
  "organization.deleteLoadingScreen",

  "prayerRequest.create",
  "prayerRequest.post",
  "prayerRequest.approve",
  "prayerRequest.reject",
  "prayerRequest.delete",

  "specialDate.create",
  "specialDate.update",
  "specialDate.delete",

  "group.create",
  "group.update",
  "group.convertVisibility",
  "group.setParishWide",
  "group.setFeedbackChannel",
  "group.sendFeedback",
  "group.archive",
  "group.delete",
  "group.addMember",
  "group.removeMember",
  "group.leave",
  "group.promoteAdmin",
  "group.demoteAdmin",
  "group.approveJoinRequest",
  "group.denyJoinRequest",
  "group.post.adminDelete",
  "group.post.report",
  "group.post.resolveReport",
  "group.post.dismissReport",
  "group.post.expire",
  "group.publicRsvp.delete",
  "group.signupEntry.delete",
] as const;
export type AuditAction = (typeof AUDIT_ACTIONS)[number];

const AUDIT_ACTION_LABELS: Record<AuditAction, string> = {
  "person.create": "Person added",
  "person.update": "Person edited",
  "person.delete": "Person deleted",
  "person.photo": "Photo changed",
  "person.merge": "People merged",
  "person.mergeRequest": "Merge requested",
  "person.mergeRequest.approve": "Merge approved",
  "person.mergeRequest.deny": "Merge declined",

  "family.create": "Family created",
  "family.update": "Family edited",
  "family.photo": "Photo changed",
  "family.delete": "Family deleted",
  "family.join": "Joined a family",
  "family.joinRequest": "Join requested",
  "family.joinRequest.approve": "Join approved",
  "family.joinRequest.deny": "Join declined",
  "family.addMember": "Family member added",
  "family.removeMember": "Family member removed",
  "family.reorderMembers": "Family reordered",

  "user.invite": "Account invited",
  "user.update": "Account edited",
  "user.delete": "Account deleted",
  "user.changeEmail": "Sign-in address changed",
  "user.changeNotifications": "Notification settings changed",
  "user.signOutEverywhere": "Signed out everywhere",
  "user.adoptParish": "Given a parish",
  "user.changeParish": "Moved parish",
  "user.agreeGroupGuidelines": "Agreed to group guidelines",

  "directoryRequest.approve": "Directory request approved",
  "directoryRequest.decline": "Directory request declined",

  "organization.create": "Church created",
  "organization.update": "Church edited",
  "organization.updateAddress": "Church address edited",
  "organization.addFriendEmails": "Added to the Friends email list",
  "organization.removeFriendEmail": "Removed from the Friends email list",
  "organization.updateFriendEmail": "Changed a name on the Friends email list",
  "organization.chooseLoadingScreen": "Loading screen chosen",
  "organization.setLoadingScreenTiming": "Loading screen timing changed",
  "organization.createLoadingScreen": "Loading screen created",
  "organization.updateLoadingScreen": "Loading screen edited",
  "organization.deleteLoadingScreen": "Loading screen deleted",

  "prayerRequest.create": "Prayer request submitted",
  "prayerRequest.post": "Prayer request posted",
  "prayerRequest.approve": "Prayer request approved",
  "prayerRequest.reject": "Prayer request declined",
  "prayerRequest.delete": "Prayer request deleted",

  "specialDate.create": "Special date added",
  "specialDate.update": "Special date edited",
  "specialDate.delete": "Special date deleted",

  "group.create": "Group created",
  "group.update": "Group edited",
  "group.convertVisibility": "Group visibility changed",
  "group.setParishWide": "Group parish-wide setting changed",
  "group.setFeedbackChannel": "Group feedback channel setting changed",
  "group.sendFeedback": "Feedback sent to Claude",
  "group.archive": "Group archived",
  "group.delete": "Group deleted",
  "group.addMember": "Group member added",
  "group.removeMember": "Group member removed",
  "group.leave": "Left a group",
  "group.promoteAdmin": "Made a group admin",
  "group.demoteAdmin": "Removed as group admin",
  "group.approveJoinRequest": "Group join approved",
  "group.denyJoinRequest": "Group join declined",
  "group.post.adminDelete": "Group post removed by an admin",
  "group.post.report": "Group post reported",
  "group.post.resolveReport": "Group post report resolved",
  "group.post.dismissReport": "Group post report dismissed",
  "group.post.expire": "Group posts expired",
  "group.publicRsvp.delete": "Public RSVP removed",
  "group.signupEntry.delete": "Sign-up entry removed",
};

/**
 * A human label for an action, falling back to the raw string.
 *
 * The fallback is the whole point. Actions are written as inline literals at
 * nearly thirty call sites with nothing enforcing this list, so the first thing
 * that happens after somebody adds one is that it reaches the log before it
 * reaches `AUDIT_ACTIONS`. Showing `family.archive` verbatim is a small
 * cosmetic wrong; hiding the row, or refusing the filter, would be a hole in an
 * audit trail, which is the one thing this page must not have.
 */
export function auditActionLabel(action: string): string {
  return AUDIT_ACTION_LABELS[action as AuditAction] ?? action;
}

const AUDIT_ENTITY_TYPE_LABELS: Record<AuditEntityType, string> = {
  person: "Person",
  family: "Family",
  appUser: "Account",
  organization: "Church",
  prayerRequest: "Prayer request",
  specialDate: "Special date",
  group: "Group",
  groupPost: "Group post",
  directoryRequest: "Directory request",
};

export function auditEntityTypeLabel(entityType: string): string {
  return AUDIT_ENTITY_TYPE_LABELS[entityType as AuditEntityType] ?? entityType;
}

export const JOIN_REQUEST_STATUSES = ["PENDING", "APPROVED", "DENIED", "CANCELLED"] as const;
export const joinRequestStatusSchema = z.enum(JOIN_REQUEST_STATUSES);
export type JoinRequestStatus = z.infer<typeof joinRequestStatusSchema>;

// A merge request has the same four states as a join request, but they are
// separate enums on purpose: nothing should be able to pass one where the other
// is meant, and the two lifecycles are free to diverge.
export const MERGE_REQUEST_STATUSES = ["PENDING", "APPROVED", "DENIED", "CANCELLED"] as const;
export const mergeRequestStatusSchema = z.enum(MERGE_REQUEST_STATUSES);
export type MergeRequestStatus = z.infer<typeof mergeRequestStatusSchema>;

/** The five attributes a family member may inherit from another. */
export const INHERITABLE_ATTRIBUTES = [
  "email",
  "phone",
  "altPhone",
  "lastName",
  "address",
] as const;
export const inheritableAttributeSchema = z.enum(INHERITABLE_ATTRIBUTES);
export type InheritableAttribute = z.infer<typeof inheritableAttributeSchema>;

// ---------------------------------------------------------------------------
// Primitives
// ---------------------------------------------------------------------------
/**
 * `guid`, not `uuid`: any 8-4-4-4-12 hex id, which is all Postgres itself asks
 * of a uuid column. `z.uuid()` also insists on RFC 9562 version and variant bits,
 * and would refuse a stored id that lacks them.
 */
export const uuidSchema = z.guid();

/**
 * Phone numbers are stored in E.164 so `tel:` links dial correctly on mobile.
 * Use `normalizePhone` to turn typed input into this shape before validating.
 */
export const E164_PATTERN = /^\+[1-9][0-9]{1,14}$/;
export const phoneSchema = z.string().regex(E164_PATTERN, "Must be a valid phone number");

const trimmedOptional = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .transform((v) => (v === "" ? null : v))
    .nullable()
    .optional();

export const emailSchema = z.string().trim().toLowerCase().email().max(254);

export const addressSchema = z.object({
  addressLine1: trimmedOptional(200),
  addressLine2: trimmedOptional(200),
  city: trimmedOptional(100),
  state: trimmedOptional(100),
  postalCode: trimmedOptional(20),
  country: trimmedOptional(100),
  /**
   * Google's identifier for the address, from Places Autocomplete.
   *
   * The only part of the geocode a client is allowed to send. Coordinates are
   * resolved from this on the server, because a payload that carried its own
   * latitude would let anyone put themselves on the church roof.
   *
   * Null for an address typed by hand, which falls through to geocoding the
   * text instead.
   */
  placeId: trimmedOptional(255),
});

// ---------------------------------------------------------------------------
// Person
// ---------------------------------------------------------------------------
export const inheritanceSchema = z.object({
  inheritEmailFromPersonId: uuidSchema.nullable().optional(),
  inheritPhoneFromPersonId: uuidSchema.nullable().optional(),
  inheritAltPhoneFromPersonId: uuidSchema.nullable().optional(),
  inheritLastNameFromPersonId: uuidSchema.nullable().optional(),
  inheritAddressFromPersonId: uuidSchema.nullable().optional(),
});
export type Inheritance = z.infer<typeof inheritanceSchema>;

export const personWriteSchema = addressSchema.merge(inheritanceSchema).extend({
  firstName: z.string().trim().min(1, "First name is required").max(100),
  lastName: trimmedOptional(100),
  email: emailSchema.nullable().optional(),
  phone: phoneSchema.nullable().optional(),
  altPhone: phoneSchema.nullable().optional(),
  patronSaint: trimmedOptional(120),
  occupation: trimmedOptional(100),
  familyId: uuidSchema.nullable().optional(),
});
export type PersonWrite = z.infer<typeof personWriteSchema>;

/** Creating a family member who has no account of their own. */
export const createPersonSchema = personWriteSchema.extend({
  familyId: uuidSchema,
});
export type CreatePerson = z.infer<typeof createPersonSchema>;

/** What browse, search and family listings need. */
export interface PersonSummaryDto {
  id: string;
  organizationId: string;
  familyId: string | null;
  familyName: string | null;
  appUserId: string | null;
  firstName: string;
  lastName: string | null;
  email: string | null;
  phone: string | null;
  altPhone: string | null;
  addressLine1: string | null;
  addressLine2: string | null;
  city: string | null;
  state: string | null;
  postalCode: string | null;
  country: string | null;
  /**
   * Google's identifier for this address, or null when it has never been
   * geocoded. Sent back so the edit form can hand it straight to a PATCH that
   * did not touch the address, rather than dropping the pin on every save.
   */
  placeId: string | null;
  patronSaint: string | null;
  occupation: string | null;
  /**
   * @deprecated Use `thumbUrl`/`fullUrl`. Kept for one release because the SPA
   * is published after the API, so an older bundle may still be live.
   */
  photoUrl: string | null;
  /** The small square rendition, for avatars and cards. */
  thumbUrl: string | null;
  /** The large rendition, requested only when the full-screen view opens. */
  fullUrl: string | null;
  /** Whether the caller is allowed to edit this person. */
  canEdit: boolean;
}

/**
 * One row of a type-ahead picker. Deliberately not a PersonSummaryDto: a
 * picker needs a name to show and an id to store, and sending the whole
 * resolved record per keystroke would be the slow part.
 *
 * `familyName` is carried so two people with the same name can be told apart.
 */
export interface PersonLookupDto {
  id: string;
  name: string;
  familyName: string | null;
  /**
   * Their home address, resolved through inheritance. Only present when the
   * lookup asked for it (`withAddress=true`), which is what tagging somebody's
   * house as an event's location needs.
   */
  address?: LookupAddressDto;
}

/** The six address columns, as an event-location suggestion carries them. */
export interface LookupAddressDto {
  addressLine1: string;
  addressLine2: string | null;
  city: string | null;
  state: string | null;
  postalCode: string | null;
  country: string | null;
}

/**
 * The caller's own church, offered as an event location when the query names it
 * ("church", or part of the parish's name). Null when it does not match, or the
 * parish has saved no street address.
 */
export interface LookupChurchDto {
  name: string;
  address: LookupAddressDto;
}

/**
 * The person detail view. `inheritedFrom` and `specialDates` are only loaded
 * here rather than on every row of a directory listing, so a summary is never
 * an object with a deceptively empty `specialDates: []`.
 */
export interface PersonDto extends PersonSummaryDto {
  /** Which fields are inherited, and from whom -- drives the edit UI. */
  inheritedFrom: Partial<Record<InheritableAttribute, { personId: string; name: string }>>;
  specialDates: SpecialDateDto[];
  /**
   * Set when the address saved but could not be placed on the map.
   *
   * A warning rather than a 400, because the save did work: refusing it would
   * tell somebody their address is invalid when it is merely one Google has
   * never heard of, and there is no version of it they could type that would
   * be guaranteed to pass. Only ever present on the response to a write.
   */
  geocodeWarning?: string;
  /**
   * Set instead of actually changing `email` when this person has an account
   * and the save asked to change it to something new: a code was emailed to
   * it and the change is on hold until `POST /me/email/confirm` is called
   * with it. See services/email-change.ts. Only ever present on the response
   * to a write that touched the address of the caller's own account.
   */
  pendingEmailChange?: PendingEmailChangeDto;
}

/**
 * A self-service sign-in email change that has been requested but not yet
 * confirmed with its code.
 */
export interface PendingEmailChangeDto {
  email: string;
  expiresAt: string;
}

// ---------------------------------------------------------------------------
// Family
// ---------------------------------------------------------------------------
export const familyWriteSchema = z.object({
  name: z.string().trim().min(1, "Family name is required").max(150),
});
export type FamilyWrite = z.infer<typeof familyWriteSchema>;

/**
 * Creating is the write schema plus a choice the rename does not have: whether
 * the creator joins. `join: false` lets an admin set a family up for someone
 * else, so the invite form has something to point at.
 */
export const familyCreateSchema = familyWriteSchema.extend({
  join: z.boolean().default(true),
});
export type FamilyCreate = z.infer<typeof familyCreateSchema>;

export const familyMemberSchema = z.object({ personId: uuidSchema });

/**
 * A custom member order, as the complete ordered list rather than one move.
 *
 * Whole-list replacement makes the write idempotent and means no fractional
 * index ever has to be rebalanced; a family is small enough that sending all of
 * it costs nothing. The API rejects a list that is not exactly the family's
 * current membership, since a partial one would silently strand whoever was
 * left out.
 */
export const familyMemberOrderSchema = z.object({
  personIds: z.array(uuidSchema).min(1).max(200),
});
export type FamilyMemberOrder = z.infer<typeof familyMemberOrderSchema>;

/** A row in the families list. */
export interface FamilySummaryDto {
  id: string;
  name: string;
  memberCount: number;
  /** Every member's first name, in family order. */
  memberNames: string[];
  /** The family photo's thumbnail, for the card banner. */
  thumbUrl: string | null;
  /**
   * A second crop framed for this exact card -- 3:2, rounded top corners --
   * taken from the whole photo rather than from `thumbUrl`'s crop. Null until
   * someone frames one; the card falls back to `thumbUrl` until then.
   */
  cardUrl: string | null;
  /** The caller's own undecided request to join this family, if any. */
  pendingJoinRequestId: string | null;
}

/**
 * A member as the family page needs them: a directory summary plus the one
 * derived fact that page shows and no other listing does.
 *
 * Age is not on PersonSummaryDto because it is not free -- it means joining
 * special_dates -- and the directory has no use for it.
 */
export interface FamilyMemberDto extends PersonSummaryDto {
  /**
   * Whole years old today. Null unless a birthday with a year is on record
   * *and* the person opted in to showing their age, so this can never disclose
   * what `canSeeSpecialDateYear` withholds.
   */
  age: number | null;
}

/**
 * A wedding anniversary shared by two members of the same family, so the page
 * can mark both halves of the couple.
 *
 * Stored as one special_dates row per couple, which is why this is a family-
 * level list rather than a field on each member: the pair is the fact.
 */
export interface FamilyAnniversaryDto {
  /** Both spouses. Each is a member of this family. */
  personIds: [string, string];
  month: number;
  day: number;
  /** Whole years married today. Null unless they opted in to showing it. */
  yearCount: number | null;
}

export interface FamilyDto {
  id: string;
  organizationId: string;
  name: string;
  /** @deprecated Use `thumbUrl`/`fullUrl`; see PersonSummaryDto.photoUrl. */
  photoUrl: string | null;
  thumbUrl: string | null;
  fullUrl: string | null;
  /** See FamilySummaryDto.cardUrl. */
  cardUrl: string | null;
  /**
   * The intrinsic size of the family photo. A family crop is free-form, so the
   * SPA needs these to reserve the box before the image paints. Null for photos
   * that predate cropping.
   */
  photoWidth: number | null;
  photoHeight: number | null;
  /** In the family's custom order, or by name where none has been set. */
  members: FamilyMemberDto[];
  /** Every couple in this family, for marking who is married to whom. */
  anniversaries: FamilyAnniversaryDto[];
  /** Requests waiting on the caller to decide. Empty unless `canEdit`. */
  pendingJoinRequests: JoinRequestDto[];
  /**
   * The caller's *own* undecided request to join this family, if any -- the
   * other side of `pendingJoinRequests`, and never set at the same time as it:
   * `canEditFamily` is admin-or-member, an admin's request is approved on the
   * spot, and a member cannot ask to join the family they are already in.
   *
   * Its own field rather than a row in that list, because the list is only
   * populated for someone who can decide: a would-be member has no business
   * seeing who else has asked, but they must be able to see that *they* have.
   * Without it, asking twice is the only way to find out, and that answers
   * with a 409.
   */
  myPendingJoinRequestId: string | null;
  canEdit: boolean;
  /** True when the caller is a member, so the UI can offer "request to join". */
  isMember: boolean;
}

export interface JoinRequestDto {
  id: string;
  familyId: string;
  familyName: string;
  personId: string;
  personName: string;
  status: JoinRequestStatus;
  requestedAt: string;
  decidedAt: string | null;
}

// ---------------------------------------------------------------------------
// Merging two person records
//
// One person can end up with two `persons` rows: one the family created with no
// account, and one the invite flow created with an account. Merging them is
// gated by approval from whichever side did not ask -- see
// V5__person_merge_requests.sql for the two routes in.
// ---------------------------------------------------------------------------
export const mergeRequestCreateSchema = z.object({
  /** The record that survives. Must be the one holding the account. */
  accountPersonId: uuidSchema,
  /** The account-less duplicate, soft-deleted when the merge goes through. */
  duplicatePersonId: uuidSchema,
});
export type MergeRequestCreate = z.infer<typeof mergeRequestCreateSchema>;

export interface MergeRequestDto {
  id: string;
  accountPersonId: string;
  accountPersonName: string;
  duplicatePersonId: string;
  duplicatePersonName: string;
  duplicateFamilyId: string | null;
  duplicateFamilyName: string | null;
  requestedByPersonId: string;
  requestedByPersonName: string;
  status: MergeRequestStatus;
  requestedAt: string;
  decidedAt: string | null;
  /**
   * Whether *this* caller may approve or deny it. Carried on the row so one
   * endpoint serves both the banner (which shows the ones they can act on) and
   * the merge buttons (which hide themselves when anything is already pending).
   */
  canDecide: boolean;
}

/**
 * What a merge did, including what it had to throw away.
 *
 * The discarded counts exist for the same reason as
 * `OrganizationMoveDto.removedAnniversaries`: the schema allows one birthday
 * and one feast day per person and one anniversary per couple, so when both
 * records carry one, the duplicate's copy cannot survive. Losing it quietly
 * would be worse than saying so.
 */
export interface PersonMergeResultDto {
  /** The surviving person -- the account holder. */
  personId: string;
  /** The duplicate, now soft-deleted. */
  mergedPersonId: string;
  familyId: string | null;
  /** True when the survivor moved into the duplicate's family. */
  movedFamily: boolean;
  discardedBirthdays: number;
  discardedFeastDays: number;
  discardedAnniversaries: number;
}

// ---------------------------------------------------------------------------
// Prayer requests
//
// A member asks the parish to pray for someone; a PRAYER_REQUEST_ADMIN decides
// whether it is posted. See V8__prayer_requests.sql for why the two timestamps
// are not interchangeable.
// ---------------------------------------------------------------------------
export const PRAYER_REQUEST_STATUSES = ["PENDING", "APPROVED", "REJECTED"] as const;
export const prayerRequestStatusSchema = z.enum(PRAYER_REQUEST_STATUSES);
export type PrayerRequestStatus = z.infer<typeof prayerRequestStatusSchema>;

/**
 * Four images. Not a technical limit -- a request is a short paragraph asking
 * for prayer, and the page has to stay readable when a dozen of them are
 * stacked on a phone. Enforced here so the browser and the server agree.
 */
export const PRAYER_REQUEST_MAX_IMAGES = 4;
export const PRAYER_REQUEST_TITLE_MAX = 120;
export const PRAYER_REQUEST_BODY_MAX = 4000;
export const PRAYER_REQUEST_REASON_MAX = 500;

/**
 * One already-uploaded attachment. `photoKey` is the rendition prefix the
 * browser got back from `POST /uploads/prayer-request-image`; the server checks
 * it belongs to this caller before storing it.
 *
 * Dimensions are required rather than optional, unlike `photoAttachSchema`:
 * there are no legacy attachments to be tolerant of, and the page needs them to
 * reserve each image's box.
 */
export const prayerRequestImageSchema = z.object({
  photoKey: z
    .string()
    .min(1)
    .max(500)
    .endsWith("/", "A photo key must be the rendition prefix, ending in /"),
  width: z.number().int().positive().max(20000),
  height: z.number().int().positive().max(20000),
  /** A JPEG copy was uploaded too, for the Friends list email -- see V44. */
  emailCopy: z.boolean().optional(),
});
export type PrayerRequestImage = z.infer<typeof prayerRequestImageSchema>;

export const prayerRequestCreateSchema = z.object({
  title: z.string().trim().min(1, "A title is required").max(PRAYER_REQUEST_TITLE_MAX),
  body: z.string().trim().min(1, "Say what you would like prayed for").max(PRAYER_REQUEST_BODY_MAX),
  images: z.array(prayerRequestImageSchema).max(PRAYER_REQUEST_MAX_IMAGES).default([]),
  /**
   * Also email it to the parish's Friends email list once it is posted. Off
   * unless the author ticks it: the request is about somebody, and sharing it
   * beyond the parish's own members is the author's call to make.
   */
  sendToFriends: z.boolean().default(false),
});
export type PrayerRequestCreate = z.infer<typeof prayerRequestCreateSchema>;

/**
 * Rejecting a request. The reason is optional and is shown only to the author --
 * a reviewer should not have to justify declining something, but "the family
 * asked us not to share this yet" is worth being able to say.
 */
export const prayerRequestRejectSchema = z.object({
  reason: trimmedOptional(PRAYER_REQUEST_REASON_MAX),
});
export type PrayerRequestReject = z.infer<typeof prayerRequestRejectSchema>;

export interface PrayerRequestImageDto {
  id: string;
  /** Permanent same-origin paths, as for every other photo. */
  thumbUrl: string | null;
  fullUrl: string | null;
  width: number | null;
  height: number | null;
}

export interface PrayerRequestDto {
  id: string;
  title: string;
  body: string;
  status: PrayerRequestStatus;
  authorPersonId: string;
  /**
   * The author's name in parts rather than composed, as PersonSummaryDto sends
   * it: the page hands the same two fields to Avatar, whose initials fallback
   * needs them apart, and composes the display name with fullName().
   */
  authorFirstName: string;
  authorLastName: string | null;
  /**
   * The author's photo, the same small square rendition the directory uses. No
   * `fullUrl` companion: from a list the avatar links to the record rather than
   * opening a lightbox (see PersonCard), so the full size is never wanted here.
   */
  authorThumbUrl: string | null;
  /** When the author wrote it. */
  submittedAt: string;
  /** When it was approved, which is what the page is ordered by. Null until then. */
  postedAt: string | null;
  decidedAt: string | null;
  /**
   * The reviewer who decided it, resolved to a name. Null when nobody has yet,
   * when their record has since been deleted, or when the caller is neither the
   * author nor a reviewer -- see toPrayerRequest for why that last one matters.
   */
  decidedByName: string | null;
  /** Only ever set on a REJECTED request, and only sent to its author. */
  rejectionReason: string | null;
  images: PrayerRequestImageDto[];
  /**
   * Per-row capability flags, as on PersonDto.canEdit and
   * MergeRequestDto.canDecide -- the SPA renders off these rather than
   * re-deriving the rules, so one endpoint serves the member's page and the
   * reviewer's queue.
   */
  canDecide: boolean;
  canDelete: boolean;
  /** May add or remove the caller's own emoji reactions: posted requests only. */
  canReact: boolean;
  /** True when the caller wrote it; what puts a row in the "Yours" section. */
  isMine: boolean;
  /**
   * The author asked for it to be emailed to the Friends list too. Sent when it
   * is posted, so on a pending request this is what will happen on approval.
   */
  sendToFriends: boolean;
  /** In the order each emoji was first used; always empty until it is posted. */
  reactions: ReactionDto[];
}

/** What an open prayer requests page polls: see V28__prayer_request_reactions.sql. */
export interface PrayerRequestsLiveDto {
  /** Changes whenever anything on the page does; only ever compared for difference. */
  activityAt: string;
}

// ---------------------------------------------------------------------------
// Notifications
//
// The bell in the nav. One row per recipient per event, so "unread" is a fact
// about a person; see V9__notifications.sql.
// ---------------------------------------------------------------------------
export const NOTIFICATION_TYPES = [
  "PRAYER_REQUEST",
  "PRAYER_REQUEST_REVIEW",
  "GROUP_POST",
  "GROUP_MENTION",
  "GROUP_JOIN_REQUEST",
  "GROUP_EVENT",
  "GROUP_POST_REPORT",
  "DIRECTORY_REQUEST",
] as const;
export const notificationTypeSchema = z.enum(NOTIFICATION_TYPES);
export type NotificationType = z.infer<typeof notificationTypeSchema>;

export interface NotificationDto {
  id: string;
  type: NotificationType;
  /**
   * The prayer request's title, or the group's -- whichever this notification
   * is about. For `PRAYER_REQUEST` and every `GROUP_*` type this is the whole
   * of the message; `PRAYER_REQUEST_REVIEW` says "this one needs you" and the
   * title only names which request, same as the group types name which group.
   */
  title: string;
  prayerRequestId: string | null;
  groupId: string | null;
  groupPostId: string | null;
  /**
   * When the post is a reply, the message or event it replies to -- so the bell
   * can link straight to the thread (or event page) the reply lives on.
   */
  groupPostParentId: string | null;
  groupPostParentKind: GroupPostKind | null;
  /** Set only for `DIRECTORY_REQUEST`, whose title is the requester's name. */
  directoryRequestId: string | null;
  createdAt: string;
  read: boolean;
}

export interface InboxDto {
  /** What the badge shows. Zero means no badge at all, not a badge reading 0. */
  unreadCount: number;
  notifications: NotificationDto[];
}

/**
 * The items a member has just had on screen, for `POST /notifications/seen`:
 * every unread notification about any of them is marked read. Keyed by what
 * the notification is about rather than by notification id, so the ones past
 * the bell's page are cleared too. See `notificationMatchesTarget` for which
 * types each key clears.
 */
const seenIds = z.array(uuidSchema).max(100).optional();
export const notificationsSeenSchema = z
  .object({
    groupPostIds: seenIds,
    prayerRequestIds: seenIds,
    directoryRequestIds: seenIds,
    joinRequestGroupIds: seenIds,
  })
  .refine((seen) => Object.values(seen).some((ids) => ids && ids.length > 0), {
    message: "Name at least one item",
  });
export type NotificationsSeen = z.infer<typeof notificationsSeenSchema>;

export const GROUP_NOTIFICATION_PREFS = ["ALL", "MENTIONS", "NONE"] as const;
export const groupNotificationPrefSchema = z.enum(GROUP_NOTIFICATION_PREFS);
export type GroupNotificationPref = z.infer<typeof groupNotificationPrefSchema>;

/**
 * What somebody wants to be told about.
 *
 * Two independent things, not one with a sub-setting: `prayerRequests` is news
 * (something was posted for the parish) and `prayerRequestReviews` is work
 * (something needs your approval before anyone can see it). An approver may
 * reasonably want either without the other, which is why one switch could not
 * serve both.
 *
 * `prayerRequestReviews` is only ever read for accounts that may approve, so it
 * is harmless on everyone else's row and the settings page simply does not show
 * it to them.
 *
 * Both optional, so the page can send just the one that changed.
 */
export const notificationPreferencesSchema = z.object({
  prayerRequests: z.boolean().optional(),
  prayerRequestReviews: z.boolean().optional(),
  /** Administrators only: somebody asked to be added from the sign-in page. */
  directoryRequests: z.boolean().optional(),
  /** The default for every group; a group's own setting is an exception to it. */
  groupNotificationPref: groupNotificationPrefSchema.optional(),
  /**
   * Email whatever the switches above select, a few minutes after it arrives.
   * Off until switched on -- the one channel that is opt in.
   */
  emailNotifications: z.boolean().optional(),
});
export type NotificationPreferences = z.infer<typeof notificationPreferencesSchema>;

export interface NotificationPreferencesDto {
  prayerRequests: boolean;
  prayerRequestReviews: boolean;
  directoryRequests: boolean;
  groupNotificationPref: GroupNotificationPref;
  emailNotifications: boolean;
  groupExceptions: GroupNotificationExceptionDto[];
}

/**
 * An administrator setting somebody else's notifications from People &
 * Accounts: the same switches as the member's own page, plus any of their
 * groups at once. A group's `notificationPref` of null puts it back on their
 * default. Sent whole from a modal, so one save is one audited change.
 */
export const adminNotificationPreferencesUpdateSchema = notificationPreferencesSchema.extend({
  groups: z
    .array(
      z.object({
        groupId: uuidSchema,
        notificationPref: groupNotificationPrefSchema.nullable(),
      })
    )
    .max(500)
    .optional(),
});
export type AdminNotificationPreferencesUpdate = z.infer<
  typeof adminNotificationPreferencesUpdateSchema
>;

/** One group an account belongs to, and its own setting there if it has one. */
export interface GroupNotificationMembershipDto {
  groupId: string;
  groupTitle: string;
  organizationId: string;
  /** Null: follows the account's default. */
  notificationPref: GroupNotificationPref | null;
}

/**
 * Everything the admin modal shows: the switches, and every group the account
 * is in rather than only those with an exception, so an exception can be added
 * as well as changed.
 */
export interface AdminNotificationPreferencesDto
  extends Omit<NotificationPreferencesDto, "groupExceptions"> {
  groups: GroupNotificationMembershipDto[];
  /**
   * Their devices with push switched on, most recently seen first. Shown, not
   * set: a push subscription can only be created by the browser that will
   * receive it.
   */
  pushDevices: PushDeviceDto[];
}

/** One browser holding a push subscription, named from its user agent. */
export interface PushDeviceDto {
  /** "Chrome on Windows", "iPhone" -- see services/user-agent.ts. */
  device: string;
  /** Touched each time the app loads there; a stale one is likely gone. */
  lastSeenAt: string;
}

/** A group whose notification setting differs from the account default. */
export interface GroupNotificationExceptionDto {
  groupId: string;
  groupTitle: string;
  /** May differ from the active parish for a super admin; the SPA only links when it matches. */
  organizationId: string;
  /** Never null: an exception is, by definition, a stated preference. */
  notificationPref: GroupNotificationPref;
}

/**
 * A Web Push subscription, exactly as `PushManager.subscribe()` hands it over.
 *
 * The shape is the browser's, not ours, which is why it nests `keys` -- the SPA
 * passes `subscription.toJSON()` straight through and nothing has to know how
 * RFC 8291 names its two secrets.
 */
export const pushSubscribeSchema = z.object({
  endpoint: z.string().url().max(1000).startsWith("https://"),
  keys: z.object({
    p256dh: z.string().min(1).max(400),
    auth: z.string().min(1).max(400),
  }),
});
export type PushSubscribe = z.infer<typeof pushSubscribeSchema>;

export const pushUnsubscribeSchema = z.object({
  endpoint: z.string().url().max(1000),
});
export type PushUnsubscribe = z.infer<typeof pushUnsubscribeSchema>;

export interface PushSubscriptionDto {
  subscribed: boolean;
}

// ---------------------------------------------------------------------------
// Groups
//
// Member-created spaces for messaging, files and events. See
// requirements/groups.md for the product rules and
// requirements/groups-plan.md for the engineering decisions; these enums
// mirror the CHECK constraints in db/migrations/V16__groups.sql.
// ---------------------------------------------------------------------------
export const GROUP_VISIBILITIES = ["PUBLIC", "PRIVATE", "SECRET"] as const;
export const groupVisibilitySchema = z.enum(GROUP_VISIBILITIES);
export type GroupVisibility = z.infer<typeof groupVisibilitySchema>;

const GROUP_VISIBILITY_LABELS: Record<GroupVisibility, string> = {
  PUBLIC: "Public",
  PRIVATE: "Private",
  SECRET: "Secret",
};

export function groupVisibilityLabel(visibility: string): string {
  return GROUP_VISIBILITY_LABELS[visibility as GroupVisibility] ?? visibility;
}

/**
 * Legal visibility conversions, as a lookup rather than a comparison.
 *
 * "A group can move toward being more closed, with one exception -- Secret can
 * loosen to Private -- and nothing may ever become Public again once changed"
 * reads like an ordering, but Secret -> Private is a loosening, so there is no
 * single direction to compare against. A table of the four allowed edges says
 * exactly what the product rule says, with nothing left to infer.
 */
const GROUP_VISIBILITY_CONVERSIONS: Record<GroupVisibility, readonly GroupVisibility[]> = {
  PUBLIC: ["PRIVATE", "SECRET"],
  PRIVATE: ["SECRET"],
  SECRET: ["PRIVATE"],
};

export function canConvertGroupVisibility(from: GroupVisibility, to: GroupVisibility): boolean {
  return GROUP_VISIBILITY_CONVERSIONS[from].includes(to);
}

export const GROUP_MEMBER_ROLES = ["ADMIN", "MEMBER"] as const;
export const groupMemberRoleSchema = z.enum(GROUP_MEMBER_ROLES);
export type GroupMemberRole = z.infer<typeof groupMemberRoleSchema>;

/**
 * One set of words for the three preferences, shared by the Settings page and
 * the group's own panel so the two cannot drift apart.
 */
export const GROUP_NOTIFICATION_PREF_LABELS: Record<GroupNotificationPref, string> = {
  ALL: "All messages",
  MENTIONS: "Only when I'm mentioned",
  NONE: "Nothing",
};

/**
 * A separate lifecycle from `JOIN_REQUEST_STATUSES`, even though the values
 * match -- the same reasoning `MERGE_REQUEST_STATUSES` gives for not reusing
 * the family one: nothing should be able to pass a family join-request status
 * where a group one belongs, and the two are free to diverge later.
 */
export const GROUP_JOIN_REQUEST_STATUSES = ["PENDING", "APPROVED", "DENIED", "CANCELLED"] as const;
export const groupJoinRequestStatusSchema = z.enum(GROUP_JOIN_REQUEST_STATUSES);
export type GroupJoinRequestStatus = z.infer<typeof groupJoinRequestStatusSchema>;

export const GROUP_POST_KINDS = ["MESSAGE", "EVENT", "POLL", "SIGNUP"] as const;
export const groupPostKindSchema = z.enum(GROUP_POST_KINDS);
export type GroupPostKind = z.infer<typeof groupPostKindSchema>;

export const GROUP_ATTACHMENT_KINDS = ["IMAGE", "FILE"] as const;
export const groupAttachmentKindSchema = z.enum(GROUP_ATTACHMENT_KINDS);
export type GroupAttachmentKind = z.infer<typeof groupAttachmentKindSchema>;

export const GROUP_RSVP_RESPONSES = ["YES", "NO", "MAYBE"] as const;
export const groupRsvpResponseSchema = z.enum(GROUP_RSVP_RESPONSES);
export type GroupRsvpResponse = z.infer<typeof groupRsvpResponseSchema>;

const GROUP_RSVP_LABELS: Record<GroupRsvpResponse, string> = {
  YES: "Going",
  NO: "Not going",
  MAYBE: "Maybe",
};
export function groupRsvpResponseLabel(response: string): string {
  return GROUP_RSVP_LABELS[response as GroupRsvpResponse] ?? response;
}

export const GROUP_POST_REPORT_STATUSES = ["PENDING", "RESOLVED", "DISMISSED"] as const;
export const groupPostReportStatusSchema = z.enum(GROUP_POST_REPORT_STATUSES);
export type GroupPostReportStatus = z.infer<typeof groupPostReportStatusSchema>;

/**
 * How long a group post lives before retention hard-deletes it. One constant
 * read by both the scheduled purge (services/group-retention.ts) and this
 * schema's own documentation -- see requirements/groups.md's Retention section
 * for the product rule, including why a thread with a recent reply, or an
 * event not yet in the past, is exempt.
 */
export const POST_RETENTION_YEARS = 5;

export const GROUP_TITLE_MAX = 150;
export const GROUP_DESCRIPTION_MAX = 2000;
export const GROUP_POST_BODY_MAX = 4000;
/** "@everyone" in a post's text mentions every member of the group; see V27. */
export const GROUP_MENTION_EVERYONE = "everyone";
export const GROUP_EVENT_LOCATION_MAX = 200;
export const GROUP_EVENT_TITLE_MAX = 150;
export const GROUP_EVENT_DESCRIPTION_MAX = 2000;
export const GROUP_REPORT_REASON_MAX = 500;
export const GROUP_POLL_QUESTION_MAX = 300;
export const GROUP_POLL_OPTION_MAX = 100;
export const GROUP_POLL_MIN_OPTIONS = 2;
/** Enough for any real choice, and a card that still fits on a phone screen. */
export const GROUP_POLL_MAX_OPTIONS = 10;
/**
 * Sign-ups (see V39__group_signups.sql). The template is only the starting
 * point the organizer picked -- nothing branches on it but the icon.
 */
export const SIGNUP_TEMPLATES = ["POTLUCK", "MEAL_TRAIN", "DATES", "DONATIONS", "CUSTOM"] as const;
export const signupTemplateSchema = z.enum(SIGNUP_TEMPLATES);
export type SignupTemplate = z.infer<typeof signupTemplateSchema>;
/** Whether a signer is asked for a note ("What are you bringing?"). */
export const SIGNUP_NOTE_MODES = ["NONE", "OPTIONAL", "REQUIRED"] as const;
export const signupNoteModeSchema = z.enum(SIGNUP_NOTE_MODES);
export type SignupNoteMode = z.infer<typeof signupNoteModeSchema>;
export const GROUP_SIGNUP_TITLE_MAX = 150;
export const GROUP_SIGNUP_DESCRIPTION_MAX = 2000;
export const GROUP_SIGNUP_INFO_MAX = 1000;
export const GROUP_SIGNUP_PROMPT_MAX = 100;
export const GROUP_SIGNUP_SLOT_LABEL_MAX = 100;
export const GROUP_SIGNUP_NOTE_MAX = 200;
/** A daily meal train for three months, with room to spare. */
export const GROUP_SIGNUP_MAX_SLOTS = 100;
export const GROUP_SIGNUP_MAX_CAPACITY = 999;
export const GROUP_SIGNUP_MAX_WRITE_INS = 50;
/** Most public entries one sign-up takes, as PUBLIC_RSVP_MAX_PER_EVENT does for an event. */
export const PUBLIC_SIGNUP_MAX_ENTRIES = 500;
/** Matches PRAYER_REQUEST_MAX_IMAGES's reasoning: a feed stays readable. */
export const GROUP_POST_MAX_ATTACHMENTS = 10;

export const groupCreateSchema = z
  .object({
    title: z.string().trim().min(1, "A group needs a title").max(GROUP_TITLE_MAX),
    description: trimmedOptional(GROUP_DESCRIPTION_MAX),
    visibility: groupVisibilitySchema.default("PUBLIC"),
    parishWide: z.boolean().default(false),
  })
  .refine((group) => !group.parishWide || group.visibility === "PUBLIC", {
    message: "A parish-wide group has to be public",
    path: ["parishWide"],
  });
export type GroupCreate = z.infer<typeof groupCreateSchema>;

export const groupUpdateSchema = z.object({
  title: z.string().trim().min(1, "A group needs a title").max(GROUP_TITLE_MAX),
  description: trimmedOptional(GROUP_DESCRIPTION_MAX),
});
export type GroupUpdate = z.infer<typeof groupUpdateSchema>;

export const groupParishWideSchema = z.object({ parishWide: z.boolean() });

/** Super admins only. */
export const groupFeedbackChannelSchema = z.object({ enabled: z.boolean() });

export const groupVisibilityChangeSchema = z.object({ visibility: groupVisibilitySchema });
export type GroupVisibilityChange = z.infer<typeof groupVisibilityChangeSchema>;

/** The three admin-only posting/inviting/replying toggles, sent together. */
export const groupSettingsSchema = z.object({
  postingRestricted: z.boolean(),
  invitesRestricted: z.boolean(),
  repliesRestricted: z.boolean(),
});
export type GroupSettings = z.infer<typeof groupSettingsSchema>;

export const groupNotificationPrefUpdateSchema = z.object({
  /** Null means "follow my default" -- the exception is removed. */
  notificationPref: groupNotificationPrefSchema.nullable(),
});
export type GroupNotificationPrefUpdate = z.infer<typeof groupNotificationPrefUpdateSchema>;

export const groupMemberAddSchema = z.object({ personId: uuidSchema });
export type GroupMemberAdd = z.infer<typeof groupMemberAddSchema>;

/** One already-uploaded attachment, as POST /groups/:id/posts attaches it. */
export const groupPostAttachmentSchema = z.object({
  photoKey: z.string().min(1).max(500),
  kind: groupAttachmentKindSchema,
  filename: z.string().trim().min(1).max(255),
  contentType: z.string().min(1).max(255),
  byteSize: z.number().int().positive(),
  width: z.number().int().positive().max(20000).optional(),
  height: z.number().int().positive().max(20000).optional(),
  /** An IMAGE's JPEG copy was uploaded too, for the Friends list email -- see V44. */
  emailCopy: z.boolean().optional(),
});
export type GroupPostAttachment = z.infer<typeof groupPostAttachmentSchema>;

const groupEventFieldsSchema = z
  .object({
    eventTitle: z.string().trim().min(1, "Give the event a title").max(GROUP_EVENT_TITLE_MAX),
    eventDescription: trimmedOptional(GROUP_EVENT_DESCRIPTION_MAX),
    /** yyyy-mm-dd, naive local -- see V16__groups.sql for why not timestamptz. */
    eventDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Pick a date"),
    /** HH:MM, 24-hour, naive local. */
    startTime: z
      .string()
      .regex(/^\d{2}:\d{2}$/)
      .nullable()
      .optional(),
    endTime: z
      .string()
      .regex(/^\d{2}:\d{2}$/)
      .nullable()
      .optional(),
    location: trimmedOptional(GROUP_EVENT_LOCATION_MAX),
    /**
     * Opens the event's share page to anyone with the link, and lets them RSVP
     * without an account. No `.default()`: absent on a PATCH means "leave it",
     * not "turn it off" -- an edit that only fixes the time must not quietly
     * close a page that is printed on a flyer. The create route reads absent
     * as false.
     */
    publicRsvpEnabled: z.boolean().optional(),
  })
  .refine((v) => !v.endTime || Boolean(v.startTime), {
    message: "An end time needs a start time",
    path: ["endTime"],
  });

const groupPollFieldsSchema = z
  .object({
    question: z.string().trim().min(1, "Ask a question").max(GROUP_POLL_QUESTION_MAX),
    options: z
      .array(z.string().trim().min(1, "An option cannot be blank").max(GROUP_POLL_OPTION_MAX))
      .min(GROUP_POLL_MIN_OPTIONS, `A poll needs at least ${GROUP_POLL_MIN_OPTIONS} options`)
      .max(GROUP_POLL_MAX_OPTIONS, `A poll can have at most ${GROUP_POLL_MAX_OPTIONS} options`),
    /** Whether a member may pick several options rather than one. */
    allowsMultiple: z.boolean().default(false),
  })
  .refine((v) => new Set(v.options.map((o) => o.toLowerCase())).size === v.options.length, {
    message: "Each option must be different",
    path: ["options"],
  });

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Pick a date");

/**
 * One slot as the organizer edits it. `id` is set for a slot that already
 * exists (an edit keeps its entries); absent, it is a new slot. A slot with
 * neither a date nor a label is a general "anything" slot.
 */
export const groupSignupSlotInputSchema = z.object({
  id: uuidSchema.optional(),
  date: isoDate.nullable().optional(),
  label: trimmedOptional(GROUP_SIGNUP_SLOT_LABEL_MAX),
  /** Null or absent: unlimited. */
  capacity: z.number().int().min(1).max(GROUP_SIGNUP_MAX_CAPACITY).nullable().optional(),
});
export type GroupSignupSlotInput = z.infer<typeof groupSignupSlotInputSchema>;

export const groupSignupFieldsSchema = z
  .object({
    title: z.string().trim().min(1, "Give the sign-up a title").max(GROUP_SIGNUP_TITLE_MAX),
    description: trimmedOptional(GROUP_SIGNUP_DESCRIPTION_MAX),
    template: signupTemplateSchema.default("CUSTOM"),
    recipientPersonId: uuidSchema.nullable().optional(),
    importantInfo: trimmedOptional(GROUP_SIGNUP_INFO_MAX),
    noteMode: signupNoteModeSchema.default("NONE"),
    notePrompt: trimmedOptional(GROUP_SIGNUP_PROMPT_MAX),
    writeInsEnabled: z.boolean().default(false),
    /** Null: no limit. */
    writeInMax: z.number().int().min(1).max(GROUP_SIGNUP_MAX_WRITE_INS).nullable().optional(),
    /** As for an event: absent on a PATCH leaves it; the create route reads absent as false. */
    publicEnabled: z.boolean().optional(),
    /** Last day sign-ups are taken. */
    closesOn: isoDate.nullable().optional(),
    /**
     * The organizer's slots, in order. Empty means one general unlimited slot.
     * Write-ins are never listed here: they belong to the people who added them.
     */
    slots: z
      .array(groupSignupSlotInputSchema)
      .max(GROUP_SIGNUP_MAX_SLOTS, `A sign-up can have at most ${GROUP_SIGNUP_MAX_SLOTS} slots`)
      .default([]),
  })
  .superRefine((value, ctx) => {
    const ids = value.slots.map((s) => s.id).filter(Boolean);
    if (new Set(ids).size !== ids.length) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["slots"], message: "Duplicate slot" });
    }
    const keys = value.slots.map((s) => `${s.date ?? ""}|${(s.label ?? "").toLowerCase()}`);
    if (new Set(keys).size !== keys.length) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["slots"],
        message: "Each slot must be different",
      });
    }
    if (value.slots.length > 1 && value.slots.some((s) => !s.date && !s.label)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["slots"],
        message: "Give each slot a date or a name",
      });
    }
  });
export type GroupSignupFields = z.infer<typeof groupSignupFieldsSchema>;

/**
 * Signing up. Either `slotId` (an existing slot) or `writeIn` (the signer's own
 * item, which becomes a new slot) -- never both.
 */
export const signupEntryCreateSchema = z
  .object({
    slotId: uuidSchema.optional(),
    writeIn: z.string().trim().min(1).max(GROUP_SIGNUP_SLOT_LABEL_MAX).optional(),
    quantity: z.number().int().min(1).max(GROUP_SIGNUP_MAX_CAPACITY).default(1),
    note: trimmedOptional(GROUP_SIGNUP_NOTE_MAX),
    /**
     * Whom the entry is for, when not the caller: someone in their family, or
     * -- for the organizer and moderators -- anyone in the parish.
     */
    personId: uuidSchema.optional(),
  })
  .refine((v) => Boolean(v.slotId) !== Boolean(v.writeIn), {
    message: "Pick a slot or name what you are bringing",
    path: ["slotId"],
  });
export type SignupEntryCreate = z.infer<typeof signupEntryCreateSchema>;

/** Changing an entry. Absent fields stay as they are; `writeIn` renames a write-in. */
export const signupEntryUpdateSchema = z.object({
  quantity: z.number().int().min(1).max(GROUP_SIGNUP_MAX_CAPACITY).optional(),
  note: trimmedOptional(GROUP_SIGNUP_NOTE_MAX),
  writeIn: z.string().trim().min(1).max(GROUP_SIGNUP_SLOT_LABEL_MAX).optional(),
});
export type SignupEntryUpdate = z.infer<typeof signupEntryUpdateSchema>;

/** Signing up through the public share page: an entry, plus who you are. */
export const publicSignupEntryCreateSchema = signupEntryCreateSchema.and(
  z.object({
    firstName: z.string().trim().min(1, "Enter your first name").max(100),
    lastName: z.string().trim().min(1, "Enter your last name").max(100),
    email: z.string().trim().toLowerCase().email("Enter a valid email address").max(254),
  })
);
export type PublicSignupEntryCreate = z.infer<typeof publicSignupEntryCreateSchema>;

/** Changing or cancelling a public entry needs the token handed back when it was made. */
export const publicSignupEntryUpdateSchema = signupEntryUpdateSchema.extend({
  editToken: z.string().min(16).max(128),
});
export const publicSignupEntryDeleteSchema = z.object({
  editToken: z.string().min(16).max(128),
});

export const groupPostCreateSchema = z
  .object({
    kind: groupPostKindSchema.default("MESSAGE"),
    body: trimmedOptional(GROUP_POST_BODY_MAX),
    parentPostId: uuidSchema.nullable().optional(),
    mentionedAppUserIds: z.array(uuidSchema).max(50).default([]),
    mentionsEveryone: z.boolean().default(false),
    attachments: z.array(groupPostAttachmentSchema).max(GROUP_POST_MAX_ATTACHMENTS).default([]),
    event: groupEventFieldsSchema.optional(),
    poll: groupPollFieldsSchema.optional(),
    signup: groupSignupFieldsSchema.optional(),
    /**
     * Also email it to the parish's Friends email list. App administrators
     * only (checked by the route), and only for a plain top-level message with
     * words. Photos are shown in the email and files linked, through public
     * links -- see V42__friends_email_list.sql and V43.
     */
    sendToFriends: z.boolean().default(false),
  })
  .superRefine((value, ctx) => {
    if (value.sendToFriends) {
      const reason =
        value.kind !== "MESSAGE"
          ? "Only a message can be sent to the Friends list, not an event, poll or sign-up"
          : value.parentPostId
            ? "A reply cannot be sent to the Friends list"
            : !value.body
              ? "Say something to send to the Friends list"
              : null;
      if (reason) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["sendToFriends"], message: reason });
      }
    }
    // Words, or at least a picture or file to show: an attachment alone is a message.
    if (value.kind === "MESSAGE" && !value.body && value.attachments.length === 0) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["body"],
        message: "Say something, or attach a picture or file",
      });
    }
    if (value.kind === "EVENT" && !value.event) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["event"],
        message: "An event needs its details",
      });
    }
    if (value.kind === "EVENT" && value.parentPostId) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["parentPostId"],
        message: "A reply cannot be an event",
      });
    }
    if (value.kind === "POLL" && !value.poll) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["poll"],
        message: "A poll needs a question and options",
      });
    }
    if (value.kind === "POLL" && value.parentPostId) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["parentPostId"],
        message: "A reply cannot be a poll",
      });
    }
    if (value.kind === "SIGNUP" && !value.signup) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["signup"],
        message: "A sign-up needs its details",
      });
    }
    if (value.kind === "SIGNUP" && value.parentPostId) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["parentPostId"],
        message: "A reply cannot be a sign-up",
      });
    }
  });
export type GroupPostCreate = z.infer<typeof groupPostCreateSchema>;

export const groupPostUpdateSchema = z.object({
  /** Absent leaves the text alone; blank clears it, which only a message that keeps an attachment may do. */
  body: trimmedOptional(GROUP_POST_BODY_MAX),
  /** Ids of this message's existing attachments to take off it. */
  removeAttachmentIds: z.array(uuidSchema).max(GROUP_POST_MAX_ATTACHMENTS).optional(),
  /** Newly uploaded attachments to add after the ones it already has. */
  addAttachments: z.array(groupPostAttachmentSchema).max(GROUP_POST_MAX_ATTACHMENTS).optional(),
  /** Absent leaves mentions alone, so an event-only edit cannot wipe them. */
  mentionedAppUserIds: z.array(uuidSchema).max(50).optional(),
  /** Absent leaves @everyone alone, for the same reason. */
  mentionsEveryone: z.boolean().optional(),
  event: groupEventFieldsSchema.optional(),
  signup: groupSignupFieldsSchema.optional(),
});
export type GroupPostUpdate = z.infer<typeof groupPostUpdateSchema>;

export const groupRsvpSchema = z.object({
  response: groupRsvpResponseSchema,
  guestCount: z.number().int().min(0).max(50).default(0),
  /**
   * Whom the RSVP is for, when not the caller: someone in their family, or --
   * for the event's author, group admins and parish admins -- anyone in the
   * parish.
   */
  personId: uuidSchema.optional(),
});
export type GroupRsvp = z.infer<typeof groupRsvpSchema>;

/**
 * The caller's whole ballot on a poll, replacing whatever they had. Empty takes
 * their vote back; more than one id is only allowed on a multiple-choice poll.
 */
export const groupPollVoteSchema = z.object({
  optionIds: z.array(uuidSchema).max(GROUP_POLL_MAX_OPTIONS),
});
export type GroupPollVote = z.infer<typeof groupPollVoteSchema>;

/**
 * Most different emoji one group post or prayer request can carry, as Slack
 * caps it -- keeps a row of pills sane.
 */
export const REACTION_MAX_EMOJI = 20;

const EMOJI_GRAPHEME =
  /^(?:\p{Extended_Pictographic}|\p{Regional_Indicator}|[0-9#*]\uFE0F?\u20E3)/u;

/**
 * Exactly one emoji: a single grapheme (so a skin tone, a ZWJ family, a flag or
 * a keycap each count as one) that begins like an emoji. Not the `v`-flag
 * RGI_Emoji property, which this file's ES2022 target cannot spell and an older
 * Safari -- this module is shared with the SPA -- would throw on at load.
 */
export function isSingleEmoji(value: string): boolean {
  return [...new Intl.Segmenter().segment(value)].length === 1 && EMOJI_GRAPHEME.test(value);
}

export const reactionEmojiSchema = z
  .string()
  .max(32)
  .refine(isSingleEmoji, { message: "That is not a single emoji" });

export const groupPostReportSchema = z.object({
  reason: trimmedOptional(GROUP_REPORT_REASON_MAX),
});
export type GroupPostReport = z.infer<typeof groupPostReportSchema>;

export interface GroupMemberDto {
  personId: string;
  appUserId: string;
  name: string;
  thumbUrl: string | null;
  role: GroupMemberRole;
  joinedAt: string;
}

export interface GroupJoinRequestDto {
  id: string;
  groupId: string;
  groupTitle: string;
  personId: string;
  personName: string;
  status: GroupJoinRequestStatus;
  requestedAt: string;
  decidedAt: string | null;
}

/** A row in the groups list. */
export interface GroupSummaryDto {
  id: string;
  title: string;
  description: string | null;
  visibility: GroupVisibility;
  memberCount: number;
  archivedAt: string | null;
  /** The caller's own role, or null when they are not a member. */
  myRole: GroupMemberRole | null;
  /** Posts since the caller's `last_read_at` for this group. */
  unreadCount: number;
  /**
   * Anything by someone else since the caller's `last_read_at` -- posts,
   * replies, edits, deletes, reactions, RSVPs, poll votes. What bolds the name.
   */
  hasUpdates: boolean;
  /** The caller's own undecided request to join this group, if any. */
  pendingJoinRequestId: string | null;
  /** Whether the caller has pinned this group to the top of their list. */
  pinned: boolean;
  /** Everyone in the parish with an account is a member, and nobody can leave. */
  parishWide: boolean;
}

/** A group's feedback channel setting -- see services/group-feedback.ts. */
export interface GroupFeedbackChannelDto {
  /** Only threads started after this are sent. Null when it is not a feedback channel. */
  since: string | null;
  /** False when this deployment has no Claude routine to send to. */
  configured: boolean;
}

/** One attempt to send a thread to Claude. Super admins only. */
export interface GroupFeedbackSessionDto {
  id: string;
  status: "PENDING" | "STARTED" | "FAILED";
  sessionUrl: string | null;
  /** Null unless it failed. "unknown" means a session may have started anyway. */
  error: "not_configured" | "rejected" | "rate_limited" | "unknown" | null;
  createdAt: string;
}

export interface GroupDto extends GroupSummaryDto {
  organizationId: string;
  /** Null for everybody but a super admin, who is the only one told it exists. */
  feedbackChannel: GroupFeedbackChannelDto | null;
  postingRestricted: boolean;
  invitesRestricted: boolean;
  repliesRestricted: boolean;
  createdByPersonId: string | null;
  createdByName: string | null;
  createdAt: string;
  members: GroupMemberDto[];
  /** Requests waiting on the caller to decide. Empty unless the caller is an admin. */
  pendingJoinRequests: GroupJoinRequestDto[];
  /** The caller's exception for this group, or null when they follow their default. */
  notificationPref: GroupNotificationPref | null;
  /** The caller's account-wide default, so the panel can name what "default" means. */
  notificationPrefDefault: GroupNotificationPref;
  /**
   * Per-row capability flags, as on PersonDto.canEdit -- the SPA renders off
   * these rather than re-deriving the membership/role/restriction rules in two
   * places. See services/groups.ts groupAccess for where they come from.
   */
  canPost: boolean;
  canInvite: boolean;
  canReply: boolean;
  /** False in a parish-wide group, which nobody leaves. */
  canLeave: boolean;
  /** False in a parish-wide group, which nobody is removed from. */
  canRemoveMembers: boolean;
  /** May add or remove the caller's own emoji reactions. */
  canReact: boolean;
  canModerate: boolean;
  canConvertVisibility: GroupVisibility[];
  canArchive: boolean;
  canRequestToJoin: boolean;
  /**
   * True when the caller can see this group only because they are a parish
   * admin and not a member -- what the UI discloses (see
   * requirements/groups.md, Membership & Admins). Always false for Public
   * groups, which anyone can read.
   */
  viewingAsAdmin: boolean;
}

export interface GroupEventDto {
  title: string;
  description: string | null;
  eventDate: string;
  startTime: string | null;
  endTime: string | null;
  location: string | null;
  /**
   * Members' headcounts by answer, plus `publicAttending`: everyone who RSVP'd
   * through the public share page *and their guests*. Members' guests are not
   * in `yes` -- that is a count of people answering, as it always was.
   */
  rsvpCounts: { yes: number; no: number; maybe: number; publicAttending: number };
  /** The caller's own RSVP, or null if they have not answered. */
  myRsvp: { response: GroupRsvpResponse; guestCount: number } | null;
  /**
   * What /e/<shareToken> resolves. Only ever on this authenticated DTO, so only
   * somebody who can already read the event learns it. Never rotated.
   */
  shareToken: string;
  /** Whether the share page is open to people without an account. */
  publicRsvpEnabled: boolean;
  /**
   * The caller's family, less the caller, each with their RSVP: the people
   * anyone may answer for besides themselves.
   */
  household: HouseholdRsvpDto[];
  /**
   * The event's author, a group admin or a parish admin -- who may RSVP for
   * anyone in the parish, not only themselves and their family.
   */
  canRsvpForAnyone: boolean;
}

/** Someone in the caller's family, as the "answer for" pickers show them. */
export interface HouseholdMemberDto {
  personId: string;
  name: string;
  thumbUrl: string | null;
}

export interface HouseholdRsvpDto extends HouseholdMemberDto {
  rsvp: { response: GroupRsvpResponse; guestCount: number } | null;
}

/**
 * Somebody who RSVP'd through the public share page, without an account.
 * Always "going" -- the public form has no other answer.
 */
export interface PublicEventRsvpDto {
  id: string;
  firstName: string;
  lastName: string;
  guestCount: number;
  createdAt: string;
  /**
   * Only for the event's author and the group's moderators, who may need to
   * follow up; null for everyone else. A plain member reading the roster has
   * no reason to collect a stranger's address.
   */
  email: string | null;
}

/** Most public RSVPs one event takes before the endpoint answers 429. */
export const PUBLIC_RSVP_MAX_PER_EVENT = 500;

/** The public share page's RSVP form. Every field is required. */
export const publicEventRsvpSchema = z.object({
  firstName: z.string().trim().min(1, "Enter your first name").max(100),
  lastName: z.string().trim().min(1, "Enter your last name").max(100),
  email: z.string().trim().toLowerCase().email("Enter a valid email address").max(254),
  // No .default(): the form requires the field, and 0 is a real answer to it.
  guestCount: z
    .number({
      error: (issue) => (issue.input === undefined ? "Enter the number of guests" : undefined),
    })
    .int()
    .min(0)
    .max(50),
});
export type PublicEventRsvpInput = z.infer<typeof publicEventRsvpSchema>;

/**
 * "Request to join" from the share page. The organization is the event's,
 * looked up from the token -- an anonymous caller never gets to name one.
 */
export const publicJoinRequestSchema = publicEventRsvpSchema.omit({ guestCount: true });
export type PublicJoinRequestInput = z.infer<typeof publicJoinRequestSchema>;

/**
 * An event as the public share page shows it, to anyone holding the URL.
 *
 * Only ever returned when the organizer ticked "Allow Public RSVP"; otherwise
 * the endpoint 404s, indistinguishable from a made-up token. Even then it
 * carries no names -- not the members', not other strangers' -- and no photos.
 */
export interface PublicEventDto {
  title: string;
  description: string | null;
  /** yyyy-mm-dd, naive local, as stored -- see V16__groups.sql. */
  eventDate: string;
  startTime: string | null;
  endTime: string | null;
  location: string | null;
  /** The post's soft delete. A cancelled event still answers, so a printed flyer can say so. */
  cancelled: boolean;
  publicRsvpEnabled: boolean;
  organizationName: string;
  /** PUBLIC groups only; null for PRIVATE and SECRET -- a secret group must not be named. */
  groupName: string | null;
  /**
   * Headcounts only, whatever the group's visibility. Never names.
   *
   * `attending` is everyone coming: members who said yes, their guests, and
   * everybody who RSVP'd through this page with theirs -- the same figure as
   * the roster's "total attending". `yes` counts members answering only.
   */
  rsvpCounts: { yes: number; no: number; maybe: number; attending: number };
  // No group or post id: a reader who signs in is sent on by
  // /api/events/by-token, so this payload never needs to carry a secret
  // group's id to anyone.
}

/** What /api/events/by-token/:token resolves a share token to, and nothing more. */
export interface EventTokenTargetDto {
  groupId: string;
  postId: string;
}

/**
 * One person's RSVP, for the full roster behind `GroupEventDto.rsvpCounts` --
 * that only ever carries headcounts, never who or how many guests. `guestCount`
 * is only ever nonzero for a YES, since `groupRsvpSchema` is the only place it
 * is written and nothing stops the field being set before a YES, but the UI
 * only surfaces it there.
 */
export interface GroupEventRsvpDto {
  personId: string;
  name: string;
  thumbUrl: string | null;
  response: GroupRsvpResponse;
  guestCount: number;
  /** Who answered, when it was somebody other than the person -- family or the organizer. */
  respondedByName: string | null;
}

export interface GroupPollVoterDto {
  personId: string;
  name: string;
}

export interface GroupPollOptionDto {
  id: string;
  label: string;
  voteCount: number;
  /** Whether the caller picked this option -- what marks it selected. */
  votedByMe: boolean;
  /** Everyone who picked it, earliest first. Polls are not anonymous. */
  voters: GroupPollVoterDto[];
}

export interface GroupPollDto {
  question: string;
  allowsMultiple: boolean;
  /** People who voted at all -- on a multiple-choice poll, fewer than the sum of the counts. */
  voterCount: number;
  /** In the order the author listed them. */
  options: GroupPollOptionDto[];
}

export interface SignupEntryDto {
  id: string;
  /** Null for somebody who signed up through the public page. */
  personId: string | null;
  name: string;
  quantity: number;
  note: string | null;
  isPublic: boolean;
  /** Whether this is the caller's own entry. */
  isMine: boolean;
  /** Someone in the caller's family, whom the caller may sign up and change. */
  isFamily: boolean;
  /** Public entries only, and only for the organizer and moderators. */
  email: string | null;
  /** Yours, your family's, or -- for the organizer and moderators -- anyone's member entry. */
  canEdit: boolean;
  canRemove: boolean;
  /** Who signed this person up, when it was somebody else. */
  signedUpByName: string | null;
}

export interface SignupSlotDto {
  id: string;
  date: string | null;
  label: string | null;
  /** Null: unlimited. */
  capacity: number | null;
  /** Sum of the entries' quantities. */
  taken: number;
  isWriteIn: boolean;
  /** A dated slot whose day is over, or the whole sign-up closed. */
  closed: boolean;
  entries: SignupEntryDto[];
}

export interface GroupSignupDto {
  title: string;
  description: string | null;
  template: SignupTemplate;
  recipient: { personId: string; name: string } | null;
  importantInfo: string | null;
  noteMode: SignupNoteMode;
  notePrompt: string | null;
  writeInsEnabled: boolean;
  writeInMax: number | null;
  writeInCount: number;
  publicEnabled: boolean;
  /** What /s/<shareToken> resolves. Never rotated. */
  shareToken: string;
  closesOn: string | null;
  /** Past `closesOn`, or the post deleted. */
  closed: boolean;
  /** The organizer's slots in order, then write-ins in the order they were added. */
  slots: SignupSlotDto[];
  /**
   * Organizer or moderator: may see public addresses, sign anyone in the
   * parish up, and change or remove anyone's entry.
   */
  canManage: boolean;
  /** The caller's family, less the caller -- whom anyone may sign up besides themselves. */
  household: HouseholdMemberDto[];
}

/** An entry as the public page shows it: what, never who. */
export interface PublicSignupEntryDto {
  id: string;
  quantity: number;
  note: string | null;
}

export interface PublicSignupSlotDto {
  id: string;
  date: string | null;
  label: string | null;
  capacity: number | null;
  taken: number;
  isWriteIn: boolean;
  closed: boolean;
  entries: PublicSignupEntryDto[];
}

/**
 * A sign-up as its public share page shows it. Only returned when the organizer
 * opened it to the public; even then, no names -- not members', not strangers'.
 */
export interface PublicSignupDto {
  title: string;
  description: string | null;
  template: SignupTemplate;
  importantInfo: string | null;
  noteMode: SignupNoteMode;
  notePrompt: string | null;
  writeInsEnabled: boolean;
  writeInMax: number | null;
  writeInCount: number;
  closesOn: string | null;
  closed: boolean;
  cancelled: boolean;
  organizationName: string;
  /** PUBLIC groups only. */
  groupName: string | null;
  slots: PublicSignupSlotDto[];
}

/** What a public sign-up returns: the only time the edit token is ever seen. */
export interface PublicSignupEntryCreatedDto {
  entryId: string;
  editToken: string;
}

/** What /api/signups/by-token/:token resolves a share token to. */
export interface SignupTokenTargetDto {
  groupId: string;
  postId: string;
}

export interface GroupPostAttachmentDto {
  id: string;
  kind: GroupAttachmentKind;
  filename: string;
  contentType: string;
  byteSize: number;
  /** Only set for an IMAGE attachment. */
  thumbUrl: string | null;
  fullUrl: string | null;
  width: number | null;
  height: number | null;
  /** The raw object, for a FILE attachment's download link. */
  downloadUrl: string | null;
}

export interface GroupPostMentionDto {
  appUserId: string;
  personId: string;
  name: string;
}

/**
 * A group a post # mentions, as the caller may see it (see
 * services/group-mentions.ts). `title` is null when the caller may not know
 * the group's name -- it reads "#secret group". `linkable` is false for that,
 * and for a group that has since been deleted.
 */
export interface GroupMentionDto {
  groupId: string;
  title: string | null;
  linkable: boolean;
}

/**
 * Somebody who reacted. A group post's reactors carry no photo -- the group page
 * already has its member list to find one in -- while a prayer request's do,
 * since that page has no list of people to look them up from.
 */
export interface ReactorDto extends GroupPostMentionDto {
  thumbUrl?: string | null;
}

/**
 * One emoji on a group post or a prayer request, with everyone who put it
 * there, earliest first.
 */
export interface ReactionDto {
  emoji: string;
  /** Whether the caller is among `reactors` -- what highlights the pill and makes a click remove. */
  reactedByMe: boolean;
  reactors: ReactorDto[];
}

export interface GroupPostDto {
  id: string;
  groupId: string;
  authorPersonId: string;
  authorName: string;
  authorThumbUrl: string | null;
  parentPostId: string | null;
  kind: GroupPostKind;
  /** Null for a deleted post -- the tombstone copy is in `deletedAt`/`deletedBySelf`. */
  body: string | null;
  editedAt: string | null;
  deletedAt: string | null;
  /** Whether the author removed it themselves, vs. a group or parish admin. */
  deletedBySelf: boolean | null;
  createdAt: string;
  attachments: GroupPostAttachmentDto[];
  mentions: GroupPostMentionDto[];
  /** Whether the post says "@everyone"; false for a deleted post. */
  mentionsEveryone: boolean;
  /** The groups the body # mentions, resolved for the caller; empty for a deleted post. */
  groupMentions: GroupMentionDto[];
  /** In the order each emoji was first used; empty for a deleted post. */
  reactions: ReactionDto[];
  event: GroupEventDto | null;
  /** Null for anything but a poll, and for a deleted one. */
  poll: GroupPollDto | null;
  /** Null for anything but a sign-up, and for a deleted one. */
  signup: GroupSignupDto | null;
  /** How many replies exist, whether or not this response included them. */
  replyCount: number;
  /** When the newest reply was posted, or null with none -- what the feed's reply summary says. */
  lastReplyAt: string | null;
  canEdit: boolean;
  canDelete: boolean;
  canReport: boolean;
  /** A cancelled event its own author cancelled can be re-activated by that author. */
  canRestore: boolean;
  /**
   * Set when the message was also emailed to the Friends email list: PENDING
   * until it has gone to everybody, then SENT with how many it reached. Null
   * for everything else, and for a deleted message.
   */
  friendsEmail: GroupPostFriendsEmailDto | null;
}

export interface GroupPostFriendsEmailDto {
  status: "PENDING" | "SENT";
  /** Addresses it has gone to so far. */
  recipients: number;
}

export interface GroupPostReportDto {
  id: string;
  groupId: string;
  groupTitle: string;
  postId: string | null;
  postExcerpt: string;
  reporterName: string | null;
  reason: string | null;
  status: GroupPostReportStatus;
  createdAt: string;
}

/** One row of the Files tab -- an attachment plus enough of its post to show context. */
/**
 * What an open group page polls: a stamp that changes whenever anything in the
 * group does, and who else is typing right now.
 */
export interface GroupLiveDto {
  activityAt: string;
  typing: string[];
}

export interface GroupFileDto {
  postId: string;
  postCreatedAt: string;
  authorPersonId: string;
  authorName: string;
  attachment: GroupPostAttachmentDto;
}

// ---------------------------------------------------------------------------
// Special dates
//
// The refinements here intentionally mirror the CHECK constraints in
// V1__init.sql: the database is the backstop, this is the useful error message.
// ---------------------------------------------------------------------------

/**
 * A name day defined relative to a reference feast, rather than a fixed month
 * and day -- "the 2nd Sunday after Pascha" rather than "26 April". Mirrors
 * `special_dates_rule_*` in V33__relative_name_days.sql.
 *
 * `count` is 0-based for `unit: "DAYS"` (0 is the feast itself) and 1-based for
 * `unit: "WEEKDAY"`, because counting weekdays is strict: "1 Sunday after
 * Pascha" is the Sunday following it, not Pascha itself, which is always a
 * Sunday.
 */
export const specialDateRuleSchema = z
  .object({
    reference: moveableFeastSchema,
    direction: ruleDirectionSchema,
    unit: ruleUnitSchema,
    count: z.number().int().min(0).max(365),
    weekday: z.number().int().min(0).max(6).nullable().optional(),
  })
  .superRefine((value, ctx) => {
    if (value.unit === "WEEKDAY") {
      if (value.weekday == null) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["weekday"],
          message: "Choose which day of the week to count",
        });
      }
      if (value.count < 1) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["count"],
          message: 'Counting a day of the week starts at one -- the feast itself is "0 days after"',
        });
      }
    } else if (value.weekday != null) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["weekday"],
        message: "A day offset does not need a day of the week",
      });
    }
  })
  // `0 days before` and `0 days after` the same feast name the same day, so
  // direction is normalized to keep stored rules and audit entries from
  // disagreeing about something that is not actually a difference.
  .transform((value) => ({
    ...value,
    direction: value.unit === "DAYS" && value.count === 0 ? ("AFTER" as const) : value.direction,
    weekday: value.unit === "WEEKDAY" ? (value.weekday ?? null) : null,
  }));
export type SpecialDateRule = z.infer<typeof specialDateRuleSchema>;

export const specialDateWriteSchema = z
  .object({
    type: specialDateTypeSchema,
    month: z.number().int().min(1).max(12).nullable().optional(),
    day: z.number().int().min(1).max(31).nullable().optional(),
    year: z.number().int().min(1800).max(2200).nullable().optional(),
    showYearCount: z.boolean().default(false),
    relatedPersonId: uuidSchema.nullable().optional(),
    /** Only a FEAST_DAY may carry a rule in place of a month and day. */
    rule: specialDateRuleSchema.nullable().optional(),
  })
  .superRefine((value, ctx) => {
    const { type, year, showYearCount, relatedPersonId, month, day, rule } = value;

    if (showYearCount && year == null) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["year"],
        message: "Select a full date (month, day and year) to show the age or number of years",
      });
    }

    if (type === "ANNIVERSARY") {
      if (year == null) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["year"],
          message: "A wedding anniversary needs a full month, day and year",
        });
      }
      if (!relatedPersonId) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["relatedPersonId"],
          message: "A wedding anniversary must link two people",
        });
      }
    } else if (relatedPersonId) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["relatedPersonId"],
        message: "Only a wedding anniversary links two people",
      });
    }

    if (type === "FEAST_DAY" && year != null) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["year"],
        message: "A feast day is a month and day only",
      });
    }

    if (rule != null && type !== "FEAST_DAY") {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["rule"],
        message: "Only a name day can be set relative to a church feast",
      });
    }

    if (rule != null && (month != null || day != null)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["rule"],
        message: "A date is either a fixed day or relative to a feast, not both",
      });
    }

    if (rule == null) {
      if (month == null || day == null) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["day"],
          message: "Choose a month and day",
        });
      } else if (!isRealDate(month, day, year ?? null)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["day"],
          message: "That date does not exist",
        });
      }
    }
  });
export type SpecialDateWrite = z.infer<typeof specialDateWriteSchema>;

export interface SpecialDateDto {
  id: string;
  personId: string;
  personName: string;
  type: SpecialDateType;
  /** Null when `rule` is set instead -- a relative name day has no fixed day. */
  month: number | null;
  day: number | null;
  /**
   * Null both when no year was recorded and when this viewer may not see the
   * one that was -- deliberately indistinguishable, since telling the two apart
   * would leak the very fact that a hidden year exists. See
   * canSeeSpecialDateYear in services/persons.ts.
   */
  year: number | null;
  showYearCount: boolean;
  relatedPersonId: string | null;
  relatedPersonName: string | null;
  /** The patron saint whose day this is; only set for FEAST_DAY. */
  patronSaint: string | null;
  /** How a relative name day is set; null for a fixed month and day. */
  rule: SpecialDateRule | null;
}

/** One special date on one calendar day, with the age/years already worked out. */
export interface SpecialDateOccurrenceDto extends SpecialDateDto {
  /** ISO yyyy-mm-dd of the occurrence in the requested window. */
  date: string;
  /**
   * Age for a birthday, years married for an anniversary. Null when the person
   * did not opt in to showing it, or when no year is recorded.
   */
  yearCount: number | null;
}

export interface UpcomingDatesDto {
  start: string;
  end: string;
  days: { date: string; dates: SpecialDateOccurrenceDto[] }[];
}

// ---------------------------------------------------------------------------
// Map view
// ---------------------------------------------------------------------------
/**
 * One thing that lives at an address, as the map draws it.
 *
 * "If people share the exact same address AND are in the same family, show only
 * the family name; if people share an address that aren't in the same family,
 * you must show all of those people." So an address yields a mixture: one entry
 * per family with two or more people there, plus one entry per person who is
 * the only one of theirs there. A house shared by two families and a lodger is
 * three entries, not six people and not one address.
 *
 * A `"person"` entry is therefore not the same as somebody with no family. It
 * is whoever is on their own at this address -- a lodger, or the one member of
 * a household who lives here while the rest of them are elsewhere. There is no
 * group to name in either case, so both are shown as themselves.
 */
/**
 * One person at an address.
 *
 * Names arrive in parts rather than joined, because `Avatar` builds initials
 * from them and would otherwise have to split a string back up -- which gets
 * "Anna Maria Popov" wrong.
 */
export interface MapMemberDto {
  id: string;
  firstName: string;
  lastName: string | null;
  thumbUrl: string | null;
}

export interface MapOccupantDto {
  /**
   * `"family"` only when two or more of them live at this address. One on
   * their own is a `"person"`, however many relatives they have elsewhere.
   */
  kind: "family" | "person";
  /** A family id or a person id, depending on `kind`. */
  id: string;
  /** The family name, or the person's full name. */
  label: string;
  /**
   * For a family, everyone in it who lives here -- the drawer lists them and
   * each one links into the directory, and there are always at least two of
   * them. For a person, just themselves: the panel needs their name in parts
   * for an avatar, and a one-element list beats a second optional field that
   * only one of the two kinds ever fills in.
   */
  members: MapMemberDto[];
}

/** One pin. Everybody at the same address shares it, by construction. */
export interface MapLocationDto {
  placeId: string;
  latitude: number;
  longitude: number;
  formattedAddress: string;
  occupants: MapOccupantDto[];
}

export interface MapDto {
  /**
   * Where to open. Null when the parish has saved no church address, or has
   * saved one that would not geocode -- in which case the map centres on the
   * centroid of everybody instead, and admins are told to fix it.
   */
  church: { latitude: number; longitude: number; formattedAddress: string } | null;
  locations: MapLocationDto[];
  /**
   * How many people have an address that could not be placed. Shown to admins
   * as a count rather than a list: it is a prompt to go and look, and naming
   * them on a map page they are absent from would be a second directory.
   */
  unmappedCount: number;
}

// ---------------------------------------------------------------------------
// Admin: organizations and invitations
// ---------------------------------------------------------------------------
/**
 * The church's own address, and the switch that decides whether this parish
 * has a map at all.
 *
 * Split out from `organizationWriteSchema` because the two are edited by
 * different people. An admin may set their parish's address -- they are the
 * one warned that it is missing, and a warning about something only a super
 * admin can fix is a dead end -- but only a super admin may turn Map View on,
 * because that switch starts a billable Google integration.
 */
export const organizationAddressSchema = addressSchema;
export type OrganizationAddress = z.infer<typeof organizationAddressSchema>;

export const organizationWriteSchema = z.object({
  name: z.string().trim().min(1).max(150),
  slug: z
    .string()
    .trim()
    .toLowerCase()
    .regex(/^[a-z0-9]([a-z0-9-]*[a-z0-9])?$/, "Lowercase letters, numbers and hyphens only")
    .max(60),
  /**
   * Optional so that every caller written before the map existed still
   * validates. Absent means "leave it as it is", not "switch it off" -- this
   * schema is deliberately not `.partial()`, so the distinction has to be
   * carried by the field itself.
   */
  mapViewEnabled: z.boolean().optional(),
  ...organizationAddressSchema.shape,
});
export type OrganizationWrite = z.infer<typeof organizationWriteSchema>;

/**
 * The church's own address, as an administrator sees it.
 *
 * Narrower than `OrganizationDto` on purpose: it is what
 * `GET`/`PATCH /api/organizations/current` deal in, and those exist so an
 * administrator can fix the address Map View warns them about without being
 * handed -- or being able to change -- the parish name, its short name or the
 * Map View switch.
 */
// ---------------------------------------------------------------------------
// Loading screens
// ---------------------------------------------------------------------------

/** The picture: one drawn in the app, one the church uploaded, or none. */
export const LOADING_SCREEN_ARTWORKS = [
  "CHRISTMAS",
  "THEOPHANY",
  "PASCHA",
  "IMAGE",
  "NONE",
] as const;
export type LoadingScreenArtwork = (typeof LOADING_SCREEN_ARTWORKS)[number];
export const LOADING_SCREEN_ARTWORK_LABELS: Record<LoadingScreenArtwork, string> = {
  CHRISTMAS: "Bethlehem star",
  THEOPHANY: "Dove over the Jordan",
  PASCHA: "Orthodox cross",
  IMAGE: "Your own image",
  NONE: "No picture",
};

export const LOADING_SCREEN_ANIMATIONS = [
  "NONE",
  "FADE",
  "ZOOM",
  "GLOW",
  "SNOW",
  "RIPPLE",
] as const;
export type LoadingScreenAnimation = (typeof LOADING_SCREEN_ANIMATIONS)[number];
export const LOADING_SCREEN_ANIMATION_LABELS: Record<LoadingScreenAnimation, string> = {
  NONE: "None",
  FADE: "Fade in",
  ZOOM: "Gentle zoom",
  GLOW: "Glowing light",
  SNOW: "Falling snow",
  RIPPLE: "Rippling water",
};

/** A fixed set rather than any colour, so the white greeting is always readable. */
export const LOADING_SCREEN_BACKGROUNDS = [
  "NIGHT",
  "JORDAN",
  "RED",
  "GOLD",
  "GREEN",
  "PURPLE",
  "CHARCOAL",
] as const;
export type LoadingScreenBackground = (typeof LOADING_SCREEN_BACKGROUNDS)[number];
export const LOADING_SCREEN_BACKGROUND_LABELS: Record<LoadingScreenBackground, string> = {
  NIGHT: "Night blue",
  JORDAN: "Jordan blue",
  RED: "Liturgical red",
  GOLD: "Deep gold",
  GREEN: "Green",
  PURPLE: "Purple",
  CHARCOAL: "Charcoal",
};

export const LOADING_SCREEN_GREETING_MAX = 80;
export const LOADING_SCREEN_NAME_MAX = 60;

/**
 * Everything needed to draw one. A schema as well as a type because the SPA
 * keeps the last one it was given in localStorage and has to check what it
 * reads back.
 */
export const loadingScreenDesignSchema = z.object({
  artwork: z.enum(LOADING_SCREEN_ARTWORKS),
  /** Only for `IMAGE`: a same-origin /photos/ path. */
  imageUrl: z.string().startsWith("/photos/").nullable(),
  greeting: z.string().max(LOADING_SCREEN_GREETING_MAX),
  animation: z.enum(LOADING_SCREEN_ANIMATIONS),
  background: z.enum(LOADING_SCREEN_BACKGROUNDS),
});
export type LoadingScreenDesign = z.infer<typeof loadingScreenDesignSchema>;

/**
 * The least time a church's loading screen stays up, in whole seconds. One
 * setting for whichever screen is in use; 0 is "as fast as possible".
 */
export const LOADING_SCREEN_SECONDS_MAX = 10;
export const LOADING_SCREEN_SECONDS_DEFAULT = 3;
const loadingScreenSecondsSchema = z.number().int().min(0).max(LOADING_SCREEN_SECONDS_MAX);

/** How it gives way to the app: the church's setting too, beside the time. */
export const LOADING_SCREEN_EXITS = ["FADE", "ZOOM", "SLIDE", "CIRCLE", "NONE"] as const;
export type LoadingScreenExit = (typeof LOADING_SCREEN_EXITS)[number];
export const LOADING_SCREEN_EXIT_LABELS: Record<LoadingScreenExit, string> = {
  FADE: "Fade out",
  ZOOM: "Zoom through",
  SLIDE: "Slide up",
  CIRCLE: "Closing circle",
  NONE: "None",
};

/** Either or both; what is left out stays as it is. */
export const loadingScreenTimingSchema = z
  .object({
    seconds: loadingScreenSecondsSchema.optional(),
    exit: z.enum(LOADING_SCREEN_EXITS).optional(),
  })
  .refine((v) => v.seconds !== undefined || v.exit !== undefined, {
    message: "Nothing to change",
  });
export type LoadingScreenTiming = z.infer<typeof loadingScreenTimingSchema>;

/** "As fast as possible", "1 second", "3 seconds". */
export function loadingScreenSecondsLabel(seconds: number): string {
  if (seconds === 0) return "As fast as possible";
  return `${seconds} ${seconds === 1 ? "second" : "seconds"}`;
}

/** What `/me` carries and the SPA remembers: the design, how long to show it, and how it goes. */
export const launchLoadingScreenSchema = loadingScreenDesignSchema.extend({
  // Defaulted, for a device still holding one from before there were settings.
  seconds: loadingScreenSecondsSchema.default(LOADING_SCREEN_SECONDS_DEFAULT),
  exit: z.enum(LOADING_SCREEN_EXITS).default("FADE"),
});
export type LaunchLoadingScreen = z.infer<typeof launchLoadingScreenSchema>;

export const LOADING_SCREEN_PRESET_KEYS = ["CHRISTMAS", "THEOPHANY", "PASCHA"] as const;
export type LoadingScreenPreset = (typeof LOADING_SCREEN_PRESET_KEYS)[number];

/** The standard screens. Customizing one saves a copy; these never change. */
export const LOADING_SCREEN_PRESETS: Record<
  LoadingScreenPreset,
  LoadingScreenDesign & { name: string }
> = {
  CHRISTMAS: {
    name: "Christmas",
    artwork: "CHRISTMAS",
    imageUrl: null,
    greeting: "Christ is Born!",
    animation: "SNOW",
    background: "NIGHT",
  },
  THEOPHANY: {
    name: "Theophany",
    artwork: "THEOPHANY",
    imageUrl: null,
    greeting: "Christ is Baptized!",
    animation: "RIPPLE",
    background: "JORDAN",
  },
  PASCHA: {
    name: "Pascha",
    artwork: "PASCHA",
    imageUrl: null,
    greeting: "Christ is Risen!",
    animation: "GLOW",
    background: "RED",
  },
};

export const loadingScreenWriteSchema = z
  .object({
    name: z.string().trim().min(1, "Give it a name").max(LOADING_SCREEN_NAME_MAX),
    artwork: z.enum(LOADING_SCREEN_ARTWORKS),
    photoKey: z.string().min(1).max(500).nullable(),
    greeting: z.string().trim().max(LOADING_SCREEN_GREETING_MAX),
    animation: z.enum(LOADING_SCREEN_ANIMATIONS),
    background: z.enum(LOADING_SCREEN_BACKGROUNDS),
    /** Also start using it, in the same save. */
    use: z.boolean().optional(),
  })
  .refine((v) => (v.artwork === "IMAGE") === (v.photoKey !== null), {
    message: "Upload an image, or choose a different picture",
    path: ["photoKey"],
  })
  .refine((v) => v.artwork !== "NONE" || v.greeting !== "", {
    message: "Add some text or a picture",
    path: ["greeting"],
  });
export type LoadingScreenWrite = z.infer<typeof loadingScreenWriteSchema>;

/** Which one a church is using. */
export const loadingScreenSelectionSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("DEFAULT") }),
  z.object({ kind: z.literal("PRESET"), preset: z.enum(LOADING_SCREEN_PRESET_KEYS) }),
  z.object({ kind: z.literal("CUSTOM"), id: uuidSchema }),
]);
export type LoadingScreenSelection = z.infer<typeof loadingScreenSelectionSchema>;

export interface SavedLoadingScreenDto extends LoadingScreenDesign {
  id: string;
  name: string;
  photoKey: string | null;
}

export interface LoadingScreensDto {
  selection: LoadingScreenSelection;
  /** The church's settings, kept even while the default spinner ignores them. */
  seconds: number;
  exit: LoadingScreenExit;
  screens: SavedLoadingScreenDto[];
}

// ---------------------------------------------------------------------------
// Friends email list
// ---------------------------------------------------------------------------

/** The most addresses one request may add -- a pasted spreadsheet column, not a mailing house. */
export const FRIEND_EMAILS_ADD_MAX = 1000;

/** A first or last name on the Friends list: optional, and blank means none. */
const friendNameSchema = z
  .string()
  .trim()
  .max(100, "Keep a name under 100 characters")
  .nullish()
  .transform((value) => (value ? value : null));

/**
 * One person to add to the Friends email list. Only the email is needed; the
 * names are for the administrator's benefit. The email is checked by the route,
 * entry by entry, so one typo reports back as invalid rather than failing the
 * rest of a pasted batch.
 */
export const friendEmailEntrySchema = z.object({
  email: z.string().max(500),
  firstName: friendNameSchema,
  lastName: friendNameSchema,
});
export type FriendEmailEntry = z.input<typeof friendEmailEntrySchema>;

/** Adding to the Friends email list: one person or a pasted batch. */
export const friendEmailsAddSchema = z.object({
  friends: z.array(friendEmailEntrySchema).min(1).max(FRIEND_EMAILS_ADD_MAX),
});
export type FriendEmailsAdd = z.infer<typeof friendEmailsAddSchema>;

/** Changing the name on an address already on the list. The address itself is fixed. */
export const friendEmailUpdateSchema = z.object({
  firstName: friendNameSchema,
  lastName: friendNameSchema,
});
export type FriendEmailUpdate = z.infer<typeof friendEmailUpdateSchema>;

/**
 * Pulls the address out of one pasted entry: `a@b.org`, `<a@b.org>` or
 * `Ann Smith <a@b.org>`, trimmed and lower-cased. Null when it is not one.
 */
export function normalizeFriendEmail(entry: string): string | null {
  const trimmed = entry.trim();
  const bracketed = /<([^<>]+)>\s*$/.exec(trimmed);
  const candidate = (bracketed ? bracketed[1]! : trimmed).trim().replace(/^mailto:/i, "");
  const parsed = emailSchema.safeParse(candidate);
  return parsed.success ? parsed.data : null;
}

/** `Ann` -> Ann; `Mary Ann Smith` -> Mary / Ann Smith. */
function splitFullName(name: string): { firstName: string | null; lastName: string | null } {
  const words = name
    .trim()
    .replace(/^["']|["']$/g, "")
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  return {
    firstName: words[0] ?? null,
    lastName: words.length > 1 ? words.slice(1).join(" ") : null,
  };
}

/**
 * Reads pasted text into people, one line at a time. A line may be:
 *
 *   - a person: `First, Last, email` (commas, semicolons or tabs, so columns
 *     pasted from a spreadsheet work; the email may come first or last), or
 *     `First Last, email`;
 *   - `First Last <email>`, alone or among other entries on the line;
 *   - bare addresses, separated by commas, semicolons or spaces.
 *
 * An entry that is not an address is returned as typed, for the route to
 * report as invalid.
 */
export function parseFriendEmails(text: string): FriendEmailEntry[] {
  const entries: FriendEmailEntry[] = [];
  for (const line of text.split(/[\n\r]+/)) {
    const parts = line
      .split(/[,;\t]/)
      .map((part) => part.trim())
      .filter((part) => part !== "");
    if (parts.length === 0) continue;

    const emailParts = parts.filter((part) => normalizeFriendEmail(part) !== null);
    const nameParts = parts.filter((part) => normalizeFriendEmail(part) === null);
    const looksLikePerson =
      emailParts.length === 1 &&
      nameParts.length > 0 &&
      !emailParts[0]!.includes("<") &&
      nameParts.every((part) => !part.includes("@"));
    if (looksLikePerson) {
      const names =
        nameParts.length === 1
          ? splitFullName(nameParts[0]!)
          : { firstName: nameParts[0]!, lastName: nameParts.slice(1).join(" ") };
      entries.push({ email: emailParts[0]!, ...names });
      continue;
    }

    for (const part of parts) {
      const named = /^(.*)<([^<>]+)>\s*$/.exec(part);
      if (named) {
        entries.push({ email: part, ...splitFullName(named[1]!) });
      } else {
        for (const word of part.split(/\s+/)) {
          entries.push({ email: word, firstName: null, lastName: null });
        }
      }
    }
  }
  return entries;
}

/** "Ann Smith", "Ann", "Smith", or null when there is no name. */
export function friendDisplayName(friend: {
  firstName: string | null;
  lastName: string | null;
}): string | null {
  const name = [friend.firstName, friend.lastName].filter(Boolean).join(" ");
  return name === "" ? null : name;
}

export interface FriendEmailDto {
  id: string;
  email: string;
  firstName: string | null;
  lastName: string | null;
  createdAt: string;
  /** Set when they used the unsubscribe link; they are no longer sent anything. */
  unsubscribedAt: string | null;
}

export interface FriendEmailsAddResultDto {
  /** Newly on the list. */
  added: string[];
  /** Already there, and still subscribed. */
  alreadyOnList: string[];
  /** Already there, but they unsubscribed themselves -- left that way. */
  unsubscribed: string[];
  /** Entries that are not an email address, as they were typed. */
  invalid: string[];
}

export interface OrganizationAddressDto {
  addressLine1: string | null;
  addressLine2: string | null;
  city: string | null;
  state: string | null;
  postalCode: string | null;
  country: string | null;
  placeId: string | null;
  /** Null until the address has been geocoded, or when it could not be. */
  latitude: number | null;
  longitude: number | null;
}

export interface OrganizationDto {
  id: string;
  name: string;
  slug: string;
  personCount: number;
  familyCount: number;
  /** Whether this parish has Map View. Super admins only may change it. */
  mapViewEnabled: boolean;
  addressLine1: string | null;
  addressLine2: string | null;
  city: string | null;
  state: string | null;
  postalCode: string | null;
  country: string | null;
  placeId: string | null;
  /** Null until the church address has been geocoded. */
  latitude: number | null;
  longitude: number | null;
}

export const inviteUserSchema = z.object({
  email: emailSchema,
  firstName: z.string().trim().min(1).max(100),
  lastName: trimmedOptional(100),
  roles: rolesSchema,
  /**
   * The organization being viewed, or null to leave a SUPER_ADMIN invite
   * without a parish. Any other organization is refused; the account always
   * lands in the one being viewed.
   */
  organizationId: uuidSchema.nullable().optional(),
  /** Optionally place the new person straight into a family. */
  familyId: uuidSchema.nullable().optional(),
});
export type InviteUser = z.infer<typeof inviteUserSchema>;

/**
 * "Request to be added", from the sign-in page -- the one write anybody can
 * make without signing in.
 *
 * `website` is a honeypot: the field is hidden from people, so anything in it
 * was typed by a script, and the route accepts the request without keeping it.
 */
export const directoryRequestSchema = z.object({
  firstName: z.string().trim().min(1).max(100),
  lastName: z.string().trim().min(1).max(100),
  email: emailSchema,
  organizationId: uuidSchema,
  website: z.string().max(500).optional(),
});
export type DirectoryRequestInput = z.infer<typeof directoryRequestSchema>;

/** A pending request, as People & Accounts lists it. */
export interface DirectoryRequestDto {
  id: string;
  firstName: string;
  lastName: string;
  email: string;
  organizationId: string;
  requestedAt: string;
}

/** A church as the sign-in page's picker shows it: nothing but its name. */
export interface DirectoryRequestChurchDto {
  id: string;
  name: string;
}

export const updateUserSchema = z.object({
  roles: rolesSchema.optional(),
  status: userStatusSchema.optional(),
  organizationId: uuidSchema.nullable().optional(),
  /**
   * Only used when giving an organization to an account that has no directory
   * record yet. An app_users row carries no name, so one has to be supplied
   * rather than invented.
   */
  firstName: z.string().trim().min(1).max(100).optional(),
  lastName: trimmedOptional(100),
});
export type UpdateUser = z.infer<typeof updateUserSchema>;

/**
 * A super admin adopting a home parish. They are the only role that chooses
 * their own: a member must not be able to move themselves between parishes.
 */
export const setMyOrganizationSchema = z.object({
  organizationId: uuidSchema,
  firstName: z.string().trim().min(1, "First name is required").max(100),
  lastName: trimmedOptional(100),
});
export type SetMyOrganization = z.infer<typeof setMyOrganizationSchema>;

/** What changed when an account was moved to a different parish. */
export interface OrganizationMoveDto {
  personId: string;
  /** True when the account had no directory record before. */
  created: boolean;
  /** The parish they left, or null if they had none. */
  movedFrom: string | null;
  /**
   * Anniversaries removed because the other person stayed behind. An
   * anniversary links two Persons and cannot span parishes, so the move has to
   * discard it -- callers should say so rather than losing it quietly.
   */
  removedAnniversaries: number;
}

/** `POST /me/email` -- start a self-service change of the sign-in address. */
export const requestEmailChangeSchema = z.object({ email: emailSchema });
export type RequestEmailChange = z.infer<typeof requestEmailChangeSchema>;

/** `POST /me/email/confirm` -- the code emailed to the new address. */
export const confirmEmailChangeSchema = z.object({
  code: z
    .string()
    .trim()
    .regex(/^\d{6}$/, "Enter the 6-digit code"),
});
export type ConfirmEmailChange = z.infer<typeof confirmEmailChangeSchema>;

export interface AppUserDto {
  id: string;
  email: string;
  /** One role, or the middle-rung pair -- see `isValidRoleSet`. */
  roles: Role[];
  status: UserStatus;
  organizationId: string | null;
  organizationName: string | null;
  personId: string | null;
  personName: string | null;
  /**
   * ISO instant of the account's last API call, to within a few minutes; null
   * if it has never made one.
   */
  lastSeenAt: string | null;
}

export interface MeDto {
  appUser: AppUserDto;
  person: PersonDto | null;
  /** The organization the caller is currently acting in. */
  organization: { id: string; name: string } | null;
  /** Super admins may switch organizations; everyone else gets an empty list. */
  availableOrganizations: { id: string; name: string }[];
  /**
   * The VAPID public key for Web Push, or null when this deployment has no
   * keypair -- local development, or a stack deployed before the keys existed.
   * Null is what the settings page reads as "push is not available here".
   */
  pushPublicKey: string | null;
  /**
   * Whether this parish has Map View. Gates the route, the Directory's link to
   * it, and the endpoint behind it.
   *
   * Read from the organization the caller is currently acting in, so a super
   * admin who switches to a parish without a map loses it too -- which is
   * right: they are looking at that parish, not at their own.
   */
  mapViewEnabled: boolean;
  /**
   * The Google Maps browser key, or null.
   *
   * Delivered here rather than baked into the bundle by a `VITE_` variable
   * because the bundle is public and gets scraped; behind the JWT authorizer it
   * only reaches people who are already signed in. It is not thereby a secret
   * -- anyone can read it in devtools -- which is why the key itself is
   * restricted to this site's referrers and capped in the Google console. This
   * only keeps it off the open internet.
   *
   * Null for two independent reasons: the deployment has no key, or this parish
   * has Map View switched off. The SPA does not need to tell them apart,
   * because `mapViewEnabled` has already sent anyone in the second case
   * somewhere else.
   */
  mapsBrowserKey: string | null;
  /**
   * The Map ID the styled vector map is published under. Not a secret, and
   * required rather than optional: Advanced Markers do not render without one.
   */
  mapsMapId: string | null;
  /**
   * The version of the group guidelines this account last agreed to, or null
   * if never. The groups pages ask again whenever it is not
   * `GROUP_GUIDELINES_VERSION`.
   */
  groupGuidelinesAgreedVersion: number | null;
  /** When that agreement was made, as an ISO timestamp, or null if never. */
  groupGuidelinesAgreedAt: string | null;
  /**
   * A self-service sign-in email change this account started but has not yet
   * confirmed, or null. Carried here (as well as on the write response that
   * started it) so reloading mid-flow resumes it instead of losing it.
   */
  pendingEmailChange: PendingEmailChangeDto | null;
  /**
   * How many addresses on the acting parish's Friends email list are still
   * subscribed. The SPA offers "Send to Friends list" and the prayer request
   * checkbox only when there is somebody to send to.
   */
  friendsListCount: number;
  /**
   * What the acting parish shows while the app opens, or null for the plain
   * spinner. The SPA remembers it for the *next* open, since the screen is up
   * before this response can arrive.
   */
  loadingScreen: LaunchLoadingScreen | null;
}

// ---------------------------------------------------------------------------
// Group guidelines
// ---------------------------------------------------------------------------
/**
 * What every member agrees to before using the groups pages.
 *
 * Bump the version whenever the text changes in substance: everyone who agreed
 * to an older version is asked again on their next visit.
 */
export const GROUP_GUIDELINES_VERSION = 1;

export const GROUP_GUIDELINES: readonly { title: string; body: string }[] = [
  {
    title: "Parish-focused use",
    body: "Use the groups page for parish life: events, ministry coordination, volunteer needs, announcements, words of encouragement, etc.",
  },
  {
    title: "Fundraising",
    body: "Fundraising for the church or charitable causes is welcome.",
  },
  {
    title: "Charitable speech",
    body: "No gossip or criticism of individuals or clergy. Bring concerns to the priest or parish council directly (Matthew 18:15).",
  },
  {
    title: "No political debate",
    body: "No partisan content, political debate, or divisive social commentary.",
  },
  {
    title: "No contentious topics",
    body: "Don't share unverified teachings or \u201cprophecies,\u201d and don't debate jurisdictions, the calendar, or other controversies within Orthodoxy.",
  },
  {
    title: "No pastoral matters",
    body: "Confession and pastoral matters are never discussed in the group.",
  },
  {
    title: "Refrain during services",
    body: "Don't use the groups page during services.",
  },
  {
    title: "Moderator authority",
    body: "The priest and moderators may remove posts or members who don't follow these guidelines. Report concerns to a moderator privately, not publicly, or use the Report option on a post (in its message menu) to flag it for review.",
  },
  {
    title: "Agreement",
    body: "Using the groups page means you agree to these guidelines.",
  },
];

export const groupGuidelinesAgreementSchema = z.object({
  version: z.literal(GROUP_GUIDELINES_VERSION),
});

// ---------------------------------------------------------------------------
// Audit log
// ---------------------------------------------------------------------------
/**
 * Who did it.
 *
 * Every field is nullable because `audit_log.actor_app_user_id` is `on delete
 * set null`: deleting an account blanks the actor on everything it ever did,
 * and no copy of the name was denormalized onto the row. An entry whose actor
 * cannot be named is still an entry, so this degrades rather than disappears.
 */
export interface AuditActorDto {
  appUserId: string | null;
  email: string | null;
  name: string | null;
}

/** What it was done to, resolved for display at read time. */
export interface AuditTargetDto {
  /** The person's name, the family's or church's name, the request's title. */
  label: string | null;
  /**
   * The row pointed at is gone. `entity_id` is deliberately not a foreign key
   * so that the trail outlives what it describes, which means "deleted" is a
   * normal state here and not an error.
   */
  missing: boolean;
  /**
   * For a group post that is still there, the page in the app that shows it.
   * Null for everything else. The page does its own access check.
   */
  path: string | null;
}

/**
 * What a uuid found inside `changes` turned out to name, resolved at read time
 * for the same reason `AuditTargetDto.label` is: the names move, the ids do
 * not, and nothing was denormalized onto the row when it was written.
 */
export interface AuditReferenceDto {
  label: string;
  /** Which table it was found in. The page uses this to decide whether to link. */
  type: AuditEntityType;
}

export interface AuditLogEntryDto {
  /**
   * A string, not a number. `id` is a bigserial, and node-postgres returns int8
   * as text rather than silently rounding past 2^53.
   */
  id: string;
  /** An ISO instant, not a calendar date. */
  createdAt: string;
  /**
   * Typed as a plain string rather than `AuditAction`. The database is the
   * authority on what has been recorded; `AUDIT_ACTIONS` is only a label list,
   * and an entry with an action missing from it must still reach the page.
   */
  action: string;
  entityType: string;
  entityId: string | null;
  actor: AuditActorDto;
  target: AuditTargetDto;
  /** Untyped by nature -- every call site passes its own shape, and some pass none. */
  changes: unknown;
  /**
   * The uuids found inside `changes`, keyed by the id as it appears there
   * (lowercased). Only the ones that resolved: an id naming nothing is absent
   * from the map, and the page shows it verbatim rather than guessing at it.
   *
   * Per entry rather than per page, even though resolution runs once per page
   * of entries: the SPA's infinite query flattens pages into one list before
   * any component sees it, so a page-level map would have nowhere to live.
   */
  references: Record<string, AuditReferenceDto>;
  /**
   * The entry belongs to no organization, which happens when a super admin acts
   * before choosing a parish -- creating one, mostly. Only super admins are
   * shown these, and the page badges them so they are not read as this parish's.
   */
  unassignedOrganization: boolean;
}

export interface AuditLogCursor {
  createdAt: string;
  id: string;
}

export interface AuditLogPageDto {
  entries: AuditLogEntryDto[];
  nextCursor: AuditLogCursor | null;
}

/**
 * What the action and entity type filters can offer, taken from the rows
 * themselves rather than from `AUDIT_ACTIONS`.
 *
 * Derived for two reasons. It cannot hide a row -- an action nobody has added
 * to the constant still appears here the first time it is written -- and it
 * never offers a filter that returns nothing, which also means it never offers
 * an action no part of the app can actually produce.
 *
 * Actors are deliberately not here. There is one of those per account that has
 * ever done anything, so the list has no ceiling worth shipping to a browser;
 * they are searched a few at a time through `GET /api/audit/actors` instead.
 */
export interface AuditLogFilterOptionsDto {
  actions: string[];
  entityTypes: string[];
}

/**
 * Actors matching a typed term, or the specific ones a saved filter names.
 *
 * Two modes on one endpoint because the picker needs both and they answer the
 * same question: searching as somebody types, and resolving the ids already in
 * the URL back into names so the chips can say who they are.
 */
export interface AuditActorLookupDto {
  actors: AuditActorDto[];
}

// ---------------------------------------------------------------------------
// Photo uploads
// ---------------------------------------------------------------------------
/** What the file picker accepts. Uploaded bytes are always PHOTO_UPLOAD_TYPE. */
export const PHOTO_CONTENT_TYPES = ["image/jpeg", "image/png", "image/webp"] as const;

/**
 * The ceiling on the file someone picks.
 *
 * Purely a browser-side bound, despite living here: the original is cropped and
 * downscaled locally and never reaches S3, so the server never sees a file this
 * size. What it protects is the decode, which has to hold the whole image in
 * memory -- roughly width x height x 4 bytes -- because Safari does not
 * implement createImageBitmap's resize options and so cannot decode straight to
 * something smaller.
 *
 * 25MB at the 0.3-0.5 bytes per pixel a JPEG runs admits every realistic phone
 * photo, including 48MP iPhone and 50MP Android shots, while keeping the
 * worst-case decode near 250MB. Past the decode, size is bounded by
 * MAX_WORKING_PIXELS in app/src/lib/images.ts.
 */
export const MAX_PHOTO_BYTES = 25 * 1024 * 1024;

/**
 * The ceiling on each rendition the browser produces. Much smaller than
 * MAX_PHOTO_BYTES: these are downscaled WebP, so anything approaching this is a
 * bug or an attempt to use a presigned URL for something else.
 */
export const MAX_RENDITION_BYTES = 2 * 1024 * 1024;

/**
 * Every photo is stored twice.
 *
 * `thumb` is what avatars and directory cards load -- the whole point of the
 * split, since a card renders at 56px and used to download the untouched
 * original. `full` is only fetched when someone opens the full-screen view.
 */
export const PHOTO_RENDITIONS = ["thumb", "full"] as const;
export type PhotoRendition = (typeof PHOTO_RENDITIONS)[number];

/**
 * The browser crops and downscales before uploading, so it always sends WebP
 * (or JPEG on the rare engine whose canvas cannot encode WebP) whatever the
 * user picked. The rendition filenames carry the extension, so the content type
 * is not part of the request.
 */
export const PHOTO_UPLOAD_TYPES = ["image/webp", "image/jpeg"] as const;
export type PhotoUploadType = (typeof PHOTO_UPLOAD_TYPES)[number];

const renditionSizeSchema = z.object({
  contentLength: z.number().int().positive().max(MAX_RENDITION_BYTES),
});

export const photoUploadSchema = z
  .object({
    contentType: z.enum(PHOTO_UPLOAD_TYPES),
    renditions: z.object({
      thumb: renditionSizeSchema,
      full: renditionSizeSchema,
      // The families-page card. Family only -- a person
      // framing their own photo has nothing shaped like a directory card to
      // presign.
      card: renditionSizeSchema.optional(),
    }),
    personId: uuidSchema.optional(),
    familyId: uuidSchema.optional(),
  })
  .refine((v) => [v.personId, v.familyId].filter(Boolean).length === 1, {
    message: "Provide exactly one of personId or familyId",
  })
  .refine((v) => !v.renditions.card || Boolean(v.familyId), {
    message: "Only a family photo can have a card rendition",
    path: ["renditions", "card"],
  });
export type PhotoUpload = z.infer<typeof photoUploadSchema>;

/**
 * Presigning the renditions for one prayer request attachment.
 *
 * No owner field, unlike `photoUploadSchema`: an attachment always belongs to
 * the caller's own person record, so there is nothing here to aim at somebody
 * else. See buildPhotoKey in api/src/photos.ts for why the key is scoped to the
 * author rather than to the request.
 */
export const prayerRequestImageUploadSchema = z.object({
  contentType: z.enum(PHOTO_UPLOAD_TYPES),
  renditions: z.object({
    thumb: renditionSizeSchema,
    full: renditionSizeSchema,
    email: renditionSizeSchema.optional(),
  }),
});
export type PrayerRequestImageUpload = z.infer<typeof prayerRequestImageUploadSchema>;

/** Presigning a loading screen's picture. No owner: it is the acting church's. */
export const loadingScreenImageUploadSchema = z.object({
  contentType: z.enum(PHOTO_UPLOAD_TYPES),
  renditions: z.object({ thumb: renditionSizeSchema, full: renditionSizeSchema }),
});

/**
 * Non-image attachments a group post may carry. Deliberately not decoded to a
 * canvas -- see useAttachmentPicker in the SPA and the `group-post` passthrough
 * in api/src/photos.ts, which stores one object rather than two renditions.
 * PDF, the three common Office formats, plain text and CSV: the set
 * requirements/groups.md names ("pictures and documents"), with video deferred
 * to a later phase.
 */
export const GROUP_DOCUMENT_CONTENT_TYPES = [
  "application/pdf",
  "application/msword",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "application/vnd.ms-excel",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  "application/vnd.ms-powerpoint",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  "text/plain",
  "text/csv",
] as const;
export type GroupDocumentContentType = (typeof GROUP_DOCUMENT_CONTENT_TYPES)[number];

/**
 * Presigning one group-post attachment. A discriminated union on `kind` rather
 * than one shape with optional fields, because the two are presigned
 * completely differently: an image gets two renditions the way a
 * prayer-request image does, a file gets exactly one presigned PUT for the
 * object as the browser has it.
 *
 * No owner field, same reasoning as `prayerRequestImageUploadSchema`: scoped to
 * the caller's own person record, so the upload can happen before the post it
 * will be attached to exists.
 */
export const groupAttachmentUploadSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("IMAGE"),
    contentType: z.enum(PHOTO_UPLOAD_TYPES),
    filename: z.string().trim().min(1).max(255),
    renditions: z.object({
      thumb: renditionSizeSchema,
      full: renditionSizeSchema,
      email: renditionSizeSchema.optional(),
    }),
  }),
  z.object({
    kind: z.literal("FILE"),
    contentType: z.enum(GROUP_DOCUMENT_CONTENT_TYPES),
    filename: z.string().trim().min(1).max(255),
    contentLength: z.number().int().positive().max(MAX_PHOTO_BYTES),
  }),
]);
export type GroupAttachmentUpload = z.infer<typeof groupAttachmentUploadSchema>;

export interface GroupAttachmentUploadDto {
  photoKey: string;
  kind: GroupAttachmentKind;
  /** One URL for a FILE, `{thumb, full}` (and `email` when asked) for an IMAGE. */
  uploadUrls: { file: string } | (Record<PhotoRendition, string> & { email?: string });
}

export interface PhotoUploadDto {
  /**
   * The prefix both renditions live under, ending in "/". This is what gets
   * stored in `photo_key` and handed back to the attach endpoint.
   */
  photoKey: string;
  uploadUrls: Record<PhotoRendition, string> & { card?: string; email?: string };
}

/**
 * Attaching an already-uploaded photo, or clearing one with a null key.
 *
 * Dimensions are only meaningful for a family, whose crop is
 * free-form; the person endpoint ignores them. `hasCard` is family only
 * too, and only meaningful alongside a key -- clearing a photo always clears
 * it.
 */
export const photoAttachSchema = z
  .object({
    photoKey: z.string().min(1).max(500).nullable(),
    photoWidth: z.number().int().positive().max(20000).nullable().optional(),
    photoHeight: z.number().int().positive().max(20000).nullable().optional(),
    hasCard: z.boolean().optional(),
  })
  .refine((v) => v.photoKey === null || v.photoKey.endsWith("/"), {
    message: "A photo key must be the rendition prefix, ending in /",
    path: ["photoKey"],
  })
  .refine((v) => Boolean(v.photoWidth) === Boolean(v.photoHeight), {
    message: "Provide both photoWidth and photoHeight, or neither",
    path: ["photoWidth"],
  })
  .refine((v) => v.photoKey !== null || !v.hasCard, {
    message: "A photo with no key cannot have a card rendition",
    path: ["hasCard"],
  });
export type PhotoAttach = z.infer<typeof photoAttachSchema>;

// ---------------------------------------------------------------------------
// Shared helpers -- used by both the API and the SPA.
// ---------------------------------------------------------------------------

/** Days in a month; `year` null means "recurring", so February allows 29. */
export function daysInMonth(month: number, year: number | null): number {
  if (month === 2) {
    if (year == null) return 29;
    return isLeapYear(year) ? 29 : 28;
  }
  return [4, 6, 9, 11].includes(month) ? 30 : 31;
}

export function isLeapYear(year: number): boolean {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}

export function isRealDate(month: number, day: number, year: number | null): boolean {
  if (month < 1 || month > 12 || day < 1) return false;
  return day <= daysInMonth(month, year);
}

// ---------------------------------------------------------------------------
// Moveable feasts -- the Paschalion.
//
// Everything here works in "day numbers": whole days since 1970-01-01 UTC.
// That keeps the arithmetic to integers and avoids JS Date's local-timezone
// footguns entirely -- this module must NOT reuse app/src/lib/format.ts's
// `parseIsoDate`, which is local-time based for exactly the reason this one
// cannot be.
//
// Supported range: 1800-2200, matching `special_dates_year_valid`.
// ---------------------------------------------------------------------------

const PASCHALION_MIN_YEAR = 1800;
const PASCHALION_MAX_YEAR = 2200;

function assertYearInPaschalionRange(year: number): void {
  if (year < PASCHALION_MIN_YEAR || year > PASCHALION_MAX_YEAR) {
    throw new Error(
      `${year} is outside the supported range (${PASCHALION_MIN_YEAR}-${PASCHALION_MAX_YEAR})`
    );
  }
}

/**
 * Julian Day Number of a date given in *Julian calendar* year/month/day, per
 * the standard formula (no Gregorian leap-century correction). Used only to
 * place Julian Easter onto the same day-number line Gregorian dates use below
 * -- a Julian Day Number counts real days regardless of which calendar's
 * year/month/day produced it, so this is what makes the +13/+14/+15-day
 * Julian-Gregorian gap fall out of the arithmetic instead of needing a
 * hardcoded constant that goes stale at each Gregorian century boundary.
 */
function julianCalendarDayNumber(year: number, month: number, day: number): number {
  const a = Math.floor((14 - month) / 12);
  const y = year + 4800 - a;
  const m = month + 12 * a - 3;
  return day + Math.floor((153 * m + 2) / 5) + 365 * y + Math.floor(y / 4) - 32083;
}

/** 1970-01-01's Julian Day Number, so JDNs convert to "days since the epoch". */
const JDN_UNIX_EPOCH = 2440588;

/** Day number (days since 1970-01-01 UTC) of a date given in *Julian calendar* terms. */
function julianCalendarDate(year: number, month: number, day: number): number {
  return julianCalendarDayNumber(year, month, day) - JDN_UNIX_EPOCH;
}

/**
 * Day number of a date given in *Gregorian calendar* terms -- which Nativity
 * and Theophany both are. `Date.UTC` already implements the Gregorian
 * calendar correctly, so there is no JDN formula to get right here.
 */
function dayNumber(year: number, month: number, day: number): number {
  return Math.floor(Date.UTC(year, month - 1, day) / 86400000);
}

/** 1970-01-01 was a Thursday. 0 = Sunday .. 6 = Saturday, matching WEEKDAY_NAMES. */
function weekdayOf(dayNum: number): number {
  return (((dayNum + 4) % 7) + 7) % 7;
}

function dayNumberToDate(dayNum: number): { year: number; month: number; day: number } {
  const ms = dayNum * 86400000;
  const date = new Date(ms);
  return { year: date.getUTCFullYear(), month: date.getUTCMonth() + 1, day: date.getUTCDate() };
}

/**
 * Meeus' algorithm for the date of Easter on the Julian calendar -- which is
 * how the Orthodox Paschalion is reckoned, independent of which calendar the
 * fixed feasts (Nativity, Theophany) use.
 */
function julianEaster(year: number): { month: number; day: number } {
  const a = year % 4;
  const b = year % 7;
  const c = year % 19;
  const d = (19 * c + 15) % 30;
  const e = (2 * a + 4 * b - d + 34) % 7;
  const total = d + e + 114;
  return { month: Math.floor(total / 31), day: (total % 31) + 1 };
}

const paschaDayNumberCache = new Map<number, number>();

/**
 * The day number of Orthodox Pascha in `year`, converted from the Julian
 * calendar to the Gregorian one via Julian Day Number -- which is what makes
 * the +13/+14/+15-day offset fall out of the arithmetic rather than needing a
 * hardcoded constant that goes stale at each century boundary. Memoized,
 * since every reference feast and every relative rule anchored to a given
 * year derives from this one calculation.
 */
function paschaDayNumber(year: number): number {
  assertYearInPaschalionRange(year);
  const cached = paschaDayNumberCache.get(year);
  if (cached != null) return cached;
  const { month, day } = julianEaster(year);
  const result = julianCalendarDate(year, month, day);
  paschaDayNumberCache.set(year, result);
  return result;
}

/** Gregorian date of Orthodox Pascha in `year`. */
export function orthodoxPascha(year: number): { year: number; month: number; day: number } {
  return dayNumberToDate(paschaDayNumber(year));
}

function referenceFeastDayNumber(feast: MoveableFeast, year: number): number {
  assertYearInPaschalionRange(year);
  switch (feast) {
    case "PASCHA":
      return paschaDayNumber(year);
    case "PALM_SUNDAY":
      return paschaDayNumber(year) - 7;
    case "ASCENSION":
      return paschaDayNumber(year) + 39;
    case "PENTECOST":
      return paschaDayNumber(year) + 49;
    case "NATIVITY":
      return dayNumber(year, 12, 25);
    case "THEOPHANY":
      return dayNumber(year, 1, 6);
    default: {
      const exhaustive: never = feast;
      throw new Error(`Unknown reference feast: ${exhaustive}`);
    }
  }
}

/** Gregorian date of any reference feast in `year`. */
export function moveableFeastDate(
  feast: MoveableFeast,
  year: number
): { year: number; month: number; day: number } {
  return dayNumberToDate(referenceFeastDayNumber(feast, year));
}

/**
 * The Gregorian date a rule resolves to, anchored on `year`'s reference
 * feast. May fall in `year - 1` or `year + 1` -- "10 days after Nativity"
 * lands in the following January, "5 days before Theophany" in the preceding
 * December.
 */
export function resolveSpecialDateRule(
  rule: SpecialDateRule,
  year: number
): { year: number; month: number; day: number } {
  const feast = referenceFeastDayNumber(rule.reference, year);
  const sign = rule.direction === "AFTER" ? 1 : -1;

  if (rule.unit === "DAYS") {
    return dayNumberToDate(feast + sign * rule.count);
  }

  // Strictly after/before: `step` is never 0, so "1 Sunday after Pascha" is
  // the Sunday following it (Thomas Sunday) rather than Pascha itself, which
  // is always a Sunday.
  const target = rule.weekday ?? 0;
  const feastWeekday = weekdayOf(feast);
  const forward = (target - feastWeekday + 7) % 7 || 7;
  const backward = (feastWeekday - target + 7) % 7 || 7;
  const firstStep = sign === 1 ? forward : backward;
  return dayNumberToDate(feast + sign * (firstStep + 7 * (rule.count - 1)));
}

const ORDINAL_SUFFIXES: Record<number, string> = { 1: "st", 2: "nd", 3: "rd" };

function ordinal(n: number): string {
  const suffix = n % 100 >= 11 && n % 100 <= 13 ? "th" : (ORDINAL_SUFFIXES[n % 10] ?? "th");
  return `${n}${suffix}`;
}

/** "2nd Sunday after Pascha", "3 days before Nativity", "Pascha". */
export function formatSpecialDateRule(rule: SpecialDateRule): string {
  const feastLabel = MOVEABLE_FEAST_LABELS[rule.reference];
  const directionWord = rule.direction === "AFTER" ? "after" : "before";

  if (rule.unit === "DAYS") {
    if (rule.count === 0) return feastLabel;
    const noun = rule.count === 1 ? "day" : "days";
    return `${rule.count} ${noun} ${directionWord} ${feastLabel}`;
  }

  const weekdayName = WEEKDAY_NAMES[rule.weekday ?? 0];
  return `${ordinal(rule.count)} ${weekdayName} ${directionWord} ${feastLabel}`;
}

/**
 * Turns whatever someone typed into E.164, assuming +1 when no country code is
 * given (this is a US parish). Returns null if it cannot be made sense of, so
 * callers can surface a validation error rather than storing junk.
 */
export function normalizePhone(input: string, defaultCountryCode = "1"): string | null {
  const trimmed = input.trim();
  if (trimmed === "") return null;

  const hadPlus = trimmed.startsWith("+");
  const digits = trimmed.replace(/\D/g, "");
  if (digits === "") return null;

  let candidate: string;
  if (hadPlus) {
    candidate = `+${digits}`;
  } else if (digits.length === 10) {
    candidate = `+${defaultCountryCode}${digits}`;
  } else if (digits.length === 11 && digits.startsWith("1")) {
    candidate = `+${digits}`;
  } else {
    candidate = `+${digits}`;
  }

  return E164_PATTERN.test(candidate) ? candidate : null;
}

/** `+13125551234` -> `(312) 555-1234`; anything else is returned unchanged. */
export function formatPhone(e164: string): string {
  const match = /^\+1(\d{3})(\d{3})(\d{4})$/.exec(e164);
  if (!match) return e164;
  return `(${match[1]}) ${match[2]}-${match[3]}`;
}

export function fullName(person: { firstName: string; lastName: string | null }): string {
  return [person.firstName, person.lastName].filter(Boolean).join(" ");
}

/**
 * The one definition of "a search term", read by the route that searches and by
 * the UI that shows what matched.
 *
 * `/directory/search` ANDs one `ilike '%term%'` per term against the resolved
 * view's concatenated `search_text`, and the directory highlights those same
 * terms on each card. Two copies of this rule would drift, and the failure is
 * silent and specific: a card would mark a fragment the server never filtered
 * on, or go unable to explain why it is in the results at all.
 *
 * The cap is on the raw split, not on what survives filtering -- terms past the
 * eighth were never part of the predicate, so nothing may be highlighted for
 * them. Case is left alone: the server needs the term verbatim to escape it for
 * LIKE, and ILIKE is case-insensitive anyway.
 */
export function searchTerms(q: string): string[] {
  return q.trim().split(/\s+/).filter(Boolean).slice(0, 8);
}

// Shared with the SPA through `@shared`: the message-formatting parser, and the
// notification links and labels the bell and the notification email both use.
export * from "./rich-text";
export * from "./notification-links";
export * from "./event-format";
