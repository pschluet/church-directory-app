import { useState } from "react";
import { useMutation } from "@tanstack/react-query";
import type { GroupFeedbackChannelDto, GroupFeedbackSessionDto } from "@shared";
import { api } from "../lib/api";
import { formatChatTime } from "../lib/format";
import { Button, ConfirmDialog } from "./ui";

/**
 * Feedback channels: a super admin's 👀 sends a thread to Claude. Both halves
 * of the page here are for super admins alone, and the server is what keeps it
 * so -- anybody else gets a null setting and a 403 for the sessions.
 */

export function FeedbackChannelSettings({
  groupId,
  channel,
  onChanged,
}: {
  groupId: string;
  channel: GroupFeedbackChannelDto;
  onChanged: () => Promise<unknown>;
}) {
  const [confirming, setConfirming] = useState(false);
  const on = channel.since !== null;

  const save = useMutation({
    mutationFn: (enabled: boolean) =>
      api(`/groups/${groupId}/feedback-channel`, { method: "POST", body: { enabled } }),
    onSuccess: () => {
      setConfirming(false);
      void onChanged();
    },
  });

  return (
    <div>
      <p className="mb-1 font-bold text-ink">Feedback channel</p>
      <p className="mb-2 text-sm text-ink-muted">
        {channel.since
          ? `On since ${new Date(channel.since).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })}. `
          : "Lets super admins send feedback posted here to Claude. "}
        Only super admins can see this setting.
      </p>
      <p className="mb-2 rounded-md border border-line bg-surface-muted p-3 text-sm text-ink">
        <strong>What 👀 does{on ? " here" : " when this is on"}:</strong> react with 👀 to any
        message to send its whole thread to Claude, which starts a session and may open a pull
        request. Only a super admin's 👀 does this, and only in threads started after this was
        turned on. A link to the session appears in the thread, for super admins only.
      </p>
      {!channel.configured && (
        <p className="mb-2 text-sm font-bold text-primary">
          Claude is not set up on this site yet, so 👀 will not send anything.
        </p>
      )}
      <Button variant="secondary" onClick={() => setConfirming(true)}>
        {on ? "Stop being a feedback channel" : "Make a feedback channel"}
      </Button>

      {confirming && (
        <ConfirmDialog
          title={on ? "Stop being a feedback channel?" : "Make this a feedback channel?"}
          confirmLabel={on ? "Stop it" : "Make it one"}
          busy={save.isPending}
          onConfirm={() => save.mutate(!on)}
          onClose={() => setConfirming(false)}
        >
          <p>
            {on
              ? "👀 goes back to being an ordinary reaction. If you turn this on again, only threads started after that can be sent."
              : "When a super admin reacts with 👀, everything written in that thread is sent to Claude. Author names are replaced with numbers, and photos and files are left out. Threads already here are never sent."}
          </p>
          {save.error && (
            <p role="alert" className="mt-2 text-sm font-bold text-primary">
              {save.error.message}
            </p>
          )}
        </ConfirmDialog>
      )}
    </div>
  );
}

const RETRY = "To try again, remove your 👀 and add it back.";

const FAILURES: Record<NonNullable<GroupFeedbackSessionDto["error"]>, string> = {
  not_configured: `Claude is not set up on this site yet. ${RETRY}`,
  rejected: `Claude refused the request. Check that the routine is active and its token is current. ${RETRY}`,
  rate_limited: `Too many sessions were started this hour. ${RETRY}`,
  unknown: `There was no clear answer. A session may have started anyway, so check your Claude sessions first. ${RETRY}`,
};

/** One send, drawn among the replies but plainly not one of them. */
export function FeedbackSessionCard({ session }: { session: GroupFeedbackSessionDto }) {
  return (
    <li className="mx-2 my-3 rounded-md border border-dashed border-accent/60 bg-accent/5 p-3 text-sm text-ink">
      <p className="text-xs font-bold uppercase tracking-wide text-ink-muted">
        Only super admins can see this · {formatChatTime(session.createdAt)}
      </p>
      {session.status === "PENDING" && <p className="mt-1">Sending this thread to Claude…</p>}
      {session.status === "STARTED" && session.sessionUrl && (
        <p className="mt-1">
          👀 Sent to Claude.{" "}
          <a
            href={session.sessionUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="font-bold text-accent hover:underline"
          >
            Open Claude session
          </a>
        </p>
      )}
      {session.status === "FAILED" && (
        <p className="mt-1">
          <strong className="text-primary">
            {session.error === "unknown"
              ? "This may not have reached Claude."
              : "Not sent to Claude."}
          </strong>{" "}
          {FAILURES[session.error ?? "unknown"]}
        </p>
      )}
    </li>
  );
}
