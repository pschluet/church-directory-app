import { HTTPException } from "hono/http-exception";
import type { Caller } from "../auth";
import { type Queryable, one } from "../db";
import { sendFriendEmail } from "../email";
import type { EmailContent } from "../email-content";
import type { GroupMentionDto } from "../types";
import { groupLabelsOf, groupMentionsSubselect, toGroupMentionDtos } from "./group-mentions";

/**
 * Emailing the Friends email list -- the parish's addresses outside the app
 * (see V42__friends_email_list.sql).
 *
 * Something is queued as a `friend_email_sends` row, in the same transaction
 * that posts it: a group message an app administrator chose to send, or a
 * prayer request whose author asked, at the moment it is approved. The
 * scheduled sender (send-notification-emails.ts) then works through what is
 * due, one message per address.
 *
 * What goes out is the post as it stands when it is sent, which is why a group
 * message waits `FRIEND_EMAIL_GRACE_MS` first: a typo fixed or a message
 * deleted in that window is honoured. After that, an edit changes the app only.
 */

/** How long a group message waits before it is emailed, so a quick fix or delete counts. */
export const FRIEND_EMAIL_GRACE_MS = 2 * 60 * 1000;

/** Older than this and a send is given up on: a day-late message is not news. */
const MAX_AGE_MS = 24 * 60 * 60 * 1000;

/** Sends per second -- the same pace as notification emails, which share SES's quota. */
const SENDS_PER_SECOND = 10;

/** Whether the church has anybody on its Friends list who has not unsubscribed. */
export async function hasSubscribedFriends(q: Queryable, organizationId: string): Promise<boolean> {
  const row = await one<{ any: boolean }>(
    q,
    `select exists (
       select 1 from friend_emails where organization_id = $1 and unsubscribed_at is null
     ) as any`,
    [organizationId]
  );
  return row?.any === true;
}

/**
 * May this caller send to the list right now? Parish administrators and
 * Friends list senders only -- keeping the list itself stays with the
 * administrators -- and only when there is somebody on it, so a message is
 * never marked as sent to an empty list.
 */
export async function assertCanSendToFriends(
  q: Queryable,
  caller: Caller,
  organizationId: string
): Promise<void> {
  if (!caller.canSendToFriends) {
    throw new HTTPException(403, {
      message: "Only an administrator or a Friends list sender can send to the Friends list",
    });
  }
  if (!(await hasSubscribedFriends(q, organizationId))) {
    throw new HTTPException(409, { message: "The Friends email list is empty" });
  }
}

/** Queues one group message or prayer request for the list. Idempotent per subject. */
export async function queueFriendEmail(
  q: Queryable,
  params: {
    organizationId: string;
    groupPostId?: string;
    prayerRequestId?: string;
    createdByPersonId: string | null;
    delayMs?: number;
  }
): Promise<void> {
  await q.query(
    `insert into friend_email_sends
       (organization_id, group_post_id, prayer_request_id, created_by_person_id, ready_at)
     values ($1, $2, $3, $4, now() + ($5::int * interval '1 millisecond'))
     on conflict do nothing`,
    [
      params.organizationId,
      params.groupPostId ?? null,
      params.prayerRequestId ?? null,
      params.createdByPersonId,
      params.delayMs ?? 0,
    ]
  );
}

interface DueSendRow {
  id: string;
  organization_id: string;
  organization_name: string;
  created_at: Date;
  recipient_count: number | null;
  group_post_id: string | null;
  post_body: string | null;
  post_deleted: boolean | null;
  post_group_mentions: GroupMentionDto[] | null;
  group_title: string | null;
  post_author: string | null;
  prayer_request_id: string | null;
  prayer_title: string | null;
  prayer_body: string | null;
  prayer_status: string | null;
  prayer_author: string | null;
  /** The post's attachments or the request's images, in order. */
  attachments: FriendAttachmentRow[] | null;
}

interface FriendAttachmentRow {
  token: string;
  kind: "IMAGE" | "FILE";
  filename: string | null;
  byte_size: number | null;
  width: number | null;
  height: number | null;
}

/** The message one send carries, the same for every address it goes to. */
export interface FriendMessage {
  label: string;
  heading: string;
  context: string | null;
  subject: string;
  content: EmailContent;
}

/**
 * The photos shown in the email and the files linked from it, each through its
 * public link (see the friend-attachments route in routes/public.ts) -- this
 * reader has no account to open /photos/* with.
 */
function publicAttachments(row: DueSendRow, siteUrl: string): EmailContent["attachments"] {
  const url = (token: string) => `${siteUrl}/api/public/friend-attachments/${token}`;
  const items = row.attachments ?? [];
  return {
    images: 0,
    files: [],
    public: {
      images: items
        .filter((a) => a.kind === "IMAGE")
        .map((a) => ({ url: url(a.token), width: a.width, height: a.height })),
      files: items
        .filter((a) => a.kind === "FILE")
        .map((a) => ({
          name: a.filename ?? "File",
          url: url(a.token),
          byteSize: a.byte_size ?? 0,
        })),
    },
  };
}

/** What a due send says, or null when it should no longer go out at all. */
export function friendMessageOf(row: DueSendRow, siteUrl: string): FriendMessage | null {
  if (row.group_post_id) {
    if (row.post_deleted || !row.post_body) return null;
    const group = row.group_title ?? "A group";
    const author = row.post_author ?? "Somebody";
    return {
      label: "Message",
      heading: group,
      context: `From ${author}`,
      subject: `${group}: a message from ${author}`,
      content: {
        body: row.post_body,
        bodyFormat: "rich",
        event: null,
        poll: null,
        attachments: publicAttachments(row, siteUrl),
        truncated: false,
        groupLabels: groupLabelsOf(toGroupMentionDtos(row.post_group_mentions)),
      },
    };
  }
  if (row.prayer_request_id) {
    if (row.prayer_status !== "APPROVED" || !row.prayer_body) return null;
    const title = row.prayer_title ?? "Prayer request";
    return {
      label: "Prayer request",
      heading: title,
      context: row.prayer_author ? `From ${row.prayer_author}` : null,
      subject: `Prayer request: ${title}`,
      content: {
        body: row.prayer_body,
        bodyFormat: "plain",
        event: null,
        poll: null,
        attachments: publicAttachments(row, siteUrl),
        truncated: false,
      },
    };
  }
  return null;
}

async function loadDueSends(q: Queryable, now: Date): Promise<DueSendRow[]> {
  const { rows } = await q.query<DueSendRow>(
    `select s.id,
            s.organization_id,
            o.name as organization_name,
            s.created_at,
            s.recipient_count,
            s.group_post_id,
            gp.body as post_body,
            gp.deleted_at is not null as post_deleted,
            -- Read as nobody in particular: a Public or Private group's name,
            -- never a Secret one's.
            ${groupMentionsSubselect("gp.body", "s.organization_id", "null::uuid")} as post_group_mentions,
            g.title as group_title,
            nullif(btrim(concat_ws(' ', gpa.first_name, gpa.last_name)), '') as post_author,
            s.prayer_request_id,
            pr.title as prayer_title,
            pr.body as prayer_body,
            pr.status as prayer_status,
            nullif(btrim(concat_ws(' ', pra.first_name, pra.last_name)), '') as prayer_author,
            coalesce(
              (select json_agg(json_build_object(
                        'token', a.public_token, 'kind', a.kind, 'filename', a.filename,
                        'byte_size', a.byte_size, 'width', a.width, 'height', a.height)
                      order by a.position)
                 from group_post_attachments a
                where a.post_id = s.group_post_id),
              (select json_agg(json_build_object(
                        'token', i.public_token, 'kind', 'IMAGE', 'filename', null,
                        'byte_size', null, 'width', i.width, 'height', i.height)
                      order by i.position)
                 from prayer_request_images i
                where i.prayer_request_id = s.prayer_request_id)
            ) as attachments
       from friend_email_sends s
       join organizations o on o.id = s.organization_id
       left join group_posts gp on gp.id = s.group_post_id
       left join groups g on g.id = gp.group_id
       left join persons_resolved gpa on gpa.id = gp.author_person_id
       left join prayer_requests pr on pr.id = s.prayer_request_id
       left join persons_resolved pra on pra.id = pr.author_person_id
      where s.completed_at is null
        and s.ready_at <= $1
      order by s.ready_at`,
    [now]
  );
  return rows;
}

async function complete(q: Queryable, sendId: string): Promise<void> {
  await q.query("update friend_email_sends set completed_at = now() where id = $1", [sendId]);
}

export interface FriendSendResult {
  sent: number;
  failed: number;
  /** Sends given up on: deleted first, no longer approved, or a day old. */
  abandoned: number;
}

/**
 * Sends everything due, one address at a time, stamping each delivery as soon
 * as it is accepted -- so a run that stops halfway leaves the rest for the next
 * run and mails nobody twice. A failure for one address is logged and left for
 * the next run; it never stops the others.
 */
export async function sendPendingFriendEmails(
  q: Queryable,
  options: {
    now: Date;
    siteUrl: string;
    deadline: number;
    send?: typeof sendFriendEmail;
    sleep?: (ms: number) => Promise<void>;
  }
): Promise<FriendSendResult> {
  const send = options.send ?? sendFriendEmail;
  const sleep = options.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));
  const interval = 1000 / SENDS_PER_SECOND;
  const result: FriendSendResult = { sent: 0, failed: 0, abandoned: 0 };

  for (const row of await loadDueSends(q, options.now)) {
    if (Date.now() >= options.deadline) break;

    const message = friendMessageOf(row, options.siteUrl);
    const tooOld = options.now.getTime() - new Date(row.created_at).getTime() > MAX_AGE_MS;
    if (!message || tooOld) {
      await complete(q, row.id);
      result.abandoned++;
      continue;
    }

    // Who it goes to is decided once, the first time it is picked up.
    if (row.recipient_count === null) {
      await q.query(
        `with added as (
           insert into friend_email_deliveries (send_id, friend_email_id)
           select $1, f.id from friend_emails f
            where f.organization_id = $2 and f.unsubscribed_at is null
           on conflict do nothing
           returning 1
         )
         update friend_email_sends
            set recipient_count = (select count(*) from friend_email_deliveries where send_id = $1)
          where id = $1`,
        [row.id, row.organization_id]
      );
    }

    // Still subscribed: somebody who unsubscribed since is skipped.
    const { rows: deliveries } = await q.query<{
      friend_email_id: string;
      email: string;
      unsubscribe_token: string;
    }>(
      `select d.friend_email_id, f.email::text as email, f.unsubscribe_token
         from friend_email_deliveries d
         join friend_emails f on f.id = d.friend_email_id
        where d.send_id = $1 and d.sent_at is null and f.unsubscribed_at is null
        order by f.email`,
      [row.id]
    );

    let pending = deliveries.length;
    for (const delivery of deliveries) {
      if (Date.now() >= options.deadline) break;
      const started = Date.now();
      try {
        await send(delivery.email, {
          organizationName: row.organization_name,
          ...message,
          unsubscribeUrl: `${options.siteUrl}/unsubscribe?friend=${delivery.unsubscribe_token}`,
          oneClickUnsubscribeUrl: `${options.siteUrl}/api/public/friend-unsubscribe?token=${delivery.unsubscribe_token}`,
        });
        await q.query(
          `update friend_email_deliveries set sent_at = now()
            where send_id = $1 and friend_email_id = $2 and sent_at is null`,
          [row.id, delivery.friend_email_id]
        );
        result.sent++;
        pending--;
      } catch (err) {
        result.failed++;
        console.error("Friends list email failed", { sendId: row.id, err });
      }
      const wait = interval - (Date.now() - started);
      if (wait > 0) await sleep(wait);
    }

    if (pending === 0) await complete(q, row.id);
  }
  return result;
}
