-- The Friends email list: people outside the app -- no account, no directory
-- record -- who still hear some of a parish's news by email.
--
-- Two things reach them, and both are opt-in per item rather than standing
-- subscriptions to a feed:
--
--   * a group message an app administrator chose to send to the list, from the
--     + menu of the composer. Plain messages only: an event, poll or sign-up
--     asks for an answer that only a member can give, and photos and files sit
--     behind the app's signed cookies, so none of them survive the trip;
--   * a prayer request whose author ticked "Also email this to the Friends
--     list". It goes out when the request is posted -- after approval when it
--     needed review -- never while it is pending.
--
-- Sending is done by the same scheduled function as notification emails (see
-- api/src/services/friend-email.ts), one message per address, never one with
-- everybody in Bcc.

-- ---------------------------------------------------------------------------
-- friend_emails -- the list itself, one per parish.
--
-- An address that unsubscribes is kept, stamped, rather than deleted: deleting
-- it would let the next bulk paste of an old spreadsheet put it straight back,
-- and the person asked not to be mailed. The admin sees it as "Unsubscribed"
-- and can remove it outright, but cannot resubscribe it.
-- ---------------------------------------------------------------------------
create table friend_emails (
  id                  uuid        primary key default gen_random_uuid(),
  organization_id     uuid        not null references organizations (id) on delete cascade,
  email               citext      not null,
  added_by_person_id  uuid        references persons (id) on delete set null,
  created_at          timestamptz not null default now(),
  unsubscribed_at     timestamptz,
  -- The only credential the unsubscribe link carries, as for
  -- notification_preferences.email_unsubscribe_token (V37).
  unsubscribe_token   uuid        not null default gen_random_uuid(),

  constraint friend_emails_email_not_blank check (btrim(email::text) <> '')
);

create unique index friend_emails_org_email_idx on friend_emails (organization_id, email);
create unique index friend_emails_unsubscribe_token_idx on friend_emails (unsubscribe_token);

-- ---------------------------------------------------------------------------
-- friend_email_sends -- one row per thing to be emailed to the list.
--
-- `ready_at` holds a group message back for a couple of minutes, so one
-- deleted or corrected straight after posting is honoured. The email carries
-- the message as it stands when it is sent, and a deleted one is not sent.
--
-- Cascades from what it is about: a deleted prayer request or a hard-deleted
-- post (retention, a deleted group) takes its send with it.
-- ---------------------------------------------------------------------------
create table friend_email_sends (
  id                    uuid        primary key default gen_random_uuid(),
  organization_id       uuid        not null references organizations (id) on delete cascade,
  group_post_id         uuid        references group_posts (id) on delete cascade,
  prayer_request_id     uuid        references prayer_requests (id) on delete cascade,
  created_by_person_id  uuid        references persons (id) on delete set null,
  created_at            timestamptz not null default now(),
  ready_at              timestamptz not null default now(),
  -- Stamped once every delivery has gone, or once it was abandoned (the post
  -- was deleted first, or it sat undeliverable for a day).
  completed_at          timestamptz,
  -- How many addresses it was sent to; null until the deliveries are made.
  recipient_count       int,

  constraint friend_email_sends_one_subject
    check ((group_post_id is null) <> (prayer_request_id is null))
);

create unique index friend_email_sends_post_idx
  on friend_email_sends (group_post_id) where group_post_id is not null;
create unique index friend_email_sends_prayer_idx
  on friend_email_sends (prayer_request_id) where prayer_request_id is not null;
-- The sender's question every minute: what is not finished yet.
create index friend_email_sends_pending_idx
  on friend_email_sends (ready_at) where completed_at is null;

-- ---------------------------------------------------------------------------
-- friend_email_deliveries -- who one send goes to, and whether it has.
--
-- Written once, for the addresses subscribed when the send is first picked
-- up, then stamped one by one. A run that stops halfway -- the function's time
-- budget, an SES error -- leaves the rest for the next run and mails nobody
-- twice.
-- ---------------------------------------------------------------------------
create table friend_email_deliveries (
  send_id          uuid        not null references friend_email_sends (id) on delete cascade,
  friend_email_id  uuid        not null references friend_emails (id) on delete cascade,
  sent_at          timestamptz,

  primary key (send_id, friend_email_id)
);

-- The author's choice on a prayer request, acted on when it is posted.
alter table prayer_requests
  add column send_to_friends boolean not null default false;
