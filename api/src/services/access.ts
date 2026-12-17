import { HTTPException } from "hono/http-exception";
import type { Caller } from "../auth";
import type { Role } from "../types";

/**
 * Who may change what.
 *
 * From the requirements:
 *   - Users manage their own directory data and see everyone else's.
 *   - "anyone in the family with a user account can manage the information for
 *     these non-user family members" -- note *non-user*: another adult with
 *     their own account manages themselves, even if you share a family.
 *   - Admins may edit information for other Users or Persons in their
 *     organization.
 *   - Super Admins may do all of that in any organization.
 *
 * Read access is organization-wide, which is enforced by every query filtering
 * on organization_id rather than by a check here.
 */

export interface PersonAccessFacts {
  id: string;
  organizationId: string;
  familyId: string | null;
  appUserId: string | null;
}

export function canEditPerson(caller: Caller, person: PersonAccessFacts): boolean {
  if (person.organizationId !== caller.organizationId) return false;
  if (caller.isAdmin) return true;

  // Your own record.
  if (caller.personId && person.id === caller.personId) return true;

  // A family member who has no account of their own.
  if (
    person.appUserId === null &&
    person.familyId !== null &&
    caller.familyId !== null &&
    person.familyId === caller.familyId
  ) {
    return true;
  }

  return false;
}

export function assertCanEditPerson(caller: Caller, person: PersonAccessFacts): void {
  if (!canEditPerson(caller, person)) {
    throw new HTTPException(403, {
      message: "You can only edit your own details and those of family members without an account",
    });
  }
}

/**
 * Family details (name, photo) and its membership are editable by any member
 * with an account, and by admins.
 */
export function canEditFamily(
  caller: Caller,
  family: { organizationId: string; id: string }
): boolean {
  if (family.organizationId !== caller.organizationId) return false;
  if (caller.isAdmin) return true;
  return caller.familyId === family.id;
}

export function assertCanEditFamily(
  caller: Caller,
  family: { organizationId: string; id: string }
): void {
  if (!canEditFamily(caller, family)) {
    throw new HTTPException(403, { message: "Only members of this family can change it" });
  }
}

/**
 * Whether a caller may act on another *account* -- change it, delete it, or
 * move its sign-in address. An admin may manage anyone in their organization
 * except a super admin, whose account reaches every organization: letting a
 * parish admin point its sign-in email at an address they control would hand
 * them that reach.
 *
 * Every handler that acts on an account goes through this one check, so the
 * paths cannot drift apart. They have before -- the email-change paths once
 * had no role check while PATCH and DELETE did.
 *
 * Organization scope is the caller's job and comes first, so a parish-less
 * super admin stays a 404 rather than confirming the account exists.
 */
export function assertCanManageAccount(
  caller: Caller,
  target: { roles: Role[] },
  action: "change" | "delete" = "change"
): void {
  if (target.roles.includes("SUPER_ADMIN") && !caller.isSuperAdmin) {
    throw new HTTPException(403, { message: `Only a super admin can ${action} a super admin` });
  }
}

/**
 * Which roles a caller may hand out. An admin may create admins, prayer
 * request admins, Friends list senders and users inside their own
 * organization; only a super admin may mint another super admin, or place
 * someone in a different organization.
 *
 * The middle-rung roles need no arm of their own: each is a member with one
 * extra privilege, so the rule that covers USER and ADMIN covers them too.
 * Whether the set itself is allowed is `rolesSchema`'s job, not this one's.
 */
export function assertCanGrantRole(
  caller: Caller,
  roles: readonly Role[],
  organizationId: string | null
): void {
  if (roles.includes("SUPER_ADMIN")) {
    if (!caller.isSuperAdmin) {
      throw new HTTPException(403, { message: "Only a super admin can create a super admin" });
    }
    return;
  }
  if (!caller.isAdmin) {
    throw new HTTPException(403, { message: "Only admins can invite people" });
  }
  if (!caller.isSuperAdmin && organizationId !== caller.homeOrganizationId) {
    throw new HTTPException(403, {
      message: "You can only invite people into your own organization",
    });
  }
}
