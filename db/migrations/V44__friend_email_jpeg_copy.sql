-- ---------------------------------------------------------------------------
-- A JPEG copy of a photo, for the Friends list email
--
-- Photos are stored as WebP, which Outlook for Windows does not display. When
-- a photo might be emailed to the Friends list (an administrator's group
-- message, or a prayer request while the parish has a list), the browser also
-- uploads a JPEG of the `full` rendition at <photo_key>email. This records
-- that it did, so the public link (GET /api/public/friend-attachments/<token>)
-- serves the JPEG when there is one and the WebP otherwise.
-- ---------------------------------------------------------------------------
alter table group_post_attachments
  add column email_copy boolean not null default false;
alter table prayer_request_images
  add column email_copy boolean not null default false;

-- Only an image is decoded, so only an image can have a copy.
alter table group_post_attachments
  add constraint group_post_attachments_email_copy_only_for_image
    check (kind = 'IMAGE' or not email_copy);
