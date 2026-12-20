import { Hono } from "hono";
import type { AppEnv } from "../auth";
import { audit } from "../audit";
import { loadInbox, markAllRead, markRead, markSeenRead } from "../services/notifications";
import { HTTPException } from "hono/http-exception";
import {
  groupNotificationPrefUpdateSchema,
  notificationPreferencesSchema,
  notificationsSeenSchema,
  uuidSchema,
  type GroupNotificationExceptionDto,
  type GroupNotificationPref,
  type InboxDto,
  type NotificationPreferencesDto,
} from "../types";
import { one, type Queryable } from "../db";
import { loadGroupExceptions, setGroupNotificationPref } from "../services/group-notifications";

/**
 * The notification bell, and the preferences that decide what lands in it.
 *
 * Not scoped by the active organization, unlike almost everything else here:
 * notifications belong to an account, and the only account that can act outside
 * its own parish is a super admin, whose notifications still come from their
 * home one. Scoping the read by `?orgId=` would hide their own badge from them
 * whenever they were looking at another parish.
 */
const routes = new Hono<AppEnv>();

routes.get("/", async (c) => {
  const caller = c.get("caller");
  const body: InboxDto = await loadInbox(c.get("db"), caller.appUserId);
  return c.json(body);
});

/**
 * "Mark all read", from the panel's header.
 *
 * Opening the panel no longer does this: a notification is read once it has
 * been clicked, and this is the explicit way to clear the rest at once.
 *
 * Not audited. It is a read receipt, not a change -- nothing any other member
 * can see is different afterwards.
 */
routes.post("/read", async (c) => {
  const caller = c.get("caller");
  const cleared = await markAllRead(c.get("db"), caller.appUserId);
  return c.json({ cleared });
});

/**
 * Whatever the member just had on screen -- a message, a prayer request, a
 * join-request banner, a directory request -- as the page reports it (see
 * useMarkReadWhenSeen in the SPA). Not audited, like the routes around it.
 * Items the caller has no notifications for clear nothing, so it reveals
 * nothing.
 */
routes.post("/seen", async (c) => {
  const caller = c.get("caller");
  const seen = notificationsSeenSchema.parse(await c.req.json());
  const cleared = await markSeenRead(c.get("db"), caller.appUserId, seen);
  return c.json({ cleared });
});

/**
 * One notification, as the member clicks it in the panel. Not audited, for the
 * same reason as the route above. Somebody else's id clears nothing and says
 * so the same way an already-read one does, so it reveals nothing.
 */
routes.post("/:id/read", async (c) => {
  const caller = c.get("caller");
  const id = uuidSchema.parse(c.req.param("id"));
  const cleared = (await markRead(c.get("db"), caller.appUserId, id)) ? 1 : 0;
  return c.json({ cleared });
});

interface PreferenceRow {
  prayer_requests: boolean;
  prayer_request_reviews: boolean;
  directory_requests: boolean;
  group_notification_pref: GroupNotificationPref;
  email_enabled: boolean;
}

/**
 * No row means every default is on, which is why nothing needed backfilling --
 * except email, which is opt in and so reads as off.
 */
function toSwitches(
  row: PreferenceRow | null
): Pick<
  NotificationPreferencesDto,
  | "prayerRequests"
  | "prayerRequestReviews"
  | "directoryRequests"
  | "groupNotificationPref"
  | "emailNotifications"
> {
  return {
    prayerRequests: row?.prayer_requests ?? true,
    prayerRequestReviews: row?.prayer_request_reviews ?? true,
    directoryRequests: row?.directory_requests ?? true,
    groupNotificationPref: row?.group_notification_pref ?? "ALL",
    emailNotifications: row?.email_enabled ?? false,
  };
}

function toPreferences(
  row: PreferenceRow | null,
  groupExceptions: GroupNotificationExceptionDto[]
): NotificationPreferencesDto {
  return { ...toSwitches(row), groupExceptions };
}

const PREFERENCE_COLUMNS =
  "prayer_requests, prayer_request_reviews, directory_requests, group_notification_pref, email_enabled";

async function loadPreferences(
  db: Queryable,
  appUserId: string
): Promise<NotificationPreferencesDto> {
  const row = await one<PreferenceRow>(
    db,
    `select ${PREFERENCE_COLUMNS} from notification_preferences where app_user_id = $1`,
    [appUserId]
  );
  return toPreferences(row, await loadGroupExceptions(db, appUserId));
}

routes.get("/preferences", async (c) => {
  const caller = c.get("caller");
  return c.json(await loadPreferences(c.get("db"), caller.appUserId));
});

routes.put("/preferences", async (c) => {
  const caller = c.get("caller");
  const db = c.get("db");
  const payload = notificationPreferencesSchema.parse(await c.req.json());

  /*
   * `coalesce` throughout, so a payload naming one switch leaves the others
   * exactly as they were -- the settings page sends only what the member just
   * touched, and an absent field must not be read as "off".
   */
  const row = await one<PreferenceRow>(
    db,
    `insert into notification_preferences
            (app_user_id, prayer_requests, prayer_request_reviews, directory_requests,
             group_notification_pref, email_enabled, email_enabled_at)
     values ($1, coalesce($2, true), coalesce($3, true), coalesce($5, true), coalesce($4, 'ALL'),
             coalesce($6::boolean, false), case when $6::boolean then now() end)
     on conflict (app_user_id) do update
        set prayer_requests = coalesce($2, notification_preferences.prayer_requests),
            prayer_request_reviews =
              coalesce($3, notification_preferences.prayer_request_reviews),
            directory_requests = coalesce($5, notification_preferences.directory_requests),
            group_notification_pref =
              coalesce($4, notification_preferences.group_notification_pref),
            email_enabled = coalesce($6, notification_preferences.email_enabled),
            -- Restamped only on off -> on: the sender never reaches back past
            -- this, so switching on does not mail what is already in the bell,
            -- and saving some other switch while email is on changes nothing.
            email_enabled_at =
              case when $6::boolean and not notification_preferences.email_enabled then now()
                   else notification_preferences.email_enabled_at end,
            -- The member's own off is what People & Accounts shows as an
            -- unsubscribe, and their own on takes it back (see
            -- V47__email_unsubscribed_at.sql). Only on a real on -> off, so
            -- saving "off" again does not move the date.
            email_unsubscribed_at =
              case when $6::boolean then null
                   when not $6::boolean and notification_preferences.email_enabled then now()
                   else notification_preferences.email_unsubscribed_at end
     returning ${PREFERENCE_COLUMNS}`,
    [
      caller.appUserId,
      payload.prayerRequests ?? null,
      payload.prayerRequestReviews ?? null,
      payload.groupNotificationPref ?? null,
      payload.directoryRequests ?? null,
      payload.emailNotifications ?? null,
    ]
  );

  // Recorded from what the upsert returned, not what was sent: the `coalesce`
  // above means a payload naming one switch leaves the others untouched, and
  // the row says what the preferences now are rather than what was typed. Only
  // the switches -- the per-group exceptions are changed through their own
  // routes below and are not part of this change.
  await audit(db, caller, {
    action: "user.changeNotifications",
    entityType: "appUser",
    entityId: caller.appUserId,
    changes: toSwitches(row),
  });

  return c.json(toPreferences(row, await loadGroupExceptions(db, caller.appUserId)));
});

/*
 * A group's exception, from the Settings page. Account-scoped like everything
 * else here, and deliberately not the organization-scoped
 * `/groups/:id/notification-preference`: this list spans parishes (a super admin
 * can belong to groups in several), and that route would 404 for a group outside
 * the active one. Not audited, matching the group route -- it is the member's
 * own volume knob.
 */
routes.put("/group-preferences/:groupId", async (c) => {
  const caller = c.get("caller");
  const db = c.get("db");
  const groupId = uuidSchema.parse(c.req.param("groupId"));
  const { notificationPref } = groupNotificationPrefUpdateSchema.parse(await c.req.json());
  if (!(await setGroupNotificationPref(db, caller.appUserId, groupId, notificationPref))) {
    throw new HTTPException(403, { message: "You are not a member of this group" });
  }
  return c.json(await loadPreferences(db, caller.appUserId));
});

routes.delete("/group-preferences/:groupId", async (c) => {
  const caller = c.get("caller");
  const db = c.get("db");
  const groupId = uuidSchema.parse(c.req.param("groupId"));
  if (!(await setGroupNotificationPref(db, caller.appUserId, groupId, null))) {
    throw new HTTPException(403, { message: "You are not a member of this group" });
  }
  return c.json(await loadPreferences(db, caller.appUserId));
});

export default routes;
