import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { ReactNode } from "react";
import {
  confirmSignIn,
  fetchAuthSession,
  getCurrentUser,
  signIn,
  signOut as amplifySignOut,
} from "aws-amplify/auth";
import { Hub } from "aws-amplify/utils";
import { useQueryClient } from "@tanstack/react-query";
import { api, DEV_AUTH, SIGNED_OUT_EVENT } from "../lib/api";
import { rememberLoadingScreen } from "../lib/loadingScreen";
import { registeredSubscription } from "../lib/push";
import { syncAppBadge } from "../lib/appBadge";

/**
 * Passwordless sign-in.
 *
 * Cognito's custom auth flow, with no password anywhere: you enter your
 * address, our auth challenge Lambda emails a 6-digit code through SES, and you
 * enter that (see api/src/auth-challenge.ts for why it is not Cognito's own
 * EMAIL_OTP). Three wrong codes end the attempt. Sign-up is disabled on the
 * pool, so only people an admin has invited can get in.
 *
 * When the local API server runs with DEV_AUTH_EMAIL there is no Cognito at
 * all, so this reports "signed in" straight away and the API client sends no
 * token -- that is what lets the whole app run on a laptop with no AWS account.
 */

export type AuthStatus = "loading" | "signedOut" | "awaitingCode" | "signedIn";

interface AuthContextValue {
  status: AuthStatus;
  email: string | null;
  error: string | null;
  busy: boolean;
  /** Sends a one-time code and moves to `awaitingCode`. */
  requestCode: (email: string) => Promise<void>;
  submitCode: (code: string) => Promise<void>;
  /** Back to the email step, e.g. after a typo in the address. */
  restart: () => void;
  signOut: () => Promise<void>;
  /**
   * Signs this account out on every phone and computer, this one included
   * (api/src/services/sessions.ts). Throws if the API refused, in which case
   * nothing here has changed.
   */
  signOutEverywhere: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

/**
 * Stops this device receiving the departing account's notifications.
 *
 * Has to run *before* Amplify clears the tokens, because the DELETE is an
 * authenticated call. Everything is swallowed: signing out must not be blocked
 * by a network failure, and the row it could not remove is deleted anyway by
 * the next person to sign in here, whose `POST` takes the endpoint over.
 *
 * The browser's own subscription is deliberately left alone. Keeping it lets
 * `usePushRegistration` re-register this device for the next account without
 * anybody hunting for the switch; calling `unsubscribe()` here would throw that
 * away for no gain, since permission is granted per browser and not per
 * account.
 */
async function unregisterThisDevice(): Promise<void> {
  try {
    const subscription = await registeredSubscription();
    if (!subscription) return;
    await api("/push/subscriptions", {
      method: "DELETE",
      body: { endpoint: subscription.endpoint },
      withOrg: false,
    });
  } catch {
    // See above.
  }
}

function messageFor(err: unknown): string {
  if (err instanceof Error) {
    // Cognito's own wording is not something to show a parishioner.
    if (err.name === "UserNotFoundException" || err.name === "NotAuthorizedException") {
      return "We could not sign you in. Check the address, or ask an administrator to add you.";
    }
    if (err.name === "CodeMismatchException") return "That code is not right. Try again.";
    if (err.name === "ExpiredCodeException") return "That code has expired. Ask for a new one.";
    if (err.name === "LimitExceededException") {
      return "Too many attempts. Wait a few minutes and try again.";
    }
    return err.message;
  }
  return "Something went wrong. Try again.";
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const queryClient = useQueryClient();
  const [status, setStatus] = useState<AuthStatus>(DEV_AUTH ? "signedIn" : "loading");
  const [email, setEmail] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const refresh = useCallback(async () => {
    if (DEV_AUTH) return;
    try {
      await getCurrentUser();
      const session = await fetchAuthSession();
      const idToken = session.tokens?.idToken;
      if (!idToken) throw new Error("No ID token in session");
      setEmail((idToken.payload.email as string | undefined) ?? null);
      setStatus("signedIn");
    } catch {
      setStatus("signedOut");
      setEmail(null);
    }
  }, []);

  useEffect(() => {
    if (DEV_AUTH) return;
    void refresh();
    return Hub.listen("auth", ({ payload }) => {
      if (payload.event === "signedIn" || payload.event === "signedOut") void refresh();
    });
  }, [refresh]);

  const requestCode = useCallback(
    async (address: string) => {
      setBusy(true);
      setError(null);
      try {
        const trimmed = address.trim().toLowerCase();
        const { nextStep } = await signIn({
          username: trimmed,
          options: { authFlowType: "CUSTOM_WITHOUT_SRP" },
        });
        setEmail(trimmed);

        if (nextStep.signInStep === "DONE") {
          await refresh();
          return;
        }
        setStatus("awaitingCode");
      } catch (err) {
        setError(messageFor(err));
      } finally {
        setBusy(false);
      }
    },
    [refresh]
  );

  const submitCode = useCallback(
    async (code: string) => {
      setBusy(true);
      setError(null);
      try {
        const { nextStep } = await confirmSignIn({ challengeResponse: code.trim() });
        // A wrong code short of the limit is not an error to Cognito: it just
        // asks again, for the same code (see api/src/auth-challenge.ts).
        if (nextStep.signInStep === "CONFIRM_SIGN_IN_WITH_CUSTOM_CHALLENGE") {
          setError("That code is not right. Try again.");
          return;
        }
        await refresh();
      } catch (err) {
        // Out of tries, or the code outlived its session. Either way the
        // attempt is over in Cognito, so go back for a new code.
        if (err instanceof Error && err.name === "NotAuthorizedException") {
          setStatus("signedOut");
          setError("That code did not work, or it has expired. Ask for a new one.");
        } else {
          setError(messageFor(err));
        }
      } finally {
        setBusy(false);
      }
    },
    [refresh]
  );

  const restart = useCallback(() => {
    setStatus("signedOut");
    setError(null);
  }, []);

  /**
   * Everything signing out does on this device, after the push subscription
   * has been dealt with. Shared by the three ways out: the Sign out button,
   * Sign out everywhere, and the API saying this sign-in is no longer valid.
   */
  const clearLocalSession = useCallback(async () => {
    await amplifySignOut();
    setStatus("signedOut");
    setEmail(null);
    // The icon's count was the last member's; on a shared phone the next one
    // should not see it.
    syncAppBadge(0);
    // Nor the last one's church.
    rememberLoadingScreen(null);
    // Otherwise the next person to sign in on this tab reads the last one's
    // directory straight out of memory before their own /me lands.
    queryClient.clear();
    /*
     * And the same argument one layer out. Routing the app through a data router
     * for the back chevron's slide (see App.tsx) gave React Router two
     * per-tab caches of its own: the scroll offset of each history entry, and
     * the pairs of paths it has animated between. Neither holds a name, an
     * address or a phone number, but the second is a list of the `/people/<id>`
     * and `/families/<id>` pages the last person visited, which is not something
     * to leave sitting in the tab for whoever signs in next.
     *
     * Both keys are React Router's own and neither is switchable off. It flushes
     * them on `pagehide` rather than continuously, so in a tab that has never
     * been backgrounded there is nothing there yet and this does nothing --
     * which is the uninteresting case. The one worth covering is the tab that
     * has been away and come back.
     */
    try {
      sessionStorage.removeItem("react-router-scroll-positions");
      sessionStorage.removeItem("remix-router-transitions");
    } catch {
      // Storage can be unavailable (private mode, blocked cookies); there is
      // nothing to clear in that case either.
    }
  }, [queryClient]);

  const signOut = useCallback(async () => {
    await unregisterThisDevice();
    await clearLocalSession();
  }, [clearLocalSession]);

  const signOutEverywhere = useCallback(async () => {
    // The server drops every push subscription the account has, this
    // device's included, so there is nothing to unregister first.
    await api("/me/sign-out-everywhere", { method: "POST", withOrg: false });
    await clearLocalSession();
  }, [clearLocalSession]);

  /*
   * Signed out from elsewhere. The token this browser holds still looks valid
   * to Amplify -- it is the API that knows it was revoked -- so without this
   * every page would show an error until the token expired up to an hour
   * later. No push unregister: the server already dropped the subscriptions,
   * and the call would only 401 again.
   *
   * The ref keeps a burst of failing requests, which is what a page load
   * produces, to one sign-out.
   */
  const statusRef = useRef(status);
  statusRef.current = status;
  const signingOutRef = useRef(false);
  useEffect(() => {
    if (DEV_AUTH) return;
    const onSignedOut = () => {
      if (statusRef.current !== "signedIn" || signingOutRef.current) return;
      signingOutRef.current = true;
      setError("You have been signed out. Sign in again to continue.");
      void clearLocalSession().finally(() => {
        signingOutRef.current = false;
      });
    };
    window.addEventListener(SIGNED_OUT_EVENT, onSignedOut);
    return () => window.removeEventListener(SIGNED_OUT_EVENT, onSignedOut);
  }, [clearLocalSession]);

  const value = useMemo(
    () => ({
      status,
      email,
      error,
      busy,
      requestCode,
      submitCode,
      restart,
      signOut,
      signOutEverywhere,
    }),
    [status, email, error, busy, requestCode, submitCode, restart, signOut, signOutEverywhere]
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error("useAuth must be used within an AuthProvider");
  return ctx;
}
