import { Hono } from "hono";
import { setCookie } from "hono/cookie";
import type { Context } from "hono";
import { requireRole, type AppEnv, type Caller } from "../auth";
import { HTTPException } from "hono/http-exception";
import { one } from "../db";
import { audit } from "../audit";
import {
  cancelEmailChange,
  confirmEmailChange,
  pendingEmailChangeFor,
  requestEmailChange,
} from "../services/email-change";
import { loadPerson } from "../services/persons";
import { signOutEverywhere } from "../services/sessions";
import { setAccountOrganization } from "../services/membership";
import { PHOTO_COOKIE_TTL_SECONDS, signPhotoCookies } from "../photo-cookies";
import { activeLoadingScreen } from "../services/loading-screens";
import { pushPublicKey } from "../services/push";
import { mapsBrowserConfig } from "../services/geocoding";
import {
  confirmEmailChangeSchema,
  fullName,
  groupGuidelinesAgreementSchema,
  requestEmailChangeSchema,
  setMyOrganizationSchema,
  type MeDto,
  type OrganizationMoveDto,
} from "../types";

/**
 * Everything the SPA needs on boot: who you are, what you may do, the
 * organization you are acting in, and -- for a super admin -- the list you may
 * switch between. The SPA reads roles from here rather than from the token,
 * because role lives in Postgres.
 */
const routes = new Hono<AppEnv>();

/**
 * My own record lives in my own parish, whichever parish I happen to be
 * browsing. Loading it against the *active* organization is what made
 * `/api/me` return `person: null` for a super admin looking at another parish,
 * and `canEdit` false on their own details.
 */
function asHomeParishCaller(caller: Caller): Caller {
  return { ...caller, organizationId: caller.homeOrganizationId };
}

async function loadMe(db: AppEnv["Variables"]["db"], caller: Caller): Promise<MeDto> {
  const [org, person, guidelines, pendingEmailChange, loadingScreen] = await Promise.all([
    caller.organizationId
      ? one<{ id: string; name: string; map_view_enabled: boolean; friends_list_count: number }>(
          db,
          `select o.id, o.name, o.map_view_enabled,
                  (select count(*)::int from friend_emails f
                    where f.organization_id = o.id and f.unsubscribed_at is null)
                    as friends_list_count
             from organizations o where o.id = $1`,
          [caller.organizationId]
        )
      : Promise.resolve(null),
    caller.personId && caller.homeOrganizationId
      ? loadPerson(db, asHomeParishCaller(caller), caller.personId, caller.homeOrganizationId)
      : Promise.resolve(null),
    one<{ version: number; agreed_at: Date }>(
      db,
      "select version, agreed_at from group_guidelines_agreements where app_user_id = $1",
      [caller.appUserId]
    ),
    pendingEmailChangeFor(db, caller.appUserId),
    caller.organizationId ? activeLoadingScreen(db, caller.organizationId) : null,
  ]);

  // Only super admins may act outside their own organization, so nobody else
  // gets a switcher list to render.
  const availableOrganizations = caller.isSuperAdmin
    ? (
        await db.query<{ id: string; name: string }>(
          "select id, name from organizations order by name"
        )
      ).rows
    : [];

  /*
   * Map View is a per-parish switch, so the key follows the organization being
   * looked at rather than the deployment. Withholding it when the parish has
   * the map off is the point: no Google script is loaded on any page, which is
   * also why address autocomplete goes quiet at the same time.
   */
  const mapViewEnabled = org?.map_view_enabled ?? false;
  const maps = mapViewEnabled ? mapsBrowserConfig() : { key: null, mapId: null };

  // The active organization is usually the home one, so avoid re-reading it.
  const homeName =
    caller.homeOrganizationId === null
      ? null
      : caller.homeOrganizationId === org?.id
        ? org.name
        : ((
            await one<{ name: string }>(db, "select name from organizations where id = $1", [
              caller.homeOrganizationId,
            ])
          )?.name ?? null);

  return {
    appUser: {
      id: caller.appUserId,
      email: caller.email,
      roles: caller.roles,
      status: caller.status,
      organizationId: caller.homeOrganizationId,
      organizationName: homeName,
      personId: caller.personId,
      personName: person ? fullName(person) : null,
      lastSeenAt: caller.lastSeenAt,
    },
    person,
    organization: org && { id: org.id, name: org.name },
    availableOrganizations,
    /*
     * The VAPID public key the browser needs to subscribe for push.
     *
     * Served here rather than baked into the SPA as a VITE_ variable: rotating
     * the keypair then needs no rebuild and no new wiring in CI, and the
     * settings page can tell "push is not set up for this deployment" (null)
     * from "this browser cannot do push" without a second request. It is public
     * by definition -- it is what identifies the sender to the push service.
     */
    pushPublicKey: pushPublicKey(),
    mapViewEnabled,
    mapsBrowserKey: maps.key,
    mapsMapId: maps.mapId,
    groupGuidelinesAgreedVersion: guidelines?.version ?? null,
    groupGuidelinesAgreedAt: guidelines?.agreed_at.toISOString() ?? null,
    pendingEmailChange,
    friendsListCount: org?.friends_list_count ?? 0,
    loadingScreen,
  };
}

/**
 * Refreshes the CloudFront cookies that authorize photo reads.
 *
 * Done here rather than at sign-in because the SPA calls `/me` on every load
 * and again whenever a super admin switches organization -- which is exactly
 * when the cookie's scope has to change. Path is `/` and not `/api`, because
 * these have to be sent with `/photos/*` requests.
 */
function issuePhotoCookies(c: Context<AppEnv>): void {
  const caller = c.get("caller");
  const cookies = signPhotoCookies({
    organizationId: caller.organizationId,
    isSuperAdmin: caller.isSuperAdmin,
  });
  for (const { name, value } of cookies) {
    setCookie(c, name, value, {
      path: "/",
      secure: true,
      httpOnly: true,
      sameSite: "Lax",
      maxAge: PHOTO_COOKIE_TTL_SECONDS,
    });
  }
}

routes.get("/", async (c) => {
  const body = await loadMe(c.get("db"), c.get("caller"));
  issuePhotoCookies(c);
  return c.json(body);
});

/**
 * Agree to the group guidelines. The schema only accepts the current version,
 * so a tab left open across a guidelines change cannot agree to text the
 * member never saw. Keyed by account, not parish: the guidelines are the same
 * in every group.
 */
routes.post("/group-guidelines", async (c) => {
  const caller = c.get("caller");
  const db = c.get("db");
  const { version } = groupGuidelinesAgreementSchema.parse(await c.req.json());

  await db.query(
    `insert into group_guidelines_agreements (app_user_id, version)
     values ($1, $2)
     on conflict (app_user_id) do update set version = $2, agreed_at = now()`,
    [caller.appUserId, version]
  );

  await audit(db, caller, {
    action: "user.agreeGroupGuidelines",
    entityType: "appUser",
    entityId: caller.appUserId,
    changes: { version },
  });

  return c.body(null, 204);
});

/**
 * Starts a self-service change of the address this account signs in with. A
 * code is emailed to the new address; nothing changes until it is confirmed
 * (see `POST /me/email/confirm`). See services/email-change.ts for why this
 * cannot be a plain field on `PATCH /persons/:id`.
 */
routes.post("/email", async (c) => {
  const caller = c.get("caller");
  const db = c.get("db");
  const { email } = requestEmailChangeSchema.parse(await c.req.json());

  const pending = await requestEmailChange(db, caller.appUserId, email);
  return c.json(pending);
});

/**
 * Signs this account out on every device, this one included -- the SPA signs
 * itself out locally as soon as this returns. See services/sessions.ts.
 */
routes.post("/sign-out-everywhere", async (c) => {
  const caller = c.get("caller");
  const db = c.get("db");
  const account = await one<{ id: string; cognito_sub: string | null; email: string }>(
    db,
    "select id, cognito_sub, email::text as email from app_users where id = $1",
    [caller.appUserId]
  );
  if (!account) throw new HTTPException(404, { message: "Account not found" });

  await signOutEverywhere(db, account);
  await audit(db, caller, {
    action: "user.signOutEverywhere",
    entityType: "appUser",
    entityId: caller.appUserId,
    changes: {},
  });
  return c.body(null, 204);
});

/** Cancels a pending self-service email change without applying it. */
routes.delete("/email", async (c) => {
  const caller = c.get("caller");
  const db = c.get("db");
  await cancelEmailChange(db, caller.appUserId);
  return c.body(null, 204);
});

/**
 * Confirms a pending email change with its code. Returns the full `/me` body
 * so the SPA picks up the new sign-in address in the same round trip.
 */
routes.post("/email/confirm", async (c) => {
  const caller = c.get("caller");
  const db = c.get("db");
  const { code } = confirmEmailChangeSchema.parse(await c.req.json());

  const newEmail = await confirmEmailChange(db, caller, code);

  // `caller.email` is a snapshot from the start of this request and is now
  // stale; loadMe reads `appUser.email` straight off it, so it has to be
  // patched before that call rather than re-reading the account from Postgres.
  const refreshed: Caller = { ...caller, email: newEmail };
  const body = await loadMe(db, refreshed);
  c.set("caller", refreshed);
  issuePhotoCookies(c);
  return c.json(body);
});

/**
 * Adopt a home parish, so a super admin has a directory record of their own to
 * keep up to date.
 *
 * Super admins only. Everyone else is placed in a parish by an administrator --
 * letting a member move themselves would let them walk into another parish's
 * directory.
 */
routes.put("/organization", requireRole("SUPER_ADMIN"), async (c) => {
  const caller = c.get("caller");
  const db = c.get("db");
  const payload = setMyOrganizationSchema.parse(await c.req.json());

  const move: OrganizationMoveDto = await setAccountOrganization(db, {
    appUserId: caller.appUserId,
    organizationId: payload.organizationId,
    names: { firstName: payload.firstName, lastName: payload.lastName ?? null },
  });

  await audit(db, caller, {
    action: move.created ? "user.adoptParish" : "user.changeParish",
    entityType: "appUser",
    entityId: caller.appUserId,
    changes: { organizationId: payload.organizationId, ...move },
  });

  // Re-read rather than patching the caller: the move changed
  // homeOrganizationId, personId and familyId, all of which came from the
  // auth middleware's snapshot.
  const refreshed: Caller = {
    ...caller,
    homeOrganizationId: payload.organizationId,
    organizationId: payload.organizationId,
    personId: move.personId,
    familyId: null,
  };

  const body = { ...(await loadMe(db, refreshed)), move };
  // The home parish just changed, so the previous cookie is scoped to the wrong
  // organization; reissue against the refreshed caller.
  c.set("caller", refreshed);
  issuePhotoCookies(c);
  return c.json(body);
});

export default routes;
