-- Feedback channels: a group whose threads a super admin can hand to Claude.
--
-- A super admin reacts with the eyes emoji to a message in one, and the API
-- sends the whole thread to a Claude Code routine (see
-- api/src/services/group-feedback.ts). What comes back is a link to the
-- session, which only super admins may see.

-- When the group was made a feedback channel; null when it is not one. A time
-- rather than a flag, because only threads started after it are ever sent:
-- people who wrote before then did not write to a feedback channel.
alter table groups
  add column feedback_channel_since timestamptz;

-- ---------------------------------------------------------------------------
-- group_feedback_sessions -- one row per attempt to send a thread.
--
-- Its own table rather than a reply in group_posts: a reply nobody else may
-- read would still show in reply counts, unread badges, notifications and
-- emails.
--
-- The row is written as PENDING and committed *before* Claude is called. The
-- endpoint has no idempotency key, so this claim is the only thing that stops
-- two super admins reacting at once from starting two sessions.
-- ---------------------------------------------------------------------------
create table group_feedback_sessions (
  id                         uuid        primary key default gen_random_uuid(),
  group_id                   uuid        not null references groups (id) on delete cascade,
  root_post_id               uuid        not null references group_posts (id) on delete cascade,
  trigger_post_id            uuid        not null references group_posts (id) on delete cascade,
  triggered_by_app_user_id   uuid        references app_users (id) on delete set null,
  status                     text        not null default 'PENDING',
  -- The newest message that was sent. A reaction to anything up to here is
  -- already answered by this session; one to a later reply starts another.
  covered_through            timestamptz not null,
  session_id                 text,
  session_url                text,
  -- Why it failed: a ClaudeRoutineFailure from services/claude-routine.ts.
  error                      text,
  created_at                 timestamptz not null default clock_timestamp(),

  constraint group_feedback_sessions_status_valid
    check (status in ('PENDING', 'STARTED', 'FAILED')),
  constraint group_feedback_sessions_started_has_url
    check ((status = 'STARTED') = (session_url is not null)),
  constraint group_feedback_sessions_failed_has_error
    check ((status = 'FAILED') = (error is not null))
);

create index group_feedback_sessions_root_idx
  on group_feedback_sessions (root_post_id, created_at);

-- An open thread shows the session as soon as it exists, by the same poll as
-- everything else (V20).
create trigger group_feedback_sessions_touch_activity
  after insert or update on group_feedback_sessions
  for each row execute function touch_group_activity();
