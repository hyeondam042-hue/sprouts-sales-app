-- sprouts-sales-app v2 migration (ASCII-safe; run in Supabase SQL Editor)
-- Same statements as supabase_schema.sql (ASCII-only; role default omitted - app sends it).

-- 1) accounts: new columns
alter table public.accounts add column if not exists rep_name   text;
alter table public.accounts add column if not exists mung_price text;
alter table public.accounts add column if not exists bean_price text;
alter table public.accounts add column if not exists price_note text;
alter table public.accounts add column if not exists created_by text;
alter table public.accounts add column if not exists updated_by text;
alter table public.accounts add column if not exists updated_at timestamptz;

-- 2) visit_logs: new columns
alter table public.visit_logs add column if not exists rep_name   text;
alter table public.visit_logs add column if not exists created_by text;
alter table public.visit_logs add column if not exists updated_by text;
alter table public.visit_logs add column if not exists updated_at timestamptz;

-- 3) sales_reps
create table if not exists public.sales_reps (
  id         uuid primary key default gen_random_uuid(),
  name       text not null unique,
  phone      text,
  role       text,  -- app always sends role; see supabase_schema.sql for default
  active     boolean not null default true,
  created_at timestamptz not null default now()
);

-- 4) activity_logs (append-only audit log)
create table if not exists public.activity_logs (
  id          uuid primary key default gen_random_uuid(),
  actor_name  text not null,
  action      text not null check (action in ('create', 'update', 'delete')),
  target_type text not null,
  target_id   text,
  target_name text,
  summary     text not null,
  snapshot    jsonb,
  created_at  timestamptz not null default now()
);

-- 5) indexes
create index if not exists idx_accounts_rep_name      on public.accounts (rep_name);
create index if not exists idx_visit_logs_rep_name    on public.visit_logs (rep_name);
create index if not exists idx_sales_reps_name        on public.sales_reps (name);
create index if not exists idx_activity_logs_created  on public.activity_logs (created_at desc);
create index if not exists idx_activity_logs_action   on public.activity_logs (action);
create index if not exists idx_activity_logs_actor    on public.activity_logs (actor_name);
create index if not exists idx_activity_logs_target   on public.activity_logs (target_type, target_id);

-- 6) RLS enable
alter table public.accounts      enable row level security;
alter table public.visit_logs    enable row level security;
alter table public.sales_reps    enable row level security;
alter table public.activity_logs enable row level security;
alter table public.sales         enable row level security;
alter table public.contracts     enable row level security;

-- 7) policies
drop policy if exists sprouts_all_accounts   on public.accounts;
drop policy if exists sprouts_all_visit_logs on public.visit_logs;
drop policy if exists sprouts_all_sales_reps on public.sales_reps;
drop policy if exists sprouts_select_activity_logs on public.activity_logs;
drop policy if exists sprouts_insert_activity_logs on public.activity_logs;
drop policy if exists sprouts_delete_activity_logs on public.activity_logs;
drop policy if exists sprouts_update_activity_logs on public.activity_logs;

create policy sprouts_all_accounts on public.accounts
  for all to anon, authenticated
  using (true) with check (true);

create policy sprouts_all_visit_logs on public.visit_logs
  for all to anon, authenticated
  using (true) with check (true);

create policy sprouts_all_sales_reps on public.sales_reps
  for all to anon, authenticated
  using (true) with check (true);

create policy sprouts_select_activity_logs on public.activity_logs
  for select to anon, authenticated
  using (true);

create policy sprouts_insert_activity_logs on public.activity_logs
  for insert to anon, authenticated
  with check (true);

-- 8) table grants
grant usage on schema public to anon, authenticated;
grant select, insert, update, delete on public.accounts   to anon, authenticated;
grant select, insert, update, delete on public.visit_logs to anon, authenticated;
grant select, insert, update, delete on public.sales_reps to anon, authenticated;

-- activity_logs: SELECT + INSERT only (revoke default ALL first)
revoke all on public.activity_logs from anon, authenticated, public;
grant select, insert on public.activity_logs to anon, authenticated;

-- 9) reload PostgREST schema cache
notify pgrst, 'reload schema';
