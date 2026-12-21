-- "Sign out everywhere" (POST /me/sign-out-everywhere, and the same action on
-- People & Accounts).
--
-- Cognito's global sign-out revokes the refresh tokens, so no device can mint
-- a new ID token. It cannot recall the ID tokens already handed out: API
-- Gateway checks those offline, against the signature and the expiry alone, so
-- each would keep working for up to an hour. The auth middleware closes that
-- window by refusing any token issued before this moment.
--
-- Null means never signed out everywhere, and every token is judged on its
-- signature and expiry as before.

alter table app_users
  add column sessions_revoked_at timestamptz;
