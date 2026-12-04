import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type {
  GroupEventRsvpDto,
  GroupPostDto,
  GroupRsvpResponse,
  HouseholdMemberDto,
  PublicEventRsvpDto,
} from "@shared";
import { api } from "../lib/api";
import { qk } from "../lib/queryKeys";
import { useMe } from "../context/MeContext";
import { Modal, Select, type SelectOption } from "./ui";
import { PersonPicker, type PickedPerson } from "./PersonPicker";

/**
 * Answering for somebody else -- an RSVP or a sign-up entry made for a member
 * of your family, or, for an event's or sign-up's organizer and for admins,
 * for anyone in the parish. The server decides who may (resolveAnswerFor);
 * this only offers what it said: `household` and `canRsvpForAnyone` /
 * `canManage` on the post.
 */

type EventDto = NonNullable<GroupPostDto["event"]>;

const RESPONSE_LABEL: Record<GroupRsvpResponse, string> = {
  YES: "Going",
  MAYBE: "Maybe",
  NO: "Not going",
};

function initialsOf(name: string): string {
  const words = name.trim().split(/\s+/);
  return [words[0]?.[0], words.length > 1 ? words[words.length - 1]?.[0] : undefined]
    .filter(Boolean)
    .join("")
    .toUpperCase();
}

/** A small round face: the photo, or initials on a warm tint. */
export function MiniAvatar({
  name,
  thumbUrl,
  size = "sm",
}: {
  name: string;
  thumbUrl: string | null;
  size?: "xs" | "sm";
}) {
  const box = size === "xs" ? "size-6 text-[10px]" : "size-8 text-xs";
  return thumbUrl ? (
    <img
      src={thumbUrl}
      alt=""
      className={`${box} shrink-0 rounded-full border border-line object-cover`}
    />
  ) : (
    <span
      aria-hidden="true"
      className={`${box} inline-flex shrink-0 items-center justify-center rounded-full bg-accent-light/60 font-bold text-ink`}
    >
      {initialsOf(name)}
    </span>
  );
}

/** The mark on a face that says how they answered. */
function StatusDot({ response }: { response: GroupRsvpResponse | null }) {
  const base =
    "absolute -right-1 -bottom-1 inline-flex size-4 items-center justify-center rounded-full border-2 border-surface text-[9px] font-bold leading-none";
  if (response === "YES")
    return (
      <span aria-hidden="true" className={`${base} bg-primary text-white`}>
        ✓
      </span>
    );
  if (response === "MAYBE")
    return (
      <span aria-hidden="true" className={`${base} bg-accent text-white`}>
        ?
      </span>
    );
  if (response === "NO")
    return (
      <span aria-hidden="true" className={`${base} bg-ink-muted text-white`}>
        ✕
      </span>
    );
  return null;
}

const RSVP_OPTIONS: SelectOption<GroupRsvpResponse | "">[] = [
  { value: "", label: "No answer" },
  { value: "YES", label: RESPONSE_LABEL.YES },
  { value: "MAYBE", label: RESPONSE_LABEL.MAYBE },
  { value: "NO", label: RESPONSE_LABEL.NO },
];

/**
 * Going / Maybe / Not going as a dropdown, narrow enough to leave a row's name
 * room on a phone. "No answer" takes an answer back.
 */
function CompactRsvp({
  value,
  busy,
  name,
  onChange,
}: {
  value: GroupRsvpResponse | null;
  busy: boolean;
  name: string;
  onChange: (response: GroupRsvpResponse | null) => void;
}) {
  return (
    <Select
      compact
      aria-label={`RSVP for ${name}`}
      value={value ?? ""}
      options={RSVP_OPTIONS}
      disabled={busy}
      onChange={(next) => onChange(next === "" ? null : next)}
      className="shrink-0 text-sm font-bold"
    />
  );
}

/**
 * The most faces the family strip shows: as many as fit a phone's feed card
 * (small faces) or an event page (full-size ones). Beyond it, the last place
 * becomes "+N".
 */
const MAX_FACES = 7;

/** Most guests one RSVP may bring, as groupRsvpSchema allows. */
const MAX_GUESTS = 50;

/**
 * How many guests someone who is going brings -- the same − n + as your own
 * "My guests", on a line of its own under their answer.
 */
function GuestStepper({
  name,
  value,
  busy,
  onChange,
}: {
  name: string;
  value: number;
  busy: boolean;
  onChange: (guests: number) => void;
}) {
  const step =
    "inline-flex size-8 items-center justify-center text-base font-bold text-ink transition hover:bg-surface-muted disabled:text-ink-muted/50";
  return (
    <div className="flex w-full items-center justify-end gap-2 text-sm text-ink-muted">
      <span>Guests</span>
      <div
        role="group"
        aria-label={`Guests for ${name}`}
        className="inline-flex items-center overflow-hidden rounded-full border border-line bg-surface"
      >
        <button
          type="button"
          aria-label={`Fewer guests for ${name}`}
          disabled={busy || value <= 0}
          onClick={() => onChange(value - 1)}
          className={step}
        >
          −
        </button>
        <span aria-live="polite" className="min-w-6 text-center font-bold tabular-nums text-ink">
          {value}
        </span>
        <button
          type="button"
          aria-label={`More guests for ${name}`}
          disabled={busy || value >= MAX_GUESTS}
          onClick={() => onChange(value + 1)}
          className={step}
        >
          +
        </button>
      </div>
    </div>
  );
}

/**
 * Under the event's own RSVP control: your family as a row of faces, each
 * marked with how they answered, and the way in to answer for them -- or, for
 * the organizer, for anyone. Nothing at all for somebody with neither.
 */
export function HouseholdRsvpStrip({
  event,
  groupId,
  postId,
  onChanged,
  large = false,
  compact = false,
}: {
  event: EventDto;
  groupId: string;
  postId: string;
  onChanged: () => Promise<unknown>;
  large?: boolean;
  /**
   * A feed card's version: no box, just small faces and the way in as a link,
   * so a list of events is not a list of family strips.
   */
  compact?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const household = event.household ?? [];
  if (household.length === 0 && !event.canRsvpForAnyone) return null;

  const answered = household.filter((h) => h.rsvp).length;
  // A feed card is narrow: a big family's faces shrink to stay on one line
  // there. Past MAX_FACES the last place says how many more instead -- the row
  // never wraps, and the button's label still names everyone.
  const smallFaces = !large && household.length > 5;
  const shown = household.length > MAX_FACES ? household.slice(0, MAX_FACES - 1) : household;
  const hidden = household.slice(shown.length);
  const action =
    household.length === 0
      ? "RSVP for someone else"
      : event.canRsvpForAnyone
        ? "RSVP for others"
        : "RSVP for family";

  const summary = household
    .map((h) => `${h.name}: ${h.rsvp ? RESPONSE_LABEL[h.rsvp.response] : "no answer yet"}`)
    .join(", ");

  const modal = open && (
    <RsvpForOthersModal
      event={event}
      groupId={groupId}
      postId={postId}
      onChanged={onChanged}
      onClose={() => setOpen(false)}
    />
  );

  if (compact) {
    const compactFaces = household.slice(0, 4);
    return (
      <>
        <button
          type="button"
          onClick={() => setOpen(true)}
          aria-label={household.length > 0 ? `${action}. ${summary}` : action}
          className="group inline-flex max-w-full items-center gap-2 rounded-md text-sm font-bold text-accent focus-visible:outline-2 focus-visible:outline-accent"
        >
          {compactFaces.length > 0 && (
            <span aria-hidden="true" className="flex shrink-0 -space-x-1.5">
              {compactFaces.map((h) => (
                <span
                  key={h.personId}
                  className={`relative rounded-full ring-2 ring-surface ${h.rsvp ? "" : "opacity-55 grayscale"}`}
                >
                  <MiniAvatar name={h.name} thumbUrl={h.thumbUrl} size="xs" />
                </span>
              ))}
            </span>
          )}
          <span className="truncate group-hover:underline">{action}</span>
          <svg aria-hidden="true" viewBox="0 0 20 20" className="h-4 w-4 shrink-0 fill-current">
            <path d="M7.3 4.3a1 1 0 0 1 1.4 0l5 5a1 1 0 0 1 0 1.4l-5 5a1 1 0 0 1-1.4-1.4L11.6 10 7.3 5.7a1 1 0 0 1 0-1.4Z" />
          </svg>
        </button>
        {modal}
      </>
    );
  }

  // One quiet row: the family's faces, each marked with their answer, and the
  // way in. The whole row is the button -- there is only one thing to do here.
  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        aria-label={household.length > 0 ? `${action}. ${summary}` : action}
        className={`group flex w-full flex-wrap items-center gap-x-3 gap-y-1.5 rounded-xl border border-line bg-surface px-3 py-2 text-left transition hover:border-accent/60 hover:shadow-sm focus-visible:outline-2 focus-visible:outline-accent ${
          large ? "text-base" : "text-sm"
        }`}
      >
        {household.length > 0 ? (
          <>
            <span aria-hidden="true" className="flex shrink-0 items-center gap-1.5">
              {shown.map((h) => (
                <span
                  key={h.personId}
                  title={`${h.name} · ${h.rsvp ? RESPONSE_LABEL[h.rsvp.response] : "No answer yet"}`}
                  className={`relative rounded-full transition ${h.rsvp ? "" : "opacity-55 grayscale"}`}
                >
                  <MiniAvatar name={h.name} thumbUrl={h.thumbUrl} size={smallFaces ? "xs" : "sm"} />
                  <StatusDot response={h.rsvp?.response ?? null} />
                </span>
              ))}
              {hidden.length > 0 && (
                <span
                  title={hidden.map((h) => h.name).join(", ")}
                  className={`${
                    smallFaces ? "size-6 text-[10px]" : "size-8 text-xs"
                  } inline-flex shrink-0 items-center justify-center rounded-full bg-surface-muted font-bold text-ink-muted`}
                >
                  +{hidden.length}
                </span>
              )}
            </span>
            <span className="min-w-0 text-ink-muted">
              {answered === 0
                ? "No answers yet"
                : answered === household.length
                  ? "All answered"
                  : `${answered} of ${household.length} answered`}
            </span>
          </>
        ) : (
          <span
            aria-hidden="true"
            className="inline-flex size-8 items-center justify-center rounded-full border-2 border-dashed border-accent/60 text-lg leading-none text-accent"
          >
            +
          </span>
        )}
        <span className="ml-auto inline-flex items-center gap-1 font-bold text-accent group-hover:underline">
          {action}
          <svg aria-hidden="true" viewBox="0 0 20 20" className="h-4 w-4 fill-current">
            <path d="M7.3 4.3a1 1 0 0 1 1.4 0l5 5a1 1 0 0 1 0 1.4l-5 5a1 1 0 0 1-1.4-1.4L11.6 10 7.3 5.7a1 1 0 0 1 0-1.4Z" />
          </svg>
        </span>
      </button>
      {modal}
    </>
  );
}

interface Row {
  personId: string;
  name: string;
  thumbUrl: string | null;
  rsvp: { response: GroupRsvpResponse; guestCount: number } | null;
  respondedByName?: string | null;
}

/**
 * One list of people, each with their own Going / Maybe / Not going. Family
 * first; then, for the organizer, a search that adds anyone in the parish to
 * the list, beneath the people they have already answered for.
 */
export function RsvpForOthersModal({
  event,
  groupId,
  postId,
  onChanged,
  onClose,
}: {
  event: EventDto;
  groupId: string;
  postId: string;
  onChanged: () => Promise<unknown>;
  onClose: () => void;
}) {
  const { organizationId, me } = useMe();
  const queryClient = useQueryClient();
  const household = event.household ?? [];
  const [picked, setPicked] = useState<PickedPerson[]>([]);
  const [search, setSearch] = useState<PickedPerson | null>(null);
  const [pending, setPending] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  // The roster tells the organizer what someone outside the family already said.
  const roster = useQuery({
    queryKey: qk.groupPostRsvps(organizationId, groupId, postId),
    enabled: event.canRsvpForAnyone,
    queryFn: ({ signal }) =>
      api<{
        rsvps: GroupEventRsvpDto[];
        publicRsvps: PublicEventRsvpDto[];
        canManagePublicRsvps: boolean;
      }>(`/groups/${groupId}/posts/${postId}/rsvps`, { signal }),
  });
  const byPerson = new Map((roster.data?.rsvps ?? []).map((r) => [r.personId, r]));

  const answer = useMutation({
    mutationFn: ({
      row,
      response,
      guests,
    }: {
      row: Row;
      response: GroupRsvpResponse | null;
      /** A new guest count; otherwise whatever they already had. */
      guests?: number;
    }) =>
      response === null
        ? api(`/groups/${groupId}/posts/${postId}/rsvp`, {
            method: "DELETE",
            query: { personId: row.personId },
          })
        : api(`/groups/${groupId}/posts/${postId}/rsvp`, {
            method: "PUT",
            body: {
              response,
              guestCount: response === "YES" ? (guests ?? row.rsvp?.guestCount ?? 0) : 0,
              personId: row.personId,
            },
          }),
    onMutate: ({ row }) => {
      setPending(row.personId);
      setError(null);
    },
    onError: (err) => setError(err instanceof Error ? err.message : "That didn't save"),
    onSettled: async () => {
      setPending(null);
      await Promise.all([
        onChanged(),
        queryClient.invalidateQueries({
          queryKey: qk.groupPostRsvps(organizationId, groupId, postId),
        }),
      ]);
    },
  });

  const familyIds = new Set(household.map((h) => h.personId));
  const selfId = me?.person?.id ?? null;
  const familyRows: Row[] = household.map((h) => ({ ...h }));
  // Everyone the organizer has already answered for, then whoever they just looked up.
  const othersById = new Map<string, Row>();
  for (const r of roster.data?.rsvps ?? []) {
    if (familyIds.has(r.personId) || r.personId === selfId || !r.respondedByName) continue;
    othersById.set(r.personId, {
      personId: r.personId,
      name: r.name,
      thumbUrl: r.thumbUrl,
      rsvp: { response: r.response, guestCount: r.guestCount },
      respondedByName: r.respondedByName,
    });
  }
  for (const p of picked) {
    if (familyIds.has(p.id) || othersById.has(p.id)) continue;
    const existing = byPerson.get(p.id);
    othersById.set(p.id, {
      personId: p.id,
      name: p.name,
      thumbUrl: existing?.thumbUrl ?? null,
      rsvp: existing ? { response: existing.response, guestCount: existing.guestCount } : null,
      respondedByName: existing?.respondedByName ?? null,
    });
  }
  const otherRows = [...othersById.values()];

  const rowView = (row: Row) => {
    // The dropdown says how they answered; this line only adds what it can't.
    const extras = [
      row.rsvp && row.rsvp.guestCount > 0
        ? `+${row.rsvp.guestCount} guest${row.rsvp.guestCount === 1 ? "" : "s"}`
        : null,
      row.rsvp && row.respondedByName ? `by ${row.respondedByName}` : null,
    ]
      .filter(Boolean)
      .join(" · ");
    return (
      <li key={row.personId} className="flex flex-col gap-y-2 py-3">
        <div className="flex items-center gap-x-3">
          <span className="relative shrink-0">
            <MiniAvatar name={row.name} thumbUrl={row.thumbUrl} />
            <StatusDot response={row.rsvp?.response ?? null} />
          </span>
          <span className="min-w-0 flex-1">
            <span className="block truncate font-bold text-ink">{row.name}</span>
            {extras && <span className="block truncate text-xs text-ink-muted">{extras}</span>}
          </span>
          <CompactRsvp
            name={row.name}
            value={row.rsvp?.response ?? null}
            busy={pending === row.personId}
            onChange={(response) => answer.mutate({ row, response })}
          />
        </div>
        {row.rsvp?.response === "YES" && (
          <GuestStepper
            name={row.name}
            value={row.rsvp.guestCount}
            busy={pending === row.personId}
            onChange={(guests) => answer.mutate({ row, response: "YES", guests })}
          />
        )}
      </li>
    );
  };

  return (
    <Modal
      title={event.canRsvpForAnyone ? "RSVP for others" : "RSVP for your family"}
      onClose={onClose}
    >
      <div className="space-y-5">
        <p className="text-sm text-ink-muted">
          Answer for <strong className="text-ink">{event.title}</strong>. The list of who's coming
          shows that you answered for them.
        </p>

        {familyRows.length > 0 && (
          <section aria-label="Your family">
            <h3 className="text-xs font-bold uppercase tracking-wide text-ink-muted">
              Your family
            </h3>
            <ul className="divide-y divide-line">{familyRows.map(rowView)}</ul>
          </section>
        )}

        {event.canRsvpForAnyone && (
          <section aria-label="Anyone in the parish" className="space-y-2">
            <h3 className="text-xs font-bold uppercase tracking-wide text-ink-muted">
              Anyone in the parish
            </h3>
            <PersonPicker
              label="Add someone"
              hint="You can RSVP for anyone in the parish here."
              value={search}
              excludePersonId={selfId ?? undefined}
              onChange={(person) => {
                if (person)
                  setPicked((list) => [person, ...list.filter((p) => p.id !== person.id)]);
                // Clears the field, ready for the next name.
                setSearch(null);
              }}
            />
            {otherRows.length > 0 && (
              <ul className="divide-y divide-line">{otherRows.map(rowView)}</ul>
            )}
          </section>
        )}

        {error && (
          <p role="alert" className="text-sm font-bold text-primary">
            {error}
          </p>
        )}
      </div>
    </Modal>
  );
}

// ---------------------------------------------------------------------------
// Sign-ups: whom an entry is for
// ---------------------------------------------------------------------------

export type WhoChoice = { personId: string | null; name: string } | null;

/**
 * "Who's this for?" at the top of a sign-up ticket: you, each of your family
 * as a chip, and -- for the organizer -- a search for anyone. People already
 * in the slot are shown but can't be picked twice. `personId` null is you.
 */
export function WhoPicker({
  selfPersonId,
  household,
  canPickAnyone,
  takenPersonIds,
  value,
  onChange,
}: {
  selfPersonId: string | null;
  household: HouseholdMemberDto[];
  canPickAnyone: boolean;
  takenPersonIds: Set<string>;
  value: WhoChoice;
  onChange: (choice: WhoChoice) => void;
}) {
  const [searching, setSearching] = useState(false);
  const chips: {
    personId: string | null;
    name: string;
    thumbUrl: string | null;
    taken: boolean;
  }[] = [];
  if (selfPersonId)
    chips.push({
      personId: null,
      name: "Me",
      thumbUrl: null,
      taken: takenPersonIds.has(selfPersonId),
    });
  for (const h of household)
    chips.push({
      personId: h.personId,
      name: h.name.split(/\s+/)[0] ?? h.name,
      thumbUrl: h.thumbUrl,
      taken: takenPersonIds.has(h.personId),
    });
  const pickedOther =
    value !== null &&
    value.personId !== null &&
    !household.some((h) => h.personId === value.personId);

  const chip = (active: boolean, disabled = false) =>
    `inline-flex items-center gap-1.5 rounded-full border py-1 pl-1 pr-3 text-sm font-bold transition disabled:cursor-not-allowed disabled:opacity-45 ${
      active
        ? "border-primary bg-primary text-white shadow-sm"
        : disabled
          ? "border-line text-ink-muted"
          : "border-line bg-surface text-ink hover:border-accent"
    }`;

  return (
    <div className="space-y-2">
      <p id="who-label" className="text-sm font-bold text-ink">
        Who's this for?
      </p>
      <div role="radiogroup" aria-labelledby="who-label" className="flex flex-wrap gap-2">
        {chips.map((c) => {
          const active = !searching && !pickedOther && value?.personId === c.personId;
          return (
            <button
              key={c.personId ?? "me"}
              type="button"
              role="radio"
              aria-checked={active}
              disabled={c.taken}
              title={c.taken ? "Already signed up here" : undefined}
              onClick={() => {
                setSearching(false);
                onChange({ personId: c.personId, name: c.name });
              }}
              className={chip(active, c.taken)}
            >
              {c.personId === null ? (
                <span
                  aria-hidden="true"
                  className={`inline-flex size-6 items-center justify-center rounded-full text-[10px] ${
                    active ? "bg-white/25" : "bg-primary/10 text-primary"
                  }`}
                >
                  ★
                </span>
              ) : (
                <MiniAvatar name={c.name} thumbUrl={c.thumbUrl} size="xs" />
              )}
              {c.name}
              {c.taken && <span className="font-normal">· signed up</span>}
            </button>
          );
        })}
        {canPickAnyone && (
          <button
            type="button"
            role="radio"
            aria-checked={searching || pickedOther}
            onClick={() => {
              setSearching(true);
              onChange(null);
            }}
            className={`${chip(searching || pickedOther)} !pl-3`}
          >
            {pickedOther ? value!.name : "Someone else…"}
          </button>
        )}
      </div>
      {canPickAnyone && searching && (
        <PersonPicker
          label="Find someone in the parish"
          value={null}
          excludePersonId={selfPersonId ?? undefined}
          onChange={(person) => {
            if (!person) return;
            setSearching(false);
            onChange({ personId: person.id, name: person.name });
          }}
        />
      )}
    </div>
  );
}
