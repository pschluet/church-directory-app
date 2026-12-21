import { signOutEverywhere as cognitoSignOutEverywhere } from "../cognito";
import type { Queryable } from "../db";

/**
 * Signs an account out on every device: the member's own "Sign out everywhere"
 * in Settings, and the same action an administrator takes from People &
 * Accounts for someone who lost a phone.
 *
 * Two halves, and both are needed:
 *
 *   Postgres  `sessions_revoked_at` makes the auth middleware refuse every ID
 *             token issued up to now. Without it a token already in a browser
 *             keeps passing API Gateway's offline check for up to an hour.
 *   Cognito   AdminUserGlobalSignOut revokes the refresh tokens, so no device
 *             can mint a fresh ID token to get past the first half.
 *
 * And a third, for the lost phone this is usually about: every push
 * subscription the account has is dropped, or that phone would go on showing
 * prayer requests and group messages on its lock screen. Each device the
 * member still has asks for a fresh one the next time they sign in there.
 *
 * Postgres first: it is the half that takes effect at once, and if Cognito then
 * fails the caller sees an error and can simply try again.
 */
export async function signOutEverywhere(
  db: Queryable,
  account: { id: string; cognito_sub: string | null; email: string }
): Promise<void> {
  await db.transaction(async (tx) => {
    await tx.query("update app_users set sessions_revoked_at = now() where id = $1", [account.id]);
    await tx.query("delete from push_subscriptions where app_user_id = $1", [account.id]);
  });
  // By sub, falling back to the email only for the bootstrap super admin --
  // the same rule, for the same reason, as setUserEnabled in admin.ts.
  await cognitoSignOutEverywhere(account.cognito_sub ?? account.email);
}
