import { afterAll, afterEach, beforeEach, describe, expect, it, inject, vi } from "vitest";
import * as cognito from "../src/cognito";
import { closeDatabase, resetTables, testDb } from "./helpers/testDb";
import { client } from "./helpers/request";
import { createOrganization, createUser, type CreatedUser } from "./helpers/fixtures";

const hasDb = inject("hasDatabase");

/** Seconds since the epoch, as a token's `iat` carries it. */
const nowSeconds = () => Math.floor(Date.now() / 1000);

describe.skipIf(!hasDb)("sign out everywhere", () => {
  const db = () => testDb();
  let orgId: string;
  let otherOrgId: string;
  let admin: CreatedUser;
  let member: CreatedUser;
  let superAdmin: CreatedUser;
  let globalSignOut: ReturnType<typeof vi.spyOn>;

  beforeEach(async () => {
    await resetTables();
    orgId = await createOrganization(db(), "All Saints", "all-saints");
    otherOrgId = await createOrganization(db(), "St. George", "st-george");
    admin = await createUser(db(), { organizationId: orgId, role: "ADMIN" });
    member = await createUser(db(), { organizationId: orgId, role: "USER" });
    superAdmin = await createUser(db(), { organizationId: orgId, role: "SUPER_ADMIN" });
    globalSignOut = vi.spyOn(cognito, "signOutEverywhere").mockResolvedValue();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  afterAll(async () => {
    await closeDatabase();
  });

  /** A request with a token issued `issuedAt` (default: now). */
  const as = (u: CreatedUser, issuedAt?: number | null) =>
    client(db(), { sub: u.cognitoSub, email: u.email, issuedAt });

  const auditRows = async (entityId: string) =>
    (
      await db().query<{ actor_app_user_id: string }>(
        "select actor_app_user_id from audit_log where action = 'user.signOutEverywhere' and entity_id = $1",
        [entityId]
      )
    ).rows;

  describe("POST /api/me/sign-out-everywhere", () => {
    it("revokes in Cognito, by sub, and records it", async () => {
      const { status } = await as(member).call("POST", "/api/me/sign-out-everywhere");

      expect(status).toBe(204);
      expect(globalSignOut).toHaveBeenCalledWith(member.cognitoSub);
      expect(await auditRows(member.appUserId)).toEqual([{ actor_app_user_id: member.appUserId }]);
    });

    it("refuses tokens issued before it, and accepts a fresh sign-in", async () => {
      const issuedBefore = nowSeconds() - 60;
      expect((await as(member, issuedBefore).call("GET", "/api/me")).status).toBe(200);

      await as(member, issuedBefore).call("POST", "/api/me/sign-out-everywhere");

      const stale = await as(member, issuedBefore).call("GET", "/api/me");
      expect(stale.status).toBe(401);
      expect(stale.body.error).toMatch(/signed out/i);

      // A token from a sign-in after the revocation.
      expect((await as(member, nowSeconds() + 2).call("GET", "/api/me")).status).toBe(200);
    });

    it("fails closed on a token with no issue time once revoked", async () => {
      // Before any revocation, a missing iat changes nothing.
      expect((await as(member, null).call("GET", "/api/me")).status).toBe(200);

      await as(member).call("POST", "/api/me/sign-out-everywhere");
      expect((await as(member, null).call("GET", "/api/me")).status).toBe(401);
    });

    it("stops push notifications to every device", async () => {
      const subscribe = (u: CreatedUser, endpoint: string) =>
        db().query(
          `insert into push_subscriptions (app_user_id, organization_id, endpoint, p256dh, auth)
           values ($1, $2, $3, 'key', 'auth')`,
          [u.appUserId, orgId, endpoint]
        );
      await subscribe(member, "https://push.example/phone");
      await subscribe(member, "https://push.example/laptop");
      await subscribe(admin, "https://push.example/admin");

      await as(member).call("POST", "/api/me/sign-out-everywhere");

      const { rows } = await db().query<{ endpoint: string }>(
        "select endpoint from push_subscriptions order by endpoint"
      );
      expect(rows).toEqual([{ endpoint: "https://push.example/admin" }]);
    });

    it("leaves everyone else signed in", async () => {
      const issuedBefore = nowSeconds() - 60;
      await as(member, issuedBefore).call("POST", "/api/me/sign-out-everywhere");
      expect((await as(admin, issuedBefore).call("GET", "/api/me")).status).toBe(200);
    });
  });

  describe("POST /api/admin/users/:id/sign-out-everywhere", () => {
    it("lets an admin sign a member out everywhere", async () => {
      const issuedBefore = nowSeconds() - 60;

      const { status } = await as(admin).call(
        "POST",
        `/api/admin/users/${member.appUserId}/sign-out-everywhere`
      );

      expect(status).toBe(204);
      expect(globalSignOut).toHaveBeenCalledWith(member.cognitoSub);
      expect((await as(member, issuedBefore).call("GET", "/api/me")).status).toBe(401);
      expect(await auditRows(member.appUserId)).toEqual([{ actor_app_user_id: admin.appUserId }]);
      // The account itself is untouched: they can sign straight back in.
      const { rows } = await db().query<{ status: string }>(
        "select status from app_users where id = $1",
        [member.appUserId]
      );
      expect(rows[0]?.status).toBe("ACTIVE");
    });

    it("is for administrators only", async () => {
      const other = await createUser(db(), { organizationId: orgId, role: "USER" });
      const { status } = await as(member).call(
        "POST",
        `/api/admin/users/${other.appUserId}/sign-out-everywhere`
      );
      expect(status).toBe(403);
      expect(globalSignOut).not.toHaveBeenCalled();
    });

    it("does not let an admin sign out a super admin", async () => {
      const { status } = await as(admin).call(
        "POST",
        `/api/admin/users/${superAdmin.appUserId}/sign-out-everywhere`
      );
      expect(status).toBe(403);
      expect(globalSignOut).not.toHaveBeenCalled();
    });

    it("lets a super admin sign out another super admin", async () => {
      const otherSuper = await createUser(db(), { organizationId: orgId, role: "SUPER_ADMIN" });
      const { status } = await as(superAdmin).call(
        "POST",
        `/api/admin/users/${otherSuper.appUserId}/sign-out-everywhere`
      );
      expect(status).toBe(204);
    });

    it("refuses your own account, which Settings handles", async () => {
      const { status } = await as(admin).call(
        "POST",
        `/api/admin/users/${admin.appUserId}/sign-out-everywhere`
      );
      expect(status).toBe(400);
      expect(globalSignOut).not.toHaveBeenCalled();
    });

    it("cannot reach an account in another parish", async () => {
      const elsewhere = await createUser(db(), { organizationId: otherOrgId, role: "USER" });
      const { status } = await as(admin).call(
        "POST",
        `/api/admin/users/${elsewhere.appUserId}/sign-out-everywhere`
      );
      expect(status).toBe(404);
      expect(globalSignOut).not.toHaveBeenCalled();
    });
  });

  describe("disabling an account", () => {
    it("also retires its tokens, so re-enabling does not bring them back", async () => {
      const issuedBefore = nowSeconds() - 60;
      const path = `/api/admin/users/${member.appUserId}`;

      expect((await as(admin).call("PATCH", path, { status: "DISABLED" })).status).toBe(200);
      expect((await as(admin).call("PATCH", path, { status: "ACTIVE" })).status).toBe(200);

      expect((await as(member, issuedBefore).call("GET", "/api/me")).status).toBe(401);
      expect((await as(member, nowSeconds() + 2).call("GET", "/api/me")).status).toBe(200);
    });
  });
});
