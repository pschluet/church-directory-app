import { type Queryable, one } from "../db";
import { groupAttachmentFileUrl, photoUrls } from "../photos";
import type { GroupAccess } from "./groups";
import { groupMentionsSubselect, toGroupMentionDtos } from "./group-mentions";
import { type ReactionRow, reactionsSubselect, toReactionDtos } from "./reactions";
import { SIGNUP_COLUMNS, toGroupSignupDto, type SignupColumnsRow } from "./group-signups";
import {
  fullName,
  type GroupPostAttachmentDto,
  type GroupPostDto,
  type GroupPostKind,
  type GroupMentionDto,
  type GroupRsvpResponse,
} from "../types";

/**
 * Reading group posts -- the feed, a thread's replies, and a single post.
 *
 * One query shape serves all three: `GROUP_POST_SELECT` aggregates each post's
 * attachments and mentions as JSON, the same way `PRAYER_REQUEST_SELECT`
 * aggregates its images, so a list of N posts costs one query rather than N+1.
 * RSVP counts and the caller's own RSVP are scalar subqueries for the same
 * reason -- cheap, and only ever relevant for an EVENT-kind post. A poll's
 * options come back as one JSON array with each option's voters inside it, so
 * results need no second query either.
 *
 * `$1` is always the caller's own `app_user_id`, bound first in every query
 * that uses this SELECT, so "my RSVP" can be resolved without a second round
 * trip and without every other caller's `$N` numbering having to shift around
 * it.
 */
/**
 * The caller's family, less the caller -- the people anyone may RSVP or sign
 * up for besides themselves -- with each one's RSVP to this post when it is an
 * event. Only for events and sign-ups, the two kinds you can answer for
 * someone, and only family in the group's own parish (a super admin looking
 * at another parish has no family there).
 */
const HOUSEHOLD_SUBSELECT = `(
           case when p.kind in ('EVENT', 'SIGNUP') then (
             select coalesce(
                      json_agg(
                        json_build_object(
                          'personId', fp.id,
                          'firstName', fp.first_name,
                          'lastName', fp.last_name,
                          'photoKey', fp.photo_key,
                          'response', fr.response,
                          'guestCount', fr.guest_count
                        )
                        order by fp.family_order nulls last, fp.first_name, fp.id
                      ),
                      '[]'::json
                    )
               from persons me
               join persons_resolved fp
                 on fp.family_id = me.family_id and fp.id <> me.id and fp.deleted_at is null
               left join group_event_rsvps fr on fr.post_id = p.id and fr.person_id = fp.id
              where me.app_user_id = $1
                and me.deleted_at is null
                and fp.organization_id = (select hg.organization_id from groups hg where hg.id = p.group_id)
           ) end
         )`;

export const GROUP_POST_SELECT = `
  select p.id,
         p.group_id,
         p.author_person_id,
         a.first_name as author_first_name,
         a.last_name as author_last_name,
         a.photo_key as author_photo_key,
         p.parent_post_id,
         p.kind,
         p.body,
         p.mentions_everyone,
         p.edited_at,
         p.deleted_at,
         (p.deleted_by_person_id = p.author_person_id) as deleted_by_self,
         p.created_at,
         ge.title as event_title,
         ge.description as event_description,
         ge.event_date,
         ge.start_time,
         ge.end_time,
         ge.location as event_location,
         ge.share_token,
         ge.public_rsvp_enabled,
         gpl.question as poll_question,
         gpl.allows_multiple as poll_allows_multiple,${SIGNUP_COLUMNS},
         (
           select coalesce(
                    json_agg(
                      json_build_object(
                        'id', o.id,
                        'label', o.label,
                        'voters', (
                          select coalesce(
                                   json_agg(
                                     json_build_object(
                                       'appUserId', v.app_user_id,
                                       'personId', vp.id,
                                       'firstName', vp.first_name,
                                       'lastName', vp.last_name
                                     )
                                     order by v.created_at
                                   ),
                                   '[]'::json
                                 )
                            from group_poll_votes v
                            join persons_resolved vp on vp.app_user_id = v.app_user_id
                           where v.option_id = o.id
                        )
                      )
                      order by o.position
                    ),
                    '[]'::json
                  )
             from group_poll_options o
            where o.post_id = p.id
         ) as poll_options,
         (select count(distinct v.app_user_id)::int
            from group_poll_votes v where v.post_id = p.id) as poll_voter_count,
         (select count(*)::int from group_posts r where r.parent_post_id = p.id) as reply_count,
         (select max(r.created_at) from group_posts r where r.parent_post_id = p.id) as last_reply_at,
         (
           select coalesce(
                    json_agg(
                      json_build_object(
                        'id', att.id,
                        'kind', att.kind,
                        'filename', att.filename,
                        'contentType', att.content_type,
                        'byteSize', att.byte_size,
                        'photoKey', att.photo_key,
                        'width', att.width,
                        'height', att.height
                      )
                      order by att.position
                    ),
                    '[]'::json
                  )
             from group_post_attachments att
            where att.post_id = p.id
         ) as attachments,
         (
           select coalesce(
                    json_agg(
                      json_build_object(
                        'appUserId', m.app_user_id,
                        'personId', mp.id,
                        'firstName', mp.first_name,
                        'lastName', mp.last_name
                      )
                    ),
                    '[]'::json
                  )
             from group_post_mentions m
             join persons_resolved mp on mp.app_user_id = m.app_user_id
            where m.post_id = p.id
         ) as mentions,
         ${groupMentionsSubselect("p.body", "(select pg.organization_id from groups pg where pg.id = p.group_id)", "$1")} as group_mentions,
         ${reactionsSubselect("group_post_reactions", "post_id", "p.id")} as reactions,
         (select count(*) filter (where r.response = 'YES')::int
            from group_event_rsvps r where r.post_id = p.id) as rsvp_yes,
         (select count(*) filter (where r.response = 'NO')::int
            from group_event_rsvps r where r.post_id = p.id) as rsvp_no,
         (select count(*) filter (where r.response = 'MAYBE')::int
            from group_event_rsvps r where r.post_id = p.id) as rsvp_maybe,
         (select r.response from group_event_rsvps r join persons me on me.id = r.person_id
           where r.post_id = p.id and me.app_user_id = $1) as my_rsvp_response,
         (select r.guest_count from group_event_rsvps r join persons me on me.id = r.person_id
           where r.post_id = p.id and me.app_user_id = $1) as my_rsvp_guest_count,
         ${HOUSEHOLD_SUBSELECT} as caller_household,
         (select coalesce(sum(1 + pr.guest_count), 0)::int
            from group_event_public_rsvps pr where pr.post_id = p.id) as rsvp_public_attending,
         fes.id is not null as friends_email,
         fes.completed_at is not null as friends_email_done,
         (select count(*)::int from friend_email_deliveries d
           where d.send_id = fes.id and d.sent_at is not null) as friends_email_sent
    from group_posts p
    join persons_resolved a on a.id = p.author_person_id
    left join group_events ge on ge.post_id = p.id
    left join group_polls gpl on gpl.post_id = p.id
    left join group_signups gsu on gsu.post_id = p.id
    left join friend_email_sends fes on fes.group_post_id = p.id
`;

interface AttachmentRow {
  id: string;
  kind: "IMAGE" | "FILE";
  filename: string;
  contentType: string;
  byteSize: number;
  photoKey: string;
  width: number | null;
  height: number | null;
}

interface PollOptionRow {
  id: string;
  label: string;
  voters: MentionRow[];
}

interface MentionRow {
  appUserId: string;
  personId: string;
  firstName: string;
  lastName: string | null;
}

export interface GroupPostRow extends SignupColumnsRow {
  id: string;
  group_id: string;
  author_person_id: string;
  author_first_name: string;
  author_last_name: string | null;
  author_photo_key: string | null;
  parent_post_id: string | null;
  kind: GroupPostKind;
  body: string | null;
  mentions_everyone: boolean;
  edited_at: Date | string | null;
  deleted_at: Date | string | null;
  deleted_by_self: boolean | null;
  created_at: Date | string;
  event_title: string | null;
  event_description: string | null;
  event_date: Date | string | null;
  start_time: string | null;
  end_time: string | null;
  event_location: string | null;
  share_token: string | null;
  public_rsvp_enabled: boolean | null;
  poll_question: string | null;
  poll_allows_multiple: boolean | null;
  poll_options: PollOptionRow[];
  poll_voter_count: number;
  reply_count: number;
  last_reply_at: Date | string | null;
  attachments: AttachmentRow[];
  mentions: MentionRow[];
  group_mentions: GroupMentionDto[] | null;
  reactions: ReactionRow[];
  rsvp_yes: number;
  rsvp_no: number;
  rsvp_maybe: number;
  my_rsvp_response: GroupRsvpResponse | null;
  my_rsvp_guest_count: number | null;
  /** Null for a post that is neither an event nor a sign-up. */
  caller_household: HouseholdRow[] | null;
  rsvp_public_attending: number;
  /** Whether it was also sent to the Friends email list; see V42. */
  friends_email: boolean;
  friends_email_done: boolean;
  friends_email_sent: number;
}

function toAttachmentDto(row: AttachmentRow): GroupPostAttachmentDto {
  const isImage = row.kind === "IMAGE";
  const { thumbUrl, fullUrl } = isImage
    ? photoUrls(row.photoKey)
    : { thumbUrl: null, fullUrl: null };
  return {
    id: row.id,
    kind: row.kind,
    filename: row.filename,
    contentType: row.contentType,
    byteSize: row.byteSize,
    thumbUrl,
    fullUrl,
    width: row.width,
    height: row.height,
    downloadUrl: isImage ? null : groupAttachmentFileUrl(row.photoKey),
  };
}

/** yyyy-mm-dd, as the browser sent it -- see V16__groups.sql for why this is a naive local date. */
function toIsoDate(value: Date | string): string {
  if (typeof value === "string") return value.slice(0, 10);
  return value.toISOString().slice(0, 10);
}

/** HH:MM, trimming the seconds Postgres's `time` type returns. */
export interface HouseholdRow {
  personId: string;
  firstName: string;
  lastName: string | null;
  photoKey: string | null;
  response: GroupRsvpResponse | null;
  guestCount: number | null;
}

function toHm(value: string | null): string | null {
  return value ? value.slice(0, 5) : null;
}

export function toGroupPostDto(
  row: GroupPostRow,
  access: GroupAccess,
  callerPersonId: string | null
): GroupPostDto {
  const isMine = callerPersonId !== null && callerPersonId === row.author_person_id;
  const isDeleted = row.deleted_at !== null;
  // The event's or sign-up's author, a group admin, or a parish admin: may
  // answer for anyone in the parish, not only themselves and their family.
  const canManage = isMine || access.canModerate;
  const household = row.caller_household ?? [];

  return {
    id: row.id,
    groupId: row.group_id,
    authorPersonId: row.author_person_id,
    authorName: fullName({ firstName: row.author_first_name, lastName: row.author_last_name }),
    authorThumbUrl: photoUrls(row.author_photo_key).thumbUrl,
    parentPostId: row.parent_post_id,
    kind: row.kind,
    body: isDeleted ? null : row.body,
    editedAt: row.edited_at ? new Date(row.edited_at).toISOString() : null,
    deletedAt: row.deleted_at ? new Date(row.deleted_at).toISOString() : null,
    deletedBySelf: isDeleted ? row.deleted_by_self : null,
    createdAt: new Date(row.created_at).toISOString(),
    attachments: isDeleted ? [] : row.attachments.map(toAttachmentDto),
    mentions: isDeleted
      ? []
      : row.mentions.map((m) => ({
          appUserId: m.appUserId,
          personId: m.personId,
          name: fullName({ firstName: m.firstName, lastName: m.lastName }),
        })),
    mentionsEveryone: !isDeleted && row.mentions_everyone,
    groupMentions: isDeleted ? [] : toGroupMentionDtos(row.group_mentions),
    // A tombstone keeps no reactions, as it keeps no attachments.
    reactions: isDeleted ? [] : toReactionDtos(row.reactions, callerPersonId),
    event:
      row.kind === "EVENT" && row.event_date !== null
        ? {
            title: row.event_title ?? "",
            description: row.event_description,
            eventDate: toIsoDate(row.event_date),
            startTime: toHm(row.start_time),
            endTime: toHm(row.end_time),
            location: row.event_location,
            rsvpCounts: {
              yes: row.rsvp_yes,
              no: row.rsvp_no,
              maybe: row.rsvp_maybe,
              publicAttending: row.rsvp_public_attending,
            },
            myRsvp:
              row.my_rsvp_response !== null
                ? { response: row.my_rsvp_response, guestCount: row.my_rsvp_guest_count ?? 0 }
                : null,
            shareToken: row.share_token ?? "",
            publicRsvpEnabled: row.public_rsvp_enabled === true,
            household: household.map((h) => ({
              personId: h.personId,
              name: fullName({ firstName: h.firstName, lastName: h.lastName }),
              thumbUrl: photoUrls(h.photoKey).thumbUrl,
              rsvp:
                h.response !== null
                  ? { response: h.response, guestCount: h.guestCount ?? 0 }
                  : null,
            })),
            canRsvpForAnyone: canManage,
          }
        : null,
    // A deleted poll is gone entirely, as a deleted message's text is.
    poll:
      row.kind === "POLL" && row.poll_question !== null && !isDeleted
        ? {
            question: row.poll_question,
            allowsMultiple: row.poll_allows_multiple === true,
            voterCount: row.poll_voter_count,
            options: row.poll_options.map((option) => ({
              id: option.id,
              label: option.label,
              voteCount: option.voters.length,
              votedByMe: option.voters.some((v) => v.personId === callerPersonId),
              voters: option.voters.map((v) => ({
                personId: v.personId,
                name: fullName({ firstName: v.firstName, lastName: v.lastName }),
              })),
            })),
          }
        : null,
    // A deleted sign-up is gone, as a deleted poll is.
    signup:
      row.kind === "SIGNUP" && row.signup_title !== null && !isDeleted
        ? toGroupSignupDto(row, {
            callerPersonId,
            household,
            canManage,
            deleted: isDeleted,
          })
        : null,
    replyCount: row.reply_count,
    lastReplyAt: row.last_reply_at ? new Date(row.last_reply_at).toISOString() : null,
    // A poll is never edited: changing an option would change what people voted for.
    canEdit: !isDeleted && isMine && row.kind !== "POLL",
    canDelete: !isDeleted && (isMine || access.canModerate),
    canReport: !isDeleted && !isMine && access.canReadContent,
    canRestore: isDeleted && row.kind === "EVENT" && isMine && row.deleted_by_self === true,
    friendsEmail:
      row.friends_email && !isDeleted
        ? {
            status: row.friends_email_done ? "SENT" : "PENDING",
            recipients: row.friends_email_sent,
          }
        : null,
  };
}

export async function loadGroupPostRow(
  q: Queryable,
  callerAppUserId: string,
  postId: string,
  groupId: string
): Promise<GroupPostRow | null> {
  return one<GroupPostRow>(q, `${GROUP_POST_SELECT} where p.id = $2 and p.group_id = $3`, [
    callerAppUserId,
    postId,
    groupId,
  ]);
}
