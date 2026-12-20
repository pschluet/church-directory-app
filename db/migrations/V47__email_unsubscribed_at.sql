-- When a member last switched email notifications off themselves -- from the
-- Settings page or the one-click link in an email's footer.
--
-- Administrators can now set email notifications for people in bulk from the
-- People & Accounts page (PUT /admin/users/email-notifications). An "off" that
-- the member chose is a different thing from one they simply never changed, and
-- the bulk screen has to tell the two apart: switching back on someone who
-- asked to stop is how a parish's mail ends up reported as spam (see
-- V37__email_notifications.sql). Set by the member's own off, cleared by their
-- own on, and never set by an administrator's change.
alter table notification_preferences
  add column email_unsubscribed_at timestamptz;

-- Until now only the member could change this switch, so a row that is off but
-- was once on (email_enabled_at is only ever stamped on off -> on) was switched
-- off by them. When exactly is not recorded; the row's last change is the
-- closest there is.
update notification_preferences
   set email_unsubscribed_at = updated_at
 where not email_enabled
   and email_enabled_at is not null;
