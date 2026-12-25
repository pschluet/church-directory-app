/**
 * Every cache key in the app, in one place.
 *
 * `api()` reads the active organization out of localStorage itself and appends
 * `?orgId=` -- it is a hidden input to every request that no caller passes. A
 * key that leaves it out would happily serve one parish's directory to another,
 * so every org-scoped key is namespaced by it here, by construction. `/me` and
 * `/organizations` are not: one is the source of the organization and the other
 * is fetched with `withOrg: false`.
 *
 * The nesting is deliberate as well. Keys are matched by prefix, so
 * invalidating `families(orgId)` sweeps the list, every family detail and every
 * candidates list in one call.
 */
export const qk = {
  me: () => ["me"] as const,
  organizations: () => ["organizations"] as const,

  /**
   * Not org-namespaced, and deliberately so: a notification belongs to an
   * account. The only caller who can act outside their own parish is a super
   * admin, whose notifications still come from their home one, so keying these
   * by the active organization would empty their bell every time they looked at
   * somebody else's parish.
   *
   * Siblings rather than nested, so refreshing the bell does not also refetch
   * the settings page's switches.
   */
  notifications: () => ["notifications"] as const,
  notificationPreferences: () => ["notification-preferences"] as const,

  /**
   * An event's public share page, for somebody with no session. The exception
   * to the rule above, and on purpose: carrying no orgId is correct here,
   * because the payload is not org-scoped (the token names the event, and the
   * event its parish) and there is no session to scope it by. Fetched with
   * `withOrg: false` to match.
   */
  publicEvent: (token: string) => ["public-event", token] as const,
  /**
   * The same token resolved for a signed-in reader -- two ids, the same in
   * every parish, since the resolver does not filter by one (routes/events.ts).
   * Keyed apart from `publicEvent` so the two answers never share an entry.
   */
  eventByToken: (token: string) => ["event-by-token", token] as const,
  /** A sign-up's public page and its signed-in resolver -- the same split as events. */
  publicSignup: (token: string) => ["public-signup", token] as const,
  signupByToken: (token: string) => ["signup-by-token", token] as const,

  org: (orgId: string | null) => ["org", orgId] as const,

  /**
   * The church address, as an administrator's settings page reads it.
   *
   * Org-namespaced like everything else under `org`, even though the endpoint
   * takes no id: `api()` appends `?orgId=` from localStorage, so the answer is
   * about whichever parish the caller is acting in. A super admin switching
   * parishes would otherwise be shown -- and would edit -- the address of the
   * one they looked at first.
   */
  churchAddress: (orgId: string | null) => [...qk.org(orgId), "church-address"] as const,
  /** The Friends email list, keyed like the church address and for the same reason. */
  friendEmails: (orgId: string | null) => [...qk.org(orgId), "friend-emails"] as const,

  /** The church's loading screens and which is in use; keyed likewise. */
  loadingScreens: (orgId: string | null) => [...qk.org(orgId), "loading-screens"] as const,

  directoryRoot: (orgId: string | null) => [...qk.org(orgId), "directory"] as const,
  directory: (orgId: string | null, accountHoldersOnly: boolean) =>
    [...qk.directoryRoot(orgId), "browse", { accountHoldersOnly }] as const,
  directorySearch: (orgId: string | null, q: string, accountHoldersOnly: boolean) =>
    [...qk.directoryRoot(orgId), "search", { q, accountHoldersOnly }] as const,
  occupations: (orgId: string | null, q: string) =>
    [...qk.directoryRoot(orgId), "occupations", { q }] as const,
  directoryLookup: (
    orgId: string | null,
    q: string,
    exclude?: string,
    accounts?: "only" | "none",
    excludeFamily?: string
  ) =>
    [
      ...qk.directoryRoot(orgId),
      "lookup",
      {
        q,
        exclude: exclude ?? null,
        accounts: accounts ?? null,
        excludeFamily: excludeFamily ?? null,
      },
    ] as const,

  /**
   * Every pin in the parish, in one entry.
   *
   * Nothing invalidates this, on purpose: `MapView` asks for it fresh on every
   * mount rather than holding it. The pins depend on addresses, family names,
   * family membership, merges, deletes, photos and the church address, and a
   * key that had to be swept from all of those would be swept from most of
   * them. See the comment on the query itself.
   */
  map: (orgId: string | null) => [...qk.org(orgId), "map"] as const,

  families: (orgId: string | null) => [...qk.org(orgId), "families"] as const,
  family: (orgId: string | null, id: string) => [...qk.families(orgId), id] as const,
  familyCandidates: (orgId: string | null, id: string) =>
    [...qk.family(orgId, id), "candidates"] as const,
  /**
   * The family page's year ahead. Nested under the family rather than under
   * `specialDates` so that adding a member -- which changes whose dates these
   * are -- invalidates it along with everything else about the family.
   */
  familyUpcomingDates: (orgId: string | null, id: string, start: string) =>
    [...qk.family(orgId, id), "upcoming", { start }] as const,
  pendingJoinRequests: (orgId: string | null) =>
    [...qk.families(orgId), "join-requests", "pending"] as const,
  /**
   * The "Join a family" picker, searched over the families page's own
   * already-loaded list rather than the server -- see FamilyPicker.tsx.
   * `candidateIds` is part of the key, not just a filter applied after:
   * the underlying list can change (a family created, a request resolved)
   * while the typed term does not, and a cache keyed on the term alone would
   * not know to recompute within this app's 30-second staleTime.
   */
  familyLookup: (orgId: string | null, term: string, candidateIds: string[]) =>
    [...qk.families(orgId), "lookup", { term, candidateIds }] as const,

  persons: (orgId: string | null) => [...qk.org(orgId), "persons"] as const,
  person: (orgId: string | null, id: string) => [...qk.persons(orgId), id] as const,
  pendingMerges: (orgId: string | null) => [...qk.persons(orgId), "merges", "pending"] as const,

  adminUsers: (orgId: string | null) => [...qk.org(orgId), "admin", "users"] as const,
  /** One account's notification settings, as an administrator edits them. */
  adminNotificationPreferences: (orgId: string | null, appUserId: string) =>
    [...qk.org(orgId), "admin", "users", appUserId, "notification-preferences"] as const,
  /** "Request to be added" from the sign-in page, pending for this parish. */
  directoryRequests: (orgId: string | null) =>
    [...qk.org(orgId), "admin", "directory-requests"] as const,

  /**
   * The audit log. Nested so that the page's entries and the filter options it
   * offers are both swept by one prefix, and org-namespaced like everything
   * else here -- a super admin switching parish is looking at a different log,
   * not a stale copy of the last one.
   *
   * `filters` is in the entries key rather than beside it, which is what makes
   * changing a filter a new cache entry instead of a race that appends rows
   * from the old filter onto the new list.
   */
  auditLog: (orgId: string | null) => [...qk.org(orgId), "audit-log"] as const,
  auditLogEntries: (orgId: string | null, filters: unknown) =>
    [...qk.auditLog(orgId), "entries", filters] as const,
  auditLogFilterOptions: (orgId: string | null) =>
    [...qk.auditLog(orgId), "filter-options"] as const,
  /** The actor typeahead, keyed on the debounced term like the directory's. */
  auditActorLookup: (orgId: string | null, term: string) =>
    [...qk.auditLog(orgId), "actors", "lookup", { term }] as const,
  /**
   * The names behind the actor ids a URL already carries. Sorted, so arriving
   * at the same pair of people from either direction is one cache entry.
   */
  auditActorsByIds: (orgId: string | null, ids: string[]) =>
    [...qk.auditLog(orgId), "actors", "by-id", { ids: [...ids].sort() }] as const,

  /**
   * The prayer requests page's poll. A sibling of `prayerRequests` rather than
   * under it, so the refetch a changed stamp sets off does not sweep the poll.
   */
  prayerRequestsLive: (orgId: string | null) => [...qk.org(orgId), "prayer-requests-live"] as const,
  prayerRequests: (orgId: string | null) => [...qk.org(orgId), "prayer-requests"] as const,
  /**
   * Nested under the feed, so approving something can invalidate both the page
   * and the review queue with one prefix match.
   */
  pendingPrayerRequests: (orgId: string | null) =>
    [...qk.prayerRequests(orgId), "pending"] as const,

  /**
   * Groups. Nested so one prefix sweeps a group's entire subtree -- posts,
   * files, events and reports alike -- the same `invalidateQueries({queryKey:
   * qk.group(orgId, id)})` that a mutation on any of them calls.
   */
  groups: (orgId: string | null) => [...qk.org(orgId), "groups"] as const,
  group: (orgId: string | null, id: string) => [...qk.groups(orgId), id] as const,
  groupPosts: (orgId: string | null, id: string) => [...qk.group(orgId, id), "posts"] as const,
  /** One post, for its thread page. The replies key below nests under it, so one invalidate sweeps both. */
  groupPost: (orgId: string | null, id: string, postId: string) =>
    [...qk.groupPosts(orgId, id), postId] as const,
  groupReplies: (orgId: string | null, id: string, postId: string) =>
    [...qk.group(orgId, id), "posts", postId, "replies"] as const,
  /** The Claude sessions a thread was sent to; only a super admin ever asks. */
  groupFeedbackSessions: (orgId: string | null, id: string, postId: string) =>
    [...qk.groupPosts(orgId, id), postId, "feedback-sessions"] as const,
  groupPostRsvps: (orgId: string | null, id: string, postId: string) =>
    [...qk.group(orgId, id), "posts", postId, "rsvps"] as const,
  /** The open group's poll. Under the group, so leaving or switching sweeps it. */
  groupLive: (orgId: string | null, id: string) => [...qk.group(orgId, id), "live"] as const,
  groupFiles: (orgId: string | null, id: string) => [...qk.group(orgId, id), "files"] as const,
  groupEvents: (orgId: string | null, id: string) => [...qk.group(orgId, id), "events"] as const,
  groupSignups: (orgId: string | null, id: string) => [...qk.group(orgId, id), "signups"] as const,
  groupReports: (orgId: string | null, id: string) => [...qk.group(orgId, id), "reports"] as const,
  /** Parish-wide moderation queue, outside any one group's subtree. */
  allGroupReports: (orgId: string | null) => [...qk.org(orgId), "group-reports"] as const,

  specialDates: (orgId: string | null) => [...qk.org(orgId), "special-dates"] as const,
  upcomingDates: (orgId: string | null, start: string, days: number) =>
    [...qk.specialDates(orgId), "upcoming", { start, days }] as const,
  calendar: (orgId: string | null, year: number, month: number) =>
    [...qk.specialDates(orgId), "calendar", { year, month }] as const,
};
