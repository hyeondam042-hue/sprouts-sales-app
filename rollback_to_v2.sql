-- ============================================================================
-- sprouts-sales-app : rollback v3 -> v2  (ASCII-only; run in Supabase SQL Editor)
--   Restores the v2 state: no login, anon CRUD on accounts / visit_logs /
--   sales_reps, activity_logs SELECT+INSERT for anon+authenticated.
--   Also re-upload the v2 app files (work/sprouts-app-v2/) to GitHub afterward,
--   otherwise the v3 login screen stays in the browser.
--
--   NOTE: rows already written by v3 triggers stay (activity_logs, created_by,
--   updated_by). Auth users stay in Authentication > Users; delete them there
--   if you want a clean slate. The profiles table is kept but locked; uncomment
--   the drop line at the bottom if you want it removed.
-- ============================================================================

-- 1) v3 auth -> profile trigger
drop trigger if exists on_auth_user_created on auth.users;
drop function if exists public.handle_new_user();

-- 2) v3 audit / actor triggers
drop trigger if exists sprouts_accounts_before      on public.accounts;
drop trigger if exists sprouts_accounts_audit       on public.accounts;
drop trigger if exists sprouts_accounts_delete_audit on public.accounts;
drop trigger if exists sprouts_visit_logs_before      on public.visit_logs;
drop trigger if exists sprouts_visit_logs_audit       on public.visit_logs;
drop trigger if exists sprouts_visit_logs_delete_audit on public.visit_logs;
drop trigger if exists sprouts_sales_reps_audit       on public.sales_reps;
drop trigger if exists sprouts_sales_reps_delete_audit on public.sales_reps;

drop function if exists public.sprouts_accounts_before();
drop function if exists public.sprouts_accounts_audit();
drop function if exists public.sprouts_accounts_delete_audit();
drop function if exists public.sprouts_visit_logs_before();
drop function if exists public.sprouts_visit_logs_audit();
drop function if exists public.sprouts_visit_logs_delete_audit();
drop function if exists public.sprouts_sales_reps_audit();
drop function if exists public.sprouts_sales_reps_delete_audit();
drop function if exists public.sprouts_changes(jsonb, jsonb, text[]);
drop function if exists public.sprouts_disp(text, jsonb);
drop function if exists public.current_actor_name();

-- 3) policies: drop v3, restore v2 (same as the v2 state after supabase_migration_v2.sql)
drop policy if exists sprouts_auth_accounts          on public.accounts;
drop policy if exists sprouts_auth_visit_logs        on public.visit_logs;
drop policy if exists sprouts_auth_sales_reps        on public.sales_reps;
drop policy if exists sprouts_auth_select_activity_logs on public.activity_logs;
drop policy if exists sprouts_auth_select_profiles   on public.profiles;
drop policy if exists sprouts_auth_update_profiles   on public.profiles;

drop policy if exists sprouts_all_accounts   on public.accounts;
drop policy if exists sprouts_all_visit_logs on public.visit_logs;
drop policy if exists sprouts_all_sales_reps on public.sales_reps;
drop policy if exists sprouts_all_sales      on public.sales;
drop policy if exists sprouts_all_contracts  on public.contracts;
drop policy if exists sprouts_select_activity_logs on public.activity_logs;
drop policy if exists sprouts_insert_activity_logs on public.activity_logs;
drop policy if exists sprouts_update_activity_logs on public.activity_logs;
drop policy if exists sprouts_delete_activity_logs on public.activity_logs;

create policy sprouts_all_accounts on public.accounts
  for all to anon, authenticated
  using (true) with check (true);

create policy sprouts_all_visit_logs on public.visit_logs
  for all to anon, authenticated
  using (true) with check (true);

create policy sprouts_all_sales_reps on public.sales_reps
  for all to anon, authenticated
  using (true) with check (true);

-- legacy v1 tables (as they were left in v2)
create policy sprouts_all_sales on public.sales
  for all to anon, authenticated
  using (true) with check (true);

create policy sprouts_all_contracts on public.contracts
  for all to anon, authenticated
  using (true) with check (true);

create policy sprouts_select_activity_logs on public.activity_logs
  for select to anon, authenticated
  using (true);

create policy sprouts_insert_activity_logs on public.activity_logs
  for insert to anon, authenticated
  with check (true);

-- 4) privileges: back to v2
grant usage on schema public to anon, authenticated;

grant select, insert, update, delete on public.accounts   to anon, authenticated;
grant select, insert, update, delete on public.visit_logs to anon, authenticated;
grant select, insert, update, delete on public.sales_reps to anon, authenticated;
grant select, insert, update, delete on public.sales      to anon, authenticated;
grant select, insert, update, delete on public.contracts  to anon, authenticated;

revoke all on public.activity_logs from anon, authenticated, public;
grant select, insert on public.activity_logs to anon, authenticated;

-- profiles table: keep it but locked (not used by v2)
revoke all on public.profiles from anon, authenticated, public;
-- drop table if exists public.profiles;

notify pgrst, 'reload schema';
