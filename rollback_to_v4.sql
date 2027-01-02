-- ============================================================================
-- sprouts-sales-app : rollback v5 -> v4  (ASCII-only; run in Supabase SQL Editor)
--   Drops inventory_logs / payment_logs (and their triggers, functions, policies)
--   and restores the v4 (v3-state) account delete audit function.
--   Also re-upload the v4 app files (work/sprouts-app-v4/) to GitHub afterward,
--   otherwise the v5 screen stays in the browser.
--
--   NOTE: inventory_logs / payment_logs rows are permanently removed by the DROP.
--   activity_logs rows already written stay (append-only audit trail).
-- ============================================================================

-- 1) triggers + functions of the v5 tables
drop trigger if exists sprouts_inventory_logs_before       on public.inventory_logs;
drop trigger if exists sprouts_inventory_logs_audit        on public.inventory_logs;
drop trigger if exists sprouts_inventory_logs_delete_audit on public.inventory_logs;
drop trigger if exists sprouts_payment_logs_before         on public.payment_logs;
drop trigger if exists sprouts_payment_logs_audit          on public.payment_logs;
drop trigger if exists sprouts_payment_logs_delete_audit   on public.payment_logs;

drop function if exists public.sprouts_inventory_logs_before();
drop function if exists public.sprouts_inventory_logs_audit();
drop function if exists public.sprouts_inventory_logs_delete_audit();
drop function if exists public.sprouts_payment_logs_before();
drop function if exists public.sprouts_payment_logs_audit();
drop function if exists public.sprouts_payment_logs_delete_audit();

-- 2) restore the v3/v4 account delete audit (visit_logs only)
create or replace function public.sprouts_accounts_delete_audit()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_actor text := public.current_actor_name();
  v_rel   jsonb;
  v_n     int;
begin
  if auth.uid() is null and nullif(current_setting('sprouts.actor_override', true), '') is null then
    return old;
  end if;
  select coalesce(jsonb_agg(to_jsonb(v) order by v.visit_date desc nulls last, v.created_at desc), '[]'::jsonb)
    into v_rel
    from public.visit_logs v
   where v.account_id = old.id;
  v_n := jsonb_array_length(v_rel);

  insert into public.activity_logs (actor_name, action, target_type, target_id, target_name, summary, snapshot)
  values (
    v_actor, 'delete', 'account', old.id::text, old.name,
    v_actor || U&' \B2D8\C774 [' || coalesce(old.name, '') || U&'] \C601\C5C5\CC98\B97C \C0AD\C81C\D588\C2B5\B2C8\B2E4.'
      || case when v_n > 0 then U&' (\BC29\BB38 \AE30\B85D ' || v_n || U&'\AC74 \D568\AED8 \C0AD\C81C)' else '' end,
    jsonb_build_object('record', to_jsonb(old), 'related_visit_logs', v_rel)
  );
  return old;
end;
$$;

-- 3) tables
drop table if exists public.inventory_logs;
drop table if exists public.payment_logs;

notify pgrst, 'reload schema';
