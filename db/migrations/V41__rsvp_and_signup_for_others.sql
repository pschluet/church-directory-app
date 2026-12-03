-- RSVPs and sign-up entries belong to a *person*, not an account.
--
-- Until now both were keyed by `app_user_id`: you could only ever answer for
-- yourself. Two kinds of people now answer for someone else:
--
--   * anyone, for a member of their own family -- a parent RSVPing for the
--     children, who usually have no account at all;
--   * the event's or sign-up's author, a group admin, or a parish admin, for
--     anyone in the parish -- the organizer filling in the people who told
--     them in the narthex.
--
-- So each row now names the person it is for (`person_id`), and separately
-- who wrote it (`responded_by_app_user_id` / `signed_up_by_app_user_id`) --
-- which is what the roster's "added by" line and the live-activity check
-- ("did somebody *else* change something?") read. Existing rows were all
-- written by their own person, so both columns come from the same account.
--
-- An account with no person record (a bootstrap super admin) has nobody to
-- answer as; any rows of theirs could never be shown on a roster anyway
-- (loadGroupEventRsvps inner-joins persons), so they are dropped.

-- ---------------------------------------------------------------------------
-- group_event_rsvps
-- ---------------------------------------------------------------------------
alter table group_event_rsvps add column person_id uuid references persons (id) on delete cascade;

update group_event_rsvps r
   set person_id = p.id
  from persons p
 where p.app_user_id = r.app_user_id;

delete from group_event_rsvps where person_id is null;

alter table group_event_rsvps drop constraint group_event_rsvps_pkey;
alter table group_event_rsvps alter column person_id set not null;
alter table group_event_rsvps add primary key (post_id, person_id);

alter table group_event_rsvps rename column app_user_id to responded_by_app_user_id;
alter table group_event_rsvps alter column responded_by_app_user_id drop not null;
alter table group_event_rsvps drop constraint group_event_rsvps_app_user_id_fkey;
alter table group_event_rsvps
  add constraint group_event_rsvps_responded_by_fkey
    foreign key (responded_by_app_user_id) references app_users (id) on delete set null;

create index group_event_rsvps_person_idx on group_event_rsvps (person_id);

-- ---------------------------------------------------------------------------
-- group_signup_entries
-- ---------------------------------------------------------------------------
alter table group_signup_entries add column person_id uuid references persons (id) on delete cascade;

update group_signup_entries e
   set person_id = p.id
  from persons p
 where p.app_user_id = e.app_user_id;

delete from group_signup_entries where app_user_id is not null and person_id is null;

drop index group_signup_entries_member_once_idx;
alter table group_signup_entries drop constraint group_signup_entries_member_or_public;

alter table group_signup_entries rename column app_user_id to signed_up_by_app_user_id;
alter table group_signup_entries drop constraint group_signup_entries_app_user_id_fkey;
alter table group_signup_entries
  add constraint group_signup_entries_signed_up_by_fkey
    foreign key (signed_up_by_app_user_id) references app_users (id) on delete set null;

-- A member's entry names the person; a stranger's carries their own name,
-- address and edit token instead. Who *wrote* a member's entry is
-- informational and may outlive the account that did.
alter table group_signup_entries
  add constraint group_signup_entries_member_or_public check (
    (person_id is not null
       and first_name is null and last_name is null and email is null
       and edit_token_hash is null)
    or
    (person_id is null and signed_up_by_app_user_id is null
       and btrim(first_name) <> '' and btrim(last_name) <> '' and btrim(email) <> ''
       and edit_token_hash is not null)
  );

-- Still one entry per person per slot -- now per *person*, so a parent can
-- sign up themselves and each child for the same slot.
create unique index group_signup_entries_member_once_idx
  on group_signup_entries (slot_id, person_id) where person_id is not null;
