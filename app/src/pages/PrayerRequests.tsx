import { useEffect, useState, type ReactNode } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  PRAYER_REQUEST_BODY_MAX,
  PRAYER_REQUEST_MAX_IMAGES,
  PRAYER_REQUEST_REASON_MAX,
  PRAYER_REQUEST_TITLE_MAX,
  prayerRequestCreateSchema,
  type PrayerRequestDto,
  type PrayerRequestImageDto,
} from "@shared";
import { ApiError, api } from "../lib/api";
import { qk } from "../lib/queryKeys";
import { formatPostedAt, fullName } from "../lib/format";
import { useMe } from "../context/MeContext";
import { Link } from "../components/nav";
import { useAttachmentPicker } from "../components/useAttachmentPicker";
import { Avatar } from "../components/Avatar";
import { LinkifiedText } from "../components/LinkifiedText";
import { PhotoLightbox } from "../components/PhotoLightbox";
import {
  ReactionBar,
  ReactionsSheet,
  usePrayerRequestReactionToggle,
} from "../components/Reactions";
import { usePrayerRequestsLive } from "../components/usePrayerRequestsLive";
import { CandleIcon } from "../components/navIcons";
import { ICON } from "../components/PhoneHeading";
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
  PageHeading,
  Spinner,
  inputClass,
  useNow,
} from "../components/ui";
import { useMarkReadWhenSeen } from "../components/useMarkReadWhenSeen";
import { FriendsListBadge } from "../components/FriendsListBadge";

/**
 * The prayer requests page.
 *
 * One list for the parish and one for the author, from one endpoint: a request
 * is invisible to everyone but its author until a reviewer approves it, so
 * "Yours" is where somebody watches theirs move from waiting to posted. The
 * server decides all of that and sends `isMine`, `canDecide` and `canDelete`
 * per row; nothing here re-derives a permission.
 *
 * A reviewer's queue is a banner on this same page rather than a route of its
 * own. Reviewing is a handful of decisions a week, prompted by a notification,
 * and a separate screen would be one more place to remember to visit.
 */

interface Feed {
  prayerRequests: PrayerRequestDto[];
}

export function PrayerRequests() {
  const { me, canApprovePrayerRequests, organizationId, friendsListCount } = useMe();
  const queryClient = useQueryClient();
  const [composing, setComposing] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState<PrayerRequestDto | null>(null);
  /*
   * The request being declined, held whole rather than by id: the queue
   * refetches on window focus, so the row can leave `queue` while the dialog is
   * open, and a snapshot keeps it rendering rather than blanking mid-read.
   */
  const [declining, setDeclining] = useState<PrayerRequestDto | null>(null);
  // Kept apart from the query's own error, so a failed action never replaces
  // the list with a notice.
  const [actionError, setActionError] = useState<string | null>(null);

  /*
   * While the page is open it polls, as an open group does (see
   * usePrayerRequestsLive), so new requests, decisions and reactions arrive on
   * their own. A push forwarded by the service worker (see useRealtimeRefresh)
   * and coming back to the app refresh it too.
   *
   * `refetchOnWindowFocus` is on for these two and the bell's inbox, and
   * nowhere else in the app -- the default in lib/queryClient.ts is off. The
   * page needs it because the bell has it: without it, returning to the app
   * could show a badge reading "1 new" above a list that does not contain it.
   * It only fires when the data is already stale (30s) or was invalidated.
   */
  usePrayerRequestsLive();

  const feedQuery = useQuery({
    queryKey: qk.prayerRequests(organizationId),
    queryFn: ({ signal }) => api<Feed>("/prayer-requests", { signal }),
    refetchOnWindowFocus: true,
  });

  const queueQuery = useQuery({
    queryKey: qk.pendingPrayerRequests(organizationId),
    queryFn: ({ signal }) => api<Feed>("/prayer-requests/pending", { signal }),
    enabled: canApprovePrayerRequests,
    refetchOnWindowFocus: true,
  });

  /*
   * One prefix match sweeps the feed and the queue, which is why the queue key
   * is nested under the feed's. The bell is a separate key and a separate
   * concern -- approving something notifies everyone *else*, so the reviewer's
   * own count does not change -- but a member who lands here from a
   * notification wants the badge to settle, so it is refreshed too.
   */
  const refresh = () =>
    Promise.all([
      queryClient.invalidateQueries({ queryKey: qk.prayerRequests(organizationId) }),
      queryClient.invalidateQueries({ queryKey: qk.notifications() }),
    ]);

  /*
   * Acting on a row somebody else already dealt with is not the caller's
   * mistake, so it is reconciled rather than reported.
   *
   * The server answers 409 on a request that has already been reviewed and 404
   * on one that is gone; both mean "your copy of this list is out of date".
   * Refreshing makes the stale row disappear, which is what the caller wanted
   * to happen to it anyway. The poll makes this rare, but two reviewers can
   * still press within the same couple of seconds.
   */
  function handleActionError(err: unknown, fallback: string): void {
    if (err instanceof ApiError && (err.status === 409 || err.status === 404)) {
      setActionError("Somebody else got there first — this list has been refreshed.");
      void refresh();
      return;
    }
    setActionError(err instanceof Error ? err.message : fallback);
  }

  const decide = useMutation({
    mutationFn: ({
      id,
      decision,
      reason,
    }: {
      id: string;
      decision: "approve" | "reject";
      /** Only ever set on a decline, and only when the reviewer wrote something. */
      reason?: string | null;
    }) =>
      api(`/prayer-requests/${id}/${decision}`, {
        method: "POST",
        // Approving carries no body at all, which is what the endpoint expects
        // of it -- the reject schema is the only one that reads one.
        ...(decision === "reject" ? { body: { reason: reason ?? null } } : {}),
      }),
    onSuccess: async () => {
      setDeclining(null);
      await refresh();
    },
    onError: (err) => {
      // Closed before the error is reported, as on the delete path: the notice
      // renders at the top of the page, behind the scrim, so an open dialog
      // would leave the reviewer looking at a message they cannot read.
      setDeclining(null);
      handleActionError(err, "Could not record that decision");
    },
  });

  const remove = useMutation({
    mutationFn: (id: string) => api(`/prayer-requests/${id}`, { method: "DELETE" }),
    onSuccess: async () => {
      setConfirmDelete(null);
      await refresh();
    },
    onError: (err) => {
      setConfirmDelete(null);
      handleActionError(err, "Could not remove that request");
    },
  });

  const all = feedQuery.data?.prayerRequests ?? [];
  const posted = all.filter((request) => request.status === "APPROVED");
  /*
   * "Yours" is only the requests of the caller's that are *not* posted -- the
   * ones waiting on a reviewer and the ones declined. Once a request is posted
   * it belongs in the parish list like everybody else's; keeping it in both
   * rendered the same card twice, menu and all.
   */
  const mine = all.filter((request) => request.isMine && request.status !== "APPROVED");
  // A reviewer's own pending request is in this list; it is filtered out below
  // rather than by the server, so the count they see matches the queue.
  const queue = (queueQuery.data?.prayerRequests ?? []).filter((request) => request.canDecide);

  const error = actionError ?? feedQuery.error?.message ?? null;
  const canPost = Boolean(me?.appUser.personId);
  /*
   * One clock for every relative time on this page. Without it they freeze at
   * the moment they were rendered, which is how a page left open came to
   * disagree with the bell about when the same request was posted.
   */
  const now = useNow();

  return (
    <>
      <PageHeading
        title="Prayer Requests"
        subtitle={`${posted.length} ${posted.length === 1 ? "request" : "requests"} from the last month`}
        actions={canPost && <Button onClick={() => setComposing(true)}>Ask for prayers</Button>}
        phone={{
          controls: canPost && (
            <Button className="w-full" onClick={() => setComposing(true)}>
              <CandleIcon />
              Ask for prayers
            </Button>
          ),
          collapsedSubtitle: `${posted.length} this month`,
          collapsedActions: canPost
            ? [
                {
                  label: "Ask for prayers",
                  icon: <CandleIcon className={ICON} />,
                  tone: "solid",
                  onSelect: () => setComposing(true),
                },
              ]
            : [],
        }}
      />

      {error && <ErrorNotice message={error} onRetry={() => void feedQuery.refetch()} />}

      {!canPost && (
        <ErrorNotice message="Your directory record is missing, so you cannot post a prayer request. Ask a parish administrator to look into it." />
      )}

      {queue.length > 0 && (
        <section className="mb-6 rounded-lg border border-accent/40 bg-accent/5 p-4">
          <h2 className="mb-2 font-bold text-ink">
            {queue.length === 1 ? "One request is" : `${queue.length} requests are`} waiting for
            review
          </h2>
          <p className="mb-3 text-sm text-ink-muted">
            Nobody else can see these until you post them.
          </p>
          <ul className="space-y-3">
            {queue.map((request) => (
              <ReviewItem key={request.id} request={request}>
                <RequestBody request={request} />
                <div className="mt-3 flex flex-col gap-2 sm:flex-row">
                  <Button
                    disabled={decide.isPending}
                    onClick={() => decide.mutate({ id: request.id, decision: "approve" })}
                  >
                    Post it
                  </Button>
                  <Button
                    variant="danger"
                    disabled={decide.isPending}
                    onClick={() => setDeclining(request)}
                  >
                    Decline
                  </Button>
                </div>
              </ReviewItem>
            ))}
          </ul>
        </section>
      )}

      {mine.length > 0 && (
        <section className="mb-8">
          <h2 className="mb-3 font-bold text-ink">Yours, not yet posted</h2>
          <ul className="space-y-3">
            {mine.map((request) => (
              <RequestCard
                key={request.id}
                request={request}
                now={now}
                onDelete={() => setConfirmDelete(request)}
              />
            ))}
          </ul>
        </section>
      )}

      {feedQuery.isPending ? (
        <Spinner label="Loading prayer requests" />
      ) : posted.length === 0 ? (
        <EmptyState title="No prayer requests this month">
          {!canPost
            ? "Nothing has been posted in the last month."
            : canApprovePrayerRequests
              ? "Ask for prayers and it goes straight up for the parish to see."
              : "Ask for prayers and a reviewer will post it for the parish to see."}
        </EmptyState>
      ) : (
        <>
          {mine.length > 0 && <h2 className="mb-3 font-bold text-ink">From the parish</h2>}
          <ul className="space-y-3">
            {posted.map((request) => (
              <RequestCard
                key={request.id}
                request={request}
                now={now}
                onDelete={() => setConfirmDelete(request)}
              />
            ))}
          </ul>
        </>
      )}

      {composing && (
        <ComposeModal
          postsDirectly={canApprovePrayerRequests}
          friendsListCount={friendsListCount}
          onClose={() => setComposing(false)}
          onPosted={async () => {
            setComposing(false);
            await refresh();
          }}
        />
      )}

      {confirmDelete && (
        <ConfirmDialog
          title="Remove this prayer request?"
          confirmLabel="Remove it"
          busy={remove.isPending}
          onConfirm={() => remove.mutate(confirmDelete.id)}
          onClose={() => setConfirmDelete(null)}
        >
          <p>
            “{confirmDelete.title}” and any photos attached to it will be deleted for good. This
            cannot be undone.
          </p>
        </ConfirmDialog>
      )}

      {declining && (
        <DeclineModal
          request={declining}
          busy={decide.isPending}
          onClose={() => setDeclining(null)}
          onConfirm={(reason) => decide.mutate({ id: declining.id, decision: "reject", reason })}
        />
      )}
    </>
  );
}

/** The status of one of the caller's own requests. Posted rows need no badge. */
function StatusBadge({ request }: { request: PrayerRequestDto }) {
  if (request.status === "PENDING") return <Badge tone="accent">Waiting for review</Badge>;
  if (request.status === "REJECTED") return <Badge tone="primary">Declined</Badge>;
  return null;
}

/** The author, shaped for `Avatar` and `fullName`. */
function authorPerson(request: PrayerRequestDto) {
  return { firstName: request.authorFirstName, lastName: request.authorLastName };
}

/**
 * The author's photo, as a link to their record.
 *
 * A link and not a lightbox, the convention PersonCard set: from a list,
 * opening the record is the useful action. Which is also why no `fullUrl` is
 * passed -- given one, Avatar renders its zoom button, and a button inside this
 * link would be interactive content nested inside interactive content.
 *
 * Hidden from assistive technology and out of the tab order, because it goes
 * exactly where the name beside it goes and a photo has nothing of its own to
 * say -- labelling it would put two links with the same accessible name on every
 * card, which is the ambiguity the decline button below is worded to avoid.
 * `tabIndex` is not optional alongside `aria-hidden`: a focusable node inside a
 * hidden subtree is somewhere a keyboard user can land and hear nothing.
 */
function AuthorAvatar({ request }: { request: PrayerRequestDto }) {
  return (
    <Link
      to={`/people/${request.authorPersonId}`}
      aria-hidden="true"
      tabIndex={-1}
      className="shrink-0"
    >
      <Avatar thumbUrl={request.authorThumbUrl} person={authorPerson(request)} size="sm" />
    </Link>
  );
}

/** The author's name, to their record. Carries the accessible name for both. */
function AuthorLink({ request }: { request: PrayerRequestDto }) {
  return (
    <Link to={`/people/${request.authorPersonId}`} className="transition hover:text-accent">
      {fullName(authorPerson(request))}
    </Link>
  );
}

function RequestBody({ request }: { request: PrayerRequestDto }) {
  return (
    // items-start, not items-center: the photo belongs beside the title, not
    // floated to the middle of however long the message runs.
    <div className="flex items-start gap-3">
      <AuthorAvatar request={request} />
      <div className="min-w-0 flex-1">
        <p className="font-bold text-ink">{request.title}</p>
        <p className="text-sm text-ink-muted">
          <AuthorLink request={request} />
        </p>
        {request.sendToFriends && (
          <p className="mt-1">
            <FriendsListBadge
              label="Will be emailed to Friends list"
              title="The author asked for this to be emailed to the church's Friends list once it is posted."
            />
          </p>
        )}
        {/* whitespace-pre-line so the paragraph breaks someone typed survive;
            overflow-wrap:anywhere so a long address wraps inside the card. */}
        <p className="mt-2 whitespace-pre-line break-words text-ink [overflow-wrap:anywhere]">
          <LinkifiedText text={request.body} />
        </p>
        <ImageStrip images={request.images} title={request.title} />
      </div>
    </div>
  );
}

/** One request in a reviewer's queue; seeing it reads its approval notice. */
function ReviewItem({ request, children }: { request: PrayerRequestDto; children: ReactNode }) {
  const seenRef = useMarkReadWhenSeen({ prayerRequestId: request.id });
  return (
    <li ref={seenRef} className="rounded-md border border-line bg-surface p-3">
      {children}
    </li>
  );
}

function RequestCard({
  request,
  now,
  onDelete,
}: {
  request: PrayerRequestDto;
  now: Date;
  onDelete: () => void;
}) {
  const reactionToggle = usePrayerRequestReactionToggle();
  const [reactionsOpen, setReactionsOpen] = useState(false);
  // Seeing the card is what reads its notification -- see useMarkReadWhenSeen.
  const seenRef = useMarkReadWhenSeen({ prayerRequestId: request.id });

  return (
    <li
      ref={seenRef}
      className="flex items-start gap-3 rounded-lg border border-line bg-surface p-4"
    >
      <AuthorAvatar request={request} />

      {/* min-w-0 so a long title still truncates inside this column rather than
          widening it and pushing the menu off the card. */}
      <div className="min-w-0 flex-1">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <p className="min-w-0 truncate font-bold text-ink">{request.title}</p>
              <StatusBadge request={request} />
              {request.sendToFriends && (
                <FriendsListBadge
                  label={
                    request.status === "APPROVED"
                      ? "Shared with Friends list"
                      : "Will email Friends list"
                  }
                  title={
                    request.status === "APPROVED"
                      ? "Also emailed to the church's Friends list (sent within a minute or two of posting)."
                      : "Will also be emailed to the church's Friends list once it is posted."
                  }
                />
              )}
            </div>
            <p className="text-sm text-ink-muted">
              <AuthorLink request={request} />
              {request.postedAt && ` · ${formatPostedAt(request.postedAt, now)}`}
            </p>
          </div>
          {/* No menu at all rather than an empty one, as on the accounts page. */}
          {request.canDelete && (
            <MenuButton label={`Actions for ${request.title}`}>
              <MenuItem danger onSelect={onDelete}>
                Remove
              </MenuItem>
            </MenuButton>
          )}
        </div>

        <p className="mt-2 whitespace-pre-line break-words text-ink [overflow-wrap:anywhere]">
          <LinkifiedText text={request.body} />
        </p>

        {/*
          Who declined it, and why. Both are optional and independent: a reviewer
          need not give a reason, and `decided_by_person_id` is nulled if their
          account is deleted -- so the reason must still show with no name, and
          the name with no reason.
        */}
        {request.status === "REJECTED" && (
          <div className="mt-2 space-y-1 text-sm text-ink-muted">
            {request.decidedByName && (
              <p>
                <span className="font-bold">Declined by: </span>
                {request.decidedByName}
              </p>
            )}
            {request.rejectionReason && (
              <p>
                <span className="font-bold">Decline Reason: </span>
                {request.rejectionReason}
              </p>
            )}
          </div>
        )}

        <ImageStrip images={request.images} title={request.title} />

        {/* Under everything else, as under a group message. Only a posted
            request can have any, and only a posted one offers to add one. */}
        <ReactionBar
          post={request}
          toggle={reactionToggle}
          canReact={request.canReact}
          showAddWhenEmpty
          onShowReactions={() => setReactionsOpen(true)}
        />
      </div>

      {reactionsOpen && <ReactionsSheet post={request} onClose={() => setReactionsOpen(false)} />}
    </li>
  );
}

/**
 * The attachments, as a row of tiles that open full size.
 *
 * Fixed-height tiles with `object-cover`, so four photos of four different
 * shapes still make one tidy strip; the lightbox is where the whole frame is
 * shown. `width`/`height` are set on the img so the row does not reflow as the
 * thumbnails arrive.
 */
function ImageStrip({ images, title }: { images: PrayerRequestImageDto[]; title: string }) {
  const [open, setOpen] = useState<PrayerRequestImageDto | null>(null);
  if (images.length === 0) return null;

  return (
    <>
      <ul className="mt-3 flex flex-wrap gap-2">
        {images.map((image, index) => (
          <li key={image.id}>
            {/*
              The button carries the label and the image is decorative: a
              thumbnail inside a control that opens it has nothing of its own to
              describe, and alt text here would be announced twice.
            */}
            <button
              type="button"
              aria-label={`View photo ${index + 1} of ${images.length} for ${title}`}
              className="block overflow-hidden rounded-md border border-line"
              onClick={() => setOpen(image)}
            >
              <img
                src={image.thumbUrl ?? undefined}
                alt=""
                width={image.width ?? undefined}
                height={image.height ?? undefined}
                className="h-24 w-24 object-cover sm:h-28 sm:w-28"
                loading="lazy"
              />
            </button>
          </li>
        ))}
      </ul>
      {open?.fullUrl && (
        <PhotoLightbox src={open.fullUrl} alt={title} onClose={() => setOpen(null)} />
      )}
    </>
  );
}

/**
 * Declining a request, with an optional message for its author.
 *
 * A dialog rather than a button that acts on the spot, because declining is the
 * one decision here that takes something away from a member: the author is told
 * "Declined" either way, and without a place to write it there was nowhere to
 * say why. The message is optional -- a reviewer should not have to justify
 * declining something -- but "the family asked us not to share this yet" is
 * worth being able to say, and the API has accepted it all along.
 *
 * The mutation stays in the page rather than moving in here, unlike
 * ComposeModal: `decide` carries the 409/404 reconciliation that turns "somebody
 * else got there first" into a refresh, and a self-submitting dialog would have
 * to duplicate it or lose it. So this owns the text and nothing else, which is
 * also what makes it reset itself -- it mounts fresh on every open.
 */
function DeclineModal({
  request,
  busy,
  onClose,
  onConfirm,
}: {
  request: PrayerRequestDto;
  busy: boolean;
  onClose: () => void;
  /** Already trimmed, and null when the reviewer wrote nothing. */
  onConfirm: (reason: string | null) => void;
}) {
  const [reason, setReason] = useState("");
  // Prose about a person, not a way to reach them: the name stays text here.
  const authorName = fullName(authorPerson(request));

  return (
    <Modal title="Decline this request?" onClose={onClose}>
      <form
        className="space-y-4"
        onSubmit={(event) => {
          event.preventDefault();
          /*
           * Trimmed, and blank becomes null rather than "" -- the same
           * normalization prayerRequestRejectSchema does on the server, so an
           * all-whitespace note never arrives as a reason and the author is not
           * shown an empty "Decline Reason:". There is nothing here to validate:
           * the field is optional and `maxLength` keeps the only other rule out
           * of reach.
           */
          onConfirm(reason.trim() || null);
        }}
      >
        <p className="text-ink-muted">
          “{request.title}” will not be posted. {authorName} will see that it was declined by you,
          along with anything you write here.
        </p>

        <Field
          label="Anything you want them to know?"
          /*
           * Not "and other reviewers": no page shows them one. A declined
           * request is only ever returned to its author (GET / matches on
           * APPROVED-in-window or author) and to whoever decided it, on the
           * response to their own POST. The audit log is the one other place
           * the note surfaces, and that is ADMIN and above.
           */
          hint={`Optional. Only ${authorName} and parish administrators can see it — it is never posted to the parish.`}
        >
          <textarea
            className={`${inputClass} min-h-32`}
            value={reason}
            maxLength={PRAYER_REQUEST_REASON_MAX}
            onChange={(event) => setReason(event.target.value)}
          />
        </Field>

        <div className="flex flex-col gap-2 sm:flex-row">
          {/*
            "Decline it" rather than "Decline": the button that opened this is
            still behind the scrim, and two controls with the same accessible
            name is one ambiguous target for anyone driving the page by name.
          */}
          <Button type="submit" variant="danger" disabled={busy}>
            {busy ? "Declining…" : "Decline it"}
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
 * The compose form.
 *
 * Validated with the API's own schema before the round trip, then the server's
 * `issues[]` mapped the same way -- the convention PersonForm established, so a
 * rule only one side knows about still lands on the right field.
 */
function ComposeModal({
  postsDirectly,
  friendsListCount,
  onClose,
  onPosted,
}: {
  /** Whether the caller may post without review, which changes what to promise. */
  postsDirectly: boolean;
  /** Addresses on the Friends email list; with none, the option is not offered. */
  friendsListCount: number;
  onClose: () => void;
  onPosted: () => Promise<void>;
}) {
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  // Off unless the author ticks it: sharing beyond the parish is their call.
  const [sendToFriends, setSendToFriends] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  // The box may be ticked after the photos are added, so while there is a
  // list at all each photo also goes up as a JPEG for the Friends list email.
  const picker = useAttachmentPicker({ emailCopy: friendsListCount > 0 });
  /*
   * The count rides on /me, which is read once and kept for a while; another
   * admin may have emptied the list since. Ask again on opening so the
   * checkbox is only offered while there is somebody to send to.
   */
  const { reload } = useMe();
  useEffect(() => {
    void reload().catch(() => undefined);
  }, [reload]);

  async function submit(): Promise<void> {
    setError(null);
    setFieldErrors({});

    const parsed = prayerRequestCreateSchema.safeParse({
      title,
      body,
      images: picker.images,
      sendToFriends: sendToFriends && friendsListCount > 0,
    });
    if (!parsed.success) {
      const errors: Record<string, string> = {};
      for (const issue of parsed.error.issues) {
        const key = String(issue.path[0] ?? "");
        if (key && !errors[key]) errors[key] = issue.message;
      }
      setFieldErrors(errors);
      return;
    }

    setSaving(true);
    try {
      await api("/prayer-requests", { method: "POST", body: parsed.data });
      await onPosted();
    } catch (err) {
      if (err instanceof ApiError && err.issues?.length) {
        setFieldErrors(
          Object.fromEntries(err.issues.map((issue) => [issue.path.split(".")[0]!, issue.message]))
        );
      }
      setError(err instanceof Error ? err.message : "Could not post that request");
    } finally {
      setSaving(false);
    }
  }

  const busy = saving || picker.busy;

  return (
    <Modal title="Ask for prayers" onClose={onClose}>
      <form
        className="space-y-4"
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        <Field label="Title" error={fieldErrors.title}>
          <input
            className={inputClass}
            value={title}
            maxLength={PRAYER_REQUEST_TITLE_MAX}
            onChange={(event) => setTitle(event.target.value)}
            placeholder="For my mother"
            required
          />
        </Field>

        <Field
          label="What would you like prayed for?"
          error={fieldErrors.body}
          hint={
            postsDirectly
              ? "This goes up straight away, and everyone in the parish will be notified."
              : "A reviewer reads this before it is posted, so nobody else sees it yet."
          }
        >
          <textarea
            className={`${inputClass} min-h-32`}
            value={body}
            maxLength={PRAYER_REQUEST_BODY_MAX}
            onChange={(event) => setBody(event.target.value)}
            required
          />
        </Field>

        <div>
          <p className="mb-1 font-bold text-ink">Photos</p>
          {picker.images.length > 0 && (
            <ul className="mb-2 flex flex-wrap gap-2">
              {picker.images.map((image, index) => (
                <li key={image.photoKey} className="relative">
                  <img
                    src={`/${image.photoKey}thumb`}
                    alt={`Attachment ${index + 1}`}
                    className="h-20 w-20 rounded-md border border-line object-cover"
                  />
                  <button
                    type="button"
                    aria-label={`Remove attachment ${index + 1}`}
                    onClick={() => picker.remove(image.photoKey)}
                    className="absolute -right-2 -top-2 flex h-6 w-6 items-center justify-center rounded-full border border-line bg-surface text-lg leading-none text-ink-muted shadow-sm hover:text-primary"
                  >
                    ×
                  </button>
                </li>
              ))}
            </ul>
          )}
          <Button variant="secondary" onClick={picker.open} disabled={picker.busy || picker.full}>
            {picker.busy
              ? "Adding…"
              : picker.full
                ? `${PRAYER_REQUEST_MAX_IMAGES} photos is the limit`
                : "Add photos"}
          </Button>
          {picker.error && (
            <p role="alert" className="mt-1 text-sm font-bold text-primary">
              {picker.error}
            </p>
          )}
          {picker.elements}
        </div>

        {friendsListCount > 0 && (
          <label className="tap-target flex items-start gap-3 text-sm">
            <input
              type="checkbox"
              className="mt-1 h-4 w-4 accent-primary"
              checked={sendToFriends}
              onChange={(event) => setSendToFriends(event.target.checked)}
            />
            <span>
              <span className="font-bold text-ink">Also email this to the Friends list</span>
              <span className="mt-1 block text-ink-muted">
                {friendsListCount === 1
                  ? "1 person outside the app"
                  : `${friendsListCount} people outside the app`}{" "}
                on the church&apos;s Friends email list will get it by email
                {postsDirectly ? "" : " once it is posted"}, photos included.
              </span>
            </span>
          </label>
        )}

        {error && (
          <p role="alert" className="font-bold text-primary">
            {error}
          </p>
        )}

        <div className="flex flex-col gap-2 sm:flex-row">
          <Button type="submit" disabled={busy || title.trim() === "" || body.trim() === ""}>
            {saving ? "Posting…" : postsDirectly ? "Post it" : "Send for review"}
          </Button>
          <Button variant="ghost" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
        </div>
      </form>
    </Modal>
  );
}
