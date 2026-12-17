-- A name to go with each address on the Friends email list (V42).
--
-- Both are optional: the email is all the list needs to work, and plenty of
-- addresses arrive from an old spreadsheet with nothing else. A name that is
-- not given is null, never an empty string.

alter table friend_emails
  add column first_name text,
  add column last_name  text,
  add constraint friend_emails_first_name_not_blank check (btrim(first_name) <> ''),
  add constraint friend_emails_last_name_not_blank  check (btrim(last_name) <> '');
