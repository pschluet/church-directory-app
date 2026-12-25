import { createContext, useCallback, useContext, useEffect, useMemo } from "react";
import type { ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { hasRole, type MeDto } from "@shared";
import { api, ApiError, getActiveOrganizationId, setActiveOrganizationId } from "../lib/api";
import { rememberLoadingScreen } from "../lib/loadingScreen";
import { qk } from "../lib/queryKeys";

/**
 * Who the signed-in person is, as far as the directory is concerned.
 *
 * Role and organization come from the API rather than from the token, because
 * they live in Postgres -- a Cognito group cannot express "which organization
 * is this admin scoped to". Everything in the UI that depends on permissions
 * reads from here.
 *
 * The cache holds the answer; this context stays because `organizationId` is
 * the scope every other query is keyed by, and because the shape below is what
 * the rest of the app already speaks.
 */

interface MeContextValue {
  me: MeDto | null;
  loading: boolean;
  error: string | null;
  reload: () => Promise<void>;
  isAdmin: boolean;
  isSuperAdmin: boolean;
  /** PRAYER_REQUEST_ADMIN and above; may approve or reject prayer requests. */
  canApprovePrayerRequests: boolean;
  /** FRIEND_LIST_SENDER and above; may send a group message to the Friends list. */
  canSendToFriends: boolean;
  /** The organization the UI is currently showing. */
  organizationId: string | null;
  /**
   * Whether this parish has Map View.
   *
   * Derived here rather than read from `me` at each call site so the route
   * guard and the Directory's link to it cannot disagree -- one of them hiding
   * a page the other still offers is the kind of bug nobody notices until
   * somebody bookmarks it.
   */
  mapViewEnabled: boolean;
  /** The Google Maps browser key and Map ID, or nulls. Both, or neither. */
  maps: { browserKey: string; mapId: string } | null;
  /**
   * Subscribed addresses on this parish's Friends email list. Zero hides every
   * "send to the Friends list" option: there would be nobody to send to.
   */
  friendsListCount: number;
  /** Super admins only; a no-op for everyone else. */
  switchOrganization: (organizationId: string) => Promise<void>;
}

const MeContext = createContext<MeContextValue | null>(null);

async function fetchMe(signal: AbortSignal): Promise<MeDto> {
  try {
    return await api<MeDto>("/me", { signal });
  } catch (err) {
    /*
     * The organization a super admin was last viewing is remembered in
     * localStorage and sent on every request. If that church is later deleted
     * -- or the id simply belongs to another environment's database -- the API
     * rightly refuses it, and the stored value then breaks every page with no
     * way for the user to clear it. Drop it and try once more.
     */
    if (err instanceof ApiError && err.status === 404 && getActiveOrganizationId()) {
      setActiveOrganizationId(null);
      try {
        return await api<MeDto>("/me", { signal });
      } catch {
        // Fall through: the original refusal is the more useful message.
      }
    }
    throw err;
  }
}

export function MeProvider({ children }: { children: ReactNode }) {
  const queryClient = useQueryClient();

  const query = useQuery({
    queryKey: qk.me(),
    queryFn: ({ signal }) => fetchMe(signal),
    // Who you are and what you may do changes far less often than the
    // directory does.
    staleTime: 60_000,
  });

  const me = query.data ?? null;

  // For the next time the app opens; see lib/loadingScreen.ts.
  useEffect(() => {
    if (me) rememberLoadingScreen(me.loadingScreen ?? null);
  }, [me]);

  // Through the client rather than `query.refetch`, which is rebuilt on every
  // render and would make this -- and the context value around it -- unstable.
  const reload = useCallback(async () => {
    await queryClient.refetchQueries({ queryKey: qk.me() });
  }, [queryClient]);

  /*
   * A super admin has no organization of their own, so on first sign-in there
   * is nothing to show until they pick one. Selecting the first available
   * organization is friendlier than an empty directory with no explanation.
   */
  useEffect(() => {
    if (!me?.appUser) return;
    const stored = getActiveOrganizationId();
    if (me.organization) {
      if (stored !== me.organization.id) setActiveOrganizationId(me.organization.id);
      return;
    }
    const first = me.availableOrganizations[0];
    if (!stored && first) {
      setActiveOrganizationId(first.id);
      void queryClient.invalidateQueries({ queryKey: qk.me() });
    }
  }, [me, queryClient]);

  const switchOrganization = useCallback(
    async (organizationId: string) => {
      /*
       * Load-bearing, and the reason this is not a bare setter. `api()` reads
       * the organization out of localStorage at the moment it builds the
       * request, so anything already in flight would come back holding the new
       * parish's rows and be written under the old parish's key.
       */
      await queryClient.cancelQueries();
      setActiveOrganizationId(organizationId);
      await queryClient.refetchQueries({ queryKey: qk.me() });
    },
    [queryClient]
  );

  const value = useMemo<MeContextValue>(
    () => ({
      me,
      loading: query.isPending,
      error: query.error ? (query.error.message ?? "Could not load your account") : null,
      reload,
      // Through the shared helper rather than another hand-written comparison:
      // this is the same ladder `requireRole` climbs on the server, and the
      // point of `hasRole` is that there is only one of it.
      isAdmin: me ? hasRole(me.appUser.roles, "ADMIN") : false,
      isSuperAdmin: me?.appUser.roles.includes("SUPER_ADMIN") ?? false,
      canApprovePrayerRequests: me ? hasRole(me.appUser.roles, "PRAYER_REQUEST_ADMIN") : false,
      canSendToFriends: me ? hasRole(me.appUser.roles, "FRIEND_LIST_SENDER") : false,
      organizationId: me?.organization?.id ?? null,
      mapViewEnabled: me?.mapViewEnabled ?? false,
      friendsListCount: me?.friendsListCount ?? 0,
      /*
       * Nulls collapse to one null. The two are useless apart -- Advanced
       * Markers need a Map ID and a map needs a key -- so a caller that had to
       * check them separately would be a caller that could forget to.
       */
      maps:
        me?.mapsBrowserKey && me.mapsMapId
          ? { browserKey: me.mapsBrowserKey, mapId: me.mapsMapId }
          : null,
      switchOrganization,
    }),
    [me, query.isPending, query.error, reload, switchOrganization]
  );

  return <MeContext.Provider value={value}>{children}</MeContext.Provider>;
}

export function useMe(): MeContextValue {
  const ctx = useContext(MeContext);
  if (!ctx) throw new Error("useMe must be used within a MeProvider");
  return ctx;
}
