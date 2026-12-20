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
  type InboxDto,
} from "../types";
import { loadPreferences, saveSwitches } from "../services/notification-preferences";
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

routes.get("/preferences", async (c) => {
  const caller = c.get("caller");
  return c.json(await loadPreferences(c.get("db"), caller.appUserId));
});

routes.put("/preferences", async (c) => {
  const caller = c.get("caller");
  const db = c.get("db");
  const payload = notificationPreferencesSchema.parse(await c.req.json());

  const switches = await saveSwitches(db, caller.appUserId, payload);

  // Recorded from what the upsert returned, not what was sent: the `coalesce`
  // above means a payload naming one switch leaves the others untouched, and
  // the row says what the preferences now are rather than what was typed. Only
  // the switches -- the per-group exceptions are changed through their own
  // routes below and are not part of this change.
  await audit(db, caller, {
    action: "user.changeNotifications",
    entityType: "appUser",
    entityId: caller.appUserId,
    changes: switches,
  });

  return c.json({ ...switches, groupExceptions: await loadGroupExceptions(db, caller.appUserId) });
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
