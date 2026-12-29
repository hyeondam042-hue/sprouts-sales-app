// ─────────────────────────────────────────────────────────────
// 이 파일만 본인(공유자) 값으로 채우면 됩니다.
//   · SUPABASE_URL / SUPABASE_ANON_KEY : 새 Supabase 프로젝트의 값
//   · SUPPLIER : 거래명세서에 찍히는 공급자 정보
// 비워 두면 앱 첫 화면에 "설정(config.js)에 Supabase 연결 정보가 아직 없습니다" 안내가 뜹니다.
// ─────────────────────────────────────────────────────────────
window.SPROUTS_CONFIG = {
  APP_TITLE: '숙주·콩나물 영업관리',

  // 예: 'https://abcdefghijklmnop.supabase.co'
  SUPABASE_URL: 'https://klpxevdfyuwxthocgdxj.supabase.co',
  // Supabase 대시보드 > Project Settings > API Keys > Publishable key
  SUPABASE_ANON_KEY: 'sb_publishable_6MMY3CFPyP4mSkKMBDVawA_amMwayQs',

  SUPPLIER: {
    bizNo: '',      // 사업자등록번호 (예: '000-00-00000')
    name: '',       // 상호명
    ceo: '',        // 대표자 성명
    address: '',    // 사업장 주소
    manager: '',    // 담당자 이름·연락처 (예: '홍길동 010-0000-0000')
    bank: '',       // 입금계좌 (예: '○○은행 000-000-000000 예금주')
  },
};
