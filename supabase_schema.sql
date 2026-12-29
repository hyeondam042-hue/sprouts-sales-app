-- ─────────────────────────────────────────────────────────────
-- 숙주·콩나물 영업관리 앱 — Supabase 스키마 (v2)
-- 작성 기준: work/sprouts-app-v2/app.js 가 Supabase REST(/rest/v1)로
--            실제 읽고 쓰는 테이블·컬럼 전수 조사.
-- 실행 방법: Supabase 대시보드 > SQL Editor 에 통째로 붙여넣고 Run.
--            (v1 DB에 실행해도 안전한 마이그레이션 겸용 — IF NOT EXISTS / ADD COLUMN IF NOT EXISTS)
--
-- v2 변경 요약
--   · 매출(sales)·계약(contracts) 기능은 앱에서 제거. 두 테이블은 v1 레거시로 남겨 둠(사용 안 함).
--   · accounts / visit_logs : 작성자·수정자·수정시각 + 담당자 + 단가 컬럼 추가
--   · sales_reps    : 영업 담당자(영업한 사람) 이름 목록
--   · activity_logs : 작성·수정·삭제 감사 로그 — anon, authenticated 에 SELECT·INSERT 만 허용!
--                     (UPDATE·DELETE 권한과 정책을 주지 않아 앱·키로도 지울 수 없음)
-- ─────────────────────────────────────────────────────────────

create extension if not exists pgcrypto;

-- ─────────────────────────────────────────────────────────────
-- 1) accounts — 영업처 (거래처 후보 포함)
--    값 규칙
--      status        : '방문한 곳' | '잠재 고객' | '계약 고객' | '보류' | '포기'
--      rep_name      : 영업 담당자(sales_reps.name) — 자유 텍스트로 저장
--      mung_price    : 숙주 단가 (자유 입력, 예 '1박스 8,000원')
--      bean_price    : 콩나물 단가
--      current_price : 기존 거래처(현재 거래처) 단가
--      price_note    : 단가 메모
--      contact_alert : '⏰ 연락 필요' 또는 null (v1 호환용, v2 폼에서는 안 씀)
--      total_sales_note : 자유 메모 + 앱이 태그를 끼워 저장
--                         [사업자번호:000-00-00000]  [좌표:36.350000,127.384500]
--      possibility   : v27 이전 '가능성' 값(높음/보통/낮음) 보존용 — 새 앱은 쓰지 않음
--      created_by / updated_by / updated_at : 작성자·수정자(작업자 이름)·수정시각
-- ─────────────────────────────────────────────────────────────
create table if not exists public.accounts (
  id                uuid primary key default gen_random_uuid(),
  name              text not null,
  status            text default '방문한 곳',
  possibility       text,
  region            text,
  industry          text,
  phone             text,
  address           text,
  ceo_name          text,
  source            text,
  current_supplier  text,
  current_price     text,
  sample_reaction   text,
  last_visit_date   date,
  next_contact_date date,
  sales_date        date,
  contact_alert     text,
  total_sales_note  text,
  rep_name          text,
  mung_price        text,
  bean_price        text,
  price_note        text,
  created_by        text,
  updated_by        text,
  updated_at        timestamptz,
  created_at        timestamptz not null default now()
);

-- v1 DB용 컬럼 추가 (이미 있으면 건너뜀)
alter table public.accounts add column if not exists rep_name   text;
alter table public.accounts add column if not exists mung_price text;
alter table public.accounts add column if not exists bean_price text;
alter table public.accounts add column if not exists price_note text;
alter table public.accounts add column if not exists created_by text;
alter table public.accounts add column if not exists updated_by text;
alter table public.accounts add column if not exists updated_at timestamptz;

-- ─────────────────────────────────────────────────────────────
-- 2) visit_logs — 방문·응대 기록
--    영업처를 삭제하면 그 영업처의 방문 기록도 함께 삭제(ON DELETE CASCADE)
--    값 규칙
--      log_type       : '방문' | '문의/통화' | '기타'
--      process_status : '접수' | '완료' | '취소'
--      rep_name       : 영업한 사람(sales_reps.name)
--      created_by / updated_by / updated_at : 작성자·수정자·수정시각
-- ─────────────────────────────────────────────────────────────
create table if not exists public.visit_logs (
  id             uuid primary key default gen_random_uuid(),
  account_id     uuid references public.accounts(id) on delete cascade,
  account_name   text,
  title          text,
  visit_date     date,
  log_type       text default '방문',
  process_status text default '접수',
  content        text,
  rep_name       text,
  created_by     text,
  updated_by     text,
  updated_at     timestamptz,
  created_at     timestamptz not null default now()
);

alter table public.visit_logs add column if not exists rep_name   text;
alter table public.visit_logs add column if not exists created_by text;
alter table public.visit_logs add column if not exists updated_by text;
alter table public.visit_logs add column if not exists updated_at timestamptz;

-- ─────────────────────────────────────────────────────────────
-- 3) sales_reps — 영업 담당자(영업한 사람) 목록
--    · 이미 기록에 쓰인 이름은 앱에서 삭제 대신 active=false 로 비활성화한다.
--    · 현재 작업자(내 이름)는 앱이 localStorage 에 이름으로 기억한다.
-- ─────────────────────────────────────────────────────────────
create table if not exists public.sales_reps (
  id         uuid primary key default gen_random_uuid(),
  name       text not null unique,
  phone      text,
  role       text default '영업',
  active     boolean not null default true,
  created_at timestamptz not null default now()
);

-- ─────────────────────────────────────────────────────────────
-- 4) activity_logs — 작성·수정·삭제 감사 로그
--    · actor_name  : 작성/수정/삭제한 작업자 이름
--    · action      : 'create' | 'update' | 'delete'
--    · target_type : 'account' | 'visit_log' | 'sales_rep'
--    · target_id   : 대상 레코드 uuid (문자열)
--    · target_name : 상호명 또는 담당자명
--    · summary     : 예) "홍길동 님이 [매일시장 정림점] 영업처를 삭제했습니다."
--    · snapshot    : jsonb — 생성/수정 시 변경 전·후, 삭제 시 삭제된 레코드 전체 스냅샷
--                    (영업처 삭제 시 함께 지워진 방문 기록도 related_visit_logs 로 보존)
--    · 🔒 이 테이블은 SELECT·INSERT 만 허용한다. UPDATE·DELETE 권한/정책 없음!
-- ─────────────────────────────────────────────────────────────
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

-- ─────────────────────────────────────────────────────────────
-- 5) v1 레거시 테이블 (v2 앱은 읽지도 쓰지도 않음 — 과거 데이터 보존용)
--    sales      : 매출·지출(매입대금) 기록
--    contracts  : 계약
-- ─────────────────────────────────────────────────────────────
create table if not exists public.sales (
  id             uuid primary key default gen_random_uuid(),
  account_id     uuid references public.accounts(id) on delete set null,
  account_name   text,
  summary        text,
  amount         bigint,
  quantity       text,
  sale_date      date,
  payment_method text,
  payment_status text default '입금 완료',
  paid_date      date,
  items          text,
  memo           text,
  created_at     timestamptz not null default now()
);

create table if not exists public.contracts (
  id              uuid primary key default gen_random_uuid(),
  account_id      uuid references public.accounts(id) on delete set null,
  account_name    text,
  contract_name   text,
  contract_amount bigint,
  contract_status text default '진행 중',
  contract_date   date,
  delivery_cycle  text,
  contract_period text,
  contract_items  text,
  memo            text,
  created_at      timestamptz not null default now()
);

-- ─────────────────────────────────────────────────────────────
-- 조회 성능용 인덱스
-- ─────────────────────────────────────────────────────────────
create index if not exists idx_accounts_name          on public.accounts (name);
create index if not exists idx_accounts_status        on public.accounts (status);
create index if not exists idx_accounts_rep_name      on public.accounts (rep_name);
create index if not exists idx_visit_logs_account_id  on public.visit_logs (account_id);
create index if not exists idx_visit_logs_visit_date  on public.visit_logs (visit_date desc);
create index if not exists idx_visit_logs_rep_name    on public.visit_logs (rep_name);
create index if not exists idx_sales_reps_name        on public.sales_reps (name);
create index if not exists idx_activity_logs_created  on public.activity_logs (created_at desc);
create index if not exists idx_activity_logs_action   on public.activity_logs (action);
create index if not exists idx_activity_logs_actor    on public.activity_logs (actor_name);
create index if not exists idx_activity_logs_target   on public.activity_logs (target_type, target_id);

-- ─────────────────────────────────────────────────────────────
-- RLS(행 수준 보안) 정책
--
-- 이 앱은 로그인 기능이 없고, config.js 에 넣은 anon(publishable) key 하나로
-- 브라우저에서 바로 Supabase REST 를 읽고 씁니다.
--   · accounts / visit_logs / sales_reps : anon·authenticated 에게 읽기·쓰기 허용
--   · activity_logs                      : SELECT·INSERT 만 허용 (수정·삭제 불가 — 감사 로그 보호)
--
-- ⚠️ 주의: anon key 와 배포 주소를 아는 사람은 누구나 영업처·방문 기록을 수정·삭제할 수 있습니다.
--    누가 했는지는 activity_logs 에 이름과 스냅샷으로 남지만, 막을 수는 없습니다.
--    함께 쓰는 사람에게만 주소를 공유하고, 더 잠그려면 Supabase Auth 로그인을 붙이세요.
--    activity_logs 는 키를 알아도 UPDATE·DELETE 가 권한 단계에서 거부됩니다.
-- ─────────────────────────────────────────────────────────────
alter table public.accounts      enable row level security;
alter table public.visit_logs    enable row level security;
alter table public.sales_reps    enable row level security;
alter table public.activity_logs enable row level security;
alter table public.sales         enable row level security;
alter table public.contracts     enable row level security;

-- 기존 정책이 있으면 지우고 다시 생성 (여러 번 실행해도 안전)
drop policy if exists sprouts_all_accounts   on public.accounts;
drop policy if exists sprouts_all_visit_logs on public.visit_logs;
drop policy if exists sprouts_all_sales_reps on public.sales_reps;

create policy sprouts_all_accounts on public.accounts
  for all to anon, authenticated
  using (true) with check (true);

create policy sprouts_all_visit_logs on public.visit_logs
  for all to anon, authenticated
  using (true) with check (true);

create policy sprouts_all_sales_reps on public.sales_reps
  for all to anon, authenticated
  using (true) with check (true);

-- activity_logs : SELECT·INSERT 정책만 존재. UPDATE·DELETE 정책은 만들지 않는다.
drop policy if exists sprouts_select_activity_logs on public.activity_logs;
drop policy if exists sprouts_insert_activity_logs on public.activity_logs;
drop policy if exists sprouts_delete_activity_logs on public.activity_logs;
drop policy if exists sprouts_update_activity_logs on public.activity_logs;

create policy sprouts_select_activity_logs on public.activity_logs
  for select to anon, authenticated
  using (true);

create policy sprouts_insert_activity_logs on public.activity_logs
  for insert to anon, authenticated
  with check (true);

-- PostgREST(anon·authenticated) 용 테이블 권한
grant usage on schema public to anon, authenticated;

grant select, insert, update, delete on public.accounts   to anon, authenticated;
grant select, insert, update, delete on public.visit_logs to anon, authenticated;
grant select, insert, update, delete on public.sales_reps to anon, authenticated;

-- 🔒 activity_logs 는 SELECT·INSERT 만! (Supabase 기본 권한이 ALL 로 들어오므로 먼저 회수)
revoke all on public.activity_logs from anon, authenticated, public;
grant select, insert on public.activity_logs to anon, authenticated;

-- 스키마 변경을 PostgREST 캐시에 즉시 반영
notify pgrst, 'reload schema';
