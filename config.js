// ─────────────────────────────────────────────────────────────
// 숙주·콩나물 영업관리 앱 (v2) 설정
//   · SUPABASE_URL / SUPABASE_ANON_KEY : Supabase 프로젝트의 값
//   · APP_TITLE : 앱 이름
// v2에서는 매출·거래명세서 기능이 없어져 사업자(공급자) 정보 설정은 쓰지 않습니다.
// 비워 두면 앱 첫 화면에 "설정(config.js)에 Supabase 연결 정보가 아직 없습니다" 안내가 뜹니다.
// ─────────────────────────────────────────────────────────────
window.SPROUTS_CONFIG = {
  APP_TITLE: '숙주·콩나물 영업관리',

  // 예: 'https://abcdefghijklmnop.supabase.co'
  SUPABASE_URL: 'https://klpxevdfyuwxthocgdxj.supabase.co',
  // Supabase 대시보드 > Project Settings > API Keys > Publishable key
  SUPABASE_ANON_KEY: 'sb_publishable_6MMY3CFPyP4mSkKMBDVawA_amMwayQs',
};
