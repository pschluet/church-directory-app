import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  friendDisplayName,
  parseFriendEmails,
  type FriendEmailDto,
  type FriendEmailEntry,
  type FriendEmailsAddResultDto,
  LOADING_SCREEN_PRESETS,
  type LoadingScreensDto,
  type OrganizationAddressDto,
  type OrganizationDto,
} from "@shared";
import { api } from "../lib/api";
import { qk } from "../lib/queryKeys";
import { useMe } from "../context/MeContext";
import { AddressAutocomplete } from "../components/AddressAutocomplete";
import { LoadingScreen } from "../components/LoadingScreen";
import { LoadingScreenModal } from "../components/LoadingScreenModal";
import { EnvelopeIcon } from "../components/FriendsListBadge";
import { PlusIcon } from "../components/navIcons";
import { ICON } from "../components/PhoneHeading";
import {
  Badge,
  Button,
  ErrorNotice,
  Field,
  Modal,
  PageHeading,
  Select,
  Spinner,
  useMinWidth,
  inputClass,
} from "../components/ui";

/**
 * Church Settings: the one place a church's own settings are changed.
 *
 * Every administrator sees it, for the church they are viewing, but what they
 * may change depends on their role, matching the API:
 *
 * - An administrator sets the church address, through
 *   `PATCH /api/organizations/current`. That route takes an address and nothing
 *   else, so the parish name and the Map View switch stay out of reach -- Map
 *   View starts a billable Google integration, which is a super
 *   administrator's call. They are shown whether it is on, read-only.
 * - A super administrator also renames the church and switches Map View, via
 *   `PATCH /api/organizations/:id`. At the top of the page they choose which
 *   church they are looking at, and can add a new one.
 *
 * Both also keep the church's Friends email list -- addresses outside the app
 * that a group message or prayer request may be emailed to -- in a section of
 * its own that saves as it goes, and choose its loading screen the same way.
 *
 * The route is guarded in App.tsx; the API refuses anyone else regardless.
 */
export function ChurchSettings() {
  const { me, isSuperAdmin, organizationId, switchOrganization, reload: reloadMe } = useMe();
  const queryClient = useQueryClient();
  const [adding, setAdding] = useState(false);
  const churchName = me?.organization?.name ?? null;
  const wide = useMinWidth("(min-width: 48rem)");
  const churchPicker = {
    "aria-label": "Church",
    value: organizationId ?? "",
    placeholder: "Choose a church…",
    onChange: (value: string) => void switchOrganization(value),
    options: (me?.availableOrganizations ?? []).map((org) => ({ value: org.id, label: org.name })),
  };

  return (
    <>
      <PageHeading
        title="Church Settings"
        subtitle={
          isSuperAdmin
            ? "Each church has its own directory; members only ever see their own."
            : churchName
              ? `Settings for ${churchName}.`
              : undefined
        }
        phone={{
          controls: isSuperAdmin && me && (
            <>
              <Select {...churchPicker} className="flex-[999_1_9rem] [&>button]:min-h-11" />
              <Button
                aria-label="Add a church"
                className="flex-auto px-3.5"
                onClick={() => setAdding(true)}
              >
                <PlusIcon />
                Add
              </Button>
            </>
          ),
          collapsedSubtitle: churchName,
          collapsedActions: isSuperAdmin
            ? [
                {
                  label: "Add a church",
                  icon: <PlusIcon className={ICON} />,
                  tone: "solid",
                  onSelect: () => setAdding(true),
                },
              ]
            : [],
        }}
      />

      {/* On a phone these two are in the heading. */}
      {wide && isSuperAdmin && me && (
        <div className="mb-4 flex items-end gap-3">
          <Field label="Church" className="min-w-0 flex-1">
            <Select {...churchPicker} />
          </Field>
          <Button className="shrink-0" onClick={() => setAdding(true)}>
            Add a church
          </Button>
        </div>
      )}

      {organizationId === null ? (
        <p className="text-ink-muted">
          {isSuperAdmin ? "Choose a church above, or add one." : "No church is selected."}
        </p>
      ) : isSuperAdmin ? (
        <SuperAdminChurchForm organizationId={organizationId} />
      ) : (
        <AdminChurchForm />
      )}

      {adding && (
        <AddChurchModal
          onClose={() => setAdding(false)}
          onCreated={async (created) => {
            setAdding(false);
            await queryClient.invalidateQueries({ queryKey: qk.organizations() });
            await reloadMe();
            await switchOrganization(created.id);
          }}
        />
      )}
    </>
  );
}

interface AddressForm {
  addressLine1: string;
  addressLine2: string;
  city: string;
  state: string;
  postalCode: string;
  country: string;
  placeId: string | null;
}

function addressFormFrom(source: Partial<OrganizationAddressDto> | null | undefined): AddressForm {
  return {
    addressLine1: source?.addressLine1 ?? "",
    addressLine2: source?.addressLine2 ?? "",
    city: source?.city ?? "",
    state: source?.state ?? "",
    postalCode: source?.postalCode ?? "",
    country: source?.country ?? "",
    placeId: source?.placeId ?? null,
  };
}

/**
 * Street, city, state, ZIP and country. Typing in any of them forgets the
 * picked place, so the API geocodes what was typed rather than a suggestion
 * the text no longer matches.
 */
function ChurchAddressFields({
  value,
  onChange,
}: {
  value: AddressForm;
  onChange: (next: AddressForm) => void;
}) {
  const text = (key: "city" | "state" | "postalCode" | "country") => ({
    className: inputClass,
    value: value[key],
    onChange: (event: React.ChangeEvent<HTMLInputElement>) =>
      onChange({ ...value, [key]: event.target.value, placeId: null }),
  });

  return (
    <div className="grid gap-4 md:grid-cols-2">
      <Field label="Street" className="md:col-span-2">
        <AddressAutocomplete
          value={value.addressLine1}
          onChange={(next) => onChange({ ...value, addressLine1: next, placeId: null })}
          onPick={(picked) =>
            onChange({
              ...value,
              addressLine1: picked.addressLine1,
              city: picked.city || value.city,
              state: picked.state || value.state,
              postalCode: picked.postalCode || value.postalCode,
              country: picked.country || value.country,
              placeId: picked.placeId,
            })
          }
        />
      </Field>
      <Field label="City">
        <input {...text("city")} />
      </Field>
      <Field label="State">
        <input {...text("state")} />
      </Field>
      <Field label="ZIP code">
        <input {...text("postalCode")} />
      </Field>
      <Field label="Country">
        <input {...text("country")} />
      </Field>
    </div>
  );
}

const ADDRESS_HELP =
  "Where Map View opens, at about a 30 mile radius. Without it the map centres on the middle of the parish instead.";

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="mt-4 rounded-lg border border-line bg-surface p-4 md:p-5">
      <h2 className="font-bold text-ink">{title}</h2>
      {children}
    </section>
  );
}

/**
 * The checkbox for Map View, with the cost spelled out: it is the one switch
 * here that costs money.
 */
function MapViewToggle({
  checked,
  onChange,
  wasEnabled,
}: {
  checked: boolean;
  onChange: (next: boolean) => void;
  /** Whether it was on before this edit; null for a church being created. */
  wasEnabled: boolean | null;
}) {
  return (
    <>
      <label className="tap-target mt-3 flex items-start gap-3 text-sm">
        <input
          type="checkbox"
          className="mt-1 h-4 w-4 accent-primary"
          checked={checked}
          onChange={(event) => onChange(event.target.checked)}
        />
        <span>
          <span className="font-bold text-ink">Give this church a map of its parish</span>
          <span className="mt-1 block text-ink-muted">
            Adds a Map View link to the directory, and turns on address suggestions when somebody
            edits an address. Both call Google, so a church with this switched off costs nothing at
            all — which is also why addresses in it are not placed on a map until it is switched on.
          </span>
        </span>
      </label>
      {wasEnabled === false && checked && (
        <p className="mt-3 text-sm text-ink-muted">
          Existing addresses will not appear until they have been geocoded, which the daily refresh
          does — or run the backfill to do it now.
        </p>
      )}
    </>
  );
}

function SaveRow({
  pending,
  label,
  error,
  saved,
  warning,
}: {
  pending: boolean;
  label: string;
  error: string | null;
  saved: string | null;
  warning?: string | null;
}) {
  return (
    <div className="mt-4 space-y-3">
      <Button type="submit" disabled={pending}>
        {pending ? "Saving…" : label}
      </Button>
      {error && (
        <p role="alert" className="font-bold text-primary">
          {error}
        </p>
      )}
      {/* Status rather than alert: the save worked, so this is news. */}
      {saved && !error && (
        <p role="status" className="text-sm text-ink-muted">
          {saved}
        </p>
      )}
      {warning && (
        <p
          role="status"
          className="rounded-md border border-accent bg-surface-muted p-3 text-sm text-ink"
        >
          {warning}
        </p>
      )}
    </div>
  );
}

/**
 * An administrator's view: the church address, and whether Map View is on.
 *
 * Read from `/organizations/current` rather than `/organizations` -- that one
 * is super-admin-only, so an administrator asking it would get a 403.
 */
function AdminChurchForm() {
  const queryClient = useQueryClient();
  const { organizationId, mapViewEnabled } = useMe();
  const [address, setAddress] = useState<AddressForm | null>(null);
  const [saved, setSaved] = useState<string | null>(null);
  const [warning, setWarning] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const current = useQuery({
    queryKey: qk.churchAddress(organizationId),
    queryFn: ({ signal }) => api<OrganizationAddressDto>("/organizations/current", { signal }),
  });

  const form = address ?? addressFormFrom(current.data);

  const save = useMutation({
    mutationFn: () =>
      api<{ organization: OrganizationAddressDto; geocodeWarning: string | null }>(
        "/organizations/current",
        { method: "PATCH", body: form }
      ),
    onSuccess: async (result) => {
      setError(null);
      setWarning(result.geocodeWarning);
      setSaved(
        result.organization.latitude === null
          ? "Saved. It could not be placed on the map."
          : "Saved, and placed on the map."
      );
      await queryClient.invalidateQueries({ queryKey: qk.churchAddress(organizationId) });
    },
    onError: (err: unknown) => {
      setSaved(null);
      setError(err instanceof Error ? err.message : "Could not save that address");
    },
  });

  return (
    <>
      <Section title="Church address">
        <p className="mt-1 mb-3 text-sm text-ink-muted">{ADDRESS_HELP}</p>
        {current.isPending ? (
          <Spinner label="Loading the church address" />
        ) : current.error ? (
          <ErrorNotice message={current.error.message} onRetry={() => void current.refetch()} />
        ) : (
          <form
            onSubmit={(event) => {
              event.preventDefault();
              save.mutate();
            }}
          >
            <ChurchAddressFields value={form} onChange={setAddress} />
            <SaveRow
              pending={save.isPending}
              label="Save church address"
              error={error}
              saved={saved}
              warning={warning}
            />
          </form>
        )}
      </Section>

      <Section title="Map View">
        <p className="mt-2 flex flex-wrap items-center gap-2 text-sm">
          <Badge tone={mapViewEnabled ? "primary" : "neutral"}>
            {mapViewEnabled ? "On" : "Off"}
          </Badge>
          <span className="text-ink-muted">Only a super administrator can change this.</span>
        </p>
      </Section>

      <LoadingScreenSection />
      <FriendsEmailListSection />
    </>
  );
}

/** A super administrator's view of the church they are looking at. */
function SuperAdminChurchForm({ organizationId }: { organizationId: string }) {
  const organizationsQuery = useQuery({
    queryKey: qk.organizations(),
    queryFn: ({ signal }) =>
      api<{ organizations: OrganizationDto[] }>("/organizations", { withOrg: false, signal }),
  });

  if (organizationsQuery.isPending) return <Spinner label="Loading the church" />;
  if (organizationsQuery.error) {
    return (
      <ErrorNotice
        message={organizationsQuery.error.message}
        onRetry={() => void organizationsQuery.refetch()}
      />
    );
  }

  const organization = organizationsQuery.data.organizations.find(
    (org) => org.id === organizationId
  );
  if (!organization) return <p className="text-ink-muted">That church could not be found.</p>;

  // Keyed so that switching churches starts the form afresh.
  return <EditChurchForm key={organization.id} organization={organization} />;
}

function EditChurchForm({ organization }: { organization: OrganizationDto }) {
  const queryClient = useQueryClient();
  const { reload: reloadMe } = useMe();
  const [name, setName] = useState(organization.name);
  const [slug, setSlug] = useState(organization.slug);
  const [mapViewEnabled, setMapViewEnabled] = useState(organization.mapViewEnabled);
  const [address, setAddress] = useState(() => addressFormFrom(organization));
  const [saved, setSaved] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const save = useMutation({
    mutationFn: () =>
      api<OrganizationDto>(`/organizations/${organization.id}`, {
        method: "PATCH",
        body: { name, slug, mapViewEnabled, ...address },
        withOrg: false,
      }),
    onSuccess: async (result) => {
      setError(null);
      setSaved(
        result.mapViewEnabled && result.addressLine1 && result.latitude === null
          ? "Saved. The church address could not be placed on the map."
          : "Saved."
      );
      await queryClient.invalidateQueries({ queryKey: qk.organizations() });
      await queryClient.invalidateQueries({ queryKey: qk.churchAddress(organization.id) });
      // The header shows the name, and the nav follows Map View.
      await reloadMe();
    },
    onError: (err: unknown) => {
      setSaved(null);
      setError(err instanceof Error ? err.message : "Could not save that church");
    },
  });

  return (
    <>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          save.mutate();
        }}
      >
        <Section title="Church">
          <p className="mt-1 text-sm text-ink-muted">
            {organization.personCount} {organization.personCount === 1 ? "person" : "people"} ·{" "}
            {organization.familyCount} {organization.familyCount === 1 ? "family" : "families"}
          </p>
          <div className="mt-3 grid gap-4 md:grid-cols-2">
            <Field label="Name">
              <input
                className={inputClass}
                required
                value={name}
                onChange={(event) => setName(event.target.value)}
              />
            </Field>
            <Field label="Short name" hint="Lowercase letters, numbers and hyphens.">
              <input
                className={inputClass}
                required
                value={slug}
                onChange={(event) => setSlug(event.target.value)}
              />
            </Field>
          </div>
        </Section>

        <Section title="Church address">
          <p className="mt-1 mb-3 text-sm text-ink-muted">{ADDRESS_HELP}</p>
          <ChurchAddressFields value={address} onChange={setAddress} />
          {organization.mapViewEnabled && organization.latitude === null && (
            <p className="mt-3 text-sm text-ink-muted">
              Map View is on, but no church address has been placed on the map.
            </p>
          )}
        </Section>

        <Section title="Map View">
          <MapViewToggle
            checked={mapViewEnabled}
            onChange={setMapViewEnabled}
            wasEnabled={organization.mapViewEnabled}
          />
        </Section>

        <SaveRow
          pending={save.isPending}
          label="Save church settings"
          error={error}
          saved={saved}
        />
      </form>

      {/* Outside the form: these save each change themselves, not with the button above. */}
      <LoadingScreenSection />
      <FriendsEmailListSection />
    </>
  );
}

/** What members see while the app opens, and the button to change it. */
function LoadingScreenSection() {
  const { organizationId } = useMe();
  const [open, setOpen] = useState(false);
  const query = useQuery({
    queryKey: qk.loadingScreens(organizationId),
    queryFn: ({ signal }) =>
      api<LoadingScreensDto>("/organizations/current/loading-screens", { signal }),
  });

  const { data } = query;
  const selection = data?.selection;
  const current =
    selection?.kind === "PRESET"
      ? LOADING_SCREEN_PRESETS[selection.preset]
      : selection?.kind === "CUSTOM"
        ? data?.screens.find((screen) => screen.id === selection.id)
        : undefined;

  return (
    <Section title="Loading screen">
      <p className="mt-1 text-sm text-ink-muted">
        What everyone sees for a moment while the app opens. Choose one for Christmas or Pascha, or
        make your own.
      </p>
      {query.error ? (
        <div className="mt-3">
          <ErrorNotice message={query.error.message} onRetry={() => void query.refetch()} />
        </div>
      ) : (
        <div className="mt-3 flex flex-wrap items-center gap-4">
          {current && (
            <div className="aspect-[4/3] w-32 overflow-hidden rounded-md">
              <LoadingScreen design={current} still />
            </div>
          )}
          <div>
            {data && (
              <p className="mb-2 text-sm text-ink-muted">
                In use: <strong className="text-ink">{current?.name ?? "Default"}</strong>
              </p>
            )}
            <Button variant="secondary" disabled={!data} onClick={() => setOpen(true)}>
              Choose loading screen
            </Button>
          </div>
        </div>
      )}
      {open && data && <LoadingScreenModal data={data} onClose={() => setOpen(false)} />}
    </Section>
  );
}

/** Long enough that a filter box earns its place. */
const FRIEND_FILTER_FROM = 10;

/**
 * The Friends email list: people outside the app who can be sent a group
 * message (by an administrator, from the composer's + menu) or a prayer
 * request (when its author ticks the box).
 *
 * Collapsed until opened, with the count in its heading -- most visits to this
 * page are about something else, and a list of two hundred addresses would
 * bury the rest of it. Adds and removes save on their own.
 */
function FriendsEmailListSection() {
  const { organizationId, reload: reloadMe } = useMe();
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const [single, setSingle] = useState({ firstName: "", lastName: "", email: "" });
  const [editing, setEditing] = useState<string | null>(null);
  const [bulkOpen, setBulkOpen] = useState(false);
  const [bulk, setBulk] = useState("");
  const [filter, setFilter] = useState("");
  const [result, setResult] = useState<FriendEmailsAddResultDto | null>(null);
  const [error, setError] = useState<string | null>(null);

  const list = useQuery({
    queryKey: qk.friendEmails(organizationId),
    queryFn: ({ signal }) =>
      api<{ friendEmails: FriendEmailDto[] }>("/organizations/current/friend-emails", { signal }),
  });
  const friends = list.data?.friendEmails ?? [];
  const subscribed = friends.filter((friend) => friend.unsubscribedAt === null).length;

  async function refresh(): Promise<void> {
    await queryClient.invalidateQueries({ queryKey: qk.friendEmails(organizationId) });
    // The composer and the prayer request form offer the list by its count.
    await reloadMe();
  }

  const add = useMutation({
    mutationFn: (friends: FriendEmailEntry[]) =>
      api<FriendEmailsAddResultDto>("/organizations/current/friend-emails", {
        method: "POST",
        body: { friends },
      }),
    onMutate: () => {
      setError(null);
      setResult(null);
    },
    onSuccess: async (added, friends) => {
      setResult(added);
      // Keep what could not be added in the box, so it can be fixed and retried.
      if (friends.length === 1) {
        if (added.invalid.length === 0) setSingle({ firstName: "", lastName: "", email: "" });
      } else {
        setBulk(added.invalid.join("\n"));
      }
      await refresh();
    },
    onError: (err: unknown) => {
      setError(err instanceof Error ? err.message : "Could not add those addresses");
    },
  });

  const remove = useMutation({
    mutationFn: (id: string) =>
      api(`/organizations/current/friend-emails/${id}`, { method: "DELETE" }),
    onMutate: () => {
      setError(null);
      setResult(null);
    },
    onSuccess: refresh,
    onError: (err: unknown) => {
      setError(err instanceof Error ? err.message : "Could not remove that address");
    },
  });

  const bulkCount = parseFriendEmails(bulk).length;
  const needle = filter.trim().toLowerCase();
  const shown = needle
    ? friends.filter(
        (friend) =>
          friend.email.includes(needle) ||
          (friendDisplayName(friend) ?? "").toLowerCase().includes(needle)
      )
    : friends;

  return (
    <section className="mt-4 rounded-lg border border-line bg-surface">
      <h2>
        <button
          type="button"
          aria-expanded={open}
          aria-controls="friends-email-list"
          onClick={() => setOpen((value) => !value)}
          className="flex w-full items-center justify-between gap-3 p-4 text-left md:p-5"
        >
          <span className="flex flex-wrap items-center gap-2 font-bold text-ink">
            <EnvelopeIcon className="h-4 w-4 text-accent" />
            Friends email list
            {list.data && (
              <Badge tone={subscribed > 0 ? "accent" : "neutral"}>
                {subscribed} {subscribed === 1 ? "address" : "addresses"}
              </Badge>
            )}
          </span>
          <svg
            aria-hidden="true"
            viewBox="0 0 20 20"
            className={`h-5 w-5 shrink-0 text-ink-muted transition-transform ${open ? "rotate-180" : ""}`}
            fill="currentColor"
          >
            <path d="M5.3 7.3a1 1 0 0 1 1.4 0L10 10.6l3.3-3.3a1 1 0 1 1 1.4 1.4l-4 4a1 1 0 0 1-1.4 0l-4-4a1 1 0 0 1 0-1.4Z" />
          </svg>
        </button>
      </h2>

      {open && (
        <div id="friends-email-list" className="border-t border-line p-4 md:p-5">
          <p className="text-sm text-ink-muted">
            People outside the app who can still hear from the church by email. An administrator can
            send a group message to them from the + menu, and someone asking for prayers can choose
            to include them. Every email has an unsubscribe link.
          </p>

          <form
            className="mt-4 grid gap-2 sm:grid-cols-[1fr_1fr_1.5fr_auto] sm:items-end"
            onSubmit={(event) => {
              event.preventDefault();
              if (single.email.trim()) add.mutate([single]);
            }}
          >
            <Field label="First name" className="min-w-0">
              <input
                className={inputClass}
                value={single.firstName}
                autoComplete="off"
                onChange={(event) => setSingle({ ...single, firstName: event.target.value })}
              />
            </Field>
            <Field label="Last name" className="min-w-0">
              <input
                className={inputClass}
                value={single.lastName}
                autoComplete="off"
                onChange={(event) => setSingle({ ...single, lastName: event.target.value })}
              />
            </Field>
            <Field label="Email" className="min-w-0">
              <input
                type="email"
                required
                className={inputClass}
                value={single.email}
                placeholder="name@example.com"
                autoComplete="off"
                onChange={(event) => setSingle({ ...single, email: event.target.value })}
              />
            </Field>
            <Button
              type="submit"
              className="shrink-0"
              disabled={add.isPending || !single.email.trim()}
            >
              Add
            </Button>
          </form>

          {bulkOpen ? (
            <form
              className="mt-4 space-y-2"
              onSubmit={(event) => {
                event.preventDefault();
                const entries = parseFriendEmails(bulk);
                if (entries.length > 0) add.mutate(entries);
              }}
            >
              <Field
                label="Add many at once"
                hint="One person per line: “First, Last, email”, “First Last <email>”, or just the email. Columns pasted from a spreadsheet work too."
              >
                <textarea
                  className={`${inputClass} min-h-32 font-mono text-sm`}
                  value={bulk}
                  onChange={(event) => setBulk(event.target.value)}
                />
              </Field>
              <div className="flex flex-wrap gap-2">
                <Button type="submit" disabled={add.isPending || bulkCount === 0}>
                  {add.isPending
                    ? "Adding…"
                    : bulkCount === 0
                      ? "Add addresses"
                      : `Add ${bulkCount} ${bulkCount === 1 ? "address" : "addresses"}`}
                </Button>
                <Button variant="ghost" onClick={() => setBulkOpen(false)}>
                  Done
                </Button>
              </div>
            </form>
          ) : (
            <Button variant="secondary" className="mt-3" onClick={() => setBulkOpen(true)}>
              Add many at once…
            </Button>
          )}

          {error && (
            <p role="alert" className="mt-3 font-bold text-primary">
              {error}
            </p>
          )}
          {result && <AddResult result={result} />}

          <div className="mt-5">
            {list.isPending ? (
              <Spinner label="Loading the Friends email list" />
            ) : list.error ? (
              <ErrorNotice message={list.error.message} onRetry={() => void list.refetch()} />
            ) : friends.length === 0 ? (
              <p className="text-sm text-ink-muted">Nobody is on the list yet.</p>
            ) : (
              <>
                {friends.length > FRIEND_FILTER_FROM && (
                  <input
                    type="search"
                    aria-label="Filter the Friends email list"
                    placeholder="Filter…"
                    className={`${inputClass} mb-2`}
                    value={filter}
                    onChange={(event) => setFilter(event.target.value)}
                  />
                )}
                <ul className="divide-y divide-line rounded-md border border-line">
                  {shown.map((friend) =>
                    editing === friend.id ? (
                      <FriendNameEditor
                        key={friend.id}
                        friend={friend}
                        onDone={() => setEditing(null)}
                        onSaved={refresh}
                      />
                    ) : (
                      <li
                        key={friend.id}
                        className="flex items-center justify-between gap-3 px-3 py-2"
                      >
                        <span className="min-w-0">
                          <span className="flex min-w-0 flex-wrap items-center gap-2">
                            <span className="min-w-0 break-all font-bold text-ink">
                              {friendDisplayName(friend) ?? friend.email}
                            </span>
                            {friend.unsubscribedAt && <Badge>Unsubscribed</Badge>}
                          </span>
                          {friendDisplayName(friend) && (
                            <span className="block break-all text-sm text-ink-muted">
                              {friend.email}
                            </span>
                          )}
                        </span>
                        <span className="flex shrink-0 sm:gap-1">
                          <Button
                            variant="ghost"
                            className="px-2! sm:px-4!"
                            aria-label={`Edit the name for ${friend.email}`}
                            onClick={() => {
                              setResult(null);
                              setError(null);
                              setEditing(friend.id);
                            }}
                          >
                            Edit
                          </Button>
                          {/* An unsubscribed address stays, as the record that they asked. */}
                          {!friend.unsubscribedAt && (
                            <Button
                              variant="ghost"
                              className="px-2! sm:px-4!"
                              aria-label={`Remove ${friend.email}`}
                              disabled={remove.isPending}
                              onClick={() => remove.mutate(friend.id)}
                            >
                              Remove
                            </Button>
                          )}
                        </span>
                      </li>
                    )
                  )}
                  {shown.length === 0 && (
                    <li className="px-3 py-2 text-sm text-ink-muted">No address matches.</li>
                  )}
                </ul>
              </>
            )}
          </div>
        </div>
      )}
    </section>
  );
}

/** One row of the list, opened to change the name that goes with the address. */
function FriendNameEditor({
  friend,
  onDone,
  onSaved,
}: {
  friend: FriendEmailDto;
  onDone: () => void;
  onSaved: () => Promise<void>;
}) {
  const [firstName, setFirstName] = useState(friend.firstName ?? "");
  const [lastName, setLastName] = useState(friend.lastName ?? "");
  const save = useMutation({
    mutationFn: () =>
      api<FriendEmailDto>(`/organizations/current/friend-emails/${friend.id}`, {
        method: "PATCH",
        body: { firstName, lastName },
      }),
    onSuccess: async () => {
      await onSaved();
      onDone();
    },
  });

  return (
    <li className="px-3 py-3">
      <form
        className="grid gap-2 sm:grid-cols-[1fr_1fr_auto] sm:items-end"
        onSubmit={(event) => {
          event.preventDefault();
          save.mutate();
        }}
      >
        <p className="break-all text-sm text-ink-muted sm:col-span-3">{friend.email}</p>
        <Field label="First name" className="min-w-0">
          <input
            className={inputClass}
            value={firstName}
            autoFocus
            onChange={(event) => setFirstName(event.target.value)}
          />
        </Field>
        <Field label="Last name" className="min-w-0">
          <input
            className={inputClass}
            value={lastName}
            onChange={(event) => setLastName(event.target.value)}
          />
        </Field>
        <span className="flex gap-2">
          <Button type="submit" disabled={save.isPending}>
            {save.isPending ? "Saving…" : "Save"}
          </Button>
          <Button variant="ghost" onClick={onDone}>
            Cancel
          </Button>
        </span>
        {save.error && (
          <p role="alert" className="font-bold text-primary sm:col-span-3">
            {save.error.message}
          </p>
        )}
      </form>
    </li>
  );
}

/** What adding did to each address, in one status line plus any it could not read. */
function AddResult({ result }: { result: FriendEmailsAddResultDto }) {
  const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
  const parts = [
    result.added.length > 0 && `Added ${count(result.added.length, "address", "addresses")}.`,
    result.alreadyOnList.length > 0 &&
      `${count(result.alreadyOnList.length, "was", "were")} already on the list.`,
    result.unsubscribed.length > 0 &&
      `${result.unsubscribed.join(", ")} unsubscribed themselves, so ${result.unsubscribed.length === 1 ? "it was" : "they were"} left off.`,
  ].filter(Boolean);
  return (
    <div className="mt-3 space-y-1 text-sm">
      {parts.length > 0 && (
        <p role="status" className="text-ink-muted">
          {parts.join(" ")}
        </p>
      )}
      {result.invalid.length > 0 && (
        <p role="alert" className="font-bold text-primary">
          Not an email address: {result.invalid.join(", ")}
        </p>
      )}
    </div>
  );
}

function AddChurchModal({
  onClose,
  onCreated,
}: {
  onClose: () => void;
  onCreated: (created: OrganizationDto) => Promise<void>;
}) {
  const [name, setName] = useState("");
  const [slug, setSlug] = useState("");
  const [slugEdited, setSlugEdited] = useState(false);
  const [mapViewEnabled, setMapViewEnabled] = useState(false);
  const [address, setAddress] = useState(() => addressFormFrom(null));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  return (
    <Modal title="Add a church" onClose={onClose}>
      <form
        className="space-y-4"
        onSubmit={async (event) => {
          event.preventDefault();
          setBusy(true);
          setError(null);
          try {
            const created = await api<OrganizationDto>("/organizations", {
              method: "POST",
              body: { name, slug, mapViewEnabled, ...address },
              withOrg: false,
            });
            await onCreated(created);
          } catch (err) {
            setError(err instanceof Error ? err.message : "Could not add that church");
          } finally {
            setBusy(false);
          }
        }}
      >
        <Field label="Name">
          <input
            className={inputClass}
            required
            value={name}
            onChange={(event) => {
              setName(event.target.value);
              // Derive the short name until someone edits it themselves.
              if (!slugEdited) {
                setSlug(
                  event.target.value
                    .toLowerCase()
                    .replace(/[^a-z0-9]+/g, "-")
                    .replace(/^-+|-+$/g, "")
                    .slice(0, 60)
                );
              }
            }}
          />
        </Field>

        <Field label="Short name" hint="Lowercase letters, numbers and hyphens.">
          <input
            className={inputClass}
            required
            value={slug}
            onChange={(event) => {
              setSlugEdited(true);
              setSlug(event.target.value);
            }}
          />
        </Field>

        <fieldset className="rounded-lg border border-line p-4">
          <legend className="px-1 font-bold text-ink">Church address</legend>
          <p className="mb-3 text-sm text-ink-muted">{ADDRESS_HELP}</p>
          <ChurchAddressFields value={address} onChange={setAddress} />
        </fieldset>

        <fieldset className="rounded-lg border border-line p-4">
          <legend className="px-1 font-bold text-ink">Map View</legend>
          <MapViewToggle checked={mapViewEnabled} onChange={setMapViewEnabled} wasEnabled={null} />
        </fieldset>

        {error && (
          <p role="alert" className="font-bold text-primary">
            {error}
          </p>
        )}

        <div className="flex flex-col gap-2 sm:flex-row">
          <Button type="submit" disabled={busy}>
            {busy ? "Adding…" : "Add church"}
          </Button>
          <Button variant="ghost" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
        </div>
      </form>
    </Modal>
  );
}
