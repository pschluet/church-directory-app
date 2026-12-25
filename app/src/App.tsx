import { useEffect, useState } from "react";
import { createBrowserRouter, Navigate, ScrollRestoration, useLocation } from "react-router";
import { useAuth } from "./context/AuthContext";
import { MeProvider, useMe } from "./context/MeContext";
import { HOME_PATH } from "./lib/tabs";
import { AppShell } from "./components/AppShell";
import { LaunchScreen } from "./components/LaunchScreen";
import { NavStackProvider } from "./components/NavStack";
import { GroupGuidelinesGate } from "./components/GroupGuidelinesGate";
import { ErrorNotice, Spinner } from "./components/ui";
import { Login } from "./pages/Login";
import { Directory } from "./pages/Directory";
import { UpcomingDates } from "./pages/UpcomingDates";
import { MapView } from "./pages/MapView";
import { PersonDetail } from "./pages/PersonDetail";
import { MyDetails } from "./pages/MyDetails";
import { Families } from "./pages/Families";
import { PrayerRequests } from "./pages/PrayerRequests";
import { Groups } from "./pages/Groups";
import { GroupDetail } from "./pages/GroupDetail";
import { EventDetail } from "./pages/EventDetail";
import { SignupDetail } from "./pages/SignupDetail";
import { PublicEvent } from "./pages/PublicEvent";
import { PublicSignup } from "./pages/PublicSignup";
import { Unsubscribe } from "./pages/Unsubscribe";
import { Help } from "./pages/Help";
import { Settings } from "./pages/Settings";
import { FamilyDetail } from "./pages/FamilyDetail";
import { AdminUsers } from "./pages/AdminUsers";
import { ChurchSettings } from "./pages/ChurchSettings";
import { AuditLog } from "./pages/AuditLog";

/**
 * `/` opens Groups.
 *
 * It used to be the Directory, whose search and filter live in the query
 * string, so a link or bookmark from then that carries either still opens the
 * Directory with them. Exported for its test.
 */
export function Home() {
  const { search } = useLocation();
  const params = new URLSearchParams(search);
  const directory = params.has("q") || params.has("accountHoldersOnly");
  return <Navigate to={directory ? `/directory${search}` : HOME_PATH} replace />;
}

/*
 * A data router rather than `<BrowserRouter>` + `<Routes>`, and not for the sake
 * of loaders -- there are none, and every request still goes through TanStack
 * Query. It is because `viewTransition` and `<ScrollRestoration>` only exist in
 * this mode: declarative mode accepts the `viewTransition` prop and silently
 * ignores it, and `useScrollRestoration` throws outright without a data router
 * behind it. The sliding back navigation needs both.
 *
 * Built once at module scope, as a data router must be -- rebuilding it in
 * render would throw the history away on every pass.
 */
export const router = createBrowserRouter([
  /*
    An event's share link. A sibling of the RootGate layout rather than a child
    of it: the one page that has to render with no session. It sends a
    signed-in reader on into the app itself -- see PublicEvent.tsx.
  */
  { path: "/e/:token", element: <PublicEvent /> },
  { path: "/s/:token", element: <PublicSignup /> },
  // How to install the app and turn on notifications. Signed-out too: it is
  // what someone is sent before they have the app or an account in it.
  { path: "/help", element: <Help /> },
  // The "Unsubscribe" link in a notification email. Signed-out too: the token
  // in the link is the credential, so it works from any browser.
  { path: "/unsubscribe", element: <Unsubscribe /> },
  {
    element: <RootGate />,
    children: [
      { index: true, element: <Home /> },
      { path: "directory", element: <Directory /> },
      /*
        Reached from the Directory rather than from the nav, per the requirement.
        Guarded because Map View is a per-parish switch: a member of a parish
        that has it off has no page here, and the API answers 404 to match.
      */
      {
        path: "map",
        element: (
          <RequireMapView>
            <MapView />
          </RequireMapView>
        ),
      },
      { path: "dates", element: <UpcomingDates /> },
      { path: "people/:id", element: <PersonDetail /> },
      { path: "me", element: <MyDetails /> },
      { path: "settings", element: <Settings /> },
      { path: "prayer-requests", element: <PrayerRequests /> },
      {
        path: "groups",
        element: (
          <GroupGuidelinesGate>
            <Groups />
          </GroupGuidelinesGate>
        ),
      },
      {
        path: "groups/:id",
        element: (
          <GroupGuidelinesGate>
            <GroupDetail />
          </GroupGuidelinesGate>
        ),
      },
      /*
        Each tab at its own URL, so it can be linked and survives a reload.
        Explicit segments rather than a `:tab` param, so `*` still catches a
        typo and this table says exactly which pages exist. `groups/:id` above
        stays Messages -- the URL everything already links to.
      */
      ...(["messages", "files", "events", "signups"] as const).map((tab) => ({
        path: `groups/:id/${tab}`,
        element: (
          <GroupGuidelinesGate>
            <GroupDetail />
          </GroupGuidelinesGate>
        ),
      })),
      // A message's thread, on a page of its own. The same component: it shares
      // the group, the live poll and the modals with the feed.
      {
        path: "groups/:id/threads/:postId",
        element: (
          <GroupGuidelinesGate>
            <GroupDetail />
          </GroupGuidelinesGate>
        ),
      },
      // An event, on a page of its own -- where its share link, its card's
      // header and "Reply" on it all lead.
      {
        path: "groups/:id/events/:postId",
        element: (
          <GroupGuidelinesGate>
            <EventDetail />
          </GroupGuidelinesGate>
        ),
      },
      // A sign-up, on a page of its own -- the same as an event's.
      {
        path: "groups/:id/signups/:postId",
        element: (
          <GroupGuidelinesGate>
            <SignupDetail />
          </GroupGuidelinesGate>
        ),
      },
      { path: "families", element: <Families /> },
      { path: "families/:id", element: <FamilyDetail /> },
      {
        path: "admin/users",
        element: (
          <RequireRole requires="admin">
            <AdminUsers />
          </RequireRole>
        ),
      },
      /*
        Admins and above, matching `requireRole("ADMIN")` on /api/audit. A
        prayer request admin is a member with one extra privilege, and this
        holds every edit anyone in the parish has made.
      */
      {
        path: "audit-log",
        element: (
          <RequireRole requires="admin">
            <AuditLog />
          </RequireRole>
        ),
      },
      /*
        Every administrator: an admin sets the church address here, and a
        super admin also switches churches, renames them and turns Map View on
        or off. The API enforces which of those each role may do.
      */
      {
        path: "admin/church",
        element: (
          <RequireRole requires="admin">
            <ChurchSettings />
          </RequireRole>
        ),
      },
      // The old super-admin "Churches" page, for links and bookmarks to it.
      { path: "admin/organizations", element: <Navigate to="/admin/church" replace /> },
      // Unknown paths go home rather than showing a dead end.
      { path: "*", element: <Navigate to="/" replace /> },
    ],
  },
]);

/**
 * The layout route: the sign-in gate, and the frame every page sits in.
 *
 * The gate is here rather than above the router because a data router is built
 * before anything has rendered and cannot be conditional. Nothing below renders
 * until there is a session, so there is still no `/login` route -- signing out
 * simply takes this back to the form.
 */
function RootGate() {
  const { status } = useAuth();
  const [me, setMe] = useState<"loading" | "ready" | "error">("loading");
  const signedOut = status !== "loading" && status !== "signedIn";

  return (
    <>
      {/* First, and in one place, so it stays up as the gate below moves on. */}
      <LaunchScreen ready={me === "ready"} cancelled={signedOut || me === "error"} />
      {status === "loading" ? (
        <Spinner label="Signing you in" />
      ) : signedOut ? (
        <Login />
      ) : (
        <MeProvider>
          <SignedIn onSettled={setMe} />
        </MeProvider>
      )}
    </>
  );
}

function SignedIn({ onSettled }: { onSettled: (outcome: "ready" | "error") => void }) {
  const { me, loading, error, reload } = useMe();

  // Tells the loading screen above that there is something to uncover.
  const outcome = error ? "error" : me ? "ready" : null;
  useEffect(() => {
    if (outcome) onSettled(outcome);
  }, [outcome, onSettled]);

  // The token is valid but the directory has no account for it -- deleted, or
  // created directly in Cognito rather than through the invite flow.
  if (error) {
    return (
      <div className="mx-auto max-w-xl px-4 py-16">
        <ErrorNotice message={error} onRetry={() => void reload()} />
      </div>
    );
  }
  if (loading && !me) return <Spinner label="Loading your directory" />;

  return (
    <NavStackProvider>
      {/*
        Puts a page back where it was rather than at the top, which is half of
        what makes the back chevron worth having -- returning to the directory
        from somebody's page should return you to the row you tapped.

        It keeps `{ key: scrollY }` in `sessionStorage`, and the router keeps the
        pairs of paths it has animated between beside it. Worth being explicit
        about, because the rule everywhere else here is that nothing goes to
        disk. What these hold is offsets under opaque random history keys, and a
        list of `/people/<id>` and `/families/<id>` paths -- record ids, with no
        name, address or phone number attached to them, per tab, useless without
        a session, and gone when the tab closes. That is a different class of
        thing from the directory itself, which is what the rule is for. Signing
        out clears both anyway; see AuthContext.
      */}
      <ScrollRestoration />
      <AppShell />
    </NavStackProvider>
  );
}

/**
 * Hides pages the caller has no business seeing. This is convenience, not
 * security -- every route on the API checks permissions independently.
 */
/**
 * Map View is a per-parish switch a super admin controls.
 *
 * The Directory rather than a notice, since that is where Map View lives: a page
 * you do not have is not a page worth explaining, and the Directory does not
 * offer the link in the first place. Both read the same `mapViewEnabled` off
 * `useMe`, so the link and the route cannot disagree.
 */
function RequireMapView({ children }: { children: React.ReactNode }) {
  const { mapViewEnabled } = useMe();
  if (!mapViewEnabled) return <Navigate to="/directory" replace />;
  return children;
}

function RequireRole({
  requires,
  children,
}: {
  requires: "admin" | "superAdmin";
  children: React.ReactNode;
}) {
  const { isAdmin, isSuperAdmin } = useMe();
  const allowed = requires === "admin" ? isAdmin : isSuperAdmin;
  if (!allowed) return <Navigate to="/" replace />;
  return children;
}
