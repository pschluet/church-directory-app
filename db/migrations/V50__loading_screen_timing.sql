-- How a church's loading screen stays and goes, whichever screen it is using.
--
-- `loading_screen_seconds` is the least time it stays up. 0 is "as fast as
-- possible": it goes the moment the app is ready. `loading_screen_exit` is how
-- it gives way to the app. The plain spinner ignores both.
alter table organizations
  add column loading_screen_seconds smallint not null default 3,
  add column loading_screen_exit    text     not null default 'FADE',
  add constraint organizations_loading_screen_seconds
    check (loading_screen_seconds between 0 and 10),
  add constraint organizations_loading_screen_exit
    check (loading_screen_exit in ('FADE', 'ZOOM', 'SLIDE', 'CIRCLE', 'NONE'));
