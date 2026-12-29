-- ─────────────────────────────────────────────────────────────
-- 숙주·콩나물 영업관리 앱 — Supabase 스키마 (v1)
-- 작성 기준: work/sprouts-app-v1/app.js 가 Supabase REST(/rest/v1)로
--            실제 읽고 쓰는 컬럼을 전수 조사해 맞춘 것.
-- 실행 방법: Supabase 대시보드 > SQL Editor 에 통째로 붙여넣고 Run.
-- 필요 환경: Supabase 새 프로젝트 1개 (기존 사업자 앱 DB와 분리)
-- ─────────────────────────────────────────────────────────────

create extension if not exists pgcrypto;

-- ─────────────────────────────────────────────────────────────
-- 1) accounts — 영업처 (거래처 후보 포함)
--    값 규칙
--      status        : '방문한 곳' | '잠재 고객' | '계약 고객' | '보류' | '포기'
--      contact_alert : '⏰ 연락 필요' 또는 null
--      total_sales_note : 자유 메모 + 앱이 태그를 끼워 저장
--                         [사업자번호:000-00-00000]  [좌표:36.350000,127.384500]
--      possibility   : v27 이전 '가능성' 값(높음/보통/낮음) 보존용 — 새 앱은 쓰지 않음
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
  created_at        timestamptz not null default now()
);

-- ─────────────────────────────────────────────────────────────
-- 2) visit_logs — 방문·응대 기록
--    영업처를 삭제하면 그 영업처의 방문 기록도 함께 삭제(ON DELETE CASCADE)
--    값 규칙
--      log_type       : '방문' | '문의/통화' | '기타'
--      process_status : '접수' | '완료' | '취소'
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
  created_at     timestamptz not null default now()
);

-- ─────────────────────────────────────────────────────────────
-- 3) sales — 매출 + 지출(매입대금) + 미수/일부 입금
--    값 규칙
--      payment_status : '입금 완료' | '일부 입금' | '미수' | '지출'
--                       · '지출' 행은 매출·미수·순이익 계산에서 제외되고
--                         순이익 = 매출 − 지출 로 계산됨
--                       · '일부 입금' 은 입금액을 memo 안 [일부입금:금액] 태그로 저장
--      items          : 품목 배열을 JSON 문자열로 저장 (text)
--                       예) '[{"name":"숙주","spec":"1박스","qty":2,"unitPrice":8000,"amount":16000,"note":""}]'
--                       비어 있으면 summary 한 줄로 명세서를 채움
--      quantity       : 수량 요약 문자열 (예: '5kg × 1')
--    영업처를 삭제해도 매출 행은 남김(ON DELETE SET NULL, account_name 스냅샷 유지)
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

-- ─────────────────────────────────────────────────────────────
-- 4) contracts — 계약
--    값 규칙
--      contract_status : '진행 중' | '완료' | '중단'
-- ─────────────────────────────────────────────────────────────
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
-- 조회 성능용 인덱스 (앱은 날짜·영업처 순으로 불러옴)
-- ─────────────────────────────────────────────────────────────
create index if not exists idx_accounts_name          on public.accounts (name);
create index if not exists idx_accounts_status        on public.accounts (status);
create index if not exists idx_visit_logs_account_id  on public.visit_logs (account_id);
create index if not exists idx_visit_logs_visit_date  on public.visit_logs (visit_date desc);
create index if not exists idx_sales_account_id       on public.sales (account_id);
create index if not exists idx_sales_sale_date        on public.sales (sale_date desc);
create index if not exists idx_contracts_account_id   on public.contracts (account_id);
create index if not exists idx_contracts_created_at   on public.contracts (created_at desc);

-- ─────────────────────────────────────────────────────────────
-- RLS(행 수준 보안) 정책
--
-- 이 앱은 로그인 기능이 없고, config.js 에 넣은 anon key 하나로 브라우저에서
-- 바로 Supabase REST(accounts·visit_logs·sales·contracts)를 읽고 씁니다.
-- 그래서 아래처럼 anon·authenticated 롤에 4개 테이블의 CRUD 를 열어 둡니다.
--
-- ⚠️ 주의: anon key 와 배포 주소를 아는 사람은 누구나 데이터를 조회·수정·삭제할 수 있습니다.
--    - 함께 쓰는 사람에게만 주소와 키를 공유하세요.
--    - 공개 저장소에 실제 키를 올리지 말고, 필요하면 Vercel 환경변수 대신
--      비공개 저장소의 config.js 로만 배포하세요.
--    - 더 잠그고 싶으면: Supabase Auth 로그인을 붙이거나,
--      아래 정책의 대상 롤을 authenticated 로 바꾸고 앱에 로그인을 추가해야 합니다.
--      (현재 앱은 로그인이 없으므로 anon 정책을 빼면 아무 데이터도 보이지 않습니다.)
-- ─────────────────────────────────────────────────────────────
alter table public.accounts   enable row level security;
alter table public.visit_logs enable row level security;
alter table public.sales      enable row level security;
alter table public.contracts  enable row level security;

-- 기존 정책이 있으면 지우고 다시 생성 (여러 번 실행해도 안전)
drop policy if exists sprouts_all_accounts   on public.accounts;
drop policy if exists sprouts_all_visit_logs on public.visit_logs;
drop policy if exists sprouts_all_sales      on public.sales;
drop policy if exists sprouts_all_contracts  on public.contracts;

create policy sprouts_all_accounts on public.accounts
  for all to anon, authenticated
  using (true) with check (true);

create policy sprouts_all_visit_logs on public.visit_logs
  for all to anon, authenticated
  using (true) with check (true);

create policy sprouts_all_sales on public.sales
  for all to anon, authenticated
  using (true) with check (true);

create policy sprouts_all_contracts on public.contracts
  for all to anon, authenticated
  using (true) with check (true);

-- PostgREST(anon·authenticated) 용 테이블 권한
grant usage on schema public to anon, authenticated;
grant select, insert, update, delete on public.accounts   to anon, authenticated;
grant select, insert, update, delete on public.visit_logs to anon, authenticated;
grant select, insert, update, delete on public.sales      to anon, authenticated;
grant select, insert, update, delete on public.contracts  to anon, authenticated;

-- 스키마 변경을 PostgREST 캐시에 즉시 반영
notify pgrst, 'reload schema';
