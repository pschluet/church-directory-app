-- Theophany: a third standard loading screen, with a picture, an animation and
-- a background of its own that any other screen may use too. The lists are the
-- ones in api/src/types.ts; see V49__loading_screens.sql.
alter table loading_screens
  drop constraint loading_screens_artwork,
  drop constraint loading_screens_animation,
  drop constraint loading_screens_background,
  add constraint loading_screens_artwork
    check (artwork in ('CHRISTMAS', 'THEOPHANY', 'PASCHA', 'IMAGE', 'NONE')),
  add constraint loading_screens_animation
    check (animation in ('NONE', 'FADE', 'ZOOM', 'GLOW', 'SNOW', 'RIPPLE')),
  add constraint loading_screens_background
    check (background in ('NIGHT', 'JORDAN', 'RED', 'GOLD', 'GREEN', 'PURPLE', 'CHARCOAL'));

alter table organizations
  drop constraint organizations_loading_screen_preset,
  add constraint organizations_loading_screen_preset
    check (loading_screen_preset in ('CHRISTMAS', 'THEOPHANY', 'PASCHA'));
