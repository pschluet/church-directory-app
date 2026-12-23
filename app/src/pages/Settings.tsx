import { useCallback, useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  GROUP_NOTIFICATION_PREFS,
  GROUP_NOTIFICATION_PREF_LABELS,
  type GroupNotificationPref,
  type NotificationPreferencesDto,
} from "@shared";
import { api } from "../lib/api";
import { qk } from "../lib/queryKeys";
import {
  currentSubscription,
  pushAvailability,
  subscribeThisDevice,
  type PushAvailability,
} from "../lib/push";
import { useMe } from "../context/MeContext";
import { useAuth } from "../context/AuthContext";
import { MAPS_PROVIDERS, forgetPreferredProvider, preferredProvider } from "../lib/maps";
import { Link } from "../components/nav";
import {
  Button,
  ConfirmDialog,
  ErrorNotice,
  PageHeading,
  Select,
  Spinner,
  Switch,
  inputClass,
} from "../components/ui";

/**
 * Notification settings.
 *
 * One section, two questions, in that order: *what* to be told about, and
 * *where*. Both belong under the same heading because they compose -- the
 * category decides whether anything is sent at all, and the device switch only
 * decides whether it also reaches this phone. Reading them as two unrelated
 * settings was the confusing part of the first cut of this page.
 *
 * Neither can live in the operating system's own notification settings, which
 * is why this page exists at all: permission can only be asked for from a tap
 * inside the app, the server has to be handed a push subscription that the OS
 * cannot give it, and "prayer requests specifically" has no OS equivalent. The
 * system settings remain the global mute on top of all this.
 *
 * Reached from the gear in the nav rather than being a nav item of its own: it
 * is a page somebody visits once.
 *
 * A second section appears below it only for somebody who told an address to
 * stop asking which map to open. That choice is made in the sheet itself, so
 * this page is not where it is set -- only where it can be taken back, which
 * is otherwise nowhere.
 */
export function Settings() {
  const { me, canApprovePrayerRequests, isAdmin, organizationId } = useMe();
  const queryClient = useQueryClient();

  const publicKey = me?.pushPublicKey ?? null;
  const [availability, setAvailability] = useState<PushAvailability | null>(null);
  const [subscribed, setSubscribed] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const preferencesQuery = useQuery({
    queryKey: qk.notificationPreferences(),
    queryFn: ({ signal }) =>
      api<NotificationPreferencesDto>("/notifications/preferences", {
        signal,
        withOrg: false,
      }),
  });

  const savePreferences = useMutation({
    // Only the switch that was touched: the server coalesces an absent field to
    // whatever it already held, so this cannot clear the other one.
    mutationFn: (
      body: Partial<
        Pick<
          NotificationPreferencesDto,
          | "prayerRequests"
          | "prayerRequestReviews"
          | "directoryRequests"
          | "groupNotificationPref"
          | "emailNotifications"
        >
      >
    ) =>
      api<NotificationPreferencesDto>("/notifications/preferences", {
        method: "PUT",
        body,
        withOrg: false,
      }),
    onSuccess: (updated) => queryClient.setQueryData(qk.notificationPreferences(), updated),
    onError: (err) => setError(err instanceof Error ? err.message : "Could not save that setting"),
  });

  /*
   * A group's exception, changed or removed from here. Account-scoped routes
   * rather than the group's own, because this list can include a group in
   * another parish (a super admin belongs to several) and the group's route
   * only answers for the active one. Both return the whole preferences object,
   * so the cache is replaced from one shape.
   */
  const saveException = useMutation({
    mutationFn: ({ groupId, pref }: { groupId: string; pref: GroupNotificationPref }) =>
      api<NotificationPreferencesDto>(`/notifications/group-preferences/${groupId}`, {
        method: "PUT",
        body: { notificationPref: pref },
        withOrg: false,
      }),
    onSuccess: (updated) => queryClient.setQueryData(qk.notificationPreferences(), updated),
    onError: (err) => setError(err instanceof Error ? err.message : "Could not save that setting"),
  });

  const removeException = useMutation({
    mutationFn: (groupId: string) =>
      api<NotificationPreferencesDto>(`/notifications/group-preferences/${groupId}`, {
        method: "DELETE",
        withOrg: false,
      }),
    onSuccess: (updated) => queryClient.setQueryData(qk.notificationPreferences(), updated),
    onError: (err) => setError(err instanceof Error ? err.message : "Could not save that setting"),
  });

  /*
   * Read once on mount rather than held in a query: both answers come from the
   * browser, not the API, and neither changes without something on this page
   * doing it.
   */
  const refreshDeviceState = useCallback(async () => {
    const state = pushAvailability(publicKey);
    setAvailability(state);
    if (state !== "ready") {
      setSubscribed(false);
      return;
    }
    setSubscribed((await currentSubscription()) !== null);
  }, [publicKey]);

  useEffect(() => {
    void refreshDeviceState();
  }, [refreshDeviceState]);

  async function enablePush(): Promise<void> {
    if (!publicKey) return;
    setBusy(true);
    setError(null);
    try {
      const subscription = await subscribeThisDevice(publicKey);
      if (!subscription) {
        // Declined at the browser prompt. Not an error -- but the state has to
        // be re-read, because "denied" is now permanent for this browser.
        await refreshDeviceState();
        return;
      }
      await api("/push/subscriptions", {
        method: "POST",
        body: subscription.toJSON(),
        withOrg: false,
      });
      setSubscribed(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Notifications could not be turned on here.");
      await refreshDeviceState();
    } finally {
      setBusy(false);
    }
  }

  async function disablePush(): Promise<void> {
    setBusy(true);
    setError(null);
    try {
      const subscription = await currentSubscription();
      if (subscription) {
        // The server first: if `unsubscribe()` succeeded and the DELETE then
        // failed, the row would be left pointing at an endpoint that no longer
        // exists and this browser could not ask again. In the other order the
        // worst case is a row already gone, which the delete reports as a 404
        // and which the next send would have pruned anyway.
        await api("/push/subscriptions", {
          method: "DELETE",
          body: { endpoint: subscription.endpoint },
          withOrg: false,
        }).catch(() => undefined);
        await subscription.unsubscribe();
      }
      setSubscribed(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Notifications could not be turned off.");
    } finally {
      setBusy(false);
    }
  }

  // Held here rather than in the section below because it decides the page's
  // subtitle as well as whether the section exists at all.
  const [mapsProvider, setMapsProvider] = useState(preferredProvider);

  const preferences = preferencesQuery.data;
  const prayerRequests = preferences?.prayerRequests ?? true;
  const prayerRequestReviews = preferences?.prayerRequestReviews ?? true;
  const directoryRequests = preferences?.directoryRequests ?? true;
  const groupNotificationPref = preferences?.groupNotificationPref ?? "ALL";
  const groupExceptions = preferences?.groupExceptions ?? [];
  const emailNotifications = preferences?.emailNotifications ?? false;
  const saving =
    preferencesQuery.isPending ||
    savePreferences.isPending ||
    saveException.isPending ||
    removeException.isPending;
  // Push has something to send if any group could still speak up, not just
  // prayer requests.
  const anyGroupNotifications =
    groupNotificationPref !== "NONE" || groupExceptions.some((e) => e.notificationPref !== "NONE");
  const message = error ?? preferencesQuery.error?.message ?? null;
  // Both delivery switches -- push on this device, and email -- say so rather
  // than leaving somebody with one on and nothing selected to send.
  // Where the emails go: the sign-in address, which Sign-in above can change.
  const signInEmail = me?.appUser.email ?? "your sign-in address";
  const nothingSelected =
    !prayerRequests &&
    !(canApprovePrayerRequests && prayerRequestReviews) &&
    !(isAdmin && directoryRequests) &&
    !anyGroupNotifications;

  return (
    <>
      <PageHeading
        title="Settings"
        subtitle={
          mapsProvider
            ? "Choose what the directory tells you about, and which map it opens."
            : "Choose what the directory tells you about."
        }
        phone={{}}
      />

      {message && <ErrorNotice message={message} />}

      <SignInSection />

      <section className="mt-4 rounded-lg border border-line bg-surface p-4">
        <h2 className="font-bold text-ink">Notifications</h2>
        <p className="mt-1 text-sm text-ink-muted">
          The directory can tell you about prayer requests and group messages three ways: a badge on
          the bell in the top corner (and on the app's icon, once it is on your home screen), a
          notification on your phone or computer, and email.
        </p>

        <div className="mt-5">
          <h3 className="mb-2 text-sm font-bold uppercase tracking-wide text-ink-muted">
            Notify me about
          </h3>
          <Switch
            label="New prayer requests"
            hint="When somebody's prayer request is posted for the parish to see."
            checked={prayerRequests}
            disabled={saving}
            onChange={(next) => savePreferences.mutate({ prayerRequests: next })}
          />

          {/*
            Only shown to the people who would ever get one. For everybody else
            it would be a switch with no effect, and the value stored on their
            row is simply never read.
          */}
          {canApprovePrayerRequests && (
            <div className="mt-4 border-t border-line pt-4">
              <Switch
                label="Requests waiting for my approval"
                hint="When somebody asks for prayers and it needs your approval before the parish can see it. Turning this off does not stop you approving them — they still show on the Prayer Requests page."
                checked={prayerRequestReviews}
                disabled={saving}
                onChange={(next) => savePreferences.mutate({ prayerRequestReviews: next })}
              />
            </div>
          )}

          {/* Administrators only, for the same reason as the switch above. */}
          {isAdmin && (
            <div className="mt-4 border-t border-line pt-4">
              <Switch
                label="Requests to be added to the directory"
                hint="When somebody asks to be added from the sign-in page. Turning this off does not hide them — they still show on People & Accounts."
                checked={directoryRequests}
                disabled={saving}
                onChange={(next) => savePreferences.mutate({ directoryRequests: next })}
              />
            </div>
          )}
        </div>

        <div className="mt-5 border-t border-line pt-5">
          <h3 className="mb-2 text-sm font-bold uppercase tracking-wide text-ink-muted">
            Group messages
          </h3>
          {/* biome-ignore lint/a11y/noLabelWithoutControl: the control is Select's button */}
          <label className="block">
            <span className="block font-bold text-ink">By default, tell me about</span>
            <Select
              className="mt-1 sm:max-w-xs"
              value={groupNotificationPref}
              disabled={saving}
              onChange={(pref) => savePreferences.mutate({ groupNotificationPref: pref })}
              options={GROUP_NOTIFICATION_PREFS.map((pref) => ({
                value: pref,
                label: GROUP_NOTIFICATION_PREF_LABELS[pref],
              }))}
            />
            <span className="mt-1 block text-sm text-ink-muted">
              Applies to every group. To treat one group differently, change it from that group's
              member list.
            </span>
          </label>

          {groupExceptions.length > 0 && (
            <div className="mt-4">
              <h4 className="mb-1 font-bold text-ink">Except in these groups</h4>
              <ul className="divide-y divide-line rounded-md border border-line">
                {groupExceptions.map((exception) => (
                  <li
                    key={exception.groupId}
                    className="flex flex-wrap items-center justify-between gap-2 p-3"
                  >
                    {/* A link only inside the active parish: out of it the page
                        would open the group under the wrong church. */}
                    {exception.organizationId === organizationId ? (
                      <Link
                        to={`/groups/${exception.groupId}`}
                        className="min-w-0 break-words font-bold text-ink hover:text-accent"
                      >
                        {exception.groupTitle}
                      </Link>
                    ) : (
                      <span className="min-w-0 break-words font-bold text-ink">
                        {exception.groupTitle}
                      </span>
                    )}
                    <span className="flex items-center gap-2">
                      <Select
                        compact
                        aria-label={`Notifications for ${exception.groupTitle}`}
                        value={exception.notificationPref}
                        disabled={saving}
                        onChange={(pref) =>
                          saveException.mutate({ groupId: exception.groupId, pref })
                        }
                        options={GROUP_NOTIFICATION_PREFS.map((pref) => ({
                          value: pref,
                          label: GROUP_NOTIFICATION_PREF_LABELS[pref],
                        }))}
                      />
                      <Button
                        variant="ghost"
                        aria-label={`Use your default for ${exception.groupTitle}`}
                        disabled={saving}
                        onClick={() => removeException.mutate(exception.groupId)}
                      >
                        Use my default
                      </Button>
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>

        <div className="mt-5 border-t border-line pt-5">
          <h3 className="mb-2 text-sm font-bold uppercase tracking-wide text-ink-muted">
            On this device
          </h3>

          {availability === null ? (
            <Spinner label="Checking this device" />
          ) : availability === "ready" ? (
            <Switch
              label="Push notifications"
              hint={
                nothingSelected
                  ? "Nothing to send while everything above is switched off."
                  : subscribed
                    ? "This device will be notified even when the directory is closed."
                    : "Your phone or computer will ask for permission."
              }
              checked={subscribed === true}
              disabled={busy}
              onChange={(next) => void (next ? enablePush() : disablePush())}
            />
          ) : (
            <PushUnavailable availability={availability} />
          )}
        </div>

        {/*
          Per account, unlike push: an inbox is not a device. Off until
          switched on -- the one channel that is opt in (see
          V37__email_notifications.sql for why).
        */}
        <div className="mt-5 border-t border-line pt-5">
          <h3 className="mb-2 text-sm font-bold uppercase tracking-wide text-ink-muted">
            By email
          </h3>
          <Switch
            label="Email notifications"
            hint={
              nothingSelected
                ? "Nothing to send while everything above is switched off."
                : emailNotifications
                  ? `Sent to ${signInEmail} a few minutes after something arrives. Anything you have already seen here is left out.`
                  : `We will email ${signInEmail} a few minutes after something arrives, with a link straight to it.`
            }
            checked={emailNotifications}
            disabled={saving}
            onChange={(next) => savePreferences.mutate({ emailNotifications: next })}
          />
        </div>
      </section>

      {mapsProvider && (
        <section className="mt-4 rounded-lg border border-line bg-surface p-4">
          <h2 className="font-bold text-ink">Maps</h2>
          <div className="mt-3 flex flex-wrap items-center justify-between gap-3">
            <p className="min-w-0 text-ink-muted">
              Addresses open in {MAPS_PROVIDERS[mapsProvider].label} without asking.
            </p>
            <Button
              variant="secondary"
              onClick={() => {
                forgetPreferredProvider();
                setMapsProvider(null);
              }}
            >
              Ask me again
            </Button>
          </div>
        </section>
      )}
    </>
  );
}

/**
 * The address this account signs in with, and -- when one is waiting -- the
 * code to finish changing it.
 *
 * The change itself is started from the email field on My Details (see
 * PersonForm and api/src/services/email-change.ts), not here: that is where
 * the rest of a person's details already live, and starting it a second
 * place would just be two forms that could disagree about what the address
 * currently is. This section exists for the case that form does not cover --
 * a code requested and then the tab closed, or the app reopened on another
 * device -- so confirming or abandoning it is never stuck behind navigating
 * back to the exact page that asked for it. `me.pendingEmailChange` is what
 * makes that possible: the API carries it on every `/me` load, not just the
 * response to the save that created it.
 */
/**
 * For a lost phone, or a computer left signed in somewhere. Signs this account
 * out on every device at once, this one included -- see
 * api/src/services/sessions.ts for what that takes.
 */
function SignOutEverywhere() {
  const { signOutEverywhere } = useAuth();
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function go(): Promise<void> {
    setBusy(true);
    setError(null);
    try {
      // On success this browser is signed out too, and the app returns to the
      // sign-in screen, so there is nothing to reset afterwards.
      await signOutEverywhere();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not sign you out everywhere");
      setBusy(false);
    }
  }

  return (
    <div className="mt-4 border-t border-line pt-4">
      <h3 className="font-bold text-ink">Signed in somewhere you shouldn't be?</h3>
      <p className="mt-1 text-sm text-ink-muted">
        If you lost a phone, or stayed signed in on someone else's computer, you can sign out of
        every device at once.
      </p>
      <Button variant="danger" className="mt-3" onClick={() => setConfirming(true)}>
        Sign out everywhere
      </Button>
      {confirming && (
        <ConfirmDialog
          title="Sign out everywhere?"
          confirmLabel="Sign out everywhere"
          busy={busy}
          onConfirm={() => void go()}
          onClose={() => {
            setConfirming(false);
            setError(null);
          }}
        >
          <p>
            You will be signed out on every phone and computer, including this one, and those
            devices will stop getting notifications. Sign in again with a new code wherever you
            still want to use the directory.
          </p>
          {error && (
            <p role="alert" className="mt-3 font-bold text-primary">
              {error}
            </p>
          )}
        </ConfirmDialog>
      )}
    </div>
  );
}

function SignInSection() {
  const { me, reload } = useMe();
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!me) return null;
  const pending = me.pendingEmailChange;

  async function confirm(): Promise<void> {
    setBusy(true);
    setError(null);
    try {
      await api("/me/email/confirm", { method: "POST", body: { code } });
      await reload();
      setCode("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "That code is not right");
    } finally {
      setBusy(false);
    }
  }

  async function resend(): Promise<void> {
    if (!pending) return;
    setBusy(true);
    setError(null);
    try {
      await api("/me/email", { method: "POST", body: { email: pending.email } });
      await reload();
      setCode("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not resend the code");
    } finally {
      setBusy(false);
    }
  }

  async function cancel(): Promise<void> {
    setBusy(true);
    setError(null);
    try {
      await api("/me/email", { method: "DELETE" });
      await reload();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not cancel that change");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="rounded-lg border border-line bg-surface p-4">
      <h2 className="font-bold text-ink">Sign-in</h2>
      <p className="mt-1 text-sm text-ink-muted">
        You sign in with <span className="font-bold text-ink">{me.appUser.email}</span>. To change
        it, edit the email field on{" "}
        <Link to="/me" className="font-bold text-ink hover:text-accent">
          My Details
        </Link>
        .
      </p>

      {pending && (
        <div className="mt-3 rounded-md border border-accent/40 bg-accent/5 p-3 text-sm text-ink">
          <p>
            A change to <span className="font-bold">{pending.email}</span> is waiting for its
            6-digit code.
          </p>
          <form
            className="mt-2 flex flex-wrap items-center gap-2"
            onSubmit={(event) => {
              event.preventDefault();
              void confirm();
            }}
          >
            <input
              aria-label="Verification code"
              className={`${inputClass} w-32 text-center tracking-[0.3em]`}
              inputMode="numeric"
              autoComplete="one-time-code"
              pattern="[0-9]{6}"
              value={code}
              onChange={(event) => setCode(event.target.value.replace(/\D/g, "").slice(0, 6))}
            />
            <Button type="submit" disabled={busy || code.length !== 6}>
              Confirm
            </Button>
            <Button type="button" variant="ghost" disabled={busy} onClick={() => void resend()}>
              Send a new code
            </Button>
            <Button type="button" variant="ghost" disabled={busy} onClick={() => void cancel()}>
              Cancel
            </Button>
          </form>
          {error && (
            <p role="alert" className="mt-2 font-bold text-primary">
              {error}
            </p>
          )}
        </div>
      )}

      <SignOutEverywhere />
    </section>
  );
}

/**
 * Why push cannot be switched on here, and what to do about it.
 *
 * Each of these is a real state somebody lands in, and none is something a
 * greyed-out toggle would explain. They are all careful to say *push* rather
 * than *notifications*: the bell is unaffected in every one of these cases, and
 * the earlier wording read as though the whole feature were missing.
 *
 * `needs-install` is the common one on an iPhone, and the reason this component
 * exists at all.
 */
function PushUnavailable({ availability }: { availability: PushAvailability }) {
  if (availability === "needs-install") {
    return (
      <div className="rounded-md border border-accent/40 bg-accent/5 p-3 text-sm text-ink">
        <p className="font-bold">Add the directory to your home screen first</p>
        <p className="mt-1 text-ink-muted">
          On an iPhone or iPad, push notifications only reach an installed app. Tap the Share
          button, then <span className="font-bold">Add to Home Screen</span>, and open the directory
          from there to switch them on.
        </p>
      </div>
    );
  }

  if (availability === "denied") {
    return (
      <div className="rounded-md border border-line bg-surface-muted p-3 text-sm text-ink">
        <p className="font-bold">Push notifications are blocked for the directory</p>
        <p className="mt-1 text-ink-muted">
          The app cannot ask again. Turn them back on in your device settings — on an iPhone,
          Settings → Notifications → Directory.
        </p>
      </div>
    );
  }

  if (availability === "not-configured") {
    return (
      <div className="rounded-md border border-line bg-surface-muted p-3 text-sm text-ink">
        <p className="font-bold">Push notifications are not switched on for this directory</p>
        <p className="mt-1 text-ink-muted">
          A parish administrator has to enable them before they can be sent to anyone's phone. The
          bell in the top corner works either way.
        </p>
      </div>
    );
  }

  return (
    <p className="text-sm text-ink-muted">
      This browser cannot show push notifications. The bell in the top corner works either way.
    </p>
  );
}
