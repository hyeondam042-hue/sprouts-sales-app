// ─────────────────────────────────────────────────────────────
// 숙주·콩나물 영업관리 앱 (v3) 설정 — v2와 같은 Supabase 프로젝트를 쓰며 값은 그대로입니다
//   · SUPABASE_URL / SUPABASE_ANON_KEY : Supabase 프로젝트의 값
//   · APP_TITLE : 앱 이름
// v3는 로그인(Supabase Auth)으로 보호되며, 이 공개 키(publishable key)만으로는 데이터를 읽거나 쓸 수 없습니다.
// 비워 두면 앱 첫 화면에 "설정(config.js)에 Supabase 연결 정보가 아직 없습니다" 안내가 뜹니다.
// ─────────────────────────────────────────────────────────────
window.SPROUTS_CONFIG = {
  APP_TITLE: '숙주·콩나물 영업관리',

  // 예: 'https://abcdefghijklmnop.supabase.co'
  SUPABASE_URL: 'https://klpxevdfyuwxthocgdxj.supabase.co',
  // Supabase 대시보드 > Project Settings > API Keys > Publishable key
  SUPABASE_ANON_KEY: 'sb_publishable_6MMY3CFPyP4mSkKMBDVawA_amMwayQs',
};
