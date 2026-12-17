-- ---------------------------------------------------------------------------
-- Public links to the photos and files of a Friends list email
--
-- A Friends list reader has no account, so cannot get the signed cookies that
-- open /photos/*. Each attachment gets an unguessable token instead, and
-- GET /api/public/friend-attachments/<token> redirects to a short-lived S3 URL
-- -- but only while the message is still there and was sent to the Friends
-- list (or the prayer request is still approved). The token alone opens
-- nothing; that check runs on every click, so a link lasts exactly as long as
-- the post does.
-- ---------------------------------------------------------------------------
alter table group_post_attachments
  add column public_token uuid not null default gen_random_uuid();
create unique index group_post_attachments_public_token_idx
  on group_post_attachments (public_token);

alter table prayer_request_images
  add column public_token uuid not null default gen_random_uuid();
create unique index prayer_request_images_public_token_idx
  on prayer_request_images (public_token);
