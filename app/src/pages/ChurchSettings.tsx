import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { OrganizationAddressDto, OrganizationDto } from "@shared";
import { api } from "../lib/api";
import { qk } from "../lib/queryKeys";
import { useMe } from "../context/MeContext";
import { AddressAutocomplete } from "../components/AddressAutocomplete";
import {
  Badge,
  Button,
  ErrorNotice,
  Field,
  Modal,
  PageHeading,
  Select,
  Spinner,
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
 * The route is guarded in App.tsx; the API refuses anyone else regardless.
 */
export function ChurchSettings() {
  const { me, isSuperAdmin, organizationId, switchOrganization, reload: reloadMe } = useMe();
  const queryClient = useQueryClient();
  const [adding, setAdding] = useState(false);
  const churchName = me?.organization?.name ?? null;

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
      />

      {isSuperAdmin && me && (
        <div className="mb-4 flex flex-col gap-3 sm:flex-row sm:items-end">
          <Field label="Church" className="min-w-0 sm:flex-1">
            <Select
              aria-label="Church"
              value={organizationId ?? ""}
              placeholder="Choose a church…"
              onChange={(value) => void switchOrganization(value)}
              options={me.availableOrganizations.map((org) => ({
                value: org.id,
                label: org.name,
              }))}
            />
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

      <SaveRow pending={save.isPending} label="Save church settings" error={error} saved={saved} />
    </form>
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
