# 숙주·콩나물 영업관리 앱 (v1)

영업처 · 방문 · 매출 · 지출 · 거래명세서 · 지도(대전 숙주·콩나물 영업처 3,825곳)를 관리하는 정적 웹앱(PWA)입니다.
기존 사업자 앱과 분리된 별도 저장소(`sprouts-sales-app`)용이며, 사업자 정보·DB 연결 정보는 모두 비워 둔 상태입니다.

## 내 값으로 채우기

1. `config.js` 하나만 수정하면 됩니다.
   - `SUPABASE_URL`, `SUPABASE_ANON_KEY` : 새 Supabase 프로젝트의 URL과 anon public key
   - `SUPPLIER` : 거래명세서에 찍힐 사업자등록번호·상호·대표자·주소·담당자·입금계좌
   - `APP_TITLE` : 홈 화면 제목 (기본 `숙주·콩나물 영업관리`)
2. Supabase SQL Editor에서 `supabase_schema.sql`을 실행해 `accounts`·`visit_logs`·`sales`·`contracts` 테이블과 RLS 정책을 만듭니다.
3. 이 폴더 전체를 GitHub 저장소에 올리고 Vercel 등에 연결하면 바로 배포됩니다.

## 파일 구성

| 파일 | 설명 |
| --- | --- |
| `index.html` | 앱 화면 뼈대 |
| `app.js` | 앱 전체 로직 (영업처·방문·매출·지출·거래명세서·지도) |
| `styles.css` | 화면 스타일 (폰 + PC 960px 이상 레이아웃) |
| `config.js` | **여기에만** 본인 Supabase·사업자 정보 입력 |
| `prospects.json` | 대전 숙주·콩나물 영업처 미방문 후보 3,825곳 (지도·검색용) |
| `supabase_schema.sql` | Supabase 테이블·RLS 스키마 |
| `sw.js` / `manifest.json` / `icons/` | PWA(홈 화면 설치)용 파일 |

## 지도에서 영업처 등록

지도 탭 > `미방문 영업처`에서 핀을 누르면 상호·주소·전화·업종·좌표가 채워진 채로 `영업처 등록` 폼이 열립니다.
등록하지 않은 후보는 `영업처(내 영업처)`와 이름·좌표가 겹치면 자동으로 지도에서 빠집니다.
