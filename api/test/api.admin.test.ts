import { afterAll, beforeEach, describe, expect, it, inject, vi } from "vitest";
import * as email from "../src/email";
import { closeDatabase, resetTables, testDb } from "./helpers/testDb";
import { client } from "./helpers/request";
import {
  createFamily,
  createNonUserPerson,
  createOrganization,
  createSpecialDate,
  createUser,
  setInheritance,
  type CreatedUser,
} from "./helpers/fixtures";

const hasDb = inject("hasDatabase");

describe.skipIf(!hasDb)("account management", () => {
  const db = () => testDb();
  let orgId: string;
  let otherOrgId: string;
  let admin: CreatedUser;
  let superAdmin: CreatedUser;

  beforeEach(async () => {
    await resetTables();
    orgId = await createOrganization(db(), "All Saints", "all-saints");
    otherOrgId = await createOrganization(db(), "St. George", "st-george");
    admin = await createUser(db(), {
      organizationId: orgId,
      role: "ADMIN",
      email: "admin@test.example",
    });
    superAdmin = await createUser(db(), {
      organizationId: null,
      role: "SUPER_ADMIN",
      email: "super@test.example",
    });
  });

  afterAll(async () => {
    await closeDatabase();
  });

  const as = (u: CreatedUser) => client(db(), { sub: u.cognitoSub, email: u.email });

  describe("inviting", () => {
    it("emails the invitation, naming the parish and the inviter", async () => {
      const send = vi.spyOn(email, "sendInvitationEmail").mockResolvedValue();

      const { status } = await as(admin).call("POST", "/api/admin/users", {
        email: "invited@test.example",
        firstName: "Invited",
        roles: ["USER"],
      });

      expect(status).toBe(201);
      expect(send).toHaveBeenCalledWith({
        to: "invited@test.example",
        firstName: "Invited",
        organizationName: "All Saints",
        invitedBy: admin.email,
      });
    });

    it("keeps the account when the invitation email fails", async () => {
      // A bounced invitation is recoverable -- the person can be told to sign
      // in another way. Losing the account would not be.
      vi.spyOn(email, "sendInvitationEmail").mockRejectedValue(new Error("SES is down"));
      vi.spyOn(console, "error").mockImplementation(() => {});

      const { status, body } = await as(admin).call("POST", "/api/admin/users", {
        email: "bounced@test.example",
        firstName: "Bounced",
        roles: ["USER"],
      });

      expect(status).toBe(201);
      expect(body.email).toBe("bounced@test.example");
    });

    it("creates the account and its directory record together", async () => {
      const { status, body } = await as(admin).call("POST", "/api/admin/users", {
        email: "New.Person@Test.Example",
        firstName: "New",
        lastName: "Person",
        roles: ["USER"],
      });

      expect(status).toBe(201);
      expect(body.email).toBe("new.person@test.example");
      expect(body.status).toBe("INVITED");
      expect(body.personName).toBe("New Person");
      expect(body.organizationName).toBe("All Saints");
    });

    it("can drop the new person straight into a family", async () => {
      const familyId = await createFamily(db(), orgId, "Popov");
      const { body } = await as(admin).call("POST", "/api/admin/users", {
        email: "boris@test.example",
        firstName: "Boris",
        roles: ["USER"],
        familyId,
      });

      const { rows } = await db().query<{ family_id: string }>(
        "select family_id from persons where id = $1",
        [body.personId]
      );
      expect(rows[0]!.family_id).toBe(familyId);
    });

    it("refuses a family in another organization", async () => {
      const foreignFamily = await createFamily(db(), otherOrgId, "Georgiev");
      const { status } = await as(admin).call("POST", "/api/admin/users", {
        email: "nope@test.example",
        firstName: "Nope",
        roles: ["USER"],
        familyId: foreignFamily,
      });
      expect(status).toBe(404);
    });

    it("refuses an email that already has an account", async () => {
      await as(admin).call("POST", "/api/admin/users", {
        email: "dup@test.example",
        firstName: "Dup",
        roles: ["USER"],
      });
      const { status, body } = await as(admin).call("POST", "/api/admin/users", {
        email: "dup@test.example",
        firstName: "Dup",
        roles: ["USER"],
      });
      expect(status).toBe(409);
      expect(body.error).toMatch(/already has an account/i);
    });

    it("gives a super admin invited with a church a record in it", async () => {
      const { status, body } = await as(superAdmin).call(
        "POST",
        `/api/admin/users?orgId=${orgId}`,
        {
          email: "super-with-parish@test.example",
          firstName: "Super",
          lastName: "Parishioner",
          roles: ["SUPER_ADMIN"],
          organizationId: orgId,
        }
      );
      expect(status).toBe(201);
      expect(body.organizationId).toBe(orgId);
      expect(body.personId).not.toBeNull();
      expect(body.personName).toBe("Super Parishioner");
    });

    it("gives a super admin no directory record until they have an organization", async () => {
      const { body } = await as(superAdmin).call("POST", `/api/admin/users?orgId=${orgId}`, {
        email: "super2@test.example",
        firstName: "Super",
        roles: ["SUPER_ADMIN"],
        organizationId: null,
      });
      expect(body.organizationId).toBeNull();
      expect(body.personId).toBeNull();
    });

    it("puts the invitation in the church being viewed", async () => {
      const { status, body } = await as(superAdmin).call(
        "POST",
        `/api/admin/users?orgId=${otherOrgId}`,
        { email: "viewed@test.example", firstName: "Viewed", roles: ["USER"] }
      );
      expect(status).toBe(201);
      expect(body.organizationId).toBe(otherOrgId);
    });

    it("refuses to invite into a church other than the one being viewed", async () => {
      for (const role of ["USER", "SUPER_ADMIN"]) {
        const { status } = await as(superAdmin).call("POST", `/api/admin/users?orgId=${orgId}`, {
          email: `elsewhere-${role.toLowerCase()}@test.example`,
          firstName: "Elsewhere",
          roles: [role],
          organizationId: otherOrgId,
        });
        expect(status).toBe(400);
      }
    });
  });

  describe("listing accounts", () => {
    beforeEach(async () => {
      await createUser(db(), { organizationId: orgId, email: "here@test.example" });
      await createUser(db(), { organizationId: otherOrgId, email: "there@test.example" });
    });

    const emails = (body: any): string[] => body.users.map((u: any) => u.email);

    it("shows an admin their own church", async () => {
      const { body } = await as(admin).call("GET", `/api/admin/users?orgId=${otherOrgId}`);
      expect(emails(body)).toEqual(["admin@test.example", "here@test.example"]);
    });

    it("shows a super admin only the church being viewed", async () => {
      const here = await as(superAdmin).call("GET", `/api/admin/users?orgId=${orgId}`);
      expect(emails(here.body)).toEqual(["admin@test.example", "here@test.example"]);

      const there = await as(superAdmin).call("GET", `/api/admin/users?orgId=${otherOrgId}`);
      expect(emails(there.body)).toEqual(["there@test.example"]);
    });

    it("names someone by the last name they share with a relative", async () => {
      const familyId = await createFamily(db(), orgId, "Popov");
      const head = await createUser(db(), {
        organizationId: orgId,
        email: "boris@test.example",
        firstName: "Boris",
        lastName: "Popov",
        familyId,
      });
      const child = await createUser(db(), {
        organizationId: orgId,
        email: "anna@test.example",
        firstName: "Anna",
        familyId,
      });
      // Stored the way the directory stores someone sharing a last name: none.
      await db().query("update persons set last_name = null where id = $1", [child.personId]);
      await setInheritance(db(), child.personId!, { lastName: head.personId! });

      const { body } = await as(admin).call("GET", `/api/admin/users?orgId=${orgId}`);
      const anna = body.users.find((u: any) => u.email === "anna@test.example");
      expect(anna.personName).toBe("Anna Popov");
    });
  });

  describe("changing an account", () => {
    let target: CreatedUser;

    beforeEach(async () => {
      target = await createUser(db(), { organizationId: orgId, email: "target@test.example" });
    });

    it("promotes a user to admin", async () => {
      const { status, body } = await as(admin).call(
        "PATCH",
        `/api/admin/users/${target.appUserId}`,
        { roles: ["ADMIN"] }
      );
      expect(status).toBe(200);
      expect(body.roles).toEqual(["ADMIN"]);
    });

    it("gives someone both prayer request admin and Friends list sender", async () => {
      const { status, body } = await as(admin).call(
        "PATCH",
        `/api/admin/users/${target.appUserId}`,
        { roles: ["FRIEND_LIST_SENDER", "PRAYER_REQUEST_ADMIN"] }
      );
      expect(status).toBe(200);
      expect(body.roles).toEqual(["PRAYER_REQUEST_ADMIN", "FRIEND_LIST_SENDER"]);

      // And they hold both privileges at once.
      const me = await as(target).call("GET", "/api/me");
      expect(me.body.appUser.roles).toEqual(["PRAYER_REQUEST_ADMIN", "FRIEND_LIST_SENDER"]);
      expect((await as(target).call("GET", "/api/prayer-requests/pending")).status).toBe(200);
    });

    it("refuses roles that cannot be combined", async () => {
      for (const roles of [
        ["ADMIN", "PRAYER_REQUEST_ADMIN"],
        ["USER", "FRIEND_LIST_SENDER"],
        ["ADMIN", "SUPER_ADMIN"],
        [],
      ]) {
        const { status } = await as(admin).call("PATCH", `/api/admin/users/${target.appUserId}`, {
          roles,
        });
        expect(status).toBe(400);
      }
    });

    it("is backed by a database constraint on the combinations", async () => {
      await expect(
        db().query(
          "update app_users set roles = array['ADMIN', 'FRIEND_LIST_SENDER'] where id = $1",
          [target.appUserId]
        )
      ).rejects.toThrow(/app_users_roles_valid/);
      await expect(
        db().query("update app_users set roles = array['NOT_A_ROLE'] where id = $1", [
          target.appUserId,
        ])
      ).rejects.toThrow(/app_users_roles_valid/);
    });

    it("invites someone straight into both middle-rung roles", async () => {
      const { status, body } = await as(admin).call("POST", "/api/admin/users", {
        email: "both@test.example",
        firstName: "Both",
        roles: ["PRAYER_REQUEST_ADMIN", "FRIEND_LIST_SENDER"],
      });
      expect(status).toBe(201);
      expect(body.roles).toEqual(["PRAYER_REQUEST_ADMIN", "FRIEND_LIST_SENDER"]);
    });

    it("stops an admin promoting anyone to super admin", async () => {
      const { status } = await as(admin).call("PATCH", `/api/admin/users/${target.appUserId}`, {
        roles: ["SUPER_ADMIN"],
      });
      expect(status).toBe(403);
    });

    it("stops an admin moving someone between organizations", async () => {
      const { status } = await as(admin).call("PATCH", `/api/admin/users/${target.appUserId}`, {
        organizationId: otherOrgId,
      });
      expect(status).toBe(403);
    });

    it("lets a super admin move someone between organizations, record and all", async () => {
      const { status, body } = await as(superAdmin).call(
        "PATCH",
        `/api/admin/users/${target.appUserId}?orgId=${orgId}`,
        { organizationId: otherOrgId }
      );
      expect(status).toBe(200);
      expect(body.organizationName).toBe("St. George");

      // The account used to move on its own, leaving the directory record
      // behind in the old organization. api.membership.test.ts covers the
      // fallout in detail; this pins the basics at the point of the move.
      const { rows } = await db().query<{ organization_id: string; family_id: string | null }>(
        "select organization_id, family_id from persons where app_user_id = $1",
        [target.appUserId]
      );
      expect(rows[0]!.organization_id).toBe(otherOrgId);
      expect(rows[0]!.family_id).toBeNull();
    });

    it("only lets a super admin change accounts in the church being viewed", async () => {
      // target is in All Saints; viewing St. George it is not there to change.
      const elsewhere = await as(superAdmin).call(
        "PATCH",
        `/api/admin/users/${target.appUserId}?orgId=${otherOrgId}`,
        { status: "DISABLED" }
      );
      expect(elsewhere.status).toBe(404);

      const here = await as(superAdmin).call(
        "PATCH",
        `/api/admin/users/${target.appUserId}?orgId=${orgId}`,
        { status: "DISABLED" }
      );
      expect(here.status).toBe(200);
    });

    it("leaves a parish-less super admin out of every church's reach", async () => {
      const other = await createUser(db(), {
        organizationId: null,
        role: "SUPER_ADMIN",
        email: "parishless@test.example",
      });
      const { status } = await as(superAdmin).call(
        "PATCH",
        `/api/admin/users/${other.appUserId}?orgId=${orgId}`,
        { roles: ["ADMIN"] }
      );
      expect(status).toBe(404);
    });

    it("stops an admin touching a super admin", async () => {
      const { status } = await as(admin).call("PATCH", `/api/admin/users/${superAdmin.appUserId}`, {
        status: "DISABLED",
      });
      expect(status).toBe(404);
    });

    it("locks out a disabled account on its next request", async () => {
      expect(
        (
          await as(admin).call("PATCH", `/api/admin/users/${target.appUserId}`, {
            status: "DISABLED",
          })
        ).status
      ).toBe(200);
      expect((await as(target).call("GET", "/api/me")).status).toBe(403);
    });

    it("changes the address an account signs in with", async () => {
      const { status, body } = await as(admin).call(
        "PUT",
        `/api/admin/users/${target.appUserId}/email`,
        { email: "Renamed@Test.Example" }
      );
      expect(status).toBe(200);
      expect(body.email).toBe("renamed@test.example");
    });
  });

  /*
   * The permanent one. Disabling is the PATCH above and keeps every row; this
   * takes the account, the Cognito user and the directory record together,
   * which is what makes it safe to remove a Person who has a login at all --
   * DELETE /persons/:id refuses exactly that case.
   */
  describe("setting email notifications in bulk", () => {
    let alice: CreatedUser;
    let bob: CreatedUser;

    beforeEach(async () => {
      alice = await createUser(db(), { organizationId: orgId, email: "alice@test.example" });
      bob = await createUser(db(), { organizationId: orgId, email: "bob@test.example" });
    });

    const listed = async (u: CreatedUser) => {
      const { body } = await as(admin).call("GET", `/api/admin/users?orgId=${orgId}`);
      return body.users.find((row: any) => row.id === u.appUserId);
    };
    const prefs = async (u: CreatedUser) =>
      (
        await db().query(
          `select email_enabled, email_enabled_at, email_unsubscribed_at
             from notification_preferences where app_user_id = $1`,
          [u.appUserId]
        )
      ).rows[0];
    const put = (caller: CreatedUser, changes: { appUserId: string; enabled: boolean }[]) =>
      as(caller).call("PUT", `/api/admin/users/email-notifications?orgId=${orgId}`, { changes });

    it("lists everyone as off until they say otherwise", async () => {
      expect(await listed(alice)).toMatchObject({
        emailNotifications: false,
        emailUnsubscribedAt: null,
      });
    });

    it("switches several accounts on and off at once", async () => {
      const on = await put(admin, [
        { appUserId: alice.appUserId, enabled: true },
        { appUserId: bob.appUserId, enabled: true },
      ]);
      expect(on.status).toBe(200);
      expect(on.body.users.map((u: any) => u.emailNotifications)).toEqual([true, true]);
      // Every other switch keeps its default when the row is created here.
      const { body } = await as(alice).call("GET", "/api/notifications/preferences");
      expect(body).toMatchObject({ emailNotifications: true, prayerRequests: true });

      await put(admin, [{ appUserId: bob.appUserId, enabled: false }]);
      expect((await listed(alice)).emailNotifications).toBe(true);
      expect((await listed(bob)).emailNotifications).toBe(false);
    });

    it("restamps when email was switched on only on off -> on", async () => {
      await put(admin, [{ appUserId: alice.appUserId, enabled: true }]);
      await db().query(
        "update notification_preferences set email_enabled_at = '2020-01-01' where app_user_id = $1",
        [alice.appUserId]
      );
      await put(admin, [{ appUserId: alice.appUserId, enabled: true }]);
      expect((await prefs(alice))!.email_enabled_at.toISOString()).toBe("2020-01-01T00:00:00.000Z");
    });

    it("shows who switched email off themselves, and never records an admin's off as theirs", async () => {
      await as(alice).call("PUT", "/api/notifications/preferences", { emailNotifications: true });
      await as(alice).call("PUT", "/api/notifications/preferences", { emailNotifications: false });
      expect((await listed(alice)).emailUnsubscribedAt).toEqual(expect.any(String));

      await put(admin, [{ appUserId: bob.appUserId, enabled: true }]);
      await put(admin, [{ appUserId: bob.appUserId, enabled: false }]);
      expect((await listed(bob)).emailUnsubscribedAt).toBeNull();

      // Switching them back on is no longer an unsubscribe.
      await put(admin, [{ appUserId: alice.appUserId, enabled: true }]);
      expect((await listed(alice)).emailUnsubscribedAt).toBeNull();
    });

    it("records the one-click unsubscribe link as the member's own", async () => {
      await put(admin, [{ appUserId: alice.appUserId, enabled: true }]);
      const { rows } = await db().query(
        "select email_unsubscribe_token from notification_preferences where app_user_id = $1",
        [alice.appUserId]
      );
      await client(db(), null).call(
        "POST",
        `/api/public/email-unsubscribe?token=${rows[0]!.email_unsubscribe_token}`
      );
      expect(await listed(alice)).toMatchObject({
        emailNotifications: false,
        emailUnsubscribedAt: expect.any(String),
      });
    });

    it("changes nothing when one account is in another church", async () => {
      const elsewhere = await createUser(db(), { organizationId: otherOrgId });
      const { status } = await put(admin, [
        { appUserId: alice.appUserId, enabled: true },
        { appUserId: elsewhere.appUserId, enabled: true },
      ]);
      expect(status).toBe(404);
      expect(await prefs(alice)).toBeUndefined();
    });

    it("stops an admin changing a super admin, but not a super admin", async () => {
      const parishSuper = await createUser(db(), { organizationId: orgId, role: "SUPER_ADMIN" });
      const change = [{ appUserId: parishSuper.appUserId, enabled: true }];
      expect((await put(admin, change)).status).toBe(403);
      expect((await put(superAdmin, change)).status).toBe(200);
    });

    it("is for administrators only", async () => {
      const { status } = await put(alice, [{ appUserId: alice.appUserId, enabled: true }]);
      expect(status).toBe(403);
    });
  });

  describe("deleting an account", () => {
    let target: CreatedUser;

    beforeEach(async () => {
      target = await createUser(db(), { organizationId: orgId, email: "target@test.example" });
    });

    const appUserRows = async (id: string) =>
      (await db().query("select id from app_users where id = $1", [id])).rows;
    const personRows = async (id: string) =>
      (await db().query("select id from persons where id = $1", [id])).rows;

    it("removes the account and the directory record, not just the login", async () => {
      const { status } = await as(admin).call("DELETE", `/api/admin/users/${target.appUserId}`);
      expect(status).toBe(204);
      expect(await appUserRows(target.appUserId)).toHaveLength(0);
      // Hard, not the soft delete /persons/:id does -- the row is gone, not
      // flagged, so there is nothing left for deleted_at to be checked against.
      expect(await personRows(target.personId!)).toHaveLength(0);
    });

    it("takes their own special dates with them", async () => {
      await createSpecialDate(db(), {
        organizationId: orgId,
        personId: target.personId!,
        type: "BIRTHDAY",
        month: 4,
        day: 12,
      });

      await as(admin).call("DELETE", `/api/admin/users/${target.appUserId}`);

      const { rows } = await db().query("select id from special_dates where person_id = $1", [
        target.personId,
      ]);
      expect(rows).toHaveLength(0);
    });

    it("removes a shared anniversary from the other person's record too", async () => {
      /*
       * The consequence the confirmation on the admin screen promises, and the
       * one nobody would guess: special_dates cascades on related_person_id as
       * well as person_id, so the surviving spouse loses the date from their
       * own record. If this ever stops being true the dialog is lying.
       */
      const spouse = await createUser(db(), {
        organizationId: orgId,
        email: "spouse@test.example",
      });
      await createSpecialDate(db(), {
        organizationId: orgId,
        personId: spouse.personId!,
        relatedPersonId: target.personId,
        type: "ANNIVERSARY",
        month: 6,
        day: 1,
        year: 2010,
      });

      await as(admin).call("DELETE", `/api/admin/users/${target.appUserId}`);

      const { rows } = await db().query("select id from special_dates where person_id = $1", [
        spouse.personId,
      ]);
      expect(rows).toHaveLength(0);
      // The spouse themselves is untouched.
      expect(await personRows(spouse.personId!)).toHaveLength(1);
    });

    it("sends a family member who inherited from them back to their own value", async () => {
      /*
       * clearInheritanceFor nulls the pointer; it does not copy the value down.
       * So the child stops showing the deleted person's surname and shows their
       * own again -- which is what the confirmation on the person page has
       * always promised ("will go back to their own"), and is only observable
       * through persons_resolved, where inheritance is applied.
       */
      const familyId = await createFamily(db(), orgId, "Inheritors");
      await db().query("update persons set family_id = $2, last_name = 'Haddad' where id = $1", [
        target.personId,
        familyId,
      ]);
      const child = await createNonUserPerson(db(), {
        organizationId: orgId,
        familyId,
        firstName: "Child",
        lastName: "Popov",
      });
      await setInheritance(db(), child, { lastName: target.personId! });

      const before = await db().query<{ last_name: string | null }>(
        "select last_name from persons_resolved where id = $1",
        [child]
      );
      expect(before.rows[0]!.last_name).toBe("Haddad");

      await as(admin).call("DELETE", `/api/admin/users/${target.appUserId}`);

      const after = await db().query<{ last_name: string | null }>(
        "select last_name from persons_resolved where id = $1",
        [child]
      );
      expect(after.rows[0]!.last_name).toBe("Popov");
    });

    it("hides another parish's account behind a 404 rather than a refusal", async () => {
      const outsider = await createUser(db(), {
        organizationId: otherOrgId,
        email: "outsider@test.example",
      });
      const { status } = await as(admin).call("DELETE", `/api/admin/users/${outsider.appUserId}`);
      expect(status).toBe(404);
      expect(await appUserRows(outsider.appUserId)).toHaveLength(1);
    });

    it("stops an admin deleting a super admin in their own parish", async () => {
      // A super admin who has been given a parish passes the org-scope check,
      // so this is the case where the role check is what refuses.
      const localSuper = await createUser(db(), {
        organizationId: orgId,
        role: "SUPER_ADMIN",
        email: "local-super@test.example",
      });
      const { status } = await as(admin).call("DELETE", `/api/admin/users/${localSuper.appUserId}`);
      expect(status).toBe(403);
      expect(await appUserRows(localSuper.appUserId)).toHaveLength(1);
    });

    it("hides a parish-less super admin behind a 404 instead", async () => {
      // Org scope is checked before role, and a parish-less super admin is in
      // nobody's parish -- so an admin cannot even learn the account exists.
      // Same ordering as the PATCH case above.
      const { status } = await as(admin).call("DELETE", `/api/admin/users/${superAdmin.appUserId}`);
      expect(status).toBe(404);
      expect(await appUserRows(superAdmin.appUserId)).toHaveLength(1);
    });

    it("refuses to delete the caller's own account", async () => {
      /*
       * Also what makes a "last super admin" guard unnecessary: only a super
       * admin can delete a super admin, and this refuses self, so any such
       * delete leaves at least the caller.
       */
      const { status } = await as(admin).call("DELETE", `/api/admin/users/${admin.appUserId}`);
      expect(status).toBe(400);
      expect(await appUserRows(admin.appUserId)).toHaveLength(1);
    });

    it("only lets a super admin delete accounts in the church being viewed", async () => {
      const elsewhere = await as(superAdmin).call(
        "DELETE",
        `/api/admin/users/${target.appUserId}?orgId=${otherOrgId}`
      );
      expect(elsewhere.status).toBe(404);
      expect(await appUserRows(target.appUserId)).toHaveLength(1);

      const parishless = await createUser(db(), {
        organizationId: null,
        role: "SUPER_ADMIN",
        email: "parishless@test.example",
      });
      expect(
        (
          await as(superAdmin).call(
            "DELETE",
            `/api/admin/users/${parishless.appUserId}?orgId=${orgId}`
          )
        ).status
      ).toBe(404);
      expect(await appUserRows(parishless.appUserId)).toHaveLength(1);

      expect(
        (await as(superAdmin).call("DELETE", `/api/admin/users/${target.appUserId}?orgId=${orgId}`))
          .status
      ).toBe(204);
    });

    it("records who did it, against an id that no longer exists", async () => {
      await as(admin).call("DELETE", `/api/admin/users/${target.appUserId}`);
      const { rows } = await db().query<{ action: string; actor_app_user_id: string | null }>(
        "select action, actor_app_user_id from audit_log where entity_id = $1",
        [target.appUserId]
      );
      expect(rows.map((r) => r.action)).toContain("user.delete");
      // The actor is the caller, so the trail outlives the account it names.
      expect(rows[0]!.actor_app_user_id).toBe(admin.appUserId);
    });
  });

  describe("first sign-in", () => {
    /** An account exactly as POST /api/admin/users leaves it: sub already stored. */
    async function invitedRow(email: string, sub: string): Promise<void> {
      await db().query(
        `insert into app_users (cognito_sub, email, roles, organization_id, status)
         values ($1, $2, array['USER'], $3, 'INVITED')`,
        [sub, email, orgId]
      );
    }

    const statusOf = async (email: string): Promise<string> => {
      const { rows } = await db().query<{ status: string }>(
        "select status from app_users where email = $1",
        [email]
      );
      return rows[0]!.status;
    };

    it("marks an invited account active the first time it signs in", async () => {
      await invitedRow("invitee@test.example", "sub-invitee");

      const { status, body } = await client(db(), {
        sub: "sub-invitee",
        email: "invitee@test.example",
      }).call("GET", "/api/me");

      expect(status).toBe(200);
      // Right on the request that activated it, not one request late.
      expect(body.appUser.status).toBe("ACTIVE");
      expect(await statusOf("invitee@test.example")).toBe("ACTIVE");
    });

    it("shows as active on the People & Accounts list once they have signed in", async () => {
      await invitedRow("invitee@test.example", "sub-invitee");

      const before = await as(admin).call("GET", "/api/admin/users");
      expect(before.body.users.find((u: any) => u.email === "invitee@test.example").status).toBe(
        "INVITED"
      );

      await client(db(), { sub: "sub-invitee", email: "invitee@test.example" }).call(
        "GET",
        "/api/me"
      );

      const after = await as(admin).call("GET", "/api/admin/users");
      expect(after.body.users.find((u: any) => u.email === "invitee@test.example").status).toBe(
        "ACTIVE"
      );
    });

    it("does not resurrect a disabled account", async () => {
      await db().query(
        `insert into app_users (cognito_sub, email, roles, organization_id, status)
         values ('sub-disabled', 'disabled@test.example', array['USER'], $1, 'DISABLED')`,
        [orgId]
      );

      const { status } = await client(db(), {
        sub: "sub-disabled",
        email: "disabled@test.example",
      }).call("GET", "/api/me");

      expect(status).toBe(403);
      expect(await statusOf("disabled@test.example")).toBe("DISABLED");
    });
  });

  describe("last active", () => {
    const lastSeenOf = async (appUserId: string): Promise<Date | null> => {
      const { rows } = await db().query<{ last_seen_at: Date | null }>(
        "select last_seen_at from app_users where id = $1",
        [appUserId]
      );
      return rows[0]!.last_seen_at;
    };

    it("records a call and lists it on People & Accounts", async () => {
      const member = await createUser(db(), { organizationId: orgId, email: "m@test.example" });
      expect(await lastSeenOf(member.appUserId)).toBeNull();

      await as(member).call("GET", "/api/me");

      const { body } = await as(admin).call("GET", "/api/admin/users");
      const listed = body.users.find((u: any) => u.email === "m@test.example");
      expect(listed.lastSeenAt).toEqual(expect.any(String));
      expect(Date.now() - Date.parse(listed.lastSeenAt)).toBeLessThan(60_000);
    });

    it("shows null for an account that has never called", async () => {
      await createUser(db(), { organizationId: orgId, email: "quiet@test.example" });

      const { body } = await as(admin).call("GET", "/api/admin/users");
      expect(body.users.find((u: any) => u.email === "quiet@test.example").lastSeenAt).toBeNull();
    });

    it("echoes it on GET /api/me, on the very request that records it", async () => {
      const member = await createUser(db(), { organizationId: orgId });
      const { body } = await as(member).call("GET", "/api/me");
      expect(body.appUser.lastSeenAt).toEqual(expect.any(String));
    });

    it("does not rewrite it on every call within the throttle window", async () => {
      const member = await createUser(db(), { organizationId: orgId });
      const recent = new Date(Date.now() - 60_000);
      await db().query("update app_users set last_seen_at = $2 where id = $1", [
        member.appUserId,
        recent,
      ]);

      await as(member).call("GET", "/api/me");

      expect((await lastSeenOf(member.appUserId))?.getTime()).toBe(recent.getTime());
    });

    it("refreshes it once it is stale", async () => {
      const member = await createUser(db(), { organizationId: orgId });
      const stale = new Date(Date.now() - 60 * 60_000);
      await db().query("update app_users set last_seen_at = $2 where id = $1", [
        member.appUserId,
        stale,
      ]);

      await as(member).call("GET", "/api/me");

      const seen = await lastSeenOf(member.appUserId);
      expect(seen!.getTime()).toBeGreaterThan(stale.getTime());
      expect(Date.now() - seen!.getTime()).toBeLessThan(60_000);
    });

    it("does not count a disabled account's refused call", async () => {
      await db().query(
        `insert into app_users (cognito_sub, email, roles, organization_id, status)
         values ('sub-disabled', 'disabled@test.example', array['USER'], $1, 'DISABLED')`,
        [orgId]
      );

      const { status } = await client(db(), {
        sub: "sub-disabled",
        email: "disabled@test.example",
      }).call("GET", "/api/me");

      expect(status).toBe(403);
      const { rows } = await db().query(
        "select last_seen_at from app_users where email = 'disabled@test.example'"
      );
      expect(rows[0]!.last_seen_at).toBeNull();
    });
  });

  describe("bootstrap super admin", () => {
    it("binds an unclaimed account to the Cognito subject on first sign-in", async () => {
      // V3__bootstrap_super_admin.sql inserts exactly this: a super admin row
      // with no cognito_sub, because the database is private and the row has to
      // arrive with the migrations.
      await db().query(
        `insert into app_users (email, roles, organization_id, status)
         values ('bootstrap@test.example', array['SUPER_ADMIN'], null, 'INVITED')`
      );

      const { status, body } = await client(db(), {
        sub: "sub-from-cognito",
        email: "bootstrap@test.example",
      }).call("GET", "/api/me");

      expect(status).toBe(200);
      expect(body.appUser.roles).toEqual(["SUPER_ADMIN"]);
      expect(body.appUser.status).toBe("ACTIVE");

      const { rows } = await db().query<{ cognito_sub: string }>(
        "select cognito_sub from app_users where email = 'bootstrap@test.example'"
      );
      expect(rows[0]!.cognito_sub).toBe("sub-from-cognito");
    });

    it("refuses to bind when the email is not verified", async () => {
      await db().query(
        `insert into app_users (email, roles, organization_id, status)
         values ('unverified@test.example', array['SUPER_ADMIN'], null, 'INVITED')`
      );

      const { status } = await client(db(), {
        sub: "sub-unverified",
        email: "unverified@test.example",
        emailVerified: false,
      }).call("GET", "/api/me");
      expect(status).toBe(403);
    });

    it("will not rebind an account that already has a subject", async () => {
      const existing = await createUser(db(), {
        organizationId: orgId,
        email: "claimed@test.example",
      });
      const { status } = await client(db(), {
        sub: "different-sub",
        email: existing.email,
      }).call("GET", "/api/me");
      expect(status).toBe(403);
    });
  });

  describe("GET /api/me", () => {
    it("gives a super admin the organizations they can switch between", async () => {
      const { body } = await as(superAdmin).call("GET", "/api/me");
      expect(body.availableOrganizations.map((o: any) => o.name).sort()).toEqual([
        "All Saints",
        "St. George",
      ]);
    });

    it("gives everyone else no switcher", async () => {
      const { body } = await as(admin).call("GET", "/api/me");
      expect(body.availableOrganizations).toEqual([]);
      expect(body.organization.name).toBe("All Saints");
    });
  });
});
