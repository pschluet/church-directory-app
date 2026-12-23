import { useId, useMemo, useRef, useState, type ReactNode } from "react";
import { useSearchParams } from "react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  COMBINABLE_ROLES,
  GROUP_NOTIFICATION_PREFS,
  GROUP_NOTIFICATION_PREF_LABELS,
  ROLES,
  USER_STATUSES,
  hasRole,
  roleLabel,
  userStatusLabel,
  type AdminNotificationPreferencesDto,
  type AdminNotificationPreferencesUpdate,
  type AppUserDto,
  type DirectoryRequestDto,
  type FamilySummaryDto,
  type JoinRequestDto,
  type MergeRequestDto,
  type OrganizationDto,
  type Role,
} from "@shared";
import { api } from "../lib/api";
import { qk } from "../lib/queryKeys";
import { useMe } from "../context/MeContext";
import { PlusIcon } from "../components/navIcons";
import { ICON, searchAction } from "../components/PhoneHeading";
import {
  Badge,
  Button,
  ConfirmDialog,
  EmptyState,
  ErrorNotice,
  Field,
  MenuButton,
  MenuItem,
  Modal,
  MultiSelect,
  PageHeading,
  Select,
  Spinner,
  useMinWidth,
  Switch,
  inputClass,
  showToast,
} from "../components/ui";
import { Link } from "../components/nav";
import { SearchField } from "../components/SearchField";
import { formatPostedAt } from "../lib/format";
import { useMarkReadWhenSeen } from "../components/useMarkReadWhenSeen";

/**
 * Accounts.
 *
 * Sign-up is disabled on the user pool, so this is the only way in: an
 * administrator enters a name and address, and Cognito emails the invitation.
 *
 * One reflowing list at every width, with every per-account action behind a
 * kebab. It was a table from `md` up, which put a portrait tablet -- 768px, the
 * exact breakpoint -- on the table branch, where six padded columns and four
 * action labels could not fit and an `overflow-hidden` wrapper clipped the rest
 * with no way to scroll to it.
 *
 * Only the accounts in the church being viewed -- an administrator's own, or
 * whichever one a super admin has switched to -- and only those can be changed
 * from here. The server holds to the same scope.
 *
 * The search box (name and email) and the role and status filters all narrow
 * the accounts already loaded rather than calling /directory/search. That
 * endpoint returns people, not accounts: no role, no status, and nothing for
 * anyone whose sign-in address was changed, since it matches on persons.email.
 * GET /admin/users already returns everything in scope, so there is nothing to
 * fetch.
 */

/**
 * Roles are edited as two choices, which is how they behave (see
 * `isValidRoleSet` in api/src/types.ts): a level -- member, administrator,
 * super administrator -- and, for a member only, any of the middle-rung roles
 * (`COMBINABLE_ROLES`), which can be held together. An administrator already
 * has both, so there is nothing to tick.
 *
 * `RolePicker` shows those two choices, for the invitation and for Manage
 * roles alike; these two turn a role set into them and back.
 */
function levelOf(roles: readonly Role[]): Role {
  if (roles.includes("SUPER_ADMIN")) return "SUPER_ADMIN";
  if (roles.includes("ADMIN")) return "ADMIN";
  return "USER";
}

function rolesFrom(level: Role, extras: readonly Role[]): Role[] {
  if (level !== "USER") return [level];
  return extras.length > 0 ? ROLES.filter((r) => extras.includes(r)) : ["USER"];
}

function RolePicker({
  levels,
  level,
  onLevelChange,
  extras,
  onExtrasChange,
}: {
  /** The levels on offer, least privileged first. */
  levels: Role[];
  level: Role;
  onLevelChange: (level: Role) => void;
  extras: Role[];
  onExtrasChange: (extras: Role[]) => void;
}) {
  return (
    <>
      <Field label="Role">
        <Select
          value={level}
          onChange={onLevelChange}
          options={levels.map((value) => ({ value, label: roleLabel(value) }))}
        />
      </Field>

      {level === "USER" && (
        <fieldset className="md:col-span-2">
          <legend className="mb-1 font-bold text-ink">Also (optional)</legend>
          {COMBINABLE_ROLES.map((extra) => (
            <label key={extra} className="tap-target flex items-center gap-3">
              <input
                type="checkbox"
                className="h-4 w-4 accent-primary"
                checked={extras.includes(extra)}
                onChange={(event) =>
                  onExtrasChange(
                    event.target.checked ? [...extras, extra] : extras.filter((r) => r !== extra)
                  )
                }
              />
              <span>{roleLabel(extra)}</span>
            </label>
          ))}
        </fieldset>
      )}
    </>
  );
}

type UserStatus = AppUserDto["status"];

/** Most to least privileged, the order the filter lists them in. */
const ROLE_OPTIONS = ROLES.map((value) => ({ value, label: roleLabel(value) }));
const STATUS_OPTIONS = USER_STATUSES.map((value) => ({ value, label: userStatusLabel(value) }));

/**
 * The list's order. Only by last activity -- the server's order (by email) is
 * the default -- in either direction. `default` rather than an empty string so
 * the Select has a real value to show.
 */
export type UserSort = "default" | "desc" | "asc";

const SORT_OPTIONS: { value: UserSort; label: string }[] = [
  { value: "default", label: "Default order" },
  { value: "desc", label: "Last active: newest first" },
  { value: "asc", label: "Last active: oldest first" },
];

function readSort(params: URLSearchParams): UserSort {
  const value = params.get("sort");
  return value === "asc" || value === "desc" ? value : "default";
}

/**
 * Orders accounts by `lastSeenAt` in the direction asked. Accounts that have
 * never been active go last either way: "oldest first" is for finding people
 * who have drifted away, and someone who has not signed in yet is a different
 * question, which the Invited status filter already answers. The sort is
 * stable, so ties and the never-active tail keep the server's order.
 */
export function sortByLastSeen(users: AppUserDto[], sort: UserSort): AppUserDto[] {
  if (sort === "default") return users;
  const direction = sort === "asc" ? 1 : -1;
  return [...users].sort((a, b) => {
    if (!a.lastSeenAt || !b.lastSeenAt) {
      return (a.lastSeenAt ? 0 : 1) - (b.lastSeenAt ? 0 : 1);
    }
    return direction * (Date.parse(a.lastSeenAt) - Date.parse(b.lastSeenAt));
  });
}

/** Whatever of `allowed` the URL names, ignoring anything a hand-edited link added. */
function readList<T extends string>(params: URLSearchParams, key: string, allowed: readonly T[]) {
  const named = params.getAll(key);
  return allowed.filter((value) => named.includes(value));
}

export function AdminUsers() {
  const { me, isSuperAdmin, organizationId, reload: reloadMe } = useMe();
  const queryClient = useQueryClient();
  const [moving, setMoving] = useState<AppUserDto | null>(null);
  const [managingRoles, setManagingRoles] = useState<AppUserDto | null>(null);
  const [signingOut, setSigningOut] = useState<AppUserDto | null>(null);
  const [changingEmail, setChangingEmail] = useState<AppUserDto | null>(null);
  const [editingNotifications, setEditingNotifications] = useState<AppUserDto | null>(null);
  const [deleting, setDeleting] = useState<AppUserDto | null>(null);
  const [busy, setBusy] = useState(false);
  const [inviting, setInviting] = useState(false);
  const searchRef = useRef<HTMLInputElement>(null);
  const wide = useMinWidth("(min-width: 48rem)");
  /*
   * In the URL rather than in state, so the back chevron brings the filtered
   * table back rather than the whole list -- opening somebody's account from a
   * search of four hundred people and returning to an unfiltered table is the
   * case this page had.
   *
   * Written on every keystroke and always as a `replace`, with no debounce and
   * no separate buffer for what the box shows. Both of those exist on Directory
   * because typing there is a request; here it filters accounts already in hand
   * (see the note above), so the write is free and synchronous and the box can
   * read straight from the URL without the caret ever getting behind it.
   */
  const [params, setParams] = useSearchParams();
  const search = params.get("q") ?? "";
  // Repeated parameters, `?role=ADMIN&role=USER`, as on the audit log.
  const roles = useMemo(() => readList(params, "role", ROLES), [params]);
  const statuses = useMemo(() => readList(params, "status", USER_STATUSES), [params]);
  const filtering = search.trim() !== "" || roles.length > 0 || statuses.length > 0;
  const sort = readSort(params);

  function updateParams(mutate: (updated: URLSearchParams) => void): void {
    setParams(
      (prev) => {
        const updated = new URLSearchParams(prev);
        mutate(updated);
        return updated;
      },
      { replace: true }
    );
  }

  function setSearch(next: string): void {
    updateParams((updated) => {
      if (next) updated.set("q", next);
      else updated.delete("q");
    });
  }

  function setList(key: "role" | "status", values: string[]): void {
    updateParams((updated) => {
      updated.delete(key);
      for (const value of values) updated.append(key, value);
    });
  }

  function setSort(next: UserSort): void {
    updateParams((updated) => {
      if (next === "default") updated.delete("sort");
      else updated.set("sort", next);
    });
  }

  function clearFilters(): void {
    updateParams((updated) => {
      for (const key of ["q", "role", "status", "sort"]) updated.delete(key);
    });
  }
  // Mutation failures only; the read's own is `usersQuery.error`.
  const [actionError, setActionError] = useState<string | null>(null);

  /*
   * Four requests that used to be one `Promise.all`. Three of them carried a
   * `.catch(() => fallback)` so that a refusal did not take the page down --
   * as separate queries that becomes `enabled` plus simply not reading their
   * error, which says the same thing without swallowing anything into state.
   *
   * The organization is in every key, so a super admin switching parish is
   * administering a different set of people without an effect to say so.
   */
  const usersQuery = useQuery({
    queryKey: qk.adminUsers(organizationId),
    queryFn: ({ signal }) => api<{ users: AppUserDto[] }>("/admin/users", { signal }),
  });

  const familiesQuery = useQuery({
    queryKey: qk.families(organizationId),
    queryFn: ({ signal }) => api<{ families: FamilySummaryDto[] }>("/families", { signal }),
  });

  // Only a super admin may read this, and only they can move anyone between
  // churches.
  const organizationsQuery = useQuery({
    queryKey: qk.organizations(),
    queryFn: ({ signal }) =>
      api<{ organizations: OrganizationDto[] }>("/organizations", { withOrg: false, signal }),
    enabled: isSuperAdmin,
  });

  // For an admin this endpoint returns the whole parish, not just their own
  // family.
  const joinRequestsQuery = useQuery({
    queryKey: qk.pendingJoinRequests(organizationId),
    queryFn: ({ signal }) =>
      api<{ joinRequests: JoinRequestDto[] }>("/families/join-requests/pending", { signal }),
  });

  // Same three-way scope as the join-request list: an admin sees every pending
  // merge in the parish, which is what makes a stalled one fixable.
  const mergesQuery = useQuery({
    queryKey: qk.pendingMerges(organizationId),
    queryFn: ({ signal }) =>
      api<{ mergeRequests: MergeRequestDto[] }>("/merges/pending", { signal }),
  });

  // "Request to be added" from the sign-in page, for the parish in view.
  const directoryRequestsQuery = useQuery({
    queryKey: qk.directoryRequests(organizationId),
    queryFn: ({ signal }) =>
      api<{ directoryRequests: DirectoryRequestDto[] }>("/admin/directory-requests", { signal }),
  });

  const users = usersQuery.data?.users ?? [];
  const directoryRequests = directoryRequestsQuery.data?.directoryRequests ?? [];
  const families = familiesQuery.data?.families ?? [];
  const joinRequests = joinRequestsQuery.data?.joinRequests ?? [];
  const mergeRequests = mergesQuery.data?.mergeRequests ?? [];
  const organizations = useMemo(
    () => (organizationsQuery.data?.organizations ?? []).map((o) => ({ id: o.id, name: o.name })),
    [organizationsQuery.data]
  );

  /*
   * The search is over name and email only -- role and status have filters of
   * their own. Every whitespace-separated term has to match somewhere, so
   * "anna smith" narrows rather than widens, the same rule /directory/search
   * applies server-side. An empty filter is no filter.
   */
  const shown = useMemo(() => {
    const terms = search.toLowerCase().split(/\s+/).filter(Boolean);
    const matching = users.filter((user) => {
      if (roles.length > 0 && !user.roles.some((role) => roles.includes(role))) return false;
      if (statuses.length > 0 && !statuses.includes(user.status)) return false;
      if (terms.length === 0) return true;
      const haystack = [user.personName, user.email].filter(Boolean).join(" ").toLowerCase();
      return terms.every((term) => haystack.includes(term));
    });
    return sortByLastSeen(matching, sort);
  }, [users, search, roles, statuses, sort]);

  // Only the accounts list gates the page, exactly as it did when it was the
  // one call in the Promise.all without a catch around it.
  const loading = usersQuery.isPending;
  const error = actionError ?? usersQuery.error?.message ?? null;

  // Everything an account write can reach: the accounts themselves, the
  // families and join requests under them, and the directory cards that carry
  // a person's family and role.
  const reload = async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: qk.adminUsers(organizationId) }),
      queryClient.invalidateQueries({ queryKey: qk.families(organizationId) }),
      queryClient.invalidateQueries({ queryKey: qk.directoryRoot(organizationId) }),
    ]);
  };

  async function decide(request: JoinRequestDto, decision: "approve" | "deny"): Promise<void> {
    try {
      await api(`/families/join-requests/${request.id}/${decision}`, { method: "POST" });
      await reload();
      // An admin can be approving their own request.
      if (request.personId === me?.appUser.personId) await reloadMe();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : "Could not decide that request");
    }
  }

  /*
   * Approving creates an account, so it reloads the accounts list as well as
   * the requests; either decision also retires the bell entry for every
   * administrator, this one included.
   */
  async function decideDirectoryRequest(
    request: DirectoryRequestDto,
    decision: "approve" | "decline"
  ): Promise<void> {
    setActionError(null);
    try {
      await api(`/admin/directory-requests/${request.id}/${decision}`, { method: "POST" });
    } catch (err) {
      setActionError(err instanceof Error ? err.message : "Could not decide that request");
    } finally {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: qk.directoryRequests(organizationId) }),
        queryClient.invalidateQueries({ queryKey: qk.notifications() }),
        decision === "approve" ? reload() : Promise.resolve(),
      ]);
    }
  }

  /*
   * A merge moves a person between families and retires a record, so it sweeps
   * wider than `reload` and always reloads the caller -- an admin can be
   * approving a merge that changes their own family.
   */
  async function decideMerge(
    mergeRequest: MergeRequestDto,
    decision: "approve" | "deny"
  ): Promise<void> {
    try {
      await api(`/merges/${mergeRequest.id}/${decision}`, { method: "POST" });
      await Promise.all([
        reload(),
        queryClient.invalidateQueries({ queryKey: qk.persons(organizationId) }),
        queryClient.invalidateQueries({ queryKey: qk.specialDates(organizationId) }),
      ]);
      await reloadMe();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : "Could not decide that merge");
    }
  }

  /*
   * Permanent, and wider than `reload`: the person goes with the account, so
   * their special dates and their place in a family go too. No navigation to
   * do afterwards -- unlike the person page, the row simply leaves this list.
   */
  async function remove(user: AppUserDto): Promise<void> {
    setBusy(true);
    setActionError(null);
    try {
      await api(`/admin/users/${user.id}`, { method: "DELETE" });
      await Promise.all([
        reload(),
        queryClient.invalidateQueries({ queryKey: qk.persons(organizationId) }),
        queryClient.invalidateQueries({ queryKey: qk.specialDates(organizationId) }),
      ]);
      setDeleting(null);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : "Could not delete that account");
    } finally {
      setBusy(false);
    }
  }

  async function signOutEverywhere(user: AppUserDto): Promise<void> {
    setBusy(true);
    setActionError(null);
    try {
      await api(`/admin/users/${user.id}/sign-out-everywhere`, { method: "POST" });
      setSigningOut(null);
      showToast(`${user.personName ?? user.email} has been signed out everywhere`);
    } catch (err) {
      setSigningOut(null);
      setActionError(err instanceof Error ? err.message : "Could not sign them out");
    } finally {
      setBusy(false);
    }
  }

  async function update(user: AppUserDto, body: Record<string, unknown>): Promise<void> {
    try {
      await api(`/admin/users/${user.id}`, { method: "PATCH", body });
      await reload();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : "Could not update that account");
    }
  }

  const count = filtering
    ? `${shown.length} of ${users.length} ${users.length === 1 ? "account" : "accounts"}`
    : `${users.length} ${users.length === 1 ? "account" : "accounts"}`;
  const searchField = (
    <SearchField
      value={search}
      onChange={setSearch}
      inputRef={searchRef}
      label="Search people and accounts"
      placeholder="Search name or email…"
      phonePlaceholder="Name or email…"
    />
  );
  // Everything about each filter but its width, which is the layout's business.
  const roleFilter = {
    "aria-label": "Filter by role",
    allLabel: "All roles",
    summarize: (count: number) => `${count} roles`,
    options: ROLE_OPTIONS,
    values: roles,
    onChange: (values: Role[]) => setList("role", values),
  };
  const statusFilter = {
    "aria-label": "Filter by status",
    allLabel: "All statuses",
    summarize: (count: number) => `${count} statuses`,
    options: STATUS_OPTIONS,
    values: statuses,
    onChange: (values: UserStatus[]) => setList("status", values),
  };
  const sortOrder = {
    "aria-label": "Sort accounts",
    options: SORT_OPTIONS,
    value: sort,
    onChange: setSort,
  };

  return (
    <>
      <PageHeading
        title="People & Accounts"
        subtitle={count}
        /*
         * The search box, not the Invite button, which from `md` up is down at
         * the list it adds to. A phone has room for the two side by side.
         */
        actions={searchField}
        filters={
          <>
            <MultiSelect {...roleFilter} className="w-full sm:w-56" />
            <MultiSelect {...statusFilter} className="w-full sm:w-48" />
            <Select {...sortOrder} className="w-full sm:w-64" />
          </>
        }
        phone={{
          controls: (
            <>
              <div className="min-w-0 flex-[999_1_9rem]">{searchField}</div>
              <Button
                aria-label="Invite someone"
                className="flex-auto px-3.5"
                onClick={() => setInviting(true)}
              >
                <PlusIcon />
                Invite
              </Button>
            </>
          ),
          // One row whatever is chosen: they give way, the long sort labels first.
          filters: (
            <div className="flex gap-[0.4375rem] [&_button]:min-h-11 [&_button]:gap-1 [&_button]:pl-2.5 [&_button]:pr-1.5 [&_button]:text-sm [&_button]:font-bold">
              <MultiSelect {...roleFilter} className="flex-[1_1_auto]" />
              <MultiSelect {...statusFilter} className="flex-[1_1_auto]" />
              <Select {...sortOrder} className="min-w-20 flex-[1_9_auto]" />
            </div>
          ),
          collapsedSubtitle: count,
          collapsedActions: [
            searchAction(searchRef),
            {
              label: "Invite someone",
              icon: <PlusIcon className={ICON} />,
              tone: "solid",
              onSelect: () => setInviting(true),
            },
          ],
        }}
      />

      {error && <ErrorNotice message={error} onRetry={() => void usersQuery.refetch()} />}

      {directoryRequests.length > 0 && (
        <DirectoryRequestsSection requests={directoryRequests} onDecide={decideDirectoryRequest} />
      )}

      {joinRequests.length > 0 && (
        <section className="mb-6 rounded-lg border border-accent/40 bg-accent/5 p-4">
          <h2 className="mb-3 font-bold text-ink">Pending join requests ({joinRequests.length})</h2>
          <ul className="space-y-2">
            {joinRequests.map((request) => (
              <li
                key={request.id}
                className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between"
              >
                <span>
                  {request.personName} → {request.familyName} family
                </span>
                <span className="flex gap-2">
                  <Button onClick={() => void decide(request, "approve")}>Approve</Button>
                  <Button variant="ghost" onClick={() => void decide(request, "deny")}>
                    Decline
                  </Button>
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}

      {mergeRequests.length > 0 && (
        <section className="mb-6 rounded-lg border border-accent/40 bg-accent/5 p-4">
          <h2 className="mb-3 font-bold text-ink">
            Pending merge requests ({mergeRequests.length})
          </h2>
          <ul className="space-y-2">
            {mergeRequests.map((request) => (
              <li
                key={request.id}
                className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between"
              >
                <span>
                  {request.duplicatePersonName}
                  {request.duplicateFamilyName ? ` (${request.duplicateFamilyName} family)` : ""} →{" "}
                  {request.accountPersonName}
                </span>
                <span className="flex gap-2">
                  <Button onClick={() => void decideMerge(request, "approve")}>Approve</Button>
                  <Button variant="ghost" onClick={() => void decideMerge(request, "deny")}>
                    Decline
                  </Button>
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}

      {/*
       * Directly above the list it adds to, rather than in the heading, where
       * the search box now sits. Outside the branch below so it is still there
       * when there are no accounts at all -- which is the one moment inviting
       * someone is the only thing to do. On a phone it is beside the search box.
       */}
      {wide && (
        <div className="mb-3 flex justify-end">
          <Button onClick={() => setInviting(true)}>Invite someone</Button>
        </div>
      )}

      {loading ? (
        <Spinner label="Loading accounts" />
      ) : users.length === 0 ? (
        <EmptyState title="No accounts yet" />
      ) : shown.length === 0 ? (
        <EmptyState
          title={
            roles.length === 0 && statuses.length === 0
              ? `No accounts match “${search.trim()}”`
              : "No accounts match these filters"
          }
        >
          <Button variant="ghost" onClick={clearFilters}>
            Clear filters
          </Button>
        </EmptyState>
      ) : (
        /*
         * One list at every width, rounded on the rows rather than the
         * container: `overflow-hidden` here would clip an open row menu, and
         * focusing an item that stuck out would make the browser scroll this
         * box and slide the top row out of sight. See FamilyMemberList.
         */
        <ul className="divide-y divide-line rounded-lg border border-line bg-surface">
          {shown.map((user) => (
            <li
              key={user.id}
              className="flex items-center gap-3 bg-surface p-4 first:rounded-t-lg last:rounded-b-lg"
            >
              <div className="min-w-0 flex-1">
                {user.personId ? (
                  <Link
                    to={`/people/${user.personId}`}
                    className="block truncate font-bold text-primary hover:text-accent"
                  >
                    {user.personName ?? user.email}
                  </Link>
                ) : (
                  <p className="truncate font-bold text-ink">{user.personName ?? user.email}</p>
                )}
                <p className="truncate text-sm text-ink-muted">{user.email}</p>
                {/*
                 * Badges on a wrapping line rather than table columns: this is
                 * what lets a narrow tablet in portrait reflow instead of
                 * forcing a width nothing could scroll to.
                 */}
                <div className="mt-2 flex flex-wrap items-center gap-2">
                  {user.roles.map((role) => (
                    <Badge key={role}>{roleLabel(role)}</Badge>
                  ))}
                  <StatusBadge status={user.status} />
                  <LastSeen at={user.lastSeenAt} />
                </div>
              </div>
              <UserActions
                user={user}
                isSelf={user.id === me?.appUser.id}
                isSuperAdmin={isSuperAdmin}
                onUpdate={update}
                onManageRoles={setManagingRoles}
                onMove={setMoving}
                onChangeEmail={setChangingEmail}
                onNotifications={setEditingNotifications}
                onSignOutEverywhere={setSigningOut}
                onDelete={setDeleting}
              />
            </li>
          ))}
        </ul>
      )}

      {inviting && (
        <InviteModal
          families={families}
          organizationId={organizationId}
          canInviteSuperAdmin={isSuperAdmin}
          onClose={() => setInviting(false)}
          onInvited={async () => {
            setInviting(false);
            await reload();
          }}
        />
      )}

      {deleting && (
        <ConfirmDialog
          title={`Delete ${deleting.personName ?? deleting.email}?`}
          confirmLabel="Delete permanently"
          busy={busy}
          onConfirm={() => void remove(deleting)}
          onClose={() => setDeleting(null)}
        >
          This removes their account, their sign-in, and their directory record — contact details,
          family membership, and every special date recorded for them. A wedding anniversary they
          share with someone will be removed from that person's record too. This cannot be undone.
        </ConfirmDialog>
      )}

      {signingOut && (
        <ConfirmDialog
          title={`Sign ${signingOut.personName ?? signingOut.email} out everywhere?`}
          confirmLabel="Sign out everywhere"
          busy={busy}
          onConfirm={() => void signOutEverywhere(signingOut)}
          onClose={() => setSigningOut(null)}
        >
          They will be signed out on every phone and computer, and those devices will stop getting
          notifications. Their account stays active: they can sign back in with a new code sent to{" "}
          <span className="font-bold text-ink">{signingOut.email}</span>. Use this for a lost or
          stolen phone; to keep them out, disable the account instead.
        </ConfirmDialog>
      )}

      {managingRoles && (
        <ManageRolesModal
          user={managingRoles}
          onClose={() => setManagingRoles(null)}
          onSave={async (roles) => {
            await api(`/admin/users/${managingRoles.id}`, { method: "PATCH", body: { roles } });
            setManagingRoles(null);
            await reload();
          }}
        />
      )}

      {moving && (
        <MoveChurchModal
          user={moving}
          organizations={organizations}
          onClose={() => setMoving(null)}
          onMoved={async () => {
            setMoving(null);
            await reload();
          }}
        />
      )}

      {editingNotifications && (
        <NotificationSettingsModal
          user={editingNotifications}
          organizationId={organizationId}
          onClose={() => setEditingNotifications(null)}
        />
      )}

      {changingEmail && (
        <ChangeEmailModal
          user={changingEmail}
          onClose={() => setChangingEmail(null)}
          onChanged={async () => {
            setChangingEmail(null);
            await reload();
          }}
        />
      )}
    </>
  );
}

/**
 * Requests to be added, from the sign-in page.
 *
 * Collapsed to its heading by default, with the count on the heading either
 * way: unlike a join or merge request these come from people nobody here knows
 * yet, and a parish that gets a steady trickle should not have the accounts
 * list pushed down the page by them. The count is what says there is
 * something to open.
 */
function DirectoryRequestsSection({
  requests,
  onDecide,
}: {
  requests: DirectoryRequestDto[];
  onDecide: (request: DirectoryRequestDto, decision: "approve" | "decline") => Promise<void>;
}) {
  const [expanded, setExpanded] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const listId = useId();

  async function decide(request: DirectoryRequestDto, decision: "approve" | "decline") {
    setBusyId(request.id);
    try {
      await onDecide(request, decision);
    } finally {
      setBusyId(null);
    }
  }

  return (
    <section className="mb-6 rounded-lg border border-accent/40 bg-accent/5">
      <h2>
        <button
          type="button"
          aria-expanded={expanded}
          aria-controls={listId}
          onClick={() => setExpanded((open) => !open)}
          className="tap-target flex w-full items-center gap-3 rounded-lg p-4 text-left font-bold text-ink hover:bg-accent/10"
        >
          <svg
            aria-hidden="true"
            viewBox="0 0 20 20"
            fill="currentColor"
            className={`h-5 w-5 shrink-0 text-ink-muted transition-transform ${expanded ? "rotate-90" : ""}`}
          >
            <path
              fillRule="evenodd"
              d="M7.21 14.77a.75.75 0 0 1 .02-1.06L11.168 10 7.23 6.29a.75.75 0 1 1 1.04-1.08l4.5 4.25a.75.75 0 0 1 0 1.08l-4.5 4.25a.75.75 0 0 1-1.06-.02Z"
              clipRule="evenodd"
            />
          </svg>
          <span className="flex-1">Requests to be added</span>
          <Badge tone="primary">
            <span className="sr-only">
              {requests.length === 1 ? "1 request" : `${requests.length} requests`}
            </span>
            <span aria-hidden="true">{requests.length}</span>
          </Badge>
        </button>
      </h2>

      {expanded && (
        <ul id={listId} className="space-y-3 px-4 pb-4">
          {requests.map((request) => (
            <DirectoryRequestItem key={request.id} requestId={request.id}>
              <div className="min-w-0">
                <p className="truncate font-bold text-ink">
                  {request.firstName} {request.lastName}
                </p>
                <p className="truncate text-sm text-ink-muted">
                  {request.email} · {formatPostedAt(request.requestedAt)}
                </p>
              </div>
              <span className="flex shrink-0 gap-2">
                <Button
                  disabled={busyId === request.id}
                  onClick={() => void decide(request, "approve")}
                >
                  Approve
                </Button>
                <Button
                  variant="ghost"
                  disabled={busyId === request.id}
                  onClick={() => void decide(request, "decline")}
                >
                  Decline
                </Button>
              </span>
            </DirectoryRequestItem>
          ))}
        </ul>
      )}
    </section>
  );
}

/** One directory request; seeing it reads its notification -- see useMarkReadWhenSeen. */
function DirectoryRequestItem({ requestId, children }: { requestId: string; children: ReactNode }) {
  const seenRef = useMarkReadWhenSeen({ directoryRequestId: requestId });
  return (
    <li
      ref={seenRef}
      className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between"
    >
      {children}
    </li>
  );
}

/**
 * "Active 2 hours ago"; tap it for the exact time, tap again to go back.
 *
 * A tap rather than only a hover `title`, which a phone has no way to show --
 * the same reason InfoPopover opens on click. The `title` stays for a mouse.
 * Recorded at most every few minutes (see LAST_SEEN_THROTTLE_MS in
 * api/src/auth.ts), so the exact time is to the minute, not the second.
 */
/** "Just now" and "Yesterday" read mid-sentence; dates and "3h ago" already do. */
function lowerRelative(relative: string): string {
  return relative === "Just now" || relative === "Yesterday" ? relative.toLowerCase() : relative;
}

function LastSeen({ at }: { at: string | null }) {
  if (!at) return <span className="text-sm text-ink-muted">Never active</span>;
  return <ExactTimeToggle at={at} prefix="Active" />;
}

/**
 * "<prefix> 2 hours ago", which a tap turns into the exact date and time and a
 * second tap turns back -- a hover title alone is no use on a phone. Shared by
 * an account's last activity and each of their push devices' last use.
 */
function ExactTimeToggle({ at, prefix }: { at: string; prefix: string }) {
  const [exact, setExact] = useState(false);
  const absolute = new Date(at).toLocaleString(undefined, {
    dateStyle: "medium",
    timeStyle: "short",
  });
  const label = exact ? absolute : lowerRelative(formatPostedAt(at));

  return (
    <button
      type="button"
      aria-pressed={exact}
      title={exact ? "Show how long ago" : absolute}
      onClick={() => setExact((was) => !was)}
      className="text-sm text-ink-muted underline decoration-dotted underline-offset-2 hover:text-accent"
    >
      <time dateTime={at}>
        {prefix} {label}
      </time>
    </button>
  );
}

function StatusBadge({ status }: { status: UserStatus }) {
  const label = userStatusLabel(status);
  if (status === "ACTIVE") return <Badge tone="accent">{label}</Badge>;
  if (status === "INVITED") return <Badge tone="primary">{label}</Badge>;
  return <Badge>{label}</Badge>;
}

/**
 * Every action on an account, in one kebab.
 *
 * They used to be four bare buttons side by side in a table cell, which is
 * most of why the row could not fit a tablet in portrait: the widest label
 * ("Make administrator") set a minimum width no amount of wrapping could get
 * under. This also matches the person and family pages.
 */
function UserActions({
  user,
  isSelf,
  isSuperAdmin,
  onUpdate,
  onManageRoles,
  onMove,
  onChangeEmail,
  onNotifications,
  onSignOutEverywhere,
  onDelete,
}: {
  user: AppUserDto;
  isSelf: boolean;
  isSuperAdmin: boolean;
  onUpdate: (user: AppUserDto, body: Record<string, unknown>) => Promise<void>;
  onManageRoles: (user: AppUserDto) => void;
  onMove: (user: AppUserDto) => void;
  onChangeEmail: (user: AppUserDto) => void;
  onNotifications: (user: AppUserDto) => void;
  onSignOutEverywhere: (user: AppUserDto) => void;
  onDelete: (user: AppUserDto) => void;
}) {
  const canManage = isSuperAdmin || !user.roles.includes("SUPER_ADMIN");

  const items = [
    canManage && (
      <MenuItem key="roles" onSelect={() => onManageRoles(user)}>
        Manage roles…
      </MenuItem>
    ),
    isSuperAdmin && (
      <MenuItem key="move" onSelect={() => onMove(user)}>
        Move church
      </MenuItem>
    ),
    /*
     * Everyone's own address goes through the self-service, code-verified
     * flow on My Details instead (see PersonForm and
     * api/src/services/email-change.ts) -- not offered here even for an
     * admin, since `PATCH /admin/users/:id` already refuses `isSelf`
     * everywhere else a rescue path like this one could lock someone out.
     * This is for everyone *else*: the rescue when they have lost access to
     * their old mailbox and so could never receive the code that flow sends.
     */
    !isSelf && canManage && (
      <MenuItem key="change-email" onSelect={() => onChangeEmail(user)}>
        Change sign-in email
      </MenuItem>
    ),
    /*
     * Offered on your own row as well: it is the same thing Settings does,
     * just reached from here.
     */
    canManage && (
      <MenuItem key="notifications" onSelect={() => onNotifications(user)}>
        Notification settings
      </MenuItem>
    ),
    /*
     * Destructive items last, so the one that cannot be undone is not next to
     * the one most likely to be aimed at. MenuItem has no separator.
     */
    /*
     * Gated on canManage as well as self, which the old row of buttons was not:
     * it offered an admin "Disable" on a super admin's row and the server
     * answered 404. Harmless as a link that failed, worse as a menu entry that
     * looks like the others.
     */
    /*
     * For a lost phone: ends every session without locking them out. Not on
     * your own row -- Settings has it, and it signs out this browser too --
     * and pointless on a disabled account, which is already signed out.
     */
    !isSelf && canManage && user.status !== "DISABLED" && (
      <MenuItem key="sign-out-everywhere" onSelect={() => onSignOutEverywhere(user)}>
        Sign out everywhere
      </MenuItem>
    ),
    !isSelf &&
      canManage &&
      (user.status === "DISABLED" ? (
        <MenuItem key="enable" onSelect={() => void onUpdate(user, { status: "ACTIVE" })}>
          Re-enable
        </MenuItem>
      ) : (
        <MenuItem key="disable" danger onSelect={() => void onUpdate(user, { status: "DISABLED" })}>
          Disable
        </MenuItem>
      )),
    !isSelf && canManage && (
      <MenuItem key="delete" danger onSelect={() => onDelete(user)}>
        Delete permanently
      </MenuItem>
    ),
  ].filter(Boolean);

  /*
   * Nothing applicable means no button at all, rather than a kebab that opens
   * an empty panel. Reachable: an admin looking at a super admin in their own
   * parish can do none of these.
   */
  if (items.length === 0) return null;

  return (
    <MenuButton label={`Actions for ${user.personName ?? user.email}`} className="shrink-0">
      {items}
    </MenuButton>
  );
}

function InviteModal({
  families,
  organizationId,
  canInviteSuperAdmin,
  onClose,
  onInvited,
}: {
  families: { id: string; name: string }[];
  /** The church being viewed, which is where the invitation lands. */
  organizationId: string | null;
  canInviteSuperAdmin: boolean;
  onClose: () => void;
  onInvited: () => Promise<void>;
}) {
  const [email, setEmail] = useState("");
  const [firstName, setFirstName] = useState("");
  const [lastName, setLastName] = useState("");
  /** The level; the middle-rung roles are the tick boxes in `extraRoles`. */
  const [role, setRole] = useState<Role>("USER");
  const [extraRoles, setExtraRoles] = useState<Role[]>([]);
  const roles = rolesFrom(role, extraRoles);
  const [familyId, setFamilyId] = useState("");
  /*
   * Everyone is invited into the church being viewed, so the new account shows
   * up on the list it was invited from. A super admin alone may instead belong
   * to no church: they administer every one either way, and can join one later
   * from My Details.
   */
  const [inThisChurch, setInThisChurch] = useState<"yes" | "no">("yes");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  return (
    <Modal title="Invite someone" onClose={onClose}>
      <form
        className="space-y-4"
        onSubmit={async (event) => {
          event.preventDefault();
          setBusy(true);
          setError(null);
          try {
            await api("/admin/users", {
              method: "POST",
              body: {
                email,
                firstName,
                lastName: lastName || null,
                roles,
                familyId: familyId || null,
                organizationId:
                  role === "SUPER_ADMIN" && inThisChurch === "no" ? null : organizationId,
              },
            });
            await onInvited();
          } catch (err) {
            setError(err instanceof Error ? err.message : "Could not send that invitation");
          } finally {
            setBusy(false);
          }
        }}
      >
        <p className="text-ink-muted">
          They will get an email from the parish inviting them to sign in. There is no password —
          each sign-in sends a one-time code.
        </p>

        <div className="grid gap-4 md:grid-cols-2">
          <Field label="First name">
            <input
              className={inputClass}
              required
              value={firstName}
              onChange={(event) => setFirstName(event.target.value)}
            />
          </Field>
          <Field label="Last name">
            <input
              className={inputClass}
              value={lastName}
              onChange={(event) => setLastName(event.target.value)}
            />
          </Field>
        </div>

        <Field label="Email address">
          <input
            className={inputClass}
            type="email"
            inputMode="email"
            required
            value={email}
            onChange={(event) => setEmail(event.target.value)}
          />
        </Field>

        <div className="grid gap-4 md:grid-cols-2">
          <RolePicker
            levels={["USER", "ADMIN", ...(canInviteSuperAdmin ? ["SUPER_ADMIN" as const] : [])]}
            level={role}
            onLevelChange={setRole}
            extras={extraRoles}
            onExtrasChange={setExtraRoles}
          />

          {role === "SUPER_ADMIN" && (
            <Field
              label="Church"
              hint="In this church, they are listed in its directory; they administer every church either way."
            >
              <Select
                value={inThisChurch}
                onChange={setInThisChurch}
                options={[
                  { value: "yes", label: "This church" },
                  { value: "no", label: "No church" },
                ]}
              />
            </Field>
          )}

          {role !== "SUPER_ADMIN" && families.length > 0 && (
            <Field label="Family (optional)">
              <Select
                value={familyId}
                onChange={setFamilyId}
                options={[
                  { value: "", label: "No family yet" },
                  ...families.map((family) => ({ value: family.id, label: family.name })),
                ]}
              />
            </Field>
          )}
        </div>

        {error && (
          <p role="alert" className="font-bold text-primary">
            {error}
          </p>
        )}

        <div className="flex flex-col gap-2 sm:flex-row">
          <Button type="submit" disabled={busy}>
            {busy ? "Sending…" : "Send invitation"}
          </Button>
          <Button variant="ghost" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
        </div>
      </form>
    </Modal>
  );
}

/**
 * Moving an account to another church. The record goes with it -- see
 * setAccountOrganization in api/src/services/membership.ts -- but family
 * membership and inherited details cannot follow, because both are scoped to a
 * single church. Say so before the fact rather than after.
 */
function MoveChurchModal({
  user,
  organizations,
  onClose,
  onMoved,
}: {
  user: AppUserDto;
  organizations: { id: string; name: string }[];
  onClose: () => void;
  onMoved: () => Promise<void>;
}) {
  const [organizationId, setOrganizationId] = useState("");
  const [firstName, setFirstName] = useState("");
  const [lastName, setLastName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // An app_users row carries no name, so creating a first record needs one.
  const needsName = user.personId === null;

  return (
    <Modal title={`Move ${user.personName ?? user.email}`} onClose={onClose}>
      <form
        className="space-y-4"
        onSubmit={async (event) => {
          event.preventDefault();
          setBusy(true);
          setError(null);
          try {
            const result = await api<{ move?: { removedAnniversaries: number } }>(
              `/admin/users/${user.id}`,
              {
                method: "PATCH",
                body: {
                  organizationId,
                  ...(needsName ? { firstName, lastName: lastName || null } : {}),
                },
              }
            );
            const removed = result.move?.removedAnniversaries ?? 0;
            if (removed > 0) {
              // Not an error, but it is data that is gone -- do not let it pass
              // silently.
              window.alert(
                `Moved. ${removed} wedding anniversar${removed === 1 ? "y was" : "ies were"} removed, because the other person stayed in the old church.`
              );
            }
            await onMoved();
          } catch (err) {
            setError(err instanceof Error ? err.message : "Could not move that account");
          } finally {
            setBusy(false);
          }
        }}
      >
        <p className="text-ink-muted">
          Their directory entry, photo, birthday and name day move too. Their family membership and
          any details they shared with a relative will be cleared, because both belong to{" "}
          {user.organizationName ?? "their current church"}.
        </p>

        <Field label="Move to">
          <Select
            value={organizationId}
            onChange={setOrganizationId}
            required
            placeholder="Choose a church…"
            options={organizations
              .filter((organization) => organization.id !== user.organizationId)
              .map((organization) => ({ value: organization.id, label: organization.name }))}
          />
        </Field>

        {needsName && (
          <div className="grid gap-4 md:grid-cols-2">
            <Field label="First name" hint="They have no directory entry yet">
              <input
                className={inputClass}
                value={firstName}
                onChange={(event) => setFirstName(event.target.value)}
                required
              />
            </Field>
            <Field label="Last name">
              <input
                className={inputClass}
                value={lastName}
                onChange={(event) => setLastName(event.target.value)}
              />
            </Field>
          </div>
        )}

        {error && (
          <p role="alert" className="font-bold text-primary">
            {error}
          </p>
        )}

        <div className="flex flex-col gap-2 sm:flex-row">
          <Button
            type="submit"
            disabled={busy || !organizationId || (needsName && firstName.trim() === "")}
          >
            {busy ? "Moving…" : "Move"}
          </Button>
          <Button variant="ghost" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
        </div>
      </form>
    </Modal>
  );
}

/**
 * Someone's roles, in one place instead of an entry per role in their actions
 * menu. Saved through the same `PATCH /admin/users/:id` as before, so the
 * server's rules -- who may grant what -- are unchanged.
 *
 * Super administrator is only on offer to keep it: it is granted when an
 * account is invited or moved, not from here, but a super admin looking at
 * another one must still see their role, and may take it away.
 */
function ManageRolesModal({
  user,
  onClose,
  onSave,
}: {
  user: AppUserDto;
  onClose: () => void;
  onSave: (roles: Role[]) => Promise<void>;
}) {
  const [level, setLevel] = useState<Role>(levelOf(user.roles));
  const [extras, setExtras] = useState<Role[]>(
    user.roles.filter((role) => COMBINABLE_ROLES.includes(role))
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const roles = rolesFrom(level, extras);
  const unchanged =
    roles.length === user.roles.length && roles.every((role) => user.roles.includes(role));
  const levels: Role[] = [
    "USER",
    "ADMIN",
    ...(user.roles.includes("SUPER_ADMIN") ? ["SUPER_ADMIN" as const] : []),
  ];

  return (
    <Modal title={`Roles for ${user.personName ?? user.email}`} onClose={onClose}>
      <form
        className="space-y-4"
        onSubmit={async (event) => {
          event.preventDefault();
          setBusy(true);
          setError(null);
          try {
            await onSave(roles);
          } catch (err) {
            setError(err instanceof Error ? err.message : "Could not change their roles");
            setBusy(false);
          }
        }}
      >
        {/* Stacked, not a grid: the picker's tick boxes span two columns in the
            invitation's grid, and here would push the role field into one. */}
        <div className="space-y-4">
          <RolePicker
            levels={levels}
            level={level}
            onLevelChange={setLevel}
            extras={extras}
            onExtrasChange={setExtras}
          />
        </div>

        {level === "ADMIN" && (
          <p className="text-sm text-ink-muted">
            An administrator can invite, change and remove accounts in this church, approve prayer
            requests and send to the Friends list.
          </p>
        )}

        {error && (
          <p role="alert" className="font-bold text-primary">
            {error}
          </p>
        )}

        <div className="flex flex-col gap-2 sm:flex-row">
          <Button type="submit" disabled={busy || unchanged}>
            {busy ? "Saving…" : "Save roles"}
          </Button>
          <Button variant="ghost" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
        </div>
      </form>
    </Modal>
  );
}

/**
 * Changes the address an account signs in with, immediately and without a
 * code -- unlike the self-service flow on My Details, which emails one to
 * the new address before anything changes. This is the rescue path for
 * someone who no longer has access to the mailbox that flow would have to
 * reach: an administrator is already trusted to invite and disable this
 * account, and there is no other way back in once the old address is gone
 * (see `PUT /admin/users/:id/email`, api/src/services/email-change.ts). The
 * old address is still emailed a notice once the change lands, so an
 * unexpected one is visible even though nothing here waited for it.
 */
function ChangeEmailModal({
  user,
  onClose,
  onChanged,
}: {
  user: AppUserDto;
  onClose: () => void;
  onChanged: () => Promise<void>;
}) {
  const [email, setEmail] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  return (
    <Modal title={`Change sign-in email for ${user.personName ?? user.email}`} onClose={onClose}>
      <form
        className="space-y-4"
        onSubmit={async (event) => {
          event.preventDefault();
          setBusy(true);
          setError(null);
          try {
            await api(`/admin/users/${user.id}/email`, { method: "PUT", body: { email } });
            await onChanged();
          } catch (err) {
            setError(err instanceof Error ? err.message : "Could not change that address");
          } finally {
            setBusy(false);
          }
        }}
      >
        <p className="text-ink-muted">
          Takes effect immediately, with no code sent to the new address. Their directory contact
          email changes with it, and a notice goes to their current address,{" "}
          <span className="font-bold text-ink">{user.email}</span>, in case this was not them.
        </p>

        <Field label="New sign-in email">
          <input
            type="email"
            inputMode="email"
            autoComplete="email"
            className={inputClass}
            value={email}
            onChange={(event) => setEmail(event.target.value)}
            autoFocus
            required
          />
        </Field>

        {error && (
          <p role="alert" className="font-bold text-primary">
            {error}
          </p>
        )}

        <div className="flex flex-col gap-2 sm:flex-row">
          <Button type="submit" disabled={busy || email.trim() === ""}>
            {busy ? "Changing…" : "Change email"}
          </Button>
          <Button variant="ghost" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
        </div>
      </form>
    </Modal>
  );
}

/**
 * The member's own labels, in the third person -- "Only when I'm mentioned"
 * reads wrong about somebody else.
 */
const GROUP_PREF_LABELS_FOR_THEM: Record<(typeof GROUP_NOTIFICATION_PREFS)[number], string> = {
  ...GROUP_NOTIFICATION_PREF_LABELS,
  MENTIONS: "Only when they're mentioned",
};

const GROUP_PREF_OPTIONS = GROUP_NOTIFICATION_PREFS.map((pref) => ({
  value: pref,
  label: GROUP_PREF_LABELS_FOR_THEM[pref],
}));

/** A group's own setting, or "" for following the account default. */
type GroupChoice = (typeof GROUP_NOTIFICATION_PREFS)[number] | "";

/**
 * Somebody else's notification settings, for the member who cannot find
 * Settings or asks for help with it. The same switches their own page shows
 * (see Settings.tsx), plus every group they belong to rather than only the
 * ones that already differ from their default.
 *
 * A draft with a Save button, unlike Settings, which saves each switch as it
 * is touched: here it is somebody else's account, so a change should be one
 * deliberate act -- and one audited one -- rather than a trail of them.
 *
 * Push is not offered: it is a subscription each of their browsers holds, and
 * only they can grant it.
 */
function NotificationSettingsModal({
  user,
  organizationId,
  onClose,
}: {
  user: AppUserDto;
  organizationId: string | null;
  onClose: () => void;
}) {
  const name = user.personName ?? user.email;
  const query = useQuery({
    queryKey: qk.adminNotificationPreferences(organizationId, user.id),
    queryFn: ({ signal }) =>
      api<AdminNotificationPreferencesDto>(`/admin/users/${user.id}/notification-preferences`, {
        signal,
      }),
    // Always the current settings: they may have changed them since.
    staleTime: 0,
  });

  return (
    <Modal title={`Notification settings for ${name}`} onClose={onClose}>
      {query.isPending ? (
        <Spinner label="Loading their settings" />
      ) : query.error ? (
        <ErrorNotice message={query.error.message} onRetry={() => void query.refetch()} />
      ) : (
        <NotificationSettingsForm
          user={user}
          organizationId={organizationId}
          initial={query.data}
          onClose={onClose}
        />
      )}
    </Modal>
  );
}

function NotificationSettingsForm({
  user,
  organizationId,
  initial,
  onClose,
}: {
  user: AppUserDto;
  organizationId: string | null;
  initial: AdminNotificationPreferencesDto;
  onClose: () => void;
}) {
  const queryClient = useQueryClient();
  const [prayerRequests, setPrayerRequests] = useState(initial.prayerRequests);
  const [prayerRequestReviews, setPrayerRequestReviews] = useState(initial.prayerRequestReviews);
  const [directoryRequests, setDirectoryRequests] = useState(initial.directoryRequests);
  const [groupDefault, setGroupDefault] = useState(initial.groupNotificationPref);
  const [emailNotifications, setEmailNotifications] = useState(initial.emailNotifications);
  const [groups, setGroups] = useState<Record<string, GroupChoice>>(() =>
    Object.fromEntries(initial.groups.map((g) => [g.groupId, g.notificationPref ?? ""]))
  );

  // Only shown to the accounts that would ever get one, as on Settings.
  const canApprove = hasRole(user.roles, "PRAYER_REQUEST_ADMIN");
  const isAdmin = hasRole(user.roles, "ADMIN");

  const save = useMutation({
    mutationFn: (body: AdminNotificationPreferencesUpdate) =>
      api<AdminNotificationPreferencesDto>(`/admin/users/${user.id}/notification-preferences`, {
        method: "PUT",
        body,
      }),
    onSuccess: async (updated) => {
      queryClient.setQueryData(qk.adminNotificationPreferences(organizationId, user.id), updated);
      // In case it was the administrator's own row.
      await queryClient.invalidateQueries({ queryKey: qk.notificationPreferences() });
      onClose();
    },
  });

  const defaultLabel = GROUP_PREF_LABELS_FOR_THEM[groupDefault];

  return (
    <form
      className="space-y-5"
      onSubmit={(event) => {
        event.preventDefault();
        save.mutate({
          prayerRequests,
          prayerRequestReviews,
          directoryRequests,
          groupNotificationPref: groupDefault,
          emailNotifications,
          // Only the groups that changed, so a save cannot undo a choice they
          // made in the meantime on a group nobody touched here.
          groups: initial.groups
            .filter((g) => (g.notificationPref ?? "") !== groups[g.groupId])
            .map((g) => ({ groupId: g.groupId, notificationPref: groups[g.groupId] || null })),
        });
      }}
    >
      <div>
        <h3 className="mb-2 text-sm font-bold uppercase tracking-wide text-ink-muted">
          Notify them about
        </h3>
        <Switch
          label="New prayer requests"
          hint="When somebody's prayer request is posted for the parish to see."
          checked={prayerRequests}
          onChange={setPrayerRequests}
        />
        {canApprove && (
          <div className="mt-4 border-t border-line pt-4">
            <Switch
              label="Requests waiting for their approval"
              hint="When a prayer request needs approving before the parish can see it."
              checked={prayerRequestReviews}
              onChange={setPrayerRequestReviews}
            />
          </div>
        )}
        {isAdmin && (
          <div className="mt-4 border-t border-line pt-4">
            <Switch
              label="Requests to be added to the directory"
              hint="When somebody asks to be added from the sign-in page."
              checked={directoryRequests}
              onChange={setDirectoryRequests}
            />
          </div>
        )}
      </div>

      <div className="border-t border-line pt-5">
        <h3 className="mb-2 text-sm font-bold uppercase tracking-wide text-ink-muted">
          Group messages
        </h3>
        {/* biome-ignore lint/a11y/noLabelWithoutControl: the control is Select's button */}
        <label className="block">
          <span className="block font-bold text-ink">By default, tell them about</span>
          <Select
            className="mt-1 sm:max-w-xs"
            value={groupDefault}
            onChange={setGroupDefault}
            options={GROUP_PREF_OPTIONS}
          />
        </label>

        {initial.groups.length > 0 ? (
          <ul className="mt-4 divide-y divide-line rounded-md border border-line">
            {initial.groups.map((group) => (
              <li
                key={group.groupId}
                className="flex flex-wrap items-center justify-between gap-2 p-3"
              >
                <span className="min-w-0 break-words font-bold text-ink">{group.groupTitle}</span>
                <Select<GroupChoice>
                  compact
                  aria-label={`Notifications for ${group.groupTitle}`}
                  value={groups[group.groupId] ?? ""}
                  onChange={(choice) =>
                    setGroups((current) => ({ ...current, [group.groupId]: choice }))
                  }
                  options={[
                    { value: "", label: `Their default (${defaultLabel})` },
                    ...GROUP_PREF_OPTIONS,
                  ]}
                />
              </li>
            ))}
          </ul>
        ) : (
          <p className="mt-2 text-sm text-ink-muted">They are not in any groups.</p>
        )}
      </div>

      <div className="border-t border-line pt-5">
        <h3 className="mb-2 text-sm font-bold uppercase tracking-wide text-ink-muted">By email</h3>
        <Switch
          label="Email notifications"
          hint={`Sent to ${user.email} a few minutes after something arrives.`}
          checked={emailNotifications}
          onChange={setEmailNotifications}
        />
      </div>

      {/*
        Read only: a push subscription is created by the browser that will
        receive it, after its own permission prompt, so nobody else can switch
        it on. Still worth showing -- "are they getting these on their phone?"
        is the first question when somebody says they are not being told.
      */}
      <div className="border-t border-line pt-5">
        <h3 className="mb-2 text-sm font-bold uppercase tracking-wide text-ink-muted">
          Push notifications
        </h3>
        {initial.pushDevices.length > 0 ? (
          <ul className="divide-y divide-line rounded-md border border-line">
            {initial.pushDevices.map((device, index) => (
              <li
                // Two of the same browser on two machines share a name.
                key={`${device.device}-${device.lastSeenAt}-${index}`}
                className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 p-3"
              >
                <span className="min-w-0 break-words font-bold text-ink">{device.device}</span>
                <ExactTimeToggle at={device.lastSeenAt} prefix="Last used" />
              </li>
            ))}
          </ul>
        ) : (
          <p className="font-bold text-ink">Not switched on for any of their devices</p>
        )}
        <p className="mt-2 text-sm text-ink-muted">
          Only they can change this, from Settings on each phone or computer.
        </p>
      </div>

      {save.error && (
        <p role="alert" className="font-bold text-primary">
          {save.error.message}
        </p>
      )}

      <div className="flex flex-col gap-2 sm:flex-row">
        <Button type="submit" disabled={save.isPending}>
          {save.isPending ? "Saving…" : "Save"}
        </Button>
        <Button variant="ghost" onClick={onClose} disabled={save.isPending}>
          Cancel
        </Button>
      </div>
    </form>
  );
}
