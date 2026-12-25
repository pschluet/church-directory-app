import { useState } from "react";
import type { ReactNode } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import {
  LOADING_SCREEN_ANIMATIONS,
  LOADING_SCREEN_ANIMATION_LABELS,
  LOADING_SCREEN_ARTWORKS,
  LOADING_SCREEN_ARTWORK_LABELS,
  LOADING_SCREEN_BACKGROUNDS,
  LOADING_SCREEN_BACKGROUND_LABELS,
  LOADING_SCREEN_EXITS,
  LOADING_SCREEN_EXIT_LABELS,
  LOADING_SCREEN_GREETING_MAX,
  LOADING_SCREEN_NAME_MAX,
  LOADING_SCREEN_PRESETS,
  LOADING_SCREEN_PRESET_KEYS,
  LOADING_SCREEN_SECONDS_MAX,
  loadingScreenSecondsLabel,
  loadingScreenWriteSchema,
  type LoadingScreenDesign,
  type LoadingScreenSelection,
  type LoadingScreenTiming,
  type LoadingScreensDto,
  type SavedLoadingScreenDto,
} from "@shared";
import { api } from "../lib/api";
import { qk } from "../lib/queryKeys";
import { useMe } from "../context/MeContext";
import { LoadingScreenRun } from "./LaunchScreen";
import { LoadingScreen, LoadingScreenPreview } from "./LoadingScreen";
import { PlusIcon } from "./navIcons";
import { Badge, Button, ConfirmDialog, Field, Modal, Select, inputClass } from "./ui";
import { usePhotoPicker } from "./usePhotoPicker";

/** What the editor is working on. No `id` until it has been saved once. */
type Draft = LoadingScreenDesign & { id: string | null; name: string; photoKey: string | null };

const BLANK: Draft = {
  id: null,
  name: "",
  photoKey: null,
  artwork: "IMAGE",
  imageUrl: null,
  greeting: "",
  animation: "FADE",
  background: "NIGHT",
};

const DURATIONS = Array.from({ length: LOADING_SCREEN_SECONDS_MAX + 1 }, (_, seconds) => ({
  value: String(seconds),
  label: loadingScreenSecondsLabel(seconds),
}));

function options<T extends string>(values: readonly T[], labels: Record<T, string>) {
  return values.map((value) => ({ value, label: labels[value] }));
}

function sameSelection(a: LoadingScreenSelection, b: LoadingScreenSelection): boolean {
  if (a.kind === "PRESET" && b.kind === "PRESET") return a.preset === b.preset;
  if (a.kind === "CUSTOM" && b.kind === "CUSTOM") return a.id === b.id;
  return a.kind === b.kind;
}

/** After any change: the lists here, and `/me`, which is what members' apps read. */
function useRefresh(): () => Promise<void> {
  const queryClient = useQueryClient();
  const { organizationId, reload } = useMe();
  return async () => {
    await queryClient.invalidateQueries({ queryKey: qk.loadingScreens(organizationId) });
    await reload();
  };
}

/**
 * Choosing the church's loading screen: a gallery of the standard ones and the
 * church's own, and an editor for making or changing one. Saves as it goes.
 */
export function LoadingScreenModal({
  data,
  onClose,
}: {
  data: LoadingScreensDto;
  onClose: () => void;
}) {
  const [draft, setDraft] = useState<Draft | null>(null);
  return draft ? (
    <Editor
      initial={draft}
      inUse={sameSelection(data.selection, { kind: "CUSTOM", id: draft.id ?? "" })}
      onDone={() => setDraft(null)}
    />
  ) : (
    <Gallery data={data} onEdit={setDraft} onClose={onClose} />
  );
}

function Gallery({
  data,
  onEdit,
  onClose,
}: {
  data: LoadingScreensDto;
  onEdit: (draft: Draft) => void;
  onClose: () => void;
}) {
  const refresh = useRefresh();
  const [error, setError] = useState<string | null>(null);
  const [playing, setPlaying] = useState(false);
  const [deleting, setDeleting] = useState<SavedLoadingScreenDto | null>(null);

  const choose = useMutation({
    mutationFn: (selection: LoadingScreenSelection) =>
      api("/organizations/current/loading-screen", { method: "PUT", body: selection }),
    onMutate: () => setError(null),
    onSuccess: refresh,
    onError: (err: Error) => setError(err.message),
  });
  const setTiming = useMutation({
    mutationFn: (timing: LoadingScreenTiming) =>
      api("/organizations/current/loading-screen-timing", { method: "PUT", body: timing }),
    onMutate: () => setError(null),
    onSuccess: refresh,
    onError: (err: Error) => setError(err.message),
  });
  // What was just picked shows at once, rather than when the save comes back.
  const { seconds, exit } = { ...data, ...(setTiming.isPending ? setTiming.variables : {}) };
  const { selection } = data;
  /** The one in use; null for the plain spinner, which has no timing to set. */
  const active =
    selection.kind === "PRESET"
      ? LOADING_SCREEN_PRESETS[selection.preset]
      : selection.kind === "CUSTOM"
        ? (data.screens.find((screen) => screen.id === selection.id) ?? null)
        : null;
  const remove = useMutation({
    mutationFn: (id: string) =>
      api(`/organizations/current/loading-screens/${id}`, { method: "DELETE" }),
    onMutate: () => setError(null),
    onSuccess: refresh,
    onError: (err: Error) => setError(err.message),
    onSettled: () => setDeleting(null),
  });
  const busy = choose.isPending || remove.isPending || setTiming.isPending;

  const card = (
    name: string,
    selection: LoadingScreenSelection,
    preview: ReactNode,
    actions?: ReactNode
  ) => {
    const inUse = sameSelection(data.selection, selection);
    return (
      <li
        key={selection.kind === "CUSTOM" ? selection.id : name}
        aria-label={name}
        className={`flex flex-col overflow-hidden rounded-lg border bg-surface ${
          inUse ? "border-primary ring-1 ring-primary" : "border-line"
        }`}
      >
        <div className="aspect-[4/3]">{preview}</div>
        <div className="flex flex-1 flex-col p-3">
          <div className="flex min-h-6 items-start justify-between gap-2">
            <h3 className="min-w-0 break-words font-bold text-ink">{name}</h3>
            {inUse && <Badge tone="primary">In use</Badge>}
          </div>
          <div className="mt-auto flex flex-wrap items-center gap-x-1 pt-2">
            {!inUse && (
              <Button
                variant="secondary"
                className="mr-1"
                disabled={busy}
                aria-label={`Use ${name}`}
                onClick={() => choose.mutate(selection)}
              >
                Use
              </Button>
            )}
            {actions}
          </div>
        </div>
      </li>
    );
  };
  const action = (label: string, name: string, onClick: () => void) => (
    <Button
      variant="ghost"
      className="px-2"
      disabled={busy}
      aria-label={`${label} ${name}`}
      onClick={onClick}
    >
      {label}
    </Button>
  );

  return (
    <Modal wide title="Loading screen" onClose={onClose} dismissable={!deleting && !playing}>
      <p className="text-ink-muted">
        What everyone in your church sees while the app opens. After you change it, people see the
        new one the second time they open the app.
      </p>
      <div className="mt-4 grid gap-3 sm:grid-cols-[1fr_1fr_auto] sm:items-end">
        <Field label="Show it for">
          <Select
            aria-label="Show it for"
            disabled={busy || !active}
            value={active ? String(seconds) : "0"}
            onChange={(value) => setTiming.mutate({ seconds: Number(value) })}
            options={DURATIONS}
          />
        </Field>
        <Field label="Ending animation">
          <Select
            aria-label="Ending animation"
            disabled={busy || !active}
            value={active ? exit : "NONE"}
            onChange={(value) => setTiming.mutate({ exit: value })}
            options={options(LOADING_SCREEN_EXITS, LOADING_SCREEN_EXIT_LABELS)}
          />
        </Field>
        <Button variant="secondary" disabled={busy || !active} onClick={() => setPlaying(true)}>
          Preview
        </Button>
      </div>
      <p className="mt-1 text-sm text-ink-muted">
        {active
          ? "These apply to whichever screen is in use. Anyone can tap to skip it."
          : "The default goes as soon as the app is ready. Choose another screen to set these."}
      </p>
      {error && (
        <p role="alert" className="mt-3 font-bold text-primary">
          {error}
        </p>
      )}

      <ul className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {card(
          "Default",
          { kind: "DEFAULT" },
          <div className="flex h-full items-center justify-center gap-2 border-b border-line text-sm text-ink-muted">
            <span className="h-4 w-4 rounded-full border-2 border-line border-t-primary" />
            Loading your directory…
          </div>
        )}
        {LOADING_SCREEN_PRESET_KEYS.map((preset) => {
          const design = LOADING_SCREEN_PRESETS[preset];
          return card(
            design.name,
            { kind: "PRESET", preset },
            <LoadingScreen design={design} still />,
            action("Customize", design.name, () =>
              onEdit({ ...design, id: null, photoKey: null, name: `Our ${design.name}` })
            )
          );
        })}
        {data.screens.map((screen) =>
          card(
            screen.name,
            { kind: "CUSTOM", id: screen.id },
            <LoadingScreen design={screen} still />,
            <>
              {action("Edit", screen.name, () => onEdit(screen))}
              {action("Delete", screen.name, () => setDeleting(screen))}
            </>
          )
        )}
        <li className="min-h-40">
          <button
            type="button"
            onClick={() => onEdit(BLANK)}
            className="flex h-full w-full flex-col items-center justify-center gap-2 rounded-lg border border-dashed border-line bg-surface-muted p-4 font-bold text-primary transition hover:border-primary"
          >
            <PlusIcon />
            Create your own
          </button>
        </li>
      </ul>

      {playing && active && (
        <LoadingScreenRun design={{ ...active, seconds, exit }} onGone={() => setPlaying(false)} />
      )}
      {deleting && (
        <ConfirmDialog
          title={`Delete “${deleting.name}”?`}
          confirmLabel="Delete"
          busy={remove.isPending}
          onConfirm={() => remove.mutate(deleting.id)}
          onClose={() => setDeleting(null)}
        >
          {sameSelection(data.selection, { kind: "CUSTOM", id: deleting.id })
            ? "Your church is using this one, so everyone will go back to the default loading screen. This cannot be undone."
            : "This cannot be undone."}
        </ConfirmDialog>
      )}
    </Modal>
  );
}

function Editor({
  initial,
  inUse,
  onDone,
}: {
  initial: Draft;
  inUse: boolean;
  onDone: () => void;
}) {
  const refresh = useRefresh();
  const [draft, setDraft] = useState(initial);
  const [previewing, setPreviewing] = useState(false);
  const [discarding, setDiscarding] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const change = (patch: Partial<Draft>) => {
    setError(null);
    setDraft((current) => ({ ...current, ...patch }));
  };

  const picker = usePhotoPicker({
    owner: { loadingScreen: true },
    onUploaded: ({ photoKey }) =>
      change({ artwork: "IMAGE", photoKey, imageUrl: `/${photoKey}full` }),
  });

  const save = useMutation({
    mutationFn: (use: boolean) => {
      const parsed = loadingScreenWriteSchema.safeParse({
        name: draft.name,
        artwork: draft.artwork,
        photoKey: draft.artwork === "IMAGE" ? draft.photoKey : null,
        greeting: draft.greeting,
        animation: draft.animation,
        background: draft.background,
        use,
      });
      if (!parsed.success) {
        throw new Error(parsed.error.issues[0]?.message ?? "Check the details above");
      }
      return api(
        draft.id
          ? `/organizations/current/loading-screens/${draft.id}`
          : "/organizations/current/loading-screens",
        { method: draft.id ? "PATCH" : "POST", body: parsed.data }
      );
    },
    onMutate: () => setError(null),
    onSuccess: async () => {
      await refresh();
      onDone();
    },
    onError: (err: Error) => setError(err.message),
  });

  const leave = () => {
    if (save.isPending) return;
    if (JSON.stringify(draft) === JSON.stringify(initial)) onDone();
    else setDiscarding(true);
  };

  return (
    <Modal
      wide
      title={initial.id ? "Edit loading screen" : "New loading screen"}
      onClose={leave}
      // Escape reaches every open dialog, so this one must not hear it while
      // another is on top: it would take the draft with it.
      dismissable={!picker.cropping && !previewing && !discarding}
    >
      <form
        className="grid gap-5 md:grid-cols-2"
        onSubmit={(event) => {
          event.preventDefault();
          save.mutate(false);
        }}
      >
        <div>
          <div className="aspect-[4/3] overflow-hidden rounded-lg md:aspect-[3/4]">
            {/* Keyed so that choosing an animation plays it from the start. */}
            <LoadingScreen key={draft.animation} design={draft} />
          </div>
          <Button variant="ghost" className="mt-2 w-full" onClick={() => setPreviewing(true)}>
            Full-screen preview
          </Button>
        </div>

        <div className="space-y-4">
          <Field label="Name" hint="Only administrators see this.">
            <input
              className={inputClass}
              required
              maxLength={LOADING_SCREEN_NAME_MAX}
              value={draft.name}
              onChange={(event) => change({ name: event.target.value })}
            />
          </Field>
          <Field label="Text">
            <input
              className={inputClass}
              maxLength={LOADING_SCREEN_GREETING_MAX}
              value={draft.greeting}
              onChange={(event) => change({ greeting: event.target.value })}
            />
          </Field>
          <Field label="Picture">
            <Select
              aria-label="Picture"
              value={draft.artwork}
              onChange={(artwork) => change({ artwork })}
              options={options(LOADING_SCREEN_ARTWORKS, LOADING_SCREEN_ARTWORK_LABELS)}
            />
          </Field>
          {draft.artwork === "IMAGE" && (
            <Button variant="secondary" onClick={picker.open} disabled={picker.busy}>
              {draft.photoKey ? "Replace image" : "Upload an image"}
            </Button>
          )}
          {picker.elements}
          {picker.error && (
            <p role="alert" className="font-bold text-primary">
              {picker.error}
            </p>
          )}
          <Field label="Animation">
            <Select
              aria-label="Animation"
              value={draft.animation}
              onChange={(animation) => change({ animation })}
              options={options(LOADING_SCREEN_ANIMATIONS, LOADING_SCREEN_ANIMATION_LABELS)}
            />
          </Field>
          <Field label="Background">
            <Select
              aria-label="Background"
              value={draft.background}
              onChange={(background) => change({ background })}
              options={options(LOADING_SCREEN_BACKGROUNDS, LOADING_SCREEN_BACKGROUND_LABELS)}
            />
          </Field>

          {error && (
            <p role="alert" className="font-bold text-primary">
              {error}
            </p>
          )}
          <div className="flex flex-wrap gap-2">
            {!inUse && (
              <Button disabled={save.isPending} onClick={() => save.mutate(true)}>
                Save and use
              </Button>
            )}
            <Button
              type="submit"
              variant={inUse ? "primary" : "secondary"}
              disabled={save.isPending}
            >
              Save
            </Button>
            <Button variant="ghost" disabled={save.isPending} onClick={leave}>
              Back
            </Button>
          </div>
        </div>
      </form>

      {previewing && <LoadingScreenPreview design={draft} onClose={() => setPreviewing(false)} />}
      {discarding && (
        <ConfirmDialog
          title="Discard your changes?"
          confirmLabel="Discard"
          onConfirm={onDone}
          onClose={() => setDiscarding(false)}
        >
          This loading screen has changes that have not been saved.
        </ConfirmDialog>
      )}
    </Modal>
  );
}
