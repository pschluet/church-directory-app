-- A fifth role, FRIEND_LIST_SENDER, and more than one role per account.
--
-- A Friends list sender is a member who may also email a group message to the
-- parish's Friends email list (see V42) -- until now something only an
-- administrator could do. Managing the list itself stays with administrators.
--
-- It sits on the same rung as PRAYER_REQUEST_ADMIN: a member plus one extra
-- privilege. The two are independent of each other, and the parish wants one
-- person to be able to hold both, so `role` becomes `roles`. The ladder is
-- still a ladder -- USER < (PRAYER_REQUEST_ADMIN, FRIEND_LIST_SENDER) < ADMIN <
-- SUPER_ADMIN -- and only roles on the middle rung combine: an admin already
-- has both privileges, and "member and something else" is just the something
-- else. `isValidRoleSet` in api/src/types.ts is the same rule for the API.
--
-- Every existing account keeps exactly the role it had.

alter table app_users add column roles text[];

update app_users set roles = array[role];

alter table app_users alter column roles set not null;

alter table app_users drop constraint app_users_role_valid;
alter table app_users drop constraint app_users_org_required_unless_super_admin;
alter table app_users drop column role;

alter table app_users
  add constraint app_users_roles_valid
    check (
      cardinality(roles) between 1 and 2
      and roles <@ array['SUPER_ADMIN', 'ADMIN', 'PRAYER_REQUEST_ADMIN', 'FRIEND_LIST_SENDER', 'USER']
      and (
        cardinality(roles) = 1
        or (roles @> array['PRAYER_REQUEST_ADMIN'] and roles @> array['FRIEND_LIST_SENDER'])
      )
    ),
  -- "each admin must be assigned to an organization"; only super admins,
  -- who are cross-organization by definition, may have none.
  add constraint app_users_org_required_unless_super_admin
    check ('SUPER_ADMIN' = any (roles) or organization_id is not null);
