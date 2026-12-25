-- ---------------------------------------------------------------------------
-- Loading screens: what a church's members see while the app opens.
--
-- `loading_screens` is each church's own library. The standard ones (Christmas,
-- Pascha) are not rows: they are defined once in api/src/types.ts, and
-- customizing one saves a copy here, so nobody can edit a standard screen for
-- every church by accident.
--
-- `photo_key` is a rendition prefix under photos/{org}/loading-screen/, like
-- every other photo key.
-- ---------------------------------------------------------------------------
create table loading_screens (
  id                    uuid        primary key default gen_random_uuid(),
  organization_id       uuid        not null references organizations (id) on delete cascade,
  name                  text        not null,
  artwork               text        not null,
  photo_key             text,
  greeting              text        not null default '',
  animation             text        not null,
  background            text        not null,
  created_by_person_id  uuid        references persons (id) on delete set null,
  created_at            timestamptz not null default now(),
  updated_at            timestamptz not null default now(),

  constraint loading_screens_name_not_blank check (btrim(name) <> ''),
  constraint loading_screens_artwork
    check (artwork in ('CHRISTMAS', 'PASCHA', 'IMAGE', 'NONE')),
  constraint loading_screens_animation
    check (animation in ('NONE', 'FADE', 'ZOOM', 'GLOW', 'SNOW')),
  constraint loading_screens_background
    check (background in ('NIGHT', 'RED', 'GOLD', 'GREEN', 'PURPLE', 'CHARCOAL')),
  constraint loading_screens_image_has_key check ((artwork = 'IMAGE') = (photo_key is not null)),
  constraint loading_screens_shows_something check (artwork <> 'NONE' or btrim(greeting) <> '')
);

create index loading_screens_org_idx on loading_screens (organization_id, created_at);

-- ---------------------------------------------------------------------------
-- Which one a church is using: a standard one, one of its own, or -- both null
-- -- the plain spinner. Deleting the one in use goes back to the spinner.
-- ---------------------------------------------------------------------------
alter table organizations
  add column loading_screen_preset text,
  add column loading_screen_id     uuid references loading_screens (id) on delete set null,
  add constraint organizations_loading_screen_preset
    check (loading_screen_preset in ('CHRISTMAS', 'PASCHA')),
  add constraint organizations_one_loading_screen
    check (loading_screen_preset is null or loading_screen_id is null);
