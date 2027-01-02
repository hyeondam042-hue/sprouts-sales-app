-- ============================================================================
-- sprouts-sales-app v5 migration  (ASCII-only; run in Supabase SQL Editor)
--   v5 = stock ledger (inventory_logs) + payment / settlement ledger (payment_logs)
--        - the same security model as v3:
--            * RLS + grants: authenticated only. anon gets NOTHING (HTTP 401).
--            * created_by / updated_by / updated_at are forced by BEFORE triggers
--              from public.current_actor_name() (the real logged-in account).
--            * activity_logs rows are written ONLY by SECURITY DEFINER triggers
--              (create / update / delete with a before-delete snapshot).
--        - stock_delta is always derived on the server from move_type + qty:
--            +qty for inbound types, -qty for outbound types.
--   Idempotent: safe to run again.
--   Rollback to v4: rollback_to_v4.sql
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1) tables
-- ----------------------------------------------------------------------------
create table if not exists public.inventory_logs (
  id          uuid primary key default gen_random_uuid(),
  account_id  uuid not null references public.accounts(id) on delete cascade,
  item        text not null,
  move_type   text not null,
  qty         integer not null,
  stock_delta integer not null,
  unit_price  integer,
  moved_at    date not null default current_date,
  note        text,
  created_by  text,
  updated_by  text,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  constraint inventory_logs_item_chk check (item in (U&'\C219\C8FC', U&'\CF69\B098\BB3C')),
  constraint inventory_logs_move_type_chk check (move_type in (U&'\CD08\B3C4\AE54\AE30', U&'\BCF4\CDA9', U&'\D310\B9E4', U&'\BC18\D488\D3D0\AE30', U&'\AD50\CCB4\C785\ACE0')),
  constraint inventory_logs_qty_chk check (qty > 0),
  constraint inventory_logs_stock_delta_chk check (
    stock_delta = case when move_type in (U&'\CD08\B3C4\AE54\AE30', U&'\BCF4\CDA9', U&'\AD50\CCB4\C785\ACE0') then qty else -qty end
  ),
  constraint inventory_logs_unit_price_chk check (unit_price is null or unit_price >= 0)
);

create table if not exists public.payment_logs (
  id         uuid primary key default gen_random_uuid(),
  account_id uuid not null references public.accounts(id) on delete cascade,
  entry_type text not null,
  amount     integer not null,
  method     text,
  entry_date date not null default current_date,
  note       text,
  created_by text,
  updated_by text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint payment_logs_entry_type_chk check (entry_type in (U&'\CCAD\AD6C', U&'\C785\AE08', U&'\CC28\AC10')),
  constraint payment_logs_amount_chk check (amount > 0)
);

create index if not exists idx_inventory_logs_account    on public.inventory_logs (account_id);
create index if not exists idx_inventory_logs_moved_at   on public.inventory_logs (moved_at desc);
create index if not exists idx_inventory_logs_acc_item   on public.inventory_logs (account_id, item);
create index if not exists idx_payment_logs_account      on public.payment_logs (account_id);
create index if not exists idx_payment_logs_entry_date   on public.payment_logs (entry_date desc);

-- ----------------------------------------------------------------------------
-- 2) inventory_logs : BEFORE trigger (actor + stock_delta), audit, delete audit
-- ----------------------------------------------------------------------------
create or replace function public.sprouts_inventory_logs_before()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_actor text;
begin
  v_actor := public.current_actor_name();
  if tg_op = 'INSERT' then
    new.created_by := v_actor;
    new.updated_by := v_actor;
    new.updated_at := now();
    if new.created_at is null then new.created_at := now(); end if;
  else
    new.created_by := old.created_by;
    new.created_at := old.created_at;
    new.updated_by := v_actor;
    new.updated_at := now();
  end if;
  -- stock_delta is derived on the server; a client-supplied value is ignored
  if new.move_type in (U&'\CD08\B3C4\AE54\AE30', U&'\BCF4\CDA9', U&'\AD50\CCB4\C785\ACE0') then
    new.stock_delta := new.qty;
  else
    new.stock_delta := -new.qty;
  end if;
  return new;
end;
$$;

create or replace function public.sprouts_inventory_logs_audit()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_actor   text;
  v_tname   text;
  v_changes jsonb;
  v_fields  text[] := array['account_id','item','move_type','qty','stock_delta','unit_price','moved_at','note'];
begin
  if auth.uid() is null and nullif(current_setting('sprouts.actor_override', true), '') is null then
    return new;
  end if;
  v_actor := public.current_actor_name();
  select coalesce(name, '') into v_tname from public.accounts where id = new.account_id;
  v_tname := coalesce(nullif(v_tname, ''), U&'\C7AC\ACE0 \AE30\B85D');

  if tg_op = 'INSERT' then
    insert into public.activity_logs (actor_name, action, target_type, target_id, target_name, summary, snapshot)
    values (
      v_actor, 'create', 'inventory_log', new.id::text, v_tname,
      v_actor || U&' \B2D8\C774 [' || v_tname || '] ' || new.item || U&' \C7AC\ACE0\B97C \AE30\B85D\D588\C2B5\B2C8\B2E4. (' || new.move_type || ' ' || new.qty::text || U&'\AC1C)',
      jsonb_build_object('after', to_jsonb(new))
    );
    return new;
  end if;

  v_changes := public.sprouts_changes(to_jsonb(old), to_jsonb(new), v_fields);
  if jsonb_array_length(v_changes) = 0 then
    return new;
  end if;
  insert into public.activity_logs (actor_name, action, target_type, target_id, target_name, summary, snapshot)
  values (
    v_actor, 'update', 'inventory_log', new.id::text, v_tname,
    v_actor || U&' \B2D8\C774 [' || v_tname || U&'] \C7AC\ACE0 \AE30\B85D\C744 \C218\C815\D588\C2B5\B2C8\B2E4. (' || new.item || ' ' || new.move_type || ' ' || new.qty::text || U&'\AC1C)',
    jsonb_build_object('before', to_jsonb(old), 'after', to_jsonb(new), 'changes', v_changes)
  );
  return new;
end;
$$;

create or replace function public.sprouts_inventory_logs_delete_audit()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_actor text := public.current_actor_name();
  v_tname text;
begin
  if auth.uid() is null and nullif(current_setting('sprouts.actor_override', true), '') is null then
    return old;
  end if;
  -- cascaded together with its account: the account delete log already carries it
  if old.account_id is not null
     and not exists (select 1 from public.accounts a where a.id = old.account_id) then
    return old;
  end if;
  select coalesce(name, '') into v_tname from public.accounts where id = old.account_id;
  v_tname := coalesce(nullif(v_tname, ''), U&'\C7AC\ACE0 \AE30\B85D');
  insert into public.activity_logs (actor_name, action, target_type, target_id, target_name, summary, snapshot)
  values (
    v_actor, 'delete', 'inventory_log', old.id::text, v_tname,
    v_actor || U&' \B2D8\C774 [' || v_tname || U&'] \C7AC\ACE0 \AE30\B85D\C744 \C0AD\C81C\D588\C2B5\B2C8\B2E4. (' || old.item || ' ' || old.move_type || ' ' || old.qty::text || U&'\AC1C)',
    jsonb_build_object('record', to_jsonb(old))
  );
  return old;
end;
$$;

drop trigger if exists sprouts_inventory_logs_before on public.inventory_logs;
create trigger sprouts_inventory_logs_before
  before insert or update on public.inventory_logs
  for each row execute function public.sprouts_inventory_logs_before();

drop trigger if exists sprouts_inventory_logs_audit on public.inventory_logs;
create trigger sprouts_inventory_logs_audit
  after insert or update on public.inventory_logs
  for each row execute function public.sprouts_inventory_logs_audit();

drop trigger if exists sprouts_inventory_logs_delete_audit on public.inventory_logs;
create trigger sprouts_inventory_logs_delete_audit
  before delete on public.inventory_logs
  for each row execute function public.sprouts_inventory_logs_delete_audit();

-- ----------------------------------------------------------------------------
-- 3) payment_logs : BEFORE trigger (actor), audit, delete audit
-- ----------------------------------------------------------------------------
create or replace function public.sprouts_payment_logs_before()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_actor text;
begin
  v_actor := public.current_actor_name();
  if tg_op = 'INSERT' then
    new.created_by := v_actor;
    new.updated_by := v_actor;
    new.updated_at := now();
    if new.created_at is null then new.created_at := now(); end if;
  else
    new.created_by := old.created_by;
    new.created_at := old.created_at;
    new.updated_by := v_actor;
    new.updated_at := now();
  end if;
  return new;
end;
$$;

create or replace function public.sprouts_payment_logs_audit()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_actor   text;
  v_tname   text;
  v_changes jsonb;
  v_fields  text[] := array['account_id','entry_type','amount','method','entry_date','note'];
begin
  if auth.uid() is null and nullif(current_setting('sprouts.actor_override', true), '') is null then
    return new;
  end if;
  v_actor := public.current_actor_name();
  select coalesce(name, '') into v_tname from public.accounts where id = new.account_id;
  v_tname := coalesce(nullif(v_tname, ''), U&'\C785\AE08\00B7\CCAD\AD6C');

  if tg_op = 'INSERT' then
    insert into public.activity_logs (actor_name, action, target_type, target_id, target_name, summary, snapshot)
    values (
      v_actor, 'create', 'payment_log', new.id::text, v_tname,
      v_actor || U&' \B2D8\C774 [' || v_tname || U&'] \C785\AE08\00B7\CCAD\AD6C\B97C \AE30\B85D\D588\C2B5\B2C8\B2E4. (' || new.entry_type || ' ' || to_char(new.amount, 'FM999,999,999,999') || U&'\C6D0)',
      jsonb_build_object('after', to_jsonb(new))
    );
    return new;
  end if;

  v_changes := public.sprouts_changes(to_jsonb(old), to_jsonb(new), v_fields);
  if jsonb_array_length(v_changes) = 0 then
    return new;
  end if;
  insert into public.activity_logs (actor_name, action, target_type, target_id, target_name, summary, snapshot)
  values (
    v_actor, 'update', 'payment_log', new.id::text, v_tname,
    v_actor || U&' \B2D8\C774 [' || v_tname || U&'] \C785\AE08\00B7\CCAD\AD6C \AE30\B85D\C744 \C218\C815\D588\C2B5\B2C8\B2E4. (' || new.entry_type || ' ' || to_char(new.amount, 'FM999,999,999,999') || U&'\C6D0)',
    jsonb_build_object('before', to_jsonb(old), 'after', to_jsonb(new), 'changes', v_changes)
  );
  return new;
end;
$$;

create or replace function public.sprouts_payment_logs_delete_audit()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_actor text := public.current_actor_name();
  v_tname text;
begin
  if auth.uid() is null and nullif(current_setting('sprouts.actor_override', true), '') is null then
    return old;
  end if;
  -- cascaded together with its account: the account delete log already carries it
  if old.account_id is not null
     and not exists (select 1 from public.accounts a where a.id = old.account_id) then
    return old;
  end if;
  select coalesce(name, '') into v_tname from public.accounts where id = old.account_id;
  v_tname := coalesce(nullif(v_tname, ''), U&'\C785\AE08\00B7\CCAD\AD6C');
  insert into public.activity_logs (actor_name, action, target_type, target_id, target_name, summary, snapshot)
  values (
    v_actor, 'delete', 'payment_log', old.id::text, v_tname,
    v_actor || U&' \B2D8\C774 [' || v_tname || U&'] \C785\AE08\00B7\CCAD\AD6C \AE30\B85D\C744 \C0AD\C81C\D588\C2B5\B2C8\B2E4. (' || old.entry_type || ' ' || to_char(old.amount, 'FM999,999,999,999') || U&'\C6D0)',
    jsonb_build_object('record', to_jsonb(old))
  );
  return old;
end;
$$;

drop trigger if exists sprouts_payment_logs_before on public.payment_logs;
create trigger sprouts_payment_logs_before
  before insert or update on public.payment_logs
  for each row execute function public.sprouts_payment_logs_before();

drop trigger if exists sprouts_payment_logs_audit on public.payment_logs;
create trigger sprouts_payment_logs_audit
  after insert or update on public.payment_logs
  for each row execute function public.sprouts_payment_logs_audit();

drop trigger if exists sprouts_payment_logs_delete_audit on public.payment_logs;
create trigger sprouts_payment_logs_delete_audit
  before delete on public.payment_logs
  for each row execute function public.sprouts_payment_logs_delete_audit();

-- ----------------------------------------------------------------------------
-- 4) accounts delete audit : also preserve inventory_logs / payment_logs that
--    are removed together with the account (ON DELETE CASCADE)
-- ----------------------------------------------------------------------------
create or replace function public.sprouts_accounts_delete_audit()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_actor text := public.current_actor_name();
  v_rel   jsonb;
  v_inv   jsonb;
  v_pay   jsonb;
  v_n     int;
  v_ni    int;
  v_np    int;
begin
  if auth.uid() is null and nullif(current_setting('sprouts.actor_override', true), '') is null then
    return old;
  end if;
  select coalesce(jsonb_agg(to_jsonb(v) order by v.visit_date desc nulls last, v.created_at desc), '[]'::jsonb)
    into v_rel
    from public.visit_logs v
   where v.account_id = old.id;
  v_n := jsonb_array_length(v_rel);

  select coalesce(jsonb_agg(to_jsonb(i) order by i.moved_at desc, i.created_at desc), '[]'::jsonb)
    into v_inv
    from public.inventory_logs i
   where i.account_id = old.id;
  v_ni := jsonb_array_length(v_inv);

  select coalesce(jsonb_agg(to_jsonb(p) order by p.entry_date desc, p.created_at desc), '[]'::jsonb)
    into v_pay
    from public.payment_logs p
   where p.account_id = old.id;
  v_np := jsonb_array_length(v_pay);

  insert into public.activity_logs (actor_name, action, target_type, target_id, target_name, summary, snapshot)
  values (
    v_actor, 'delete', 'account', old.id::text, old.name,
    v_actor || U&' \B2D8\C774 [' || coalesce(old.name, '') || U&'] \C601\C5C5\CC98\B97C \C0AD\C81C\D588\C2B5\B2C8\B2E4.'
      || case when v_n > 0 then U&' (\BC29\BB38 \AE30\B85D ' || v_n::text || U&'\AC74 \D568\AED8 \C0AD\C81C)' else '' end
      || case when v_ni > 0 then U&' (\C7AC\ACE0 \AE30\B85D ' || v_ni::text || U&'\AC74 \D568\AED8 \C0AD\C81C)' else '' end
      || case when v_np > 0 then U&' (\C785\AE08\00B7\CCAD\AD6C ' || v_np::text || U&'\AC74 \D568\AED8 \C0AD\C81C)' else '' end,
    jsonb_build_object(
      'record', to_jsonb(old),
      'related_visit_logs', v_rel,
      'related_inventory_logs', v_inv,
      'related_payment_logs', v_pay
    )
  );
  return old;
end;
$$;

-- ----------------------------------------------------------------------------
-- 5) row level security : authenticated only (anon locked out completely)
-- ----------------------------------------------------------------------------
drop policy if exists sprouts_auth_inventory_logs on public.inventory_logs;
drop policy if exists sprouts_auth_payment_logs   on public.payment_logs;

alter table public.inventory_logs enable row level security;
alter table public.payment_logs   enable row level security;

create policy sprouts_auth_inventory_logs on public.inventory_logs
  for all to authenticated using (true) with check (true);

create policy sprouts_auth_payment_logs on public.payment_logs
  for all to authenticated using (true) with check (true);

-- ----------------------------------------------------------------------------
-- 6) table privileges : anon gets NOTHING
-- ----------------------------------------------------------------------------
grant usage on schema public to authenticated;

revoke all on public.inventory_logs from anon, public;
revoke all on public.payment_logs   from anon, public;
revoke all on public.inventory_logs from authenticated;
revoke all on public.payment_logs   from authenticated;

grant select, insert, update, delete on public.inventory_logs to authenticated;
grant select, insert, update, delete on public.payment_logs   to authenticated;

notify pgrst, 'reload schema';
