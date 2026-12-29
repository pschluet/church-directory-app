-- A fourth admin-only switch beside the three in V16__groups.sql: whether only
-- a group's admins may add emoji reactions. Off for every existing group.
alter table groups
  add column reactions_restricted boolean not null default false;
