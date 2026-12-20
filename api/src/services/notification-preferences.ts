import { one, type Queryable } from "../db";
import type {
  GroupNotificationExceptionDto,
  GroupNotificationPref,
  NotificationPreferences,
  NotificationPreferencesDto,
} from "../types";
import { loadGroupExceptions } from "./group-notifications";

/**
 * An account's notification switches, read and written in one place so that
 * the member's own Settings page (routes/notifications.ts) and an
 * administrator acting on their behalf (routes/admin.ts) cannot drift apart.
 */

interface PreferenceRow {
  prayer_requests: boolean;
  prayer_request_reviews: boolean;
  directory_requests: boolean;
  group_notification_pref: GroupNotificationPref;
  email_enabled: boolean;
}

export type NotificationSwitches = Omit<NotificationPreferencesDto, "groupExceptions">;

/**
 * No row means every default is on, which is why nothing needed backfilling --
 * except email, which is opt in and so reads as off.
 */
export function toSwitches(row: PreferenceRow | null): NotificationSwitches {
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

export async function loadPreferences(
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

/**
 * `coalesce` throughout, so a payload naming one switch leaves the others
 * exactly as they were -- the settings page sends only what the member just
 * touched, and an absent field must not be read as "off".
 *
 * Returns the switches as the upsert left them, which is what callers audit:
 * the row says what the preferences now are rather than what was typed.
 */
export async function saveSwitches(
  db: Queryable,
  appUserId: string,
  payload: NotificationPreferences
): Promise<NotificationSwitches> {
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
                   else notification_preferences.email_enabled_at end
     returning ${PREFERENCE_COLUMNS}`,
    [
      appUserId,
      payload.prayerRequests ?? null,
      payload.prayerRequestReviews ?? null,
      payload.groupNotificationPref ?? null,
      payload.directoryRequests ?? null,
      payload.emailNotifications ?? null,
    ]
  );
  return toSwitches(row);
}
