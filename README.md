# 숙주·콩나물 영업관리 앱 (v3)

영업처 · 지도(대전 숙주·콩나물 영업처 3,802곳) · 방문·응대 · 이력(감사 로그) · 담당자 관리를 위한 정적 웹앱(PWA)입니다.
v3는 **Supabase Auth 이메일+비밀번호 로그인**을 붙여, 앱 주소와 공개 키(publishable key)를 아는 사람도 로그인 없이는 아무 데이터도 볼 수 없게 잠갔습니다.

## v3 주요 내용

- **로그인 / 회원가입**: 앱을 열면 로그인 화면만 보입니다(지도·영업처·방문·이력·설정은 로그인 후).
  - 회원가입: 이름(실명/닉네임) · 이메일 · 비밀번호(6자 이상) · 비밀번호 확인.
  - 가입하면 입력한 이메일로 **확인 링크**가 발송됩니다(Supabase 기본 설정: Confirm email 켜짐). 메일함에서 링크를 누른 뒤 로그인하세요.
  - 한 번 로그인하면 폰·PC에서 로그인이 유지되고, 토큰이 만료되면 자동 갱신됩니다.
  - 상단의 **내 이름 배지**를 누르면 설정(내 계정·표시 이름 수정·로그아웃)으로 이동합니다.
- **비로그인(anon) 전면 차단**: `accounts` · `visit_logs` · `sales_reps` · `activity_logs` · `profiles` · `sales` · `contracts` 모두 anon 권한을 회수했습니다. 공개 키만으로 요청하면 401/403입니다.
- **DB 트리거 기반 자동 기록(사칭·이력 조작 불가)**:
  - `accounts` · `visit_logs`에 `created_by` / `updated_by` / `updated_at`을 **DB 트리거(`BEFORE INSERT/UPDATE`)**가 `auth.uid()`로 찾은 로그인 계정 이름으로 덮어씁니다. 앱이 다른 이름을 보내도 무시됩니다.
  - `activity_logs`는 `SECURITY DEFINER` 트리거만 INSERT합니다. 로그인한 사용자에게는 SELECT 권한만 있어 앱·키로 이력을 쓰거나 고칠 수 없습니다.
  - 영업처 삭제 시 함께 지워지는 방문 기록은 삭제 스냅샷(`related_visit_logs`)에 보존됩니다.
- **프로필(`profiles`)**: 가입 시 `auth.users` INSERT 트리거가 자동 생성하고, `sales_reps`(담당자 태그)에 같은 이름이 없으면 자동 추가합니다. `display_name`은 UNIQUE라 남의 이름으로 바꿔 사칭할 수 없습니다.
- **담당자(`sales_reps`)**: `영업 담당자` · `영업한 사람` 드롭다운은 "누가 영업을 뛰었는지" 표시하는 태그로 남아 있습니다(작성자 기록과는 별개).
- **되돌리기**: `rollback_to_v2.sql`을 Supabase SQL Editor에서 실행하고 v2 파일(`work/sprouts-app-v2/`)을 GitHub에 다시 올리면 v2로 복구됩니다.

## 파일 구성

| 파일 | 설명 |
| --- | --- |
| `index.html` | 앱 화면 뼈대 (하단 탭 5개: 지도·영업처·방문·이력·설정, `noindex`) |
| `app.js` | 앱 전체 로직 (로그인/회원가입·세션 갱신·지도·영업처·방문·이력·담당자·단가) |
| `styles.css` | 화면 스타일 (폰 + PC 960px 이상 사이드바 레이아웃 + 로그인 화면) |
| `config.js` | Supabase 연결 정보·앱 이름 (v2와 동일 값) |
| `prospects.json` | 대전 숙주·콩나물 영업처 미방문 후보 3,802곳(좌표 보유, 지도·검색용) |
| `supabase_migration_v3.sql` | 이번에 Supabase에 실행한 ASCII 전용 마이그레이션 (profiles·트리거·RLS·권한) |
| `supabase_schema.sql` | v3 전체 스키마 (한국어 주석, 마이그레이션 겸용) |
| `rollback_to_v2.sql` | v3 → v2 되돌리기 SQL |
| `sw.js` / `manifest.json` / `icons/` | PWA(홈 화면 설치)용 파일, 캐시 `sprouts-v3` |

## Supabase 설정 메모

- Authentication > Sign In / Providers: `Email` 활성, `Confirm email` 켜짐(기본값 유지).
- Authentication > URL Configuration: Site URL `https://sprouts-sales-app.vercel.app`, Redirect URL `https://sprouts-sales-app.vercel.app/**`.
- 테이블·함수·트리거 이름: `profiles`, `current_actor_name()`, `handle_new_user()`, `sprouts_changes()`, `sprouts_disp()`, `sprouts_accounts_before/audit/delete_audit`, `sprouts_visit_logs_before/audit/delete_audit`, `sprouts_sales_reps_audit/delete_audit`.

## 지도에서 영업처 등록

지도 탭 > `미방문 영업처`에서 핀을 누르면 상호·주소·전화·업종·좌표가 채워진 채로 `영업처 등록` 폼이 열립니다.
등록하지 않은 후보는 `내 영업처`와 이름·좌표가 겹치면 자동으로 지도에서 빠집니다.
