-- ─────────────────────────────────────────────────────────────
-- 숙주·콩나물 영업관리 앱 — Supabase 스키마 (v3)
--   v3 = Supabase Auth(이메일+비밀번호) 로그인 + 비로그인(anon) 전면 차단
--        + DB 트리거가 실제 로그인 계정(auth.uid()) 이름으로 작성자·수정자·이력을 자동 기록
--
-- 실행 방법: Supabase 대시보드 > SQL Editor 에 통째로 붙여넣고 Run.
--            (v1·v2 DB에 실행해도 안전한 마이그레이션 겸용 — IF NOT EXISTS / CREATE OR REPLACE)
--            실제 배포에 실행한 파일은 supabase_migration_v3.sql (ASCII 전용, 같은 내용).
--            v2로 되돌리기: rollback_to_v2.sql
--
-- v3 구조 요약
--   · profiles    : 로그인 계정 1개당 1행 (id = auth.users.id, email, display_name, role)
--                   가입(auth.users INSERT) 트리거가 자동 생성 + sales_reps 에 같은 이름이 없으면 자동 추가
--                   display_name 은 UNIQUE → 남의 이름으로 바꿔 사칭할 수 없음
--   · current_actor_name() : 지금 로그인한 사람의 표시 이름 (profiles.display_name → jwt email)
--   · accounts / visit_logs / sales_reps : 트리거가 activity_logs 에 기록
--       - INSERT : created_by/updated_by/updated_at = 로그인한 본인 이름, activity_logs create
--       - UPDATE : created_by 는 원래 값 유지, updated_by/updated_at = 본인, 바뀐 필드만 changes 로 기록
--       - DELETE : 삭제 전 스냅샷 기록 (영업처 삭제 시 함께 지워지는 방문 기록도 related_visit_logs 로 보존)
--       - 클라이언트가 created_by 나 activity_logs 를 조작해도 무시·거부됨(DB가 덮어씀 / INSERT 권한 없음)
--   · RLS        : authenticated 만 접근. anon 은 모든 테이블 권한이 회수되어 읽기·쓰기 불가.
--                   activity_logs 는 authenticated 에게 SELECT 만 허용 (INSERT/UPDATE/DELETE 권한 없음)
--                   profiles 는 SELECT(팀원 이름 조회) + 본인 행의 display_name 만 UPDATE 가능
--   · 레거시 v1 테이블(sales, contracts)은 앱에서 사용하지 않으며 anon·authenticated 접근 모두 차단.
-- ─────────────────────────────────────────────────────────────

-- ============================================================================
-- sprouts-sales-app v3 migration  (ASCII-only; run in Supabase SQL Editor)
--   v3 = Supabase Auth (email + password login)
--        + anon sees nothing / writes nothing
--        + created_by / updated_by / activity_logs are written ONLY by DB triggers
--          using the real logged-in account (auth.uid()) -> no impersonation.
--   Idempotent: safe to run again.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1) profiles : one row per auth user (auto-created by trigger on signup)
-- ----------------------------------------------------------------------------
create table if not exists public.profiles (
  id           uuid primary key references auth.users(id) on delete cascade,
  email        text not null,
  display_name text not null,
  role         text not null default 'member',
  created_at   timestamptz not null default now()
);
create unique index if not exists profiles_display_name_key on public.profiles (display_name);
alter table public.profiles enable row level security;

-- backfill profiles for any auth user that already exists (normally none)
insert into public.profiles (id, email, display_name)
select u.id,
       coalesce(u.email, ''),
       coalesce(nullif(btrim(u.raw_user_meta_data ->> 'display_name'), ''),
                split_part(coalesce(u.email, 'user'), '@', 1))
  from auth.users u
 where not exists (select 1 from public.profiles p where p.id = u.id)
on conflict do nothing;

-- ----------------------------------------------------------------------------
-- 2) helper: the REAL logged-in actor name (never taken from the client)
-- ----------------------------------------------------------------------------
create or replace function public.current_actor_name()
returns text
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select coalesce(
    nullif(current_setting('sprouts.actor_override', true), ''),
    (select p.display_name from public.profiles p where p.id = auth.uid()),
    nullif(auth.jwt() ->> 'email', ''),
    '알 수 없음'
  );
$$;

-- ----------------------------------------------------------------------------
-- 3) helpers for the audit snapshots (same display rules as the app)
-- ----------------------------------------------------------------------------
create or replace function public.sprouts_disp(field text, val jsonb)
returns text
language sql
immutable
as $$
  select case
    when val is null or jsonb_typeof(val) = 'null' then ''
    when jsonb_typeof(val) = 'string' then
      case when field = 'total_sales_note'
        then btrim(regexp_replace(val #>> '{}', '\s*\[[^\]]*\]\s*', ' ', 'g'))
        else val #>> '{}' end
    when field = 'active' then
      case when val = 'true'::jsonb then '활성' else '비활성' end
    else val #>> '{}'
  end;
$$;

create or replace function public.sprouts_changes(old_row jsonb, new_row jsonb, fields text[])
returns jsonb
language sql
immutable
as $$
  select coalesce(
    jsonb_agg(
      jsonb_build_object(
        'field',  f,
        'before', public.sprouts_disp(f, old_row -> f),
        'after',  public.sprouts_disp(f, new_row -> f)
      ) order by ord
    ),
    '[]'::jsonb
  )
  from unnest(fields) with ordinality as u(f, ord)
  where public.sprouts_disp(f, old_row -> f) is distinct from public.sprouts_disp(f, new_row -> f);
$$;

-- ----------------------------------------------------------------------------
-- 4) auth.users INSERT -> profiles row + sales_reps member entry
-- ----------------------------------------------------------------------------
create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_base text;
  v_name text;
  v_i    int := 1;
begin
  v_base := btrim(coalesce(nullif(new.raw_user_meta_data ->> 'display_name', ''),
                           split_part(coalesce(new.email, 'user'), '@', 1)));
  if v_base = '' then
    v_base := split_part(coalesce(new.email, 'user'), '@', 1);
  end if;
  v_name := v_base;
  while exists (select 1 from public.profiles p where p.display_name = v_name) loop
    v_i := v_i + 1;
    v_name := v_base || ' (' || v_i || ')';
  end loop;

  insert into public.profiles (id, email, display_name)
  values (new.id, coalesce(new.email, ''), v_name)
  on conflict (id) do nothing;

  -- attribute the auto-added sales_reps row to the new member in activity_logs
  perform set_config('sprouts.actor_override', v_name, true);
  insert into public.sales_reps (name, active)
  select v_name, true
  where not exists (select 1 from public.sales_reps r where r.name = v_name)
  on conflict (name) do nothing;
  perform set_config('sprouts.actor_override', '', true);

  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

-- ----------------------------------------------------------------------------
-- 5) accounts : force created_by / updated_by + audit trail
-- ----------------------------------------------------------------------------
create or replace function public.sprouts_accounts_before()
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

create or replace function public.sprouts_accounts_audit()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_actor   text;
  v_changes jsonb;
  v_fields  text[] := array['name','status','rep_name','region','industry','phone','address','ceo_name','source','current_supplier','current_price','mung_price','bean_price','price_note','sample_reaction','last_visit_date','next_contact_date','total_sales_note'];
begin
  if auth.uid() is null and nullif(current_setting('sprouts.actor_override', true), '') is null then
    return new;
  end if;
  v_actor := public.current_actor_name();

  if tg_op = 'INSERT' then
    insert into public.activity_logs (actor_name, action, target_type, target_id, target_name, summary, snapshot)
    values (
      v_actor, 'create', 'account', new.id::text, new.name,
      v_actor || ' 님이 ' || '[' || coalesce(new.name, '') || '] 영업처를 등록했습니다.',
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
    v_actor, 'update', 'account', new.id::text, new.name,
    v_actor || ' 님이 ' || '[' || coalesce(new.name, '') || '] 영업처를 수정했습니다.',
    jsonb_build_object('before', to_jsonb(old), 'after', to_jsonb(new), 'changes', v_changes)
  );
  return new;
end;
$$;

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
    v_actor || ' 님이 ' || '[' || coalesce(old.name, '') || '] 영업처를 삭제했습니다.'
      || case when v_n > 0 then ' (방문 기록 ' || v_n || '건 함께 삭제)' else '' end,
    jsonb_build_object('record', to_jsonb(old), 'related_visit_logs', v_rel)
  );
  return old;
end;
$$;

drop trigger if exists sprouts_accounts_before on public.accounts;
create trigger sprouts_accounts_before
  before insert or update on public.accounts
  for each row execute function public.sprouts_accounts_before();

drop trigger if exists sprouts_accounts_audit on public.accounts;
create trigger sprouts_accounts_audit
  after insert or update on public.accounts
  for each row execute function public.sprouts_accounts_audit();

drop trigger if exists sprouts_accounts_delete_audit on public.accounts;
create trigger sprouts_accounts_delete_audit
  before delete on public.accounts
  for each row execute function public.sprouts_accounts_delete_audit();

-- ----------------------------------------------------------------------------
-- 6) visit_logs : force created_by / updated_by + audit trail
-- ----------------------------------------------------------------------------
create or replace function public.sprouts_visit_logs_before()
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

create or replace function public.sprouts_visit_logs_audit()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_actor   text;
  v_tname   text;
  v_changes jsonb;
  v_fields  text[] := array['account_name','rep_name','title','visit_date','log_type','process_status','content'];
begin
  if auth.uid() is null and nullif(current_setting('sprouts.actor_override', true), '') is null then
    return new;
  end if;
  v_actor := public.current_actor_name();
  v_tname := coalesce(nullif(new.account_name, ''), nullif(new.title, ''), '방문 기록');

  if tg_op = 'INSERT' then
    insert into public.activity_logs (actor_name, action, target_type, target_id, target_name, summary, snapshot)
    values (
      v_actor, 'create', 'visit_log', new.id::text, v_tname,
      v_actor || ' 님이 ' || '[' || v_tname || '] 방문 기록을 등록했습니다.',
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
    v_actor, 'update', 'visit_log', new.id::text, v_tname,
    v_actor || ' 님이 ' || '[' || v_tname || '] 방문 기록을 수정했습니다.',
    jsonb_build_object('before', to_jsonb(old), 'after', to_jsonb(new), 'changes', v_changes)
  );
  return new;
end;
$$;

create or replace function public.sprouts_visit_logs_delete_audit()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_actor text := public.current_actor_name();
  v_tname text := coalesce(nullif(old.account_name, ''), nullif(old.title, ''), '방문 기록');
begin
  if auth.uid() is null and nullif(current_setting('sprouts.actor_override', true), '') is null then
    return old;
  end if;
  -- cascaded together with its account: the account delete log already carries it
  if old.account_id is not null
     and not exists (select 1 from public.accounts a where a.id = old.account_id) then
    return old;
  end if;
  insert into public.activity_logs (actor_name, action, target_type, target_id, target_name, summary, snapshot)
  values (
    v_actor, 'delete', 'visit_log', old.id::text, v_tname,
    v_actor || ' 님이 ' || '[' || v_tname || '] 방문 기록을 삭제했습니다.',
    jsonb_build_object('record', to_jsonb(old))
  );
  return old;
end;
$$;

drop trigger if exists sprouts_visit_logs_before on public.visit_logs;
create trigger sprouts_visit_logs_before
  before insert or update on public.visit_logs
  for each row execute function public.sprouts_visit_logs_before();

drop trigger if exists sprouts_visit_logs_audit on public.visit_logs;
create trigger sprouts_visit_logs_audit
  after insert or update on public.visit_logs
  for each row execute function public.sprouts_visit_logs_audit();

drop trigger if exists sprouts_visit_logs_delete_audit on public.visit_logs;
create trigger sprouts_visit_logs_delete_audit
  before delete on public.visit_logs
  for each row execute function public.sprouts_visit_logs_delete_audit();

-- ----------------------------------------------------------------------------
-- 7) sales_reps : audit trail (member list stays editable by logged-in team)
-- ----------------------------------------------------------------------------
create or replace function public.sprouts_sales_reps_audit()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_actor   text;
  v_changes jsonb;
  v_fields  text[] := array['name','role','phone','active'];
begin
  if auth.uid() is null and nullif(current_setting('sprouts.actor_override', true), '') is null then
    return new;
  end if;
  v_actor := public.current_actor_name();

  if tg_op = 'INSERT' then
    insert into public.activity_logs (actor_name, action, target_type, target_id, target_name, summary, snapshot)
    values (
      v_actor, 'create', 'sales_rep', new.id::text, new.name,
      v_actor || ' 님이 ' || '담당자 [' || coalesce(new.name, '') || '] 님을 등록했습니다.',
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
    v_actor, 'update', 'sales_rep', new.id::text, new.name,
    v_actor || ' 님이 ' || '담당자 [' || coalesce(new.name, '') || '] 정보를 수정했습니다.',
    jsonb_build_object('before', to_jsonb(old), 'after', to_jsonb(new), 'changes', v_changes)
  );
  return new;
end;
$$;

create or replace function public.sprouts_sales_reps_delete_audit()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_actor text := public.current_actor_name();
begin
  if auth.uid() is null and nullif(current_setting('sprouts.actor_override', true), '') is null then
    return old;
  end if;
  insert into public.activity_logs (actor_name, action, target_type, target_id, target_name, summary, snapshot)
  values (
    v_actor, 'delete', 'sales_rep', old.id::text, old.name,
    v_actor || ' 님이 ' || '담당자 [' || coalesce(old.name, '') || '] 님을 삭제했습니다.',
    jsonb_build_object('record', to_jsonb(old))
  );
  return old;
end;
$$;

drop trigger if exists sprouts_sales_reps_audit on public.sales_reps;
create trigger sprouts_sales_reps_audit
  after insert or update on public.sales_reps
  for each row execute function public.sprouts_sales_reps_audit();

drop trigger if exists sprouts_sales_reps_delete_audit on public.sales_reps;
create trigger sprouts_sales_reps_delete_audit
  before delete on public.sales_reps
  for each row execute function public.sprouts_sales_reps_delete_audit();

-- ----------------------------------------------------------------------------
-- 8) row level security : authenticated only (anon locked out completely)
-- ----------------------------------------------------------------------------
-- drop v1 / v2 open policies
drop policy if exists sprouts_all_accounts   on public.accounts;
drop policy if exists sprouts_all_visit_logs on public.visit_logs;
drop policy if exists sprouts_all_sales_reps on public.sales_reps;
drop policy if exists sprouts_all_sales      on public.sales;
drop policy if exists sprouts_all_contracts  on public.contracts;
drop policy if exists sprouts_select_activity_logs on public.activity_logs;
drop policy if exists sprouts_insert_activity_logs on public.activity_logs;
drop policy if exists sprouts_update_activity_logs on public.activity_logs;
drop policy if exists sprouts_delete_activity_logs on public.activity_logs;

-- drop v3 policies too (re-run safety)
drop policy if exists sprouts_auth_accounts        on public.accounts;
drop policy if exists sprouts_auth_visit_logs      on public.visit_logs;
drop policy if exists sprouts_auth_sales_reps      on public.sales_reps;
drop policy if exists sprouts_auth_select_activity_logs on public.activity_logs;
drop policy if exists sprouts_auth_select_profiles on public.profiles;
drop policy if exists sprouts_auth_update_profiles on public.profiles;

alter table public.accounts      enable row level security;
alter table public.visit_logs    enable row level security;
alter table public.sales_reps    enable row level security;
alter table public.activity_logs enable row level security;
alter table public.sales         enable row level security;
alter table public.contracts     enable row level security;
alter table public.profiles      enable row level security;

create policy sprouts_auth_accounts on public.accounts
  for all to authenticated using (true) with check (true);

create policy sprouts_auth_visit_logs on public.visit_logs
  for all to authenticated using (true) with check (true);

create policy sprouts_auth_sales_reps on public.sales_reps
  for all to authenticated using (true) with check (true);

-- activity_logs : read only for members. Rows are inserted ONLY by SECURITY DEFINER triggers.
create policy sprouts_auth_select_activity_logs on public.activity_logs
  for select to authenticated using (true);

create policy sprouts_auth_select_profiles on public.profiles
  for select to authenticated using (true);

create policy sprouts_auth_update_profiles on public.profiles
  for update to authenticated using (id = auth.uid()) with check (id = auth.uid());

-- ----------------------------------------------------------------------------
-- 9) table privileges : anon gets NOTHING
-- ----------------------------------------------------------------------------
grant usage on schema public to authenticated;

revoke all on public.accounts      from anon, public;
revoke all on public.visit_logs    from anon, public;
revoke all on public.sales_reps    from anon, public;
revoke all on public.activity_logs from anon, public;
revoke all on public.sales         from anon, public;
revoke all on public.contracts     from anon, public;
revoke all on public.profiles      from anon, public;

revoke all on public.accounts      from authenticated;
revoke all on public.visit_logs    from authenticated;
revoke all on public.sales_reps    from authenticated;
revoke all on public.activity_logs from authenticated;
revoke all on public.sales         from authenticated;
revoke all on public.contracts     from authenticated;
revoke all on public.profiles      from authenticated;

grant select, insert, update, delete on public.accounts   to authenticated;
grant select, insert, update, delete on public.visit_logs to authenticated;
grant select, insert, update, delete on public.sales_reps to authenticated;
grant select on public.activity_logs to authenticated;
grant select on public.profiles to authenticated;
grant update (display_name) on public.profiles to authenticated;
-- legacy v1 tables (sales, contracts): no app access at all anymore

-- helper functions are for the triggers / DB only (not callable as RPC by anon)
revoke execute on function public.current_actor_name() from public, anon;
revoke execute on function public.sprouts_disp(text, jsonb) from public, anon;
revoke execute on function public.sprouts_changes(jsonb, jsonb, text[]) from public, anon;

notify pgrst, 'reload schema';
