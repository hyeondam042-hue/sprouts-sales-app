/* 숙주·콩나물 영업관리 앱 v5 · Supabase Auth(이메일+비밀번호) 로그인 + Supabase REST 직접 연동
 *  - 첫 화면(재고 탭): 업체별 숙주·콩나물 재고(초도깔기·보충·판매·반품폐기·교체입고)와 입금·청구·미수금 정산
 *  - 지도(prospects.json 3,825곳) · 영업처(업체명 지도 색인 자동완성) · 방문·응대 · 이력 · 설정(상단 톱니 버튼)
 *  - 로그인한 계정으로만 사용 (비로그인 접근은 DB에서도 차단)
 *  - 작성자·수정자·삭제자와 이력(activity_logs)은 DB 트리거가 로그인한 본인 이름으로 자동 기록
 *  - 로그인 세션은 자동 갱신되어 한 번 로그인하면 폰·PC에서 유지
 */
(() => {
  'use strict';

  const CFG = window.SPROUTS_CONFIG || {};
  const APP_TITLE = CFG.APP_TITLE || '숙주·콩나물 영업관리';
  const API = (CFG.SUPABASE_URL || '').replace(/\/+$/, '');
  const KEY = CFG.SUPABASE_ANON_KEY || '';
  const AUTH_KEY = 'sprouts_auth_v3';
  const PROSPECT_CATS = [
    { key: '개인마트·식자재마트', label: '개인마트·식자재마트', color: '#7C3AED' },
    { key: '야채·청과·시장', label: '야채·청과·시장', color: '#10B981' },
    { key: '정육점', label: '정육점', color: '#EF4444' },
    { key: '반찬·두부·기타', label: '반찬·두부·기타', color: '#EC4899' },
  ];
  const PROSPECT_COLOR = {};
  PROSPECT_CATS.forEach((c) => { PROSPECT_COLOR[c.key] = c.color; });
  const STATUSES = ['방문한 곳', '잠재 고객', '계약 고객', '보류', '포기'];

  const $ = (sel, root = document) => root.querySelector(sel);
  const view = $('#view');
  const topbar = $('#topbar');
  const sheetRoot = $('#sheet-root');
  const toastEl = $('#toast');

  const safeGet = (k) => { try { return localStorage.getItem(k) || ''; } catch (_) { return ''; } };
  const safeSet = (k, v) => { try { localStorage.setItem(k, v); } catch (_) {} };

  const S = {
    tab: 'inventory',
    prevTab: 'inventory',
    ready: false,
    // v3 로그인 상태
    auth: null,          // { access_token, refresh_token, expires_at, user_id, email }
    profile: null,       // { id, email, display_name, role }
    authMode: 'login',   // 'login' | 'signup'
    authBusy: false,
    authError: '',
    authNotice: '',
    prefillEmail: '',
    accounts: [],
    logs: [],
    reps: [],
    activity: [],
    // v5 재고·입금 정산
    inventory: [],
    payments: [],
    invFilter: 'all',
    invQ: '',
    // 지도
    mScope: 'all',
    mFilter: 'all',
    mStatus: 'all',
    mRep: 'all',
    mQ: '',
    prospects: [],
    prospectsLoaded: false,
    _prospectIdx: null,
    _unvisitedCache: null,
    _focusMkey: null,
    // 영업처
    q: '',
    aFilter: 'all',
    aIndustry: 'all',
    aRep: 'all',
    // 방문
    vFilter: 'all',
    vRep: 'all',
    // 이력
    hFilter: 'all',
    hRep: 'all',
    hQ: '',
    detailId: null,
  };

  /* ---------------- 유틸 ---------------- */
  const won = (n) => (n == null ? '—' : Number(n).toLocaleString('ko-KR'));
  const BIZ_NO_RE = /\s*\[사업자번호:([^\]]+)\]\s*/;
  const COORD_RE = /\s*\[좌표:(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)\]\s*/;
  const getAccountBizNo = (a) => {
    const m = String((a && a.total_sales_note) || '').match(BIZ_NO_RE);
    return m ? m[1].trim() : '';
  };
  const getAccountCoords = (a) => {
    const m = String((a && a.total_sales_note) || '').match(COORD_RE);
    if (!m) return null;
    const lat = Number(m[1]);
    const lng = Number(m[2]);
    return Number.isFinite(lat) && Number.isFinite(lng) ? { lat, lng } : null;
  };
  const stripBizNo = (note) => String(note || '').replace(BIZ_NO_RE, ' ').replace(COORD_RE, ' ').trim();
  const packAccountNote = (note, bizNo, coords) => {
    const parts = [];
    const n = stripBizNo(note);
    const b = String(bizNo || '').trim();
    if (n) parts.push(n);
    if (b) parts.push(`[사업자번호:${b}]`);
    if (coords && Number.isFinite(coords.lat) && Number.isFinite(coords.lng)) {
      parts.push(`[좌표:${coords.lat.toFixed(6)},${coords.lng.toFixed(6)}]`);
    }
    return parts.length ? parts.join(' ') : null;
  };
  const naverMapUrl = (a) => {
    const q = a && a.address ? `${a.address} ${a.name || ''}` : `대전 ${(a && a.name) || ''}`;
    return `https://map.naver.com/p/search/${encodeURIComponent(q.trim())}`;
  };
  async function geocodeAddress(addr) {
    const raw = String(addr || '').trim();
    if (!raw) return null;
    const clean = raw.replace(/\([^)]*\)/g, ' ').replace(/\d+층.*$/, '').replace(/\s+/g, ' ').trim();
    const tries = [raw, clean].filter((v, i, arr) => v && arr.indexOf(v) === i);
    for (const q of tries) {
      try {
        const ctrl = new AbortController();
        const timer = setTimeout(() => ctrl.abort(), 3800);
        const res = await fetch(
          `https://nominatim.openstreetmap.org/search?format=json&countrycodes=kr&limit=1&q=${encodeURIComponent(q)}`,
          { signal: ctrl.signal, headers: { Accept: 'application/json' } }
        );
        clearTimeout(timer);
        if (!res.ok) continue;
        const arr = await res.json();
        if (Array.isArray(arr) && arr[0] && arr[0].lat && arr[0].lon) {
          const lat = Number(arr[0].lat);
          const lng = Number(arr[0].lon);
          if (Number.isFinite(lat) && Number.isFinite(lng)) return { lat, lng };
        }
      } catch (_) {}
    }
    return null;
  }
  const todayISO = () => {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  };
  const shortDate = (iso) => {
    if (!iso) return '—';
    const [, m, d] = iso.split('-');
    return `${Number(m)}.${Number(d)}`;
  };
  const longDate = (iso) => {
    if (!iso) return '—';
    const [, m, d] = iso.split('-');
    return `${Number(m)}월 ${Number(d)}일`;
  };
  const todayLabel = () => {
    const d = new Date();
    const wd = ['일', '월', '화', '수', '목', '금', '토'][d.getDay()];
    return `${d.getMonth() + 1}월 ${d.getDate()}일 ${wd}요일`;
  };
  const fmtDateTime = (ts) => {
    if (!ts) return '—';
    const d = new Date(ts);
    if (isNaN(d.getTime())) return String(ts);
    const p = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}.${p(d.getMonth() + 1)}.${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
  };
  const daysSince = (iso) => {
    if (!iso) return null;
    const t = new Date(todayISO() + 'T00:00:00');
    const s = new Date(iso + 'T00:00:00');
    return Math.round((t - s) / 86400000);
  };
  const lastTouch = (a) => a.last_visit_date || null;
  const daysAgo = (a) => daysSince(lastTouch(a));
  const esc = (s) =>
    String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const normStatus = (st) => (!st ? '방문한 곳' : st === '보류·포기' ? '보류' : st);
  const isClosedStatus = (st) => normStatus(st) === '보류' || normStatus(st) === '포기';
  const statusTone = (st) => {
    const n = normStatus(st);
    return n === '계약 고객' ? 'g' : n === '잠재 고객' ? 'b' : n === '보류' ? 'a' : '';
  };
  const statusMatches = (st, want) => {
    if (!want || want === 'all') return true;
    return normStatus(st) === want;
  };
  const fmtPrice = (v) => {
    const s = String(v == null ? '' : v).trim();
    if (!s) return '';
    return /^\d+$/.test(s) ? `${Number(s).toLocaleString('ko-KR')}원` : s;
  };
  const priceBits = (a) => {
    const out = [];
    if (a.mung_price) out.push(`숙주 ${fmtPrice(a.mung_price)}`);
    if (a.bean_price) out.push(`콩나물 ${fmtPrice(a.bean_price)}`);
    if (a.current_price) out.push(`현재 단가 ${fmtPrice(a.current_price)}`);
    if (a.price_note) out.push(`단가 메모 ${a.price_note}`);
    return out;
  };
  const trackText = (r) => {
    if (!r) return '';
    return [r.created_by ? `작성: ${r.created_by}` : '', r.updated_by ? `수정: ${r.updated_by}` : ''].filter(Boolean).join(' · ');
  };

  function toast(msg) {
    toastEl.textContent = msg;
    toastEl.classList.add('show');
    clearTimeout(toast._t);
    toast._t = setTimeout(() => toastEl.classList.remove('show'), 2600);
  }

  /* ---------------- 인증 (Supabase Auth · 이메일 + 비밀번호) ---------------- */
  const enc = (v) => encodeURIComponent(v);
  const myName = () => (S.profile && S.profile.display_name) || '';

  const authStore = {
    load() {
      try {
        const raw = localStorage.getItem(AUTH_KEY);
        if (!raw) return null;
        const s = JSON.parse(raw);
        return s && s.refresh_token ? s : null;
      } catch (_) { return null; }
    },
    save(s) { try { localStorage.setItem(AUTH_KEY, JSON.stringify(s)); } catch (_) {} },
    clear() { try { localStorage.removeItem(AUTH_KEY); } catch (_) {} },
  };

  function jwtPayload(token) {
    try {
      const part = String(token || '').split('.')[1] || '';
      const b64 = part.replace(/-/g, '+').replace(/_/g, '/');
      const bin = atob(b64 + '='.repeat((4 - (b64.length % 4)) % 4));
      const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
      return JSON.parse(new TextDecoder().decode(bytes));
    } catch (_) { return {}; }
  }

  const authMsgRaw = (data) => (data && (data.msg || data.error_description || data.message || data.error)) || '';
  function explainAuthError(status, data) {
    const raw = String(authMsgRaw(data) || '');
    const low = raw.toLowerCase();
    if (low.includes('invalid login credentials')) return '이메일 또는 비밀번호가 맞지 않아요.';
    if (low.includes('email not confirmed')) return '아직 이메일 확인이 안 됐어요. 받은 메일함의 확인 링크를 먼저 눌러 주세요.';
    if (low.includes('already registered') || low.includes('already been registered')) return '이미 가입된 이메일이에요. 로그인해 주세요.';
    if (low.includes('password') && (low.includes('6') || low.includes('least') || low.includes('length') || low.includes('weak'))) return '비밀번호는 6자 이상으로 정해 주세요.';
    if (low.includes('unable to validate email') || low.includes('invalid email') || (low.includes('email address') && low.includes('invalid'))) return '이메일 주소 형식을 확인해 주세요.';
    if (low.includes('signups not allowed') || low.includes('signup is disabled')) return '지금은 새 가입을 받지 않고 있어요.';
    if (status === 429 || low.includes('rate limit') || low.includes('too many')) return '잠시 후 다시 시도해 주세요. (요청이 너무 많아요)';
    if (low.includes('failed to fetch') || low.includes('networkerror')) return '인터넷 연결을 확인해 주세요.';
    return raw || '요청을 처리하지 못했어요. 잠시 후 다시 시도해 주세요.';
  }

  async function authCall(path, { method = 'POST', body, token } = {}) {
    const headers = { apikey: KEY, 'Content-Type': 'application/json' };
    if (token) headers.Authorization = 'Bearer ' + token;
    let res;
    try {
      res = await fetch(`${API}/auth/v1${path}`, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    } catch (_) {
      return { ok: false, status: 0, data: null };
    }
    const text = await res.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch (_) { data = null; }
    return { ok: res.ok, status: res.status, data };
  }

  function applySession(tok) {
    if (!tok || !tok.access_token || !tok.refresh_token) return null;
    const prev = S.auth || {};
    const claims = tok.user || jwtPayload(tok.access_token);
    const expiresAt = Number(tok.expires_at) || (Math.floor(Date.now() / 1000) + Number(tok.expires_in || 3600));
    const session = {
      access_token: tok.access_token,
      refresh_token: tok.refresh_token,
      expires_at: expiresAt,
      user_id: claims.id || claims.sub || prev.user_id || '',
      email: claims.email || prev.email || '',
    };
    S.auth = session;
    authStore.save(session);
    return session;
  }

  let _refreshPromise = null;
  // true = 갱신됨, false = 세션 무효(다시 로그인), null = 네트워크 문제(세션은 그대로 둠)
  async function refreshSession() {
    if (!S.auth || !S.auth.refresh_token) return false;
    if (_refreshPromise) return _refreshPromise;
    _refreshPromise = (async () => {
      const cur = S.auth;
      const r = await authCall('/token?grant_type=refresh_token', { body: { refresh_token: cur.refresh_token } });
      if (r.ok && r.data && r.data.access_token) {
        applySession(r.data);
        return true;
      }
      return r.status === 0 ? null : false;
    })();
    try { return await _refreshPromise; } finally { _refreshPromise = null; }
  }

  async function ensureAccessToken() {
    if (!S.auth) return false;
    const now = Math.floor(Date.now() / 1000);
    if (!S.auth.expires_at || S.auth.expires_at - now < 60) {
      return await refreshSession();
    }
    return true;
  }

  // 이메일 확인 링크 등으로 돌아온 주소(#access_token=...)를 세션으로 받아들임
  function pickHashSession() {
    try {
      const h = new URLSearchParams(String(location.hash || '').replace(/^#/, ''));
      const at = h.get('access_token');
      const rt = h.get('refresh_token');
      if (!at || !rt) return false;
      applySession({
        access_token: at,
        refresh_token: rt,
        expires_at: Number(h.get('expires_at')) || undefined,
        expires_in: Number(h.get('expires_in')) || 3600,
      });
      try { history.replaceState(null, '', location.pathname + location.search); } catch (_) {}
      return true;
    } catch (_) { return false; }
  }

  function sessionLost(msg) {
    authStore.clear();
    S.auth = null;
    S.profile = null;
    S.accounts = [];
    S.logs = [];
    S.reps = [];
    S.activity = [];
    S.inventory = [];
    S.payments = [];
    S.ready = false;
    S.tab = 'inventory';
    S.authBusy = false;
    S.authMode = 'login';
    S.authError = msg || '';
    S.authNotice = '';
    closeSheet(true, true);
    renderAuth();
  }

  async function fetchProfile() {
    if (!S.auth || !S.auth.user_id) return null;
    const rows = await rest(`/profiles?id=eq.${enc(S.auth.user_id)}&select=id,email,display_name,role`);
    S.profile = (Array.isArray(rows) && rows[0]) || null;
    return S.profile;
  }

  async function doSignIn(email, password) {
    const r = await authCall('/token?grant_type=password', { body: { email, password } });
    if (!r.ok || !r.data || !r.data.access_token) {
      throw new Error(explainAuthError(r.status, r.data));
    }
    applySession(r.data);
  }

  async function doSignUp(displayName, email, password) {
    const r = await authCall('/signup', { body: { email, password, data: { display_name: displayName } } });
    if (!r.ok) throw new Error(explainAuthError(r.status, r.data));
    const d = r.data || {};
    if (d.access_token && d.refresh_token) {
      applySession(d); // 이메일 확인 없이 바로 로그인되는 설정일 때
      return { loggedIn: true };
    }
    if (Array.isArray(d.identities) && d.identities.length === 0) {
      return { loggedIn: false, already: true };
    }
    return { loggedIn: false, already: false };
  }

  async function afterLogin() {
    const prof = await fetchProfile();
    if (!prof) throw new Error('계정 정보를 불러오지 못했어요. 잠시 후 다시 시도해 주세요.');
    await loadAll();
  }

  async function doSignOut() {
    const tok = S.auth && S.auth.access_token;
    if (tok) { try { await authCall('/logout', { token: tok }); } catch (_) {} }
    authStore.clear();
    S.auth = null;
    S.profile = null;
    S.accounts = [];
    S.logs = [];
    S.reps = [];
    S.activity = [];
    S.inventory = [];
    S.payments = [];
    S.ready = false;
    S.tab = 'inventory';
    S.authMode = 'login';
    S.authError = '';
    S.authNotice = '로그아웃했어요. 다시 로그인해 주세요.';
    closeSheet(true, true);
    renderAuth();
  }

  /* ---------------- API (로그인 토큰으로만 접근) ---------------- */
  async function rest(path, { method = 'GET', body, prefer } = {}) {
    if (!S.auth) throw new Error('로그인이 필요해요');
    const call = () => {
      const headers = { apikey: KEY, Authorization: 'Bearer ' + S.auth.access_token, 'Content-Type': 'application/json' };
      if (prefer) headers.Prefer = prefer;
      return fetch(API + '/rest/v1' + path, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    };
    let res;
    try {
      await ensureAccessToken();
      res = await call();
      if (res.status === 401) {
        const refreshed = await refreshSession();
        if (refreshed === true) res = await call();
      }
    } catch (_) {
      throw new Error('인터넷 연결을 확인해 주세요');
    }
    if (res.status === 401) {
      sessionLost('로그인이 만료됐어요. 다시 로그인해 주세요.');
      throw new Error('로그인이 만료됐어요. 다시 로그인해 주세요.');
    }
    const text = await res.text();
    if (!res.ok) throw new Error((text || res.statusText || '요청 실패').slice(0, 200));
    return text ? JSON.parse(text) : null;
  }

  async function loadAll() {
    const [profiles, accounts, logs, reps, activity, inventory, payments] = await Promise.all([
      rest(`/profiles?id=eq.${enc(S.auth.user_id)}&select=id,email,display_name,role`),
      rest('/accounts?select=*&order=name.asc'),
      rest('/visit_logs?select=*&order=visit_date.desc.nullslast,created_at.desc'),
      rest('/sales_reps?select=*&order=created_at.asc'),
      rest('/activity_logs?select=*&order=created_at.desc&limit=500'),
      rest('/inventory_logs?select=*&order=moved_at.desc,created_at.desc'),
      rest('/payment_logs?select=*&order=entry_date.desc,created_at.desc'),
    ]);
    if (Array.isArray(profiles) && profiles[0]) S.profile = profiles[0];
    S.accounts = accounts || [];
    S.logs = logs || [];
    S.reps = reps || [];
    S.activity = activity || [];
    S.inventory = inventory || [];
    S.payments = payments || [];
    S.ready = true;
  }

  const insertRow = (table, row) => rest('/' + table, { method: 'POST', body: row, prefer: 'return=representation' }).then((res) => (Array.isArray(res) ? res[0] : res));
  const patchAccount = (id, patch) => rest(`/accounts?id=eq.${enc(id)}`, { method: 'PATCH', body: patch });
  const patchLog = (id, patch) => rest(`/visit_logs?id=eq.${enc(id)}`, { method: 'PATCH', body: patch });
  const patchRep = (id, patch) => rest(`/sales_reps?id=eq.${enc(id)}`, { method: 'PATCH', body: patch });
  const deleteRow = (table, id) => rest(`/${table}?id=eq.${enc(id)}`, { method: 'DELETE' });

  /* ---------------- 담당자(영업한 사람) 태그 목록 ---------------- */
  // 작성자·수정자·삭제자 기록과 이력(activity_logs)은 이제 DB 트리거가 로그인한 본인 이름으로 자동 기록한다.
  // sales_reps 는 "누가 영업을 뛰었는지" 표시하는 담당자 태그 목록이다.
  const activeReps = () => S.reps.filter((r) => r.active);

  /* ---------------- 스냅샷/변경 비교 ---------------- */
  const FIELD_LABELS = {
    name: '업체명', status: '영업 상태', rep_name: '담당자', region: '지역', industry: '업종',
    phone: '전화번호', address: '주소', ceo_name: '대표자', source: '유입경로',
    current_supplier: '현재 거래처', current_price: '현재 단가(기존 거래처)', mung_price: '숙주 단가',
    bean_price: '콩나물 단가', price_note: '단가 메모', sample_reaction: '샘플 반응',
    last_visit_date: '마지막 방문일', next_contact_date: '다음 연락일', sales_date: '영업일',
    total_sales_note: '메모', account_id: '영업처 ID', account_name: '영업처', title: '제목',
    visit_date: '날짜', log_type: '유형', process_status: '처리 상태', content: '내용',
    role: '역할', active: '사용 여부', id: 'ID', created_at: '등록일', created_by: '작성자',
    updated_by: '수정자', updated_at: '수정일',
    item: '품목', move_type: '구분', qty: '수량', stock_delta: '재고 증감', unit_price: '단가',
    moved_at: '날짜', note: '메모', entry_type: '구분', amount: '금액', method: '방법', entry_date: '날짜',
  };
  const ACCOUNT_FIELDS = ['name', 'status', 'rep_name', 'region', 'industry', 'phone', 'address', 'ceo_name', 'source', 'current_supplier', 'current_price', 'mung_price', 'bean_price', 'price_note', 'sample_reaction', 'last_visit_date', 'next_contact_date', 'total_sales_note'];
  const LOG_FIELDS = ['account_name', 'rep_name', 'title', 'visit_date', 'log_type', 'process_status', 'content'];
  const ACCOUNT_DISPLAY = ['name', 'status', 'rep_name', 'region', 'industry', 'phone', 'address', 'ceo_name', 'source', 'current_supplier', 'current_price', 'mung_price', 'bean_price', 'price_note', 'sample_reaction', 'last_visit_date', 'next_contact_date', 'total_sales_note'];
  const LOG_DISPLAY = ['account_name', 'rep_name', 'title', 'visit_date', 'log_type', 'process_status', 'content'];
  const REP_DISPLAY = ['name', 'role', 'phone', 'active'];
  const INV_DISPLAY = ['item', 'move_type', 'qty', 'stock_delta', 'unit_price', 'moved_at', 'note'];
  const PAY_DISPLAY = ['entry_type', 'amount', 'method', 'entry_date', 'note'];

  const pickFields = (obj, fields) => {
    const out = {};
    fields.forEach((f) => {
      const v = obj ? obj[f] : undefined;
      out[f] = v === undefined || v === null ? '' : v;
    });
    return out;
  };
  const dispVal = (field, val) => {
    if (val === undefined || val === null || val === '') return '';
    if (field === 'total_sales_note') return stripBizNo(val);
    if (field === 'active') return val === true || val === 'true' ? '활성' : '비활성';
    return String(val);
  };
  const diffFields = (before, after, fields) => {
    const out = [];
    fields.forEach((f) => {
      const b = dispVal(f, before[f]);
      const a = dispVal(f, after[f]);
      if (b !== a) out.push({ field: f, label: FIELD_LABELS[f] || f, before: b, after: a });
    });
    return out;
  };

  /* ---------------- 공통 조각 ---------------- */
  const ICON = {
    store:
      '<svg viewBox="0 0 24 24"><path d="M4 9h16v10a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V9Zm0 0 1.8-4.2A1 1 0 0 1 6.7 4h10.6a1 1 0 0 1 .9.6L20 9M8 13.5h8"/></svg>',
    phone:
      '<svg viewBox="0 0 24 24"><path d="M6.5 3.5h3l1.5 4-2 1.5a10 10 0 0 0 5 5L15.5 12l4 1.5v3a2 2 0 0 1-2.2 2A15.5 15.5 0 0 1 4.5 5.7a2 2 0 0 1 2-2.2Z"/></svg>',
    calendar:
      '<svg viewBox="0 0 24 24"><path d="M7 3v3M17 3v3M4 8h16M5 6h14a1 1 0 0 1 1 1v12a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1Z"/></svg>',
    user:
      '<svg viewBox="0 0 24 24"><circle cx="12" cy="8" r="4"/><path d="M4.5 20.5c1.3-3.7 4.1-5.5 7.5-5.5s6.2 1.8 7.5 5.5"/></svg>',
    plus: '<svg viewBox="0 0 24 24"><path d="M12 5v14M5 12h14"/></svg>',
    chev: '<svg class="chev" viewBox="0 0 24 24"><path d="m9 5 7 7-7 7"/></svg>',
    search: '<svg viewBox="0 0 24 24"><circle cx="11" cy="11" r="6.5"/><path d="m16 16 4 4"/></svg>',
    doc: '<svg viewBox="0 0 24 24"><path d="M7 3h7l4 4v14a1 1 0 0 1-1 1H7a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1Z"/><path d="M14 3v4h4"/></svg>',
    gear: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="3"/><path d="M12 2.5v2.2M12 19.3v2.2M21.5 12h-2.2M4.7 12H2.5M18.7 5.3l-1.6 1.6M6.9 17.1l-1.6 1.6M18.7 18.7l-1.6-1.6M6.9 6.9 5.3 5.3"/></svg>',
    back: '<svg viewBox="0 0 24 24"><path d="M15 18l-6-6 6-6"/></svg>',
    box: '<svg viewBox="0 0 24 24"><path d="M4 8.5 12 4l8 4.5v7L12 20l-8-4.5v-7Z"/><path d="M4 8.5 12 13l8-4.5M12 13v7"/></svg>',
    pay: '<svg viewBox="0 0 24 24"><rect x="3" y="6" width="18" height="13" rx="2"/><path d="M3 10.5h18M7 15h4"/></svg>',
  };

  const pill = (text, tone) => `<span class="pill ${tone || ''}">${esc(text)}</span>`;
  const repBadge = (name) =>
    name
      ? `<span class="rep-badge">${ICON.user}${esc(name)}</span>`
      : '';
  const repBadgeNone = () => `<span class="rep-badge none">담당 미지정</span>`;

  const isBlankLog = (l) => !l.title && !l.visit_date && !l.content && !l.account_id;
  const activeLogs = () => S.logs.filter((l) => !isBlankLog(l));

  /* ---------------- 상단바 ---------------- */
  function renderTopbar() {
    const sum = invSummary();
    const map = {
      inventory: { title: '재고', sub: `영업처 ${S.accounts.length}곳 · 미수금 ${sum.dueCnt}곳` },
      map: { title: '지도', sub: `내 영업처 ${S.accounts.length}곳` },
      accounts: { title: '영업처', sub: `전체 ${S.accounts.length}곳` },
      visits: { title: '방문·응대', sub: `기록 ${activeLogs().length}건` },
      history: { title: '이력', sub: `기록 ${S.activity.length}건` },
      settings: { title: '설정', sub: `담당자 ${activeReps().length}명 활동 중` },
    };
    const t = map[S.tab] || map.inventory;
    const action =
      S.tab === 'map'
        ? `<button class="btn-primary" data-act="add-account">${ICON.plus}영업처</button>`
        : S.tab === 'accounts'
          ? `<button class="btn-primary" data-act="add-account">${ICON.plus}추가</button>`
          : S.tab === 'visits'
            ? `<button class="btn-primary" data-act="add-visit">${ICON.plus}기록</button>`
            : S.tab === 'settings'
              ? `<button class="btn-primary" data-act="add-rep">${ICON.plus}담당자</button>`
              : '';
    const gear = `<button class="icon-btn topbar-gear" data-act="go-settings" aria-label="설정" title="설정">${ICON.gear}</button>`;
    const back = S.tab === 'settings' ? `<button class="icon-btn topbar-back" data-act="settings-back" aria-label="뒤로 가기" title="뒤로 가기">${ICON.back}</button>` : '';
    topbar.innerHTML = `<div class="topbar-title">${back}<div class="topbar-ttl"><h1>${esc(t.title)}</h1><span class="sub">${esc(t.sub)}</span></div></div><div class="topbar-actions">${action}${gear}</div>`;
  }

  /* ---------------- 지도 ---------------- */
  function normName(s) {
    return String(s || '').replace(/\s+/g, '').replace(/[()·\-_]/g, '').toLowerCase();
  }

  let _prospectsPromise = null;
  async function ensureProspects() {
    if (S.prospectsLoaded) return S.prospects;
    if (_prospectsPromise) return _prospectsPromise;
    _prospectsPromise = fetch('./prospects.json')
      .then((r) => (r.ok ? r.json() : []))
      .then((arr) => {
        S.prospects = Array.isArray(arr) ? arr.filter((p) => p && p.lat && p.lng) : [];
        S._prospectIdx = new Map();
        S.prospects.forEach((p, i) => S._prospectIdx.set(p, i));
        S._unvisitedCache = null;
        S.prospectsLoaded = true;
        return S.prospects;
      })
      .catch(() => {
        S.prospectsLoaded = true;
        return [];
      });
    return _prospectsPromise;
  }

  function unvisitedProspects() {
    if (!S.prospects.length) return [];
    if (S._unvisitedCache && S._unvisitedCache.pros === S.prospects && S._unvisitedCache.accounts === S.accounts) {
      return S._unvisitedCache.list;
    }
    const accNames = new Set(S.accounts.map((a) => normName(a.name)));
    const accCoords = S.accounts
      .map((a) => ({ a, c: getAccountCoords(a), nm: normName(a.name) }))
      .filter((x) => x.c);
    const list = S.prospects.filter((p) => {
      const pn = normName(p.name);
      if (accNames.has(pn)) return false;
      for (const x of accCoords) {
        if (Math.abs(x.c.lat - p.lat) < 0.00035 && Math.abs(x.c.lng - p.lng) < 0.00035) {
          if (x.nm.includes(pn) || pn.includes(x.nm)) return false;
        }
      }
      return true;
    });
    S._unvisitedCache = { pros: S.prospects, accounts: S.accounts, list };
    return list;
  }

  function mapMatchesQuery(item) {
    const q = normName(S.mQ);
    if (!q) return true;
    return normName(item.name).includes(q) || (q.length >= 2 && normName(item.region).includes(q));
  }

  function accountPassesMapFilters(a, ignoreIndustry) {
    const f = S.mFilter || 'all';
    if (!ignoreIndustry && f !== 'all' && (a.industry || '') !== f) return false;
    if (!statusMatches(a.status, S.mStatus)) return false;
    const rp = S.mRep || 'all';
    if (rp === '__none__') {
      if (a.rep_name) return false;
    } else if (rp !== 'all' && (a.rep_name || '') !== rp) return false;
    return true;
  }

  function mapFilteredAccounts() {
    return S.accounts.filter((a) => accountPassesMapFilters(a, false) && mapMatchesQuery(a));
  }

  function prospectsVisible() {
    return (S.mScope || 'all') !== 'mine' && (S.mStatus || 'all') === 'all' && (S.mRep || 'all') === 'all';
  }

  function mapFilteredProspects() {
    if (!prospectsVisible()) return [];
    const base0 = unvisitedProspects();
    const f = S.mFilter || 'all';
    const base = f === 'all' ? base0 : base0.filter((p) => (p.industry || '') === f);
    return base.filter(mapMatchesQuery);
  }

  function mapSearchResultsHtml() {
    const q = String(S.mQ || '').trim();
    if (!q) return '';
    const scope = S.mScope || 'all';
    const myList = scope === 'prospect' ? [] : mapFilteredAccounts();
    const proList = scope === 'mine' ? [] : mapFilteredProspects();
    const hits = [];
    myList.forEach((a) => {
      const c = getAccountCoords(a);
      hits.push({
        type: 'mine',
        id: a.id,
        mkey: c ? `a:${a.id}` : '',
        name: a.name,
        sub: [normStatus(a.status), a.industry || '', a.region || '', a.rep_name ? `담당 ${a.rep_name}` : ''].filter(Boolean).join(' · '),
        hasCoords: !!c,
      });
    });
    proList.forEach((p) => {
      const origIdx = S._prospectIdx ? S._prospectIdx.get(p) : S.prospects.indexOf(p);
      hits.push({
        type: 'prospect',
        mkey: `p:${origIdx}`,
        name: p.name,
        sub: ['미방문', p.industry || '', p.region || ''].filter(Boolean).join(' · '),
        hasCoords: true,
      });
    });
    if (!hits.length) {
      return `<div class="map-q-empty">“${esc(q)}”에 맞는 업체가 지도에 없어요</div>`;
    }
    const shown = hits.slice(0, 15);
    return `
      <div class="map-q-hits">
        ${shown
          .map((h) =>
            h.hasCoords
              ? `<button type="button" class="map-q-hit ${h.type}" data-act="map-focus" data-mkey="${esc(h.mkey)}"><b>${esc(h.name)}</b><span>${esc(h.sub)}</span></button>`
              : `<button type="button" class="map-q-hit ${h.type} nocoord" data-act="detail" data-id="${esc(h.id)}"><b>${esc(h.name)}</b><span>${esc(h.sub)} · 주소 미등록</span></button>`
          )
          .join('')}
        ${hits.length > 15 ? `<span class="map-q-more">외 ${hits.length - 15}곳</span>` : ''}
      </div>
    `;
  }

  function repSelectOptions(selected, includeAll, allLabel, includeNone) {
    const names = activeReps().map((r) => r.name);
    if (selected && selected !== 'all' && selected !== '__none__' && !names.includes(selected)) names.push(selected);
    let html = '';
    if (includeAll) html += `<option value="all" ${selected === 'all' ? 'selected' : ''}>${esc(allLabel || '전체 담당자')}</option>`;
    if (includeNone) html += `<option value="__none__" ${selected === '__none__' ? 'selected' : ''}>담당 미지정</option>`;
    html += names.map((n) => `<option value="${esc(n)}" ${selected === n ? 'selected' : ''}>${esc(n)}</option>`).join('');
    return html;
  }

  function mapView() {
    const scope = S.mScope || 'all';
    const baseAcc = S.accounts;
    const basePro = unvisitedProspects();
    const inCat = (ind, f) => (f === 'all' ? true : (ind || '') === f);
    const cntOf = (ind) => {
      const mCnt = scope === 'prospect' ? 0 : baseAcc.filter((a) => accountPassesMapFilters(a, false) && inCat(a.industry, ind)).length;
      const pCnt = prospectsVisible() ? basePro.filter((p) => inCat(p.industry, ind)).length : 0;
      return mCnt + pCnt;
    };
    const scopeChip = (key, label, n) =>
      `<button class="chip chip-scope ${scope === key ? 'active' : ''}" data-act="m-scope" data-scope="${key}">${label} <span class="n">${n}</span></button>`;
    const chip = (key, label, n) =>
      `<button class="chip ${S.mFilter === key ? 'active' : ''}" data-act="m-filter" data-filter="${key}">${label} <span class="n">${n}</span></button>`;

    const myList = scope === 'prospect' ? [] : mapFilteredAccounts();
    const proList = scope === 'mine' ? [] : mapFilteredProspects();
    const withCoords = myList.filter((a) => !!getAccountCoords(a));
    const withoutCoords = myList.filter((a) => !getAccountCoords(a));
    const statusOpts = ['all', ...STATUSES]
      .map((st) => `<option value="${st}" ${S.mStatus === st ? 'selected' : ''}>${st === 'all' ? '전체 상태' : st}</option>`)
      .join('');

    return `
      <div class="search ${S.mQ ? 'filled' : ''}" style="margin-bottom:8px">
        ${ICON.search}
        <input id="mq" type="search" inputmode="search" placeholder="지도에서 업체명·동네 검색" value="${esc(S.mQ || '')}">
        <button class="clear" data-act="clear-mq" aria-label="지우기">×</button>
      </div>
      <div class="chips" style="margin-bottom:6px">
        ${scopeChip('all', '전체', baseAcc.length + basePro.length)}
        ${scopeChip('mine', '내 영업처', baseAcc.length)}
        ${scopeChip('prospect', '미방문 영업처', basePro.length)}
      </div>
      <div class="chips">
        ${chip('all', '전체 업종', cntOf('all'))}
        ${PROSPECT_CATS.map((c) => chip(c.key, c.label, cntOf(c.key))).join('\n        ')}
      </div>
      <div class="filter-row">
        <label class="mini-select"><span>담당자</span><select id="mRep" aria-label="담당자 필터">${repSelectOptions(S.mRep || 'all', true, '전체 담당자', true)}</select></label>
        <label class="mini-select"><span>상태</span><select id="mStatus" aria-label="상태 필터">${statusOpts}</select></label>
      </div>
      <div id="map-search-results">${mapSearchResultsHtml()}</div>
      <div class="map-legend">
        ${scope !== 'prospect' ? `
          <span><i class="lg-dot" style="background:#0F9D58"></i>계약</span>
          <span><i class="lg-dot" style="background:#2563EB"></i>잠재</span>
          <span><i class="lg-dot" style="background:#F59E0B"></i>방문</span>
          <span><i class="lg-dot" style="background:#9CA3AF"></i>보류·포기</span>
        ` : ''}
        ${scope !== 'mine' ? PROSPECT_CATS.map((c) => `
          <span><i class="lg-dot" style="background:${c.color}"></i>미방문 ${esc(c.label)}</span>`).join('') : ''}
        <span id="map-stat" class="map-stat">내 영업처 <b>${withCoords.length}</b> · 미방문 <b>${proList.length}</b></span>
      </div>
      <div class="map-wrap card">
        <div id="accounts-map" class="accounts-map"><div class="loading" style="height:100%"><div class="spinner"></div></div></div>
      </div>
      ${
        withoutCoords.length
          ? `<div class="section" style="margin-top:14px">
              <div class="section-head"><h2>내 영업처 주소 미등록<span class="count">${withoutCoords.length}곳</span></h2><span class="more">눌러서 주소 추가</span></div>
              <div class="list">${withoutCoords.slice(0, 12).map((a) => accountRow(a)).join('')}${withoutCoords.length > 12 ? `<div class="empty" style="padding:14px">외 ${withoutCoords.length - 12}곳은 영업처 탭에서 검색해 수정할 수 있어요</div>` : ''}</div>
            </div>`
          : ''
      }
    `;
  }

  let _leafletLoading = null;
  function ensureLeaflet() {
    if (window.L) return Promise.resolve(window.L);
    if (_leafletLoading) return _leafletLoading;
    _leafletLoading = new Promise((resolve, reject) => {
      if (!document.getElementById('leaflet-css')) {
        const link = document.createElement('link');
        link.id = 'leaflet-css';
        link.rel = 'stylesheet';
        link.href = 'https://unpkg.com/leaflet@1.9.4/dist/leaflet.css';
        document.head.appendChild(link);
      }
      const script = document.createElement('script');
      script.src = 'https://unpkg.com/leaflet@1.9.4/dist/leaflet.js';
      script.onload = () => resolve(window.L);
      script.onerror = () => reject(new Error('지도 라이브러리를 불러오지 못했어요'));
      document.head.appendChild(script);
    });
    return _leafletLoading;
  }

  function updateMapMarkers() {
    const map = S._map;
    const layer = S._mapLayer;
    const L = window.L;
    if (!map || !layer || !L) return;
    layer.clearLayers();
    S._mapMarkers = {};

    const scope = S.mScope || 'all';
    const bounds = [];
    let mineCount = 0;
    let proCount = 0;

    // 1) 미방문 영업처 마커 (업종 4분류별 색상)
    if (scope !== 'mine') {
      const prospectColor = (ind) => PROSPECT_COLOR[ind] || '#9CA3AF';
      const prospectPopup = (p, origIdx) => `
          <div class="map-pop">
            <div class="map-pop-head">
              <b>${esc(p.name)}</b>
              <span class="pill" style="background:#F3F4F6;color:#4B5563">미방문</span>
            </div>
            <div class="map-pop-meta">${[p.industry, p.sub && p.sub !== p.industry ? p.sub : '', p.region].filter(Boolean).map(esc).join(' · ')}</div>
            <div class="map-pop-addr">${esc(p.address || '')}${p.phone ? `<br>${esc(p.phone)}` : ''}</div>
            <div class="map-pop-btns">
              <a class="map-pop-btn naver" href="${naverMapUrl(p)}" target="_blank" rel="noopener">네이버지도</a>
              <button type="button" class="map-pop-btn primary" data-act="add-prospect" data-pidx="${origIdx}">영업처 등록</button>
            </div>
          </div>`;
      const proList = mapFilteredProspects();
      proCount = proList.length;
      const dense = proList.length > 3000;
      const proRadius = dense ? 5 : 6.5;
      const proWeight = dense ? 1.5 : 2;
      proList.forEach((p) => {
        const origIdx = S._prospectIdx ? S._prospectIdx.get(p) : S.prospects.indexOf(p);
        bounds.push([p.lat, p.lng]);
        const marker = L.circleMarker([p.lat, p.lng], {
          radius: proRadius,
          color: '#ffffff',
          weight: proWeight,
          fillColor: prospectColor(p.industry),
          fillOpacity: 0.9,
        }).bindPopup(() => prospectPopup(p, origIdx), { maxWidth: 260 });
        marker.addTo(layer);
        S._mapMarkers[`p:${origIdx}`] = marker;
      });
    }

    // 2) 내 영업처 마커 (계약: 초록, 잠재: 파랑, 방문: 주황, 보류·포기: 회색)
    if (scope !== 'prospect') {
      const colorOf = (st) => {
        const n = normStatus(st);
        return n === '계약 고객' ? '#0F9D58' : n === '잠재 고객' ? '#2563EB' : isClosedStatus(n) ? '#9CA3AF' : '#F59E0B';
      };
      const list = mapFilteredAccounts().filter((a) => !!getAccountCoords(a));
      mineCount = list.length;
      list.forEach((a) => {
        const c = getAccountCoords(a);
        if (!c) return;
        bounds.push([c.lat, c.lng]);
        const d = daysAgo(a);
        const prices = priceBits(a);
        const pop = `
          <div class="map-pop">
            <div class="map-pop-head">
              <b>${esc(a.name)}</b>
              <span class="pill ${statusTone(a.status)}">${esc(normStatus(a.status))}</span>
            </div>
            <div class="map-pop-meta">${[a.industry, a.region, d != null ? `${d}일 전 방문` : ''].filter(Boolean).map(esc).join(' · ') || '정보 없음'}</div>
            ${prices.length ? `<div class="map-pop-price">${prices.map(esc).join(' · ')}</div>` : ''}
            ${a.rep_name ? `<div class="map-pop-rep">담당 ${esc(a.rep_name)}</div>` : ''}
            <div class="map-pop-addr">${esc(a.address || '주소 미등록')}</div>
            <div class="map-pop-btns">
              <a class="map-pop-btn naver" href="${naverMapUrl(a)}" target="_blank" rel="noopener">네이버지도</a>
              <button type="button" class="map-pop-btn" data-act="detail" data-id="${a.id}">상세</button>
              <button type="button" class="map-pop-btn primary" data-act="edit-account" data-id="${a.id}">수정</button>
            </div>
          </div>`;
        const marker = L.circleMarker([c.lat, c.lng], {
          radius: 8,
          color: '#ffffff',
          weight: 2.5,
          fillColor: colorOf(a.status),
          fillOpacity: 0.95,
        }).bindPopup(pop, { maxWidth: 260 });
        marker.addTo(layer);
        S._mapMarkers[`a:${a.id}`] = marker;
      });
    }

    const statEl = $('#map-stat');
    if (statEl) statEl.innerHTML = `내 영업처 <b>${mineCount}</b> · 미방문 <b>${proCount}</b>`;
    const resEl = $('#map-search-results');
    if (resEl) resEl.innerHTML = mapSearchResultsHtml();

    if (bounds.length) {
      map.fitBounds(bounds, { padding: [36, 36], maxZoom: bounds.length === 1 ? 16 : 15 });
    }
    if (S._focusMkey) {
      const mk = S._mapMarkers && S._mapMarkers[S._focusMkey];
      if (mk) {
        map.setView(mk.getLatLng(), 16, { animate: false });
        mk.openPopup();
      }
      S._focusMkey = null;
    }
  }

  async function initAccountsMap() {
    const el = $('#accounts-map');
    if (!el) return;
    if (S._map) {
      try { S._map.remove(); } catch (_) {}
      S._map = null;
      S._mapLayer = null;
      S._mapMarkers = {};
    }
    try {
      const wasLoaded = S.prospectsLoaded;
      const [L] = await Promise.all([ensureLeaflet(), ensureProspects()]);
      if (!wasLoaded && S.tab === 'map') {
        render();
        return;
      }
      if (!$('#accounts-map')) return;
      el.innerHTML = '';
      const map = L.map(el, { zoomControl: true, preferCanvas: true }).setView([36.3504, 127.3845], 12);
      S._map = map;
      L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
        maxZoom: 19,
        attribution: '&copy; OpenStreetMap contributors',
      }).addTo(map);
      S._mapLayer = L.layerGroup().addTo(map);
      updateMapMarkers();
      setTimeout(() => { try { map.invalidateSize(); } catch (_) {} }, 80);
    } catch (err) {
      el.innerHTML = `<div class="empty"><b>지도를 불러오지 못했어요</b>${esc(err.message)}</div>`;
    }
  }

  /* ---------------- 영업처 목록 ---------------- */
  function filteredAccounts() {
    const q = S.q.trim().toLowerCase();
    let list = S.accounts.slice();
    if (S.aFilter !== 'all') list = list.filter((a) => statusMatches(a.status, S.aFilter));
    if (S.aIndustry !== 'all') list = list.filter((a) => (a.industry || '') === S.aIndustry);
    if (S.aRep === '__none__') list = list.filter((a) => !a.rep_name);
    else if (S.aRep !== 'all') list = list.filter((a) => (a.rep_name || '') === S.aRep);
    if (q) {
      list = list.filter((a) =>
        [a.name, a.region, a.industry, a.address, a.phone, a.ceo_name, a.current_supplier, a.rep_name, a.mung_price, a.bean_price, a.current_price, a.price_note, a.total_sales_note, a.status]
          .filter(Boolean)
          .join(' ')
          .toLowerCase()
          .includes(q)
      );
    }
    return list;
  }

  function accountRow(a) {
    const d = daysAgo(a);
    const metaParts = [];
    if (a.region) metaParts.push(esc(a.region));
    if (a.industry) metaParts.push(esc(a.industry));
    metaParts.push(d != null ? `${d}일 전` : '방문 기록 없음');
    return `
      <button class="row" data-act="detail" data-id="${a.id}">
        <span class="avatar">${ICON.store}</span>
        <span class="body">
          <span class="name">${esc(a.name)}</span>
          <span class="meta">${metaParts.join(' · ')}</span>
        </span>
        <span class="right">${pill(normStatus(a.status), statusTone(a.status))}${ICON.chev}</span>
      </button>`;
  }

  function priceChipsHtml(a) {
    const chips = [];
    if (a.mung_price) chips.push(`<span class="price-chip">숙주 ${esc(fmtPrice(a.mung_price))}</span>`);
    if (a.bean_price) chips.push(`<span class="price-chip">콩나물 ${esc(fmtPrice(a.bean_price))}</span>`);
    if (a.current_price) chips.push(`<span class="price-chip legacy">현재 단가 ${esc(fmtPrice(a.current_price))}</span>`);
    if (a.price_note) chips.push(`<span class="price-chip memo">${esc(a.price_note)}</span>`);
    return chips.length ? `<div class="acct-prices">${chips.join('')}</div>` : '';
  }

  function accountCard(a) {
    const d = daysAgo(a);
    const metaParts = [];
    if (a.region) metaParts.push(esc(a.region));
    if (a.industry) metaParts.push(esc(a.industry));
    if (a.rep_name) metaParts.push(`담당 ${esc(a.rep_name)}`);
    metaParts.push(d != null ? `${d}일 전` : '방문 기록 없음');
    const track = trackText(a);
    return `
      <button class="acct-card" data-act="detail" data-id="${a.id}">
        <div class="acct-top">
          <span class="avatar">${ICON.store}</span>
          <span class="acct-main">
            <span class="acct-name-row"><span class="name">${esc(a.name)}</span>${pill(normStatus(a.status), statusTone(a.status))}</span>
            <span class="meta">${metaParts.join(' · ')}</span>
          </span>
          ${ICON.chev}
        </div>
        ${priceChipsHtml(a)}
        <div class="acct-foot">
          ${a.rep_name ? repBadge(a.rep_name) : repBadgeNone()}
          ${track ? `<span class="track">${esc(track)}</span>` : ''}
        </div>
      </button>`;
  }

  function accountsResultsHtml() {
    const list = filteredAccounts();
    return `
      <div class="section" style="margin-top:14px">
        <div class="section-head"><h2>${list.length}곳</h2>${S.q ? `<span class="more">검색 결과</span>` : `<span class="more">이름순</span>`}</div>
        <div class="list">
          ${list.length ? list.map(accountCard).join('') : `<div class="empty"><b>찾는 영업처 없음</b>검색·필터를 바꾸거나 새로 등록해 보세요</div>`}
        </div>
      </div>
    `;
  }

  function accountsView() {
    const cnt = (key) => S.accounts.filter((a) => statusMatches(a.status, key)).length;
    const chip = (key, label, n) =>
      `<button class="chip ${S.aFilter === key ? 'active' : ''}" data-act="a-filter" data-filter="${key}">${label}${n != null ? ` <span class="n">${n}</span>` : ''}</button>`;
    const industryOpts = ['all', ...PROSPECT_CATS.map((c) => c.key)]
      .map((k) => `<option value="${esc(k)}" ${S.aIndustry === k ? 'selected' : ''}>${k === 'all' ? '전체 업종' : esc(k)}</option>`)
      .join('');
    return `
      <div class="search ${S.q ? 'filled' : ''}">
        ${ICON.search}
        <input id="q" type="search" inputmode="search" placeholder="업체명·지역·전화번호·단가 검색" value="${esc(S.q)}">
        <button class="clear" data-act="clear-q" aria-label="지우기">×</button>
      </div>
      <div class="chips">
        ${chip('all', '전체', S.accounts.length)}
        ${chip('방문한 곳', '방문한 곳', cnt('방문한 곳'))}
        ${chip('잠재 고객', '잠재 고객', cnt('잠재 고객'))}
        ${chip('계약 고객', '계약 고객', cnt('계약 고객'))}
        ${chip('보류', '보류', cnt('보류'))}
        ${chip('포기', '포기', cnt('포기'))}
      </div>
      <div class="filter-row">
        <label class="mini-select"><span>담당자</span><select id="aRep" aria-label="담당자 필터">${repSelectOptions(S.aRep || 'all', true, '전체 담당자', true)}</select></label>
        <label class="mini-select"><span>업종</span><select id="aIndustry" aria-label="업종 필터">${industryOpts}</select></label>
      </div>
      <div id="accounts-results">${accountsResultsHtml()}</div>
    `;
  }

  /* ---------------- 방문·응대 ---------------- */
  function visitsView() {
    let logs = activeLogs();
    if (S.vFilter === '방문' || S.vFilter === '문의/통화') logs = logs.filter((l) => l.log_type === S.vFilter);
    else if (S.vFilter !== 'all') logs = logs.filter((l) => (l.process_status || '접수') === S.vFilter);
    if (S.vRep === '__none__') logs = logs.filter((l) => !l.rep_name);
    else if (S.vRep !== 'all') logs = logs.filter((l) => (l.rep_name || '') === S.vRep);

    const chip = (key, label, n) =>
      `<button class="chip ${S.vFilter === key ? 'active' : ''}" data-act="v-filter" data-filter="${key}">${label}${n != null ? ` <span class="n">${n}</span>` : ''}</button>`;
    const base = activeLogs();
    const groups = new Map();
    logs.forEach((l) => {
      const k = l.visit_date || '날짜 없음';
      if (!groups.has(k)) groups.set(k, []);
      groups.get(k).push(l);
    });

    const body = groups.size
      ? [...groups.entries()]
          .map(
            ([date, items]) => `
        <div class="tl-group">
          <div class="tl-date">${date === '날짜 없음' ? '날짜 없음' : longDate(date)}</div>
          <div class="tl-items">
          ${items
            .map((l) => {
              const nm = l.account_name || l.title || '기록';
              const t = (l.title || '').replace(/\s*(방문|문의|통화)\s*$/, '').trim();
              const showTitle = t && t !== (l.account_name || '').trim();
              const st = l.process_status || '접수';
              const track = trackText(l);
              return `<div class="tl-item">
                <span class="tl-rail"><span class="avatar ${st === '완료' ? 'done' : st === '취소' ? '' : 'warn'}">${ICON.calendar}</span></span>
                <span class="tl-body">
                  <button class="tl-main" data-act="edit-visit" data-id="${l.id}">
                    <span class="tl-top">
                      <span class="nm">${esc(nm)}</span>
                      ${pill(l.log_type || '방문', l.log_type === '문의/통화' ? 'b' : '')}
                      ${l.rep_name ? repBadge(l.rep_name) : ''}
                    </span>
                    ${showTitle ? `<div class="tl-title">${esc(t)}</div>` : ''}
                    ${l.content ? `<div class="tl-content">${esc(l.content)}</div>` : ''}
                  </button>
                  <span class="tl-foot">
                    <button class="status-btn ${st === '완료' ? 'done' : st === '취소' ? 'skip' : ''}" data-act="cycle-status" data-id="${l.id}">${esc(st)}</button>
                    ${track ? `<span class="tl-track">${esc(track)}</span>` : ''}
                  </span>
                </span>
              </div>`;
            })
            .join('')}
          </div>
        </div>`
          )
          .join('')
      : `<div class="empty" style="margin-top:40px"><b>기록 없음</b>방문·응대 기록을 남겨 보세요</div>`;

    return `
      <div class="chips">
        ${chip('all', '전체', base.length)}
        ${chip('방문', '방문', base.filter((l) => l.log_type === '방문').length)}
        ${chip('문의/통화', '문의·통화', base.filter((l) => l.log_type === '문의/통화').length)}
        ${chip('접수', '접수', base.filter((l) => (l.process_status || '접수') === '접수').length)}
        ${chip('완료', '완료', base.filter((l) => l.process_status === '완료').length)}
        ${chip('취소', '취소', base.filter((l) => l.process_status === '취소').length)}
      </div>
      <div class="filter-row single">
        <label class="mini-select"><span>영업한 사람</span><select id="vRep" aria-label="영업한 사람 필터">${repSelectOptions(S.vRep || 'all', true, '전체 담당자', true)}</select></label>
      </div>
      <div class="section" style="margin-top:8px">${body}</div>
    `;
  }

  /* ---------------- 이력(감사 로그) ---------------- */
  const ACTION_LABEL = { create: '작성', update: '수정', delete: '삭제' };
  const ACTION_ICON = { create: '+', update: '✎', delete: '🗑' };
  const TARGET_LABEL = { account: '영업처', visit_log: '방문 기록', sales_rep: '담당자', inventory_log: '재고 기록', payment_log: '입금·청구' };

  function filteredActivity() {
    let list = S.activity.slice();
    if (S.hFilter !== 'all') list = list.filter((x) => x.action === S.hFilter);
    if (S.hRep !== 'all') list = list.filter((x) => (x.actor_name || '') === S.hRep);
    const q = S.hQ.trim().toLowerCase();
    if (q) {
      list = list.filter((x) =>
        [x.target_name, x.summary, x.actor_name, x.target_type].filter(Boolean).join(' ').toLowerCase().includes(q)
      );
    }
    return list;
  }

  const snapRow = (label, valHtml) => `<div class="snap-row"><span class="snap-k">${esc(label)}</span><span class="snap-v">${valHtml}</span></div>`;
  const snapValHtml = (v) => (v === '' || v === null || v === undefined ? '<span class="none">(없음)</span>' : esc(v));

  function snapshotFieldsHtml(rec, displayKeys) {
    if (!rec) return '';
    const rows = [];
    displayKeys.forEach((f) => {
      const v = dispVal(f, rec[f]);
      if (v === '') return;
      rows.push(snapRow(FIELD_LABELS[f] || f, esc(v)));
    });
    if (!rows.length) return '<div class="snap-row"><span class="snap-v"><span class="none">기록된 값 없음</span></span></div>';
    return rows.join('');
  }

  const displayKeysFor = (targetType) =>
    targetType === 'account' ? ACCOUNT_DISPLAY : targetType === 'visit_log' ? LOG_DISPLAY : targetType === 'inventory_log' ? INV_DISPLAY : targetType === 'payment_log' ? PAY_DISPLAY : REP_DISPLAY;

  function snapshotHtml(l) {
    const snap = l.snapshot || null;
    if (!snap) return '';
    if (l.action === 'update') {
      const changes = Array.isArray(snap.changes) ? snap.changes : [];
      if (!changes.length) return '';
      const rows = changes
        .map((c) => snapRow(c.label || FIELD_LABELS[c.field] || c.field, `${snapValHtml(c.before)} → <span class="after">${c.after === '' || c.after == null ? '(없음)' : esc(c.after)}</span>`))
        .join('');
      return `<details class="act-snap"><summary>변경 내용 보기 (${changes.length}건)</summary><div class="snap-box">${rows}</div></details>`;
    }
    if (l.action === 'create') {
      const after = snap.after || {};
      const keys = displayKeysFor(l.target_type);
      return `<details class="act-snap"><summary>등록 내용 보기</summary><div class="snap-box">${snapshotFieldsHtml(after, keys)}</div></details>`;
    }
    if (l.action === 'delete') {
      const rec = snap.record || {};
      const keys = displayKeysFor(l.target_type);
      let html = `<div class="snap-box">${snapshotFieldsHtml(rec, keys)}${snap.record && snap.record.created_by ? snapRow('작성자', esc(snap.record.created_by)) : ''}${snap.record && snap.record.updated_by ? snapRow('수정자', esc(snap.record.updated_by)) : ''}</div>`;
      const rel = Array.isArray(snap.related_visit_logs) ? snap.related_visit_logs : [];
      if (rel.length) {
        html += `<div class="snap-related">함께 삭제된 방문 기록 ${rel.length}건</div>`;
        html += rel
          .map((r) => `<div class="snap-rel-item">${esc(r.visit_date || '날짜 없음')} · ${esc(r.title || r.log_type || '기록')}${r.rep_name ? ` · ${esc(r.rep_name)}` : ''}${r.content ? `<br>${esc(String(r.content).slice(0, 120))}` : ''}</div>`)
          .join('');
      }
      const relInv = Array.isArray(snap.related_inventory_logs) ? snap.related_inventory_logs : [];
      if (relInv.length) {
        html += `<div class="snap-related">함께 삭제된 재고 기록 ${relInv.length}건</div>`;
        html += relInv
          .map((r) => `<div class="snap-rel-item">${esc(r.moved_at || '날짜 없음')} · ${esc(r.item || '')} ${esc(r.move_type || '')} ${esc(String(r.qty || ''))}개${r.note ? ` · ${esc(String(r.note).slice(0, 100))}` : ''}</div>`)
          .join('');
      }
      const relPay = Array.isArray(snap.related_payment_logs) ? snap.related_payment_logs : [];
      if (relPay.length) {
        html += `<div class="snap-related">함께 삭제된 입금·청구 ${relPay.length}건</div>`;
        html += relPay
          .map((r) => `<div class="snap-rel-item">${esc(r.entry_date || '날짜 없음')} · ${esc(r.entry_type || '')} ${esc(won(r.amount))}원${r.method ? ` · ${esc(r.method)}` : ''}${r.note ? ` · ${esc(String(r.note).slice(0, 100))}` : ''}</div>`)
          .join('');
      }
      return `<details class="act-snap"><summary>삭제된 내용 보기</summary>${html}</details>`;
    }
    return '';
  }

  function activityCard(l) {
    const act = l.action || 'update';
    return `
      <article class="act-card act-${esc(act)}">
        <div class="act-top">
          <span class="act-icon">${ACTION_ICON[act] || '•'}</span>
          <div class="act-main">
            <div class="act-summary">${esc(l.summary || '')}</div>
            <div class="act-meta">${esc(fmtDateTime(l.created_at))} · ${esc(ACTION_LABEL[act] || act)} · ${esc(TARGET_LABEL[l.target_type] || l.target_type || '')}${l.actor_name ? ` · 기록자 ${esc(l.actor_name)}` : ''}</div>
          </div>
        </div>
        ${snapshotHtml(l)}
      </article>`;
  }

  function historyResultsHtml() {
    const list = filteredActivity();
    const capped = S.activity.length >= 500 ? ' · 최근 500건 표시' : '';
    return `
      <div class="section" style="margin-top:10px">
        <div class="section-head"><h2>이력<span class="count">${list.length}건</span></h2><span class="more">감사 로그${capped}</span></div>
        ${
          list.length
            ? `<div>${list.map(activityCard).join('')}</div>`
            : `<div class="list"><div class="empty"><b>${S.hFilter !== 'all' || S.hQ || S.hRep !== 'all' ? '조건에 맞는 이력 없음' : '아직 이력이 없어요'}</b>${S.hFilter !== 'all' || S.hQ || S.hRep !== 'all' ? '필터를 바꿔 보세요' : '영업처·방문 기록을 등록하거나 수정·삭제하면 여기에 누가 했는지 남습니다'}</div></div>`
        }
        <div class="history-note">이력은 작성·수정·삭제한 사람과 내용을 그대로 보관합니다. 이 화면에서는 수정·삭제할 수 없어요.</div>
      </div>
    `;
  }

  function historyView() {
    const chip = (key, label, n) =>
      `<button class="chip ${S.hFilter === key ? 'active' : ''}" data-act="h-filter" data-filter="${key}">${label}${n != null ? ` <span class="n">${n}</span>` : ''}</button>`;
    const base = S.activity;
    const actors = [];
    base.forEach((x) => { if (x.actor_name && !actors.includes(x.actor_name)) actors.push(x.actor_name); });
    S.reps.forEach((r) => { if (r.name && !actors.includes(r.name)) actors.push(r.name); });
    if (S.hRep !== 'all' && !actors.includes(S.hRep)) actors.push(S.hRep);
    const repOpts = `<option value="all" ${S.hRep === 'all' ? 'selected' : ''}>전체 작성자</option>` + actors.map((n) => `<option value="${esc(n)}" ${S.hRep === n ? 'selected' : ''}>${esc(n)}</option>`).join('');
    return `
      <div class="search ${S.hQ ? 'filled' : ''}">
        ${ICON.search}
        <input id="hq" type="search" inputmode="search" placeholder="상호명·담당자·내용 검색" value="${esc(S.hQ)}">
        <button class="clear" data-act="clear-hq" aria-label="지우기">×</button>
      </div>
      <div class="chips">
        ${chip('all', '전체', base.length)}
        ${chip('create', '작성', base.filter((x) => x.action === 'create').length)}
        ${chip('update', '수정', base.filter((x) => x.action === 'update').length)}
        ${chip('delete', '삭제', base.filter((x) => x.action === 'delete').length)}
      </div>
      <div class="filter-row single">
        <label class="mini-select"><span>작성자</span><select id="hRep" aria-label="작성자 필터">${repOpts}</select></label>
      </div>
      <div id="history-results">${historyResultsHtml()}</div>
    `;
  }

  /* ---------------- 설정(담당자 관리) ---------------- */
  function repUsage(name) {
    const accounts = S.accounts.filter((a) => (a.rep_name || '') === name || a.created_by === name || a.updated_by === name).length;
    const visits = S.logs.filter((l) => !isBlankLog(l) && ((l.rep_name || '') === name || l.created_by === name || l.updated_by === name)).length;
    const logs = S.activity.filter((x) => x.actor_name === name || (x.target_type === 'sales_rep' && x.target_name === name)).length;
    return { accounts, visits, logs, total: accounts + visits + logs };
  }

  function settingsView() {
    const me = S.profile || {};
    const my = myName();
    const repRow = (r) => {
      const isMe = r.name === my;
      return `
        <div class="rep-row">
          <span class="avatar ${r.active ? '' : 'off'}">${ICON.user}</span>
          <button class="rep-body" data-act="edit-rep" data-id="${r.id}">
            <span class="name">${esc(r.name)}${isMe ? ' <span class="pill b">내 이름</span>' : ''}${r.active ? '' : ' <span class="pill">비활성</span>'}</span>
            <span class="meta">${[r.role || '영업', r.phone].filter(Boolean).map(esc).join(' · ')}</span>
          </button>
          <span class="rep-btns">
            <button class="mini-btn" data-act="toggle-rep" data-id="${r.id}">${r.active ? '비활성' : '재활성'}</button>
            <button class="mini-btn" data-act="edit-rep" data-id="${r.id}">수정</button>
          </span>
        </div>`;
    };
    const list = S.reps.length
      ? S.reps.map(repRow).join('')
      : `<div class="empty"><b>등록된 담당자 없음</b>+ 담당자 버튼으로 영업하는 사람 이름을 등록하세요</div>`;
    return `
      <section class="card cw-card" style="margin-top:8px">
        <div class="cw-label">내 계정 (로그인)</div>
        <div class="cw-name">${esc(me.display_name || '—')}</div>
        <div class="cw-sub">${esc(me.email || '')}</div>
        <div class="cw-actions">
          <button type="button" data-act="edit-display-name">표시 이름 수정</button>
          <button type="button" class="ghost" data-act="logout">로그아웃</button>
        </div>
        <div class="cw-sub" style="margin-top:10px">이 계정으로 영업처·방문 기록·재고·입금/청구를 등록·수정·삭제하면 <b>${esc(me.display_name || '')}</b> 님 이름으로 자동 기록됩니다.</div>
      </section>

      <section class="section">
        <div class="section-head">
          <h2>담당자 관리<span class="count">${activeReps().length}명 활동 · 전체 ${S.reps.length}명</span></h2>
        </div>
        <div class="list rep-list">${list}</div>
      </section>

      <section class="section">
        <div class="info">
          <div class="settings-note">
            · 오른쪽 위 <b>⚙ 설정</b> 버튼으로 어느 화면에서든 이 설정 화면을 열 수 있어요. 지금 로그인한 계정은 위 <b>내 계정</b>에 표시됩니다.<br>
            · 영업처·방문 기록·재고·입금/청구·담당자의 <b>등록·수정·삭제</b>는 <b>DB(서버) 트리거</b>가 로그인한 본인 이름으로 자동 기록해요. 앱을 조작해도 다른 이름으로 쓰거나 이력을 바꿀 수 없습니다.<br>
            · <b>영업 담당자·영업한 사람</b> 드롭다운은 실제로 영업을 뛴 사람을 표시하는 태그예요(작성자 기록과는 별개).<br>
            · 이미 기록에 쓰인 담당자는 삭제할 수 없고 <b>비활성화</b>만 됩니다(과거 기록 보존).
          </div>
        </div>
      </section>
    `;
  }

  /* ---------------- 표시 이름 수정 시트 ---------------- */
  function openDisplayNameForm() {
    const cur = myName();
    const body = `
      <form id="dnForm">
        ${fieldHtml({ label: '표시 이름 (이력에 기록되는 내 이름)', name: 'display_name', value: cur, required: true, placeholder: '예) 김대연' })}
        <div class="hint" style="padding:4px 2px 8px">이 이름으로 영업처·방문 기록의 작성자·수정자와 이력이 기록돼요. 다른 사람이 이미 쓰는 이름으로는 바꿀 수 없어요.</div>
      </form>`;
    openSheet({
      title: '표시 이름 수정',
      body,
      foot: `<div class="sheet-actions"><button type="button" class="btn-secondary" data-act="close-sheet">취소</button><button class="btn-primary" type="submit" form="dnForm">저장</button></div>`,
      onMount: (wrap) => {
        wrap.querySelector('#dnForm').addEventListener('submit', async (e) => {
          e.preventDefault();
          const name = String(new FormData(e.target).get('display_name') || '').trim();
          if (!name) return toast('이름을 입력해 주세요');
          if (name === cur) { closeSheet(); return; }
          try {
            await rest(`/profiles?id=eq.${enc(S.auth.user_id)}`, { method: 'PATCH', body: { display_name: name } });
          } catch (err) {
            const m = String(err.message || '');
            if (m.includes('23505') || m.includes('duplicate key')) return toast('이미 다른 사람이 쓰는 이름이에요. 다른 이름으로 해 주세요');
            return toast('저장 실패: ' + m);
          }
          try { await fetchProfile(); } catch (_) {}
          await loadAll();
          closeSheet();
          render();
          toast('표시 이름을 바꿨어요');
        });
      },
    });
  }

  /* ---------------- 로그인 / 회원가입 화면 ---------------- */
  function authBrandHtml() {
    return `
      <div class="auth-brand">
        <div class="auth-logo" aria-hidden="true">🌱</div>
        <h1>${esc(APP_TITLE)}</h1>
        <p>재고 · 입금 정산 · 영업처 · 지도 · 방문 · 이력</p>
      </div>`;
  }

  function authNotesHtml() {
    return `
      <div class="auth-notes">
        <div class="auth-note"><b>🔒 비밀번호는 안전하게</b>비밀번호는 Supabase 서버에 암호화되어 저장되며, 다른 사람은 볼 수 없어요.</div>
        <div class="auth-note"><b>📝 기록은 내 이름으로</b>이 앱의 모든 작성·수정·삭제는 로그인한 본인 이름으로 자동 기록됩니다.</div>
        <div class="auth-note"><b>✉️ 처음 가입하면</b>입력한 이메일로 확인 링크가 발송돼요. 메일함에서 확인 링크를 누른 뒤 로그인해 주세요.</div>
      </div>`;
  }

  function authCardHtml() {
    const notice = S.authNotice ? `<div class="auth-msg ok">${esc(S.authNotice)}</div>` : '';
    const error = S.authError ? `<div class="auth-msg err" role="alert">${esc(S.authError)}</div>` : '';
    const busy = S.authBusy;
    if (S.authMode === 'signup') {
      return `
        ${authBrandHtml()}
        <div class="auth-card">
          <h2>회원가입</h2>
          ${notice}${error}
          <form id="signupForm" novalidate>
            <div class="field">
              <label for="suName">이름 (실명 또는 닉네임)</label>
              <input id="suName" name="display_name" type="text" maxlength="20" autocomplete="name" placeholder="예) 김대연" required>
            </div>
            <div class="field">
              <label for="suEmail">이메일</label>
              <input id="suEmail" name="email" type="email" inputmode="email" autocomplete="email" placeholder="name@example.com" value="${esc(S.prefillEmail || '')}" required>
            </div>
            <div class="field">
              <label for="suPw">비밀번호 (6자 이상)</label>
              <input id="suPw" name="password" type="password" autocomplete="new-password" placeholder="6자 이상" minlength="6" required>
            </div>
            <div class="field">
              <label for="suPw2">비밀번호 확인</label>
              <input id="suPw2" name="password2" type="password" autocomplete="new-password" placeholder="한 번 더 입력" minlength="6" required>
            </div>
            <button type="submit" class="btn-primary auth-submit" ${busy ? 'disabled' : ''}>${busy ? '가입하는 중...' : '가입하기'}</button>
          </form>
          <div class="auth-switch">이미 가입하셨나요? <button type="button" data-act="auth-mode" data-mode="login">로그인</button></div>
        </div>
        ${authNotesHtml()}`;
    }
    return `
      ${authBrandHtml()}
      <div class="auth-card">
        <h2>로그인</h2>
        ${notice}${error}
        <form id="loginForm" novalidate>
          <div class="field">
            <label for="loginEmail">이메일</label>
            <input id="loginEmail" name="email" type="email" inputmode="email" autocomplete="username" placeholder="name@example.com" value="${esc(S.prefillEmail || '')}" required>
          </div>
          <div class="field">
            <label for="loginPw">비밀번호</label>
            <input id="loginPw" name="password" type="password" autocomplete="current-password" placeholder="비밀번호" required>
          </div>
          <button type="submit" class="btn-primary auth-submit" ${busy ? 'disabled' : ''}>${busy ? '로그인 중...' : '로그인'}</button>
        </form>
        <div class="auth-switch">처음이신가요? <button type="button" data-act="auth-mode" data-mode="signup">회원가입</button></div>
      </div>
      ${authNotesHtml()}`;
  }

  function renderAuth() {
    document.body.classList.add('logged-out');
    document.querySelectorAll('.tab').forEach((b) => b.classList.remove('active'));
    topbar.innerHTML = `<div><h1>${esc(APP_TITLE)}</h1><span class="sub">로그인 후 사용할 수 있어요</span></div>`;
    view.innerHTML = `<section class="auth-wrap">${authCardHtml()}</section>`;
    bindAuthForms();
    window.scrollTo(0, 0);
  }

  function bindAuthForms() {
    const loginForm = $('#loginForm');
    if (loginForm) {
      loginForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        if (S.authBusy) return;
        const fd = new FormData(loginForm);
        const email = String(fd.get('email') || '').trim();
        const password = String(fd.get('password') || '');
        S.prefillEmail = email;
        if (!email || !email.includes('@')) { S.authError = '이메일 주소를 입력해 주세요.'; S.authNotice = ''; renderAuth(); return; }
        if (!password) { S.authError = '비밀번호를 입력해 주세요.'; S.authNotice = ''; renderAuth(); return; }
        S.authBusy = true;
        S.authError = '';
        S.authNotice = '';
        renderAuth();
        try {
          await doSignIn(email, password);
          await afterLogin();
          S.authBusy = false;
          S.prefillEmail = '';
          document.body.classList.remove('logged-out');
          render();
          window.scrollTo(0, 0);
        } catch (err) {
          if (S.auth) { authStore.clear(); S.auth = null; S.profile = null; }
          S.authBusy = false;
          S.authError = err.message || '로그인하지 못했어요.';
          renderAuth();
        }
      });
    }

    const signupForm = $('#signupForm');
    if (signupForm) {
      signupForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        if (S.authBusy) return;
        const fd = new FormData(signupForm);
        const name = String(fd.get('display_name') || '').trim();
        const email = String(fd.get('email') || '').trim();
        const pw = String(fd.get('password') || '');
        const pw2 = String(fd.get('password2') || '');
        S.prefillEmail = email;
        let msg = '';
        if (!name) msg = '이름을 입력해 주세요.';
        else if (name.length > 20) msg = '이름은 20자 이내로 입력해 주세요.';
        else if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) msg = '이메일 주소 형식을 확인해 주세요.';
        else if (pw.length < 6) msg = '비밀번호는 6자 이상으로 정해 주세요.';
        else if (pw !== pw2) msg = '비밀번호와 비밀번호 확인이 서로 달라요.';
        if (msg) { S.authError = msg; S.authNotice = ''; renderAuth(); return; }
        S.authBusy = true;
        S.authError = '';
        S.authNotice = '';
        renderAuth();
        try {
          const r = await doSignUp(name, email, pw);
          if (r.loggedIn) {
            await afterLogin();
            S.authBusy = false;
            S.prefillEmail = '';
            document.body.classList.remove('logged-out');
            render();
            window.scrollTo(0, 0);
            return;
          }
          S.authBusy = false;
          S.authMode = 'login';
          if (r.already) {
            S.authError = '이 이메일은 이미 가입되어 있어요(또는 확인 메일이 발송되지 않았어요). 아래에서 로그인해 보시고, 비밀번호가 기억나지 않으면 알려 주세요.';
            S.authNotice = '';
          } else {
            S.authError = '';
            S.authNotice = `가입 확인 이메일을 ${email}(으)로 보냈어요. 메일함에서 확인 링크를 누른 뒤 아래에서 로그인해 주세요. (스팸함도 확인해 보세요)`;
          }
          renderAuth();
        } catch (err) {
          if (S.auth) { authStore.clear(); S.auth = null; S.profile = null; }
          S.authBusy = false;
          S.authError = err.message || '가입하지 못했어요.';
          renderAuth();
        }
      });
    }
  }

  /* ---------------- 담당자 등록/수정 시트 ---------------- */
  function openRepForm(id) {
    const r = id ? S.reps.find((x) => x.id === id) : null;
    const v = r || {};
    const used = r ? repUsage(r.name) : { accounts: 0, visits: 0, logs: 0, total: 0 };
    const body = `
      <form id="repForm">
        ${fieldHtml({ label: '이름', name: 'name', value: v.name || '', required: true, placeholder: '예) 김대연' })}
        <div class="field-row">
          ${fieldHtml({ label: '역할', name: 'role', type: 'select', value: v.role || '영업', options: ['영업', '관리', '대표', '기타'] })}
          ${fieldHtml({ label: '연락처 (선택)', name: 'phone', type: 'tel', value: v.phone || '', placeholder: '010-0000-0000' })}
        </div>
        ${fieldHtml({ label: '활성 상태 (끄면 작업자 선택·드롭다운에서 숨김)', name: 'active', type: 'checkbox', value: v.active !== false })}
        ${
          r && used.total
            ? `<div class="rep-del-note">이 담당자는 영업처 ${used.accounts}곳 · 방문기록 ${used.visits}건 · 이력 ${used.logs}건에 쓰여 있어서 삭제하거나 이름을 바꿀 수 없어요. 필요 없으면 '활성 상태'를 꺼서 비활성화하세요.</div>`
            : ''
        }
      </form>`;
    openSheet({
      title: id ? '담당자 수정' : '담당자 등록',
      body,
      foot: `<div class="sheet-actions"><button type="button" class="btn-secondary" data-act="close-sheet">취소</button><button class="btn-primary" type="submit" form="repForm">${id ? '수정 저장' : '담당자 등록'}</button></div>${id && !used.total ? `<button type="button" class="danger-btn" data-act="del-rep" data-id="${id}">삭제</button>` : ''}`,
      onMount: (wrap) => {
        wrap.querySelector('#repForm').addEventListener('submit', async (e) => {
          e.preventDefault();
          const fd = new FormData(e.target);
          const name = (fd.get('name') || '').trim();
          const role = fd.get('role') || '영업';
          const phone = (fd.get('phone') || '').trim() || null;
          const active = !!fd.get('active');
          if (!name) return toast('이름을 입력해 주세요');
          const dup = S.reps.find((x) => x.name === name && x.id !== id);
          if (dup) return toast('이미 등록된 담당자 이름입니다');
          if (id) {
            if (r && name !== r.name && used.total) return toast('이미 기록에 쓰인 담당자는 이름을 바꿀 수 없어요');
            const before = { name: r.name || '', role: r.role || '', phone: r.phone || '', active: r.active !== false };
            const after = { name, role, phone: phone || '', active };
            const changes = diffFields(before, after, ['name', 'role', 'phone', 'active']);
            if (!changes.length) { closeSheet(); toast('변경된 내용이 없어요'); return; }
            try {
              await patchRep(id, { name, role, phone, active });
            } catch (err) {
              toast('저장 실패: ' + err.message);
              return;
            }
            await loadAll();
            closeSheet();
            render();
            toast('담당자 정보를 수정했어요');
          } else {
            try {
              await insertRow('sales_reps', { name, role, phone, active });
            } catch (err) {
              toast('등록 실패: ' + err.message);
              return;
            }
            await loadAll();
            closeSheet();
            render();
            toast(`${name} 님을 담당자로 등록했어요`);
          }
        });
      },
    });
  }

  /* ---------------- 탭 렌더 ---------------- */
  function render() {
    if (!S.auth || !S.profile) return;
    renderTopbar();
    const html =
      S.tab === 'inventory'
        ? inventoryView()
        : S.tab === 'map'
          ? mapView()
          : S.tab === 'accounts'
            ? accountsView()
            : S.tab === 'visits'
              ? visitsView()
              : S.tab === 'history'
                ? historyView()
                : settingsView();
    view.innerHTML = html;
    document.querySelectorAll('.tab').forEach((b) => b.classList.toggle('active', b.dataset.tab === S.tab));

    const q = $('#q');
    if (q) {
      q.addEventListener('input', (e) => {
        S.q = e.target.value;
        const box = q.closest('.search');
        if (box) box.classList.toggle('filled', !!S.q);
        const res = $('#accounts-results');
        if (res) res.innerHTML = accountsResultsHtml();
      });
    }
    const mq = $('#mq');
    if (mq) {
      mq.addEventListener('input', (e) => {
        S.mQ = e.target.value;
        const box = mq.closest('.search');
        if (box) box.classList.toggle('filled', !!S.mQ);
        updateMapMarkers();
      });
    }
    const invq = $('#invq');
    if (invq) {
      invq.addEventListener('input', (e) => {
        S.invQ = e.target.value;
        const box = invq.closest('.search');
        if (box) box.classList.toggle('filled', !!S.invQ);
        const res = $('#inv-results');
        if (res) res.innerHTML = inventoryResultsHtml();
      });
    }
    const hq = $('#hq');
    if (hq) {
      hq.addEventListener('input', (e) => {
        S.hQ = e.target.value;
        const box = hq.closest('.search');
        if (box) box.classList.toggle('filled', !!S.hQ);
        const res = $('#history-results');
        if (res) res.innerHTML = historyResultsHtml();
      });
    }
    const bindSelect = (sel, key) => {
      const el = $(sel);
      if (el) el.addEventListener('change', (e) => { S[key] = e.target.value; render(); });
    };
    bindSelect('#mRep', 'mRep');
    bindSelect('#mStatus', 'mStatus');
    bindSelect('#aRep', 'aRep');
    bindSelect('#aIndustry', 'aIndustry');
    bindSelect('#vRep', 'vRep');
    bindSelect('#hRep', 'hRep');

    if (S.tab === 'map') initAccountsMap();
  }

  /* ---------------- 시트 ---------------- */
  let sheetEl = null;
  let sheetStack = [];
  let currSheetSpec = null;
  function openSheet(opts) {
    const { title, body, foot, onMount, className = '', _fromBack = false, _replace = false } = opts;
    const key = opts.key || title;
    if (!_fromBack && !_replace && currSheetSpec && currSheetSpec.key !== key) {
      sheetStack.push(currSheetSpec);
      if (sheetStack.length > 15) sheetStack.shift();
    }
    currSheetSpec = { title, body, foot, onMount, className, key, detailId: S.detailId };
    const canBack = sheetStack.length > 0;
    closeSheet(true, true);
    const wrap = document.createElement('div');
    wrap.innerHTML = `
      <div class="sheet-backdrop" data-act="close-sheet"></div>
      <div class="sheet ${className}" role="dialog" aria-modal="true">
        <div class="sheet-grip"></div>
        <div class="sheet-head">
          <div class="sheet-head-left">
            ${canBack ? `<button type="button" class="sheet-back" data-act="back-sheet" aria-label="이전"><svg viewBox="0 0 24 24"><path d="M15 18l-6-6 6-6"/></svg><span>이전</span></button>` : ''}
            <h3>${esc(title)}</h3>
          </div>
          <button class="sheet-close" data-act="close-sheet" aria-label="닫기"><svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6 6 18"/></svg></button>
        </div>
        <div class="sheet-body">${body}</div>
        ${foot ? `<div class="sheet-foot">${foot}</div>` : ''}
      </div>`;
    sheetRoot.appendChild(wrap);
    sheetRoot.style.pointerEvents = 'auto';
    sheetEl = wrap;
    requestAnimationFrame(() => {
      wrap.querySelector('.sheet').classList.add('open');
      wrap.querySelector('.sheet-backdrop').classList.add('open');
    });
    if (onMount) onMount(wrap);
    return wrap;
  }
  function backSheet() {
    if (!sheetStack.length) {
      closeSheet();
      return;
    }
    const prev = sheetStack.pop();
    S.detailId = prev.detailId || null;
    openSheet({ ...prev, _fromBack: true });
  }
  function closeSheet(instant, keepStack = false) {
    if (!keepStack) {
      sheetStack = [];
      currSheetSpec = null;
    }
    if (!sheetEl) return;
    if (!instant && !keepStack) {
      S.detailId = null;
    }
    const el = sheetEl;
    sheetEl = null;
    sheetRoot.style.pointerEvents = 'none';
    if (instant) {
      el.remove();
      return;
    }
    const sheet = el.querySelector('.sheet');
    const bd = el.querySelector('.sheet-backdrop');
    if (sheet) sheet.classList.remove('open');
    if (bd) bd.classList.remove('open');
    setTimeout(() => el.remove(), 240);
  }

  const fieldHtml = ({ label, name, type = 'text', value = '', options, required, placeholder, hint, rows, step }) => {
    const id = 'f_' + name;
    let input;
    if (type === 'select') {
      const optsHtml =
        typeof options === 'string'
          ? options
          : options
              .map((o) => {
                const v = typeof o === 'string' ? o : o.value;
                const t = typeof o === 'string' ? o : o.label;
                return `<option value="${esc(v)}" ${String(value) === String(v) ? 'selected' : ''}>${esc(t)}</option>`;
              })
              .join('');
      input = `<select id="${id}" name="${name}" ${required ? 'required' : ''}>${optsHtml}</select>`;
    } else if (type === 'textarea') {
      input = `<textarea id="${id}" name="${name}" rows="${rows || 3}" placeholder="${esc(placeholder || '')}">${esc(value || '')}</textarea>`;
    } else if (type === 'checkbox') {
      return `<label class="check"><input type="checkbox" id="${id}" name="${name}" ${value ? 'checked' : ''}><span class="box"><svg viewBox="0 0 24 24"><path d="m5 12 5 5L19 7"/></svg></span>${esc(label)}</label>`;
    } else {
      input = `<input id="${id}" name="${name}" type="${type}" value="${esc(value || '')}" placeholder="${esc(placeholder || '')}" ${step ? `step="${step}"` : ''} ${required ? 'required' : ''}>`;
    }
    return `<div class="field"><label for="${id}">${esc(label)}${required ? ' *' : ''}</label>${input}${hint ? `<div class="hint">${esc(hint)}</div>` : ''}</div>`;
  };

  /* ============================================================
   * v4: 업체명 → 지도(prospects.json) 색인 자동완성
   *  - 영업처 등록/수정 폼의 '업체명'에 입력하면 지도 데이터에서 후보를 찾아 드롭다운으로 보여 주고,
   *    후보를 누르면 업체명·업종·지역·주소·전화번호·좌표를 채운다.
   *  - 입력할 때 폼 전체를 다시 그리지 않고 드롭다운 영역만 갱신한다(한글 IME 안전).
   *  - DOM과 무관한 순수 함수(match/score/suggestHtml)는 window.SPROUTS_PROSPECT_INDEX로도 노출한다.
   * ============================================================ */
  const ProspectIndex = (() => {
    const PUNCT_RE = /[\s()\[\]{}·\-_,./\\'"~!?@#$%^&*+=|;:<>]/g;
    const IND_COLOR = {
      '개인마트·식자재마트': '#7C3AED',
      '야채·청과·시장': '#10B981',
      '정육점': '#EF4444',
      '반찬·두부·기타': '#EC4899',
    };
    const COORD_LOCAL_RE = /\[좌표:(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)\]/;
    const escHtml = (s) =>
      String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    const norm = (s) => String(s == null ? '' : s).toLowerCase().replace(PUNCT_RE, '');
    const stripDong = (t) => (t.length > 1 && /[동가구]$/.test(t) ? t.slice(0, -1) : t);
    const isSubseq = (needle, hay) => {
      let i = 0;
      for (let j = 0; j < hay.length && i < needle.length; j++) {
        if (hay[j] === needle[i]) i++;
      }
      return i === needle.length;
    };
    const coordsOf = (a) => {
      const m = String((a && a.total_sales_note) || '').match(COORD_LOCAL_RE);
      if (!m) return null;
      const lat = Number(m[1]);
      const lng = Number(m[2]);
      return Number.isFinite(lat) && Number.isFinite(lng) ? { lat, lng } : null;
    };
    function tokenIn(t, f) {
      if (!t) return false;
      if (f.includes(t)) return true;
      const b = stripDong(t);
      return b !== t && b.length >= 2 && f.includes(b);
    }
    // 점수 우선순위: ① 상호명 완전/앞부분 일치 ② 상호명 포함 ③ 동네명+상호 일부 ④ 주소·동 일치
    function score(p, rawQ) {
      const q = norm(rawQ);
      if (!q || !p) return 0;
      const tokens = String(rawQ == null ? '' : rawQ).trim().split(/\s+/).map(norm).filter(Boolean);
      if (!tokens.length) return 0;
      const nm = norm(p.name);
      const rg = norm(p.region);
      const gu = norm(p.gu);
      const ad = norm(p.address);
      const fields = [nm, rg, gu, ad];
      for (const t of tokens) {
        if (!fields.some((f) => tokenIn(t, f))) {
          if (tokens.length === 1 && q.length >= 2 && isSubseq(q, nm)) {
            return 200 + Math.round((80 * q.length) / Math.max(nm.length, q.length));
          }
          return 0;
        }
      }
      if (nm === q) return 10000;
      if (nm.startsWith(q)) return 8000 - Math.min(600, (nm.length - q.length) * 10);
      if (nm.includes(q)) return 6000 - Math.min(400, nm.indexOf(q) * 15) - Math.min(300, (nm.length - q.length) * 5);
      const nameTokens = tokens.filter((t) => tokenIn(t, nm));
      if (nameTokens.length === tokens.length) {
        return 5000 - Math.min(400, Math.max(0, nm.length - q.length) * 5);
      }
      if (nameTokens.length > 0) {
        return 4500 + nameTokens.length * 50 - Math.min(300, Math.max(0, nm.length - q.length) * 5);
      }
      if (rg === q || rg.startsWith(q)) return 2400 - Math.min(300, Math.max(0, rg.length - q.length) * 10);
      if (rg.includes(q)) return 2200;
      if (gu === q || gu.startsWith(q)) return 2100;
      if (gu.includes(q)) return 2000;
      if (ad.includes(q)) return 1200 - Math.min(400, ad.indexOf(q) * 5);
      return 1000;
    }
    function match(prospects, rawQ, limit) {
      const q = norm(rawQ);
      if (!q || !Array.isArray(prospects) || !prospects.length) return [];
      const out = [];
      for (let i = 0; i < prospects.length; i++) {
        const p = prospects[i];
        const s = score(p, rawQ);
        if (s > 0) out.push({ p, i, score: s });
      }
      out.sort((x, y) => {
        if (y.score !== x.score) return y.score - x.score;
        const xn = String(x.p.name || '');
        const yn = String(y.p.name || '');
        if (xn.length !== yn.length) return xn.length - yn.length;
        return xn.localeCompare(yn, 'ko');
      });
      return out.slice(0, limit || 8);
    }
    function isRegistered(p, accounts) {
      if (!p || !Array.isArray(accounts) || !accounts.length) return false;
      const pn = norm(p.name);
      const pa = norm(p.address);
      for (let i = 0; i < accounts.length; i++) {
        const a = accounts[i];
        if (!a || norm(a.name) !== pn) continue;
        if (!pa || !norm(a.address)) return true;
        if (norm(a.address) === pa) return true;
        const c = coordsOf(a);
        if (c && Math.abs(c.lat - p.lat) < 0.0004 && Math.abs(c.lng - p.lng) < 0.0004) return true;
      }
      return false;
    }
    function suggestHtml(items, query, accounts, activeIndex) {
      const q = String(query == null ? '' : query).trim();
      const list = Array.isArray(items) ? items : [];
      const rows = list
        .map((it, idx) => {
          const p = it && it.p ? it.p : it;
          if (!p) return '';
          const color = IND_COLOR[p.industry] || '#6B7280';
          const reg = isRegistered(p, accounts);
          const area = [p.gu, p.region].filter(Boolean).join(' ');
          const addr = p.address || '';
          return `<button type="button" class="ac-item${idx === activeIndex ? ' on' : ''}" data-ac-idx="${idx}" tabindex="-1">
            <span class="ac-item-top"><b class="ac-name">${escHtml(p.name)}</b><span class="ac-ind" style="color:${color};background:${color}1f">${escHtml(p.industry || '업종')}</span>${reg ? '<span class="ac-reg">이미 등록됨</span>' : ''}</span>
            <span class="ac-meta">${escHtml([area, addr].filter(Boolean).join(' · '))}</span>
            ${p.phone ? `<span class="ac-meta ac-phone">☎ ${escHtml(p.phone)}</span>` : ''}
          </button>`;
        })
        .join('');
      const none = list.length ? '' : `<div class="ac-empty">${q ? `‘${escHtml(q)}’와 맞는 업체를 지도에서 찾지 못했어요` : ''}</div>`;
      return `${rows}${none}<div class="ac-note">지도에 없는 업체는 그대로 입력해 저장할 수 있어요.</div>`;
    }
    function linkHtml(coords) {
      if (!coords || !Number.isFinite(Number(coords.lat)) || !Number.isFinite(Number(coords.lng))) return '';
      return `<span class="ac-link-txt">📍 지도 연결됨 (${Number(coords.lat).toFixed(4)}, ${Number(coords.lng).toFixed(4)})</span><button type="button" class="ac-unlink" data-ac-unlink>연결 해제</button>`;
    }
    function attach(form, opts) {
      const o = opts || {};
      const nameInput = form.querySelector('input[name="name"]');
      const indInput = form.querySelector('input[name="industry"]');
      const regInput = form.querySelector('input[name="region"]');
      const addrInput = form.querySelector('input[name="address"]');
      const phoneInput = form.querySelector('input[name="phone"]');
      const drop = form.querySelector('.ac-suggest');
      const linkEl = form.querySelector('.ac-link');
      const latEl = form.querySelector('input[name="ac_lat"]');
      const lngEl = form.querySelector('input[name="ac_lng"]');
      const fieldEl = form.querySelector('.ac-name-field') || form;

      let items = [];
      let active = -1;
      let open = false;
      let linked = null; // { lat, lng, addr } — 지도에 연결된 좌표
      let cleared = false; // 사용자가 '연결 해제'를 눌러 좌표를 지운 상태
      let pickedPhone = ''; // 자동 채움으로 넣은 전화번호 (다른 후보로 바꿀 때 되돌리기 위해)

      const ready = () => (typeof o.isReady === 'function' ? !!o.isReady() : true);
      const getPros = () => (typeof o.getProspects === 'function' ? o.getProspects() || [] : []);
      const getAccs = () => (typeof o.getAccounts === 'function' ? o.getAccounts() || [] : []);

      const syncHidden = () => {
        if (latEl) latEl.value = linked ? String(linked.lat) : '';
        if (lngEl) lngEl.value = linked ? String(linked.lng) : '';
      };
      const paintLink = () => {
        if (!linkEl) return;
        linkEl.innerHTML = linkHtml(linked);
        linkEl.hidden = !linked;
      };
      const closeDrop = () => {
        open = false;
        active = -1;
        if (drop) {
          drop.hidden = true;
          drop.innerHTML = '';
        }
      };
      const paintActive = () => {
        if (!drop) return;
        drop.querySelectorAll('[data-ac-idx]').forEach((b, i) => b.classList.toggle('on', i === active));
        const onEl = drop.querySelector('.ac-item.on');
        if (onEl && onEl.scrollIntoView) {
          try { onEl.scrollIntoView({ block: 'nearest' }); } catch (_) {}
        }
      };
      const renderDrop = () => {
        if (!drop || !nameInput) return;
        const q = String(nameInput.value || '');
        if (!q.trim()) {
          closeDrop();
          return;
        }
        if (!ready()) {
          items = [];
          active = -1;
          drop.innerHTML = `<div class="ac-empty">지도 데이터 불러오는 중…</div>`;
          drop.hidden = false;
          open = true;
          return;
        }
        items = match(getPros(), q, o.limit || 8);
        if (active >= items.length) active = -1;
        drop.innerHTML = suggestHtml(items, q, getAccs(), active);
        drop.hidden = false;
        open = true;
      };
      const pickAt = (idx) => {
        const it = items[idx];
        const p = it && it.p ? it.p : it;
        if (!p || !p.name) return;
        if (nameInput) nameInput.value = p.name;
        if (indInput) indInput.value = p.industry || '';
        if (regInput) regInput.value = p.region || p.gu || '';
        if (addrInput) addrInput.value = p.address || '';
        if (phoneInput) {
          if (p.phone) {
            phoneInput.value = p.phone;
            pickedPhone = p.phone;
          } else if (pickedPhone && phoneInput.value === pickedPhone) {
            phoneInput.value = '';
            pickedPhone = '';
          }
        }
        linked = { lat: Number(p.lat), lng: Number(p.lng), addr: p.address || '' };
        cleared = false;
        syncHidden();
        paintLink();
        closeDrop();
        if (typeof o.onChange === 'function') o.onChange('pick', p);
      };
      const onDropDown = (e) => {
        const btn = e.target && e.target.closest ? e.target.closest('[data-ac-idx]') : null;
        if (!btn) return;
        e.preventDefault();
        e.stopPropagation();
        pickAt(Number(btn.dataset.acIdx));
      };
      const onNameInput = (e) => {
        if (e && e.isComposing) return; // 한글 조합 중에는 건드리지 않는다
        active = -1;
        renderDrop();
      };
      const onCompEnd = () => {
        active = -1;
        renderDrop();
      };
      const onNameKey = (e) => {
        if (!open || !items.length) return;
        if (e.key === 'ArrowDown') {
          e.preventDefault();
          active = (active + 1) % items.length;
          paintActive();
        } else if (e.key === 'ArrowUp') {
          e.preventDefault();
          active = (active - 1 + items.length) % items.length;
          paintActive();
        } else if (e.key === 'Enter' && active >= 0) {
          e.preventDefault();
          pickAt(active);
        } else if (e.key === 'Escape') {
          e.preventDefault();
          closeDrop();
        }
      };
      const onAddrInput = () => {
        if (!linked || !addrInput) return;
        if (norm(addrInput.value) !== norm(linked.addr)) {
          linked = null;
          syncHidden();
          paintLink();
        }
      };
      const onLinkClick = (e) => {
        const b = e.target && e.target.closest ? e.target.closest('[data-ac-unlink]') : null;
        if (!b) return;
        e.preventDefault();
        linked = null;
        cleared = true;
        syncHidden();
        paintLink();
        if (typeof o.onChange === 'function') o.onChange('unlink');
      };
      const onDocDown = (e) => {
        if (!form.isConnected) {
          document.removeEventListener('pointerdown', onDocDown, true);
          return;
        }
        if (!fieldEl.contains(e.target)) closeDrop();
      };

      if (nameInput) {
        nameInput.setAttribute('autocomplete', 'off');
        nameInput.addEventListener('input', onNameInput);
        nameInput.addEventListener('compositionend', onCompEnd);
        nameInput.addEventListener('keydown', onNameKey);
      }
      if (addrInput) addrInput.addEventListener('input', onAddrInput);
      if (drop) {
        drop.addEventListener('pointerdown', onDropDown);
        drop.addEventListener('click', (e) => { if (e.detail === 0) onDropDown(e); });
      }
      if (linkEl) linkEl.addEventListener('click', onLinkClick);
      document.addEventListener('pointerdown', onDocDown, true);
      syncHidden();
      paintLink();

      return {
        setLink(coords, addr) {
          if (!coords) return;
          const lat = Number(coords.lat);
          const lng = Number(coords.lng);
          if (!Number.isFinite(lat) || !Number.isFinite(lng)) return;
          linked = { lat, lng, addr: String(addr == null ? '' : addr) };
          cleared = false;
          syncHidden();
          paintLink();
        },
        clearLink() {
          linked = null;
          cleared = true;
          syncHidden();
          paintLink();
        },
        getCoords() {
          return linked ? { lat: linked.lat, lng: linked.lng } : null;
        },
        wasCleared() {
          return cleared;
        },
        refresh() {
          if (open) renderDrop();
        },
        close() {
          closeDrop();
        },
      };
    }
    return { norm, score, match, isRegistered, suggestHtml, linkHtml, attach };
  })();
  try { window.SPROUTS_PROSPECT_INDEX = ProspectIndex; } catch (_) {}

  /* ----- 영업처 상세 ----- */
  function openDetail(id) {
    const a = S.accounts.find((x) => x.id === id);
    if (!a) return;
    S.detailId = id;
    const logs = S.logs.filter((l) => l.account_id === a.id && !isBlankLog(l));
    const d = daysAgo(a);
    const infoRow = (k, v, extra = '') => (v ? `<div class="info-row"><span class="k">${k}</span><span class="v ${extra}">${v}</span></div>` : '');
    const createdStr = a.created_by || a.created_at ? `${esc(a.created_by || '—')}${a.created_at ? ` · ${esc(fmtDateTime(a.created_at))}` : ''}` : '';
    const updatedStr = a.updated_by || a.updated_at ? `${esc(a.updated_by || '—')}${a.updated_at ? ` · ${esc(fmtDateTime(a.updated_at))}` : ''}` : '';
    const coords = getAccountCoords(a);
    const sMung = stockOf(a.id, '숙주');
    const sBean = stockOf(a.id, '콩나물');
    const bal = balanceOf(a.id);
    const invMini = `
      <div class="inv-mini card">
        <div class="inv-mini-row">
          <div><span>숙주</span><b>${won(sMung)}개</b></div>
          <div><span>콩나물</span><b>${won(sBean)}개</b></div>
          <div><span>미수금</span><b class="${bal > 0 ? 'red' : bal < 0 ? 'blue' : 'green'}">${bal > 0 ? won(bal) + '원' : bal < 0 ? '선입금 ' + won(-bal) + '원' : '정산 완료'}</b></div>
        </div>
        <div class="inv-mini-btns">
          <button type="button" data-act="inv-add" data-id="${esc(a.id)}" data-detail="1">재고 기록</button>
          <button type="button" data-act="inv-return" data-id="${esc(a.id)}" data-detail="1">반품·교체</button>
          <button type="button" data-act="pay-add" data-id="${esc(a.id)}" data-detail="1">입금 등록</button>
        </div>
      </div>`;

    const body = `
      <div class="detail-head">
        <h2>${esc(a.name)}</h2>
        <div class="tags">
          ${pill(normStatus(a.status), statusTone(a.status))}
          ${a.rep_name ? repBadge(a.rep_name) : repBadgeNone()}
          ${coords ? `<button type="button" class="rep-badge" style="border:0" data-act="show-on-map" data-id="${a.id}">📍 지도에서 보기</button>` : ''}
        </div>
      </div>
      ${invMini}
      ${
        a.phone
          ? `<div class="call-row"><a class="call-btn" href="tel:${esc(a.phone.replace(/[^0-9+]/g, ''))}">${ICON.phone}전화 걸기</a>
             <a class="call-btn ghost" href="sms:${esc(a.phone.replace(/[^0-9+]/g, ''))}">문자</a></div>`
          : ''
      }
      <div class="info" style="margin-top:${a.phone ? '12px' : '0'}">
        ${infoRow('전화번호', esc(a.phone))}
        ${infoRow('영업 담당자', a.rep_name ? esc(a.rep_name) : '미지정')}
        ${infoRow('지역', esc(a.region))}
        ${infoRow('업종', esc(a.industry))}
        ${infoRow('주소', a.address ? `${esc(a.address)} <a href="${naverMapUrl(a)}" target="_blank" rel="noopener" style="color:var(--blue);font-weight:700;margin-left:6px;text-decoration:none">네이버지도 ↗</a>` : `<a href="${naverMapUrl(a)}" target="_blank" rel="noopener" style="color:var(--blue);font-weight:700;text-decoration:none">네이버지도로 찾기 ↗</a>`)}
        ${infoRow('사업자등록번호', esc(getAccountBizNo(a)))}
        ${infoRow('대표자', esc(a.ceo_name))}
        ${infoRow('유입경로', esc(a.source))}
        ${infoRow('현재 거래처', esc(a.current_supplier))}
        ${infoRow('숙주 단가', esc(fmtPrice(a.mung_price)), 'num')}
        ${infoRow('콩나물 단가', esc(fmtPrice(a.bean_price)), 'num')}
        ${infoRow('현재 단가(기존 거래처)', esc(fmtPrice(a.current_price)), 'num')}
        ${infoRow('단가 메모', esc(a.price_note))}
        ${infoRow('샘플 반응', esc(a.sample_reaction))}
        ${infoRow('마지막 방문', a.last_visit_date ? `${longDate(a.last_visit_date)}${d != null ? ` · ${d}일 전` : ''}` : '')}
        ${infoRow('다음 연락일', a.next_contact_date ? longDate(a.next_contact_date) : '')}
        ${infoRow('메모', esc(stripBizNo(a.total_sales_note)))}
        ${infoRow('작성', createdStr)}
        ${infoRow('최근 수정', updatedStr)}
      </div>

      <section class="section">
        <div class="section-head"><h2>방문·응대<span class="count">${logs.length}</span></h2>
          <button class="more" data-act="add-visit" data-account="${a.id}">+ 기록</button></div>
        <div class="list">
          ${
            logs.length
              ? logs
                  .map((l) => {
                    const track = trackText(l);
                    return `<button class="row" data-act="edit-visit" data-id="${l.id}">
                      <span class="avatar">${ICON.calendar}</span>
                      <span class="body"><span class="name">${esc(l.title || l.log_type || '기록')}</span>
                      <span class="meta">${longDate(l.visit_date)} · ${esc(l.log_type || '')}${l.rep_name ? ' · ' + esc(l.rep_name) : ''}${l.content ? ' · ' + esc(l.content.slice(0, 20)) : ''}${track ? ' · ' + esc(track) : ''}</span></span>
                      <span class="right">${pill(l.process_status || '접수', l.process_status === '완료' ? 'g' : l.process_status === '취소' ? '' : 'b')}</span>
                    </button>`;
                  })
                  .join('')
              : `<div class="empty">기록 없음</div>`
          }
        </div>
      </section>

      <section class="section">
        <div class="quick">
          <button data-act="edit-account" data-id="${a.id}">${ICON.doc}정보 수정</button>
          <button class="alt" data-act="delete-account" data-id="${a.id}">${ICON.store}삭제</button>
        </div>
        <button type="button" class="close-btn" data-act="close-sheet">닫기</button>
      </section>
      <div style="height:4px"></div>
    `;
    openSheet({ title: '영업처 정보', body });
  }

  /* ----- 영업처 폼 ----- */
  function openAccountForm(id, prefill = null) {
    const a = id ? S.accounts.find((x) => x.id === id) : null;
    const v = a || prefill || {};
    const my = myName();
    const repOpts =
      `<option value="">미지정</option>` +
      (() => {
        const names = activeReps().map((r) => r.name);
        const cur = v.rep_name || (!id && S.reps.some((r) => r.active && r.name === my) ? my : '');
        if (cur && !names.includes(cur)) names.push(cur);
        return names.map((n) => `<option value="${esc(n)}" ${cur === n ? 'selected' : ''}>${esc(n)}</option>`).join('');
      })();
    const statusOpts = STATUSES.map((s) => `<option value="${esc(s)}" ${normStatus(v.status) === s ? 'selected' : ''}>${esc(s)}</option>`).join('');
    const body = `
      <form id="accountForm">
        <div class="field ac-name-field">
          <label for="f_name">업체명 *</label>
          <input id="f_name" name="name" type="text" value="${esc(v.name || '')}" placeholder="예) 우리마트 본점" autocomplete="off" required>
          <input type="hidden" name="ac_lat" value="">
          <input type="hidden" name="ac_lng" value="">
          <div class="ac-link" hidden></div>
          <div class="ac-suggest" hidden></div>
        </div>
        <div class="field-row">
          ${fieldHtml({ label: '영업 상태', name: 'status', type: 'select', value: normStatus(v.status), options: statusOpts })}
          ${fieldHtml({ label: '영업 담당자', name: 'rep_name', type: 'select', value: v.rep_name || (!id && S.reps.some((r) => r.active && r.name === my) ? my : ''), options: repOpts })}
        </div>
        <div class="field-row">
          ${fieldHtml({ label: '지역', name: 'region', value: v.region || '', placeholder: '예) 도마동' })}
          ${fieldHtml({ label: '업종', name: 'industry', value: v.industry || '', placeholder: '예) 정육점' })}
        </div>
        ${fieldHtml({ label: '전화번호', name: 'phone', type: 'tel', value: v.phone || '', placeholder: '010-0000-0000' })}
        ${fieldHtml({ label: '주소', name: 'address', value: v.address || '', placeholder: '도로명 주소' })}
        <div class="field-row">
          ${fieldHtml({ label: '사업자등록번호', name: 'biz_no', value: getAccountBizNo(v), placeholder: '000-00-00000' })}
          ${fieldHtml({ label: '대표자명', name: 'ceo_name', value: v.ceo_name || '' })}
        </div>
        <div class="field-row">
          ${fieldHtml({ label: '유입경로', name: 'source', value: v.source || '', placeholder: '방문영업' })}
          ${fieldHtml({ label: '현재 거래처', name: 'current_supplier', value: v.current_supplier || '', placeholder: '예) 거래처명' })}
        </div>
        <div class="field-row">
          ${fieldHtml({ label: '숙주 단가', name: 'mung_price', value: v.mung_price || '', placeholder: '예) 1박스 8,000원' })}
          ${fieldHtml({ label: '콩나물 단가', name: 'bean_price', value: v.bean_price || '', placeholder: '예) 1박스 6,000원' })}
        </div>
        <div class="field-row">
          ${fieldHtml({ label: '현재 단가(기존 거래처)', name: 'current_price', value: v.current_price || '', placeholder: '예) 9,500원' })}
          ${fieldHtml({ label: '샘플 반응', name: 'sample_reaction', value: v.sample_reaction || '', placeholder: '반응 좋음 / 전달함' })}
        </div>
        ${fieldHtml({ label: '단가 메모', name: 'price_note', value: v.price_note || '', placeholder: '예) 5kg 기준, 거래처별 협의 단가' })}
        <div class="field-row">
          ${fieldHtml({ label: '마지막 방문일', name: 'last_visit_date', type: 'date', value: v.last_visit_date || '' })}
          ${fieldHtml({ label: '다음 연락일', name: 'next_contact_date', type: 'date', value: v.next_contact_date || '' })}
        </div>
        ${fieldHtml({ label: '메모', name: 'total_sales_note', value: stripBizNo(v.total_sales_note), placeholder: '예) 거래 메모, 방문 시 특이사항' })}
      </form>`;
    openSheet({
      title: id ? '영업처 수정' : '새 영업처',
      body,
      foot: `<div class="sheet-actions"><button type="button" class="btn-secondary" data-act="close-sheet">취소</button><button class="btn-primary" type="submit" form="accountForm">${id ? '수정 저장' : '영업처 등록'}</button></div>`,
      onMount: (wrap) => {
        // v4: 업체명 자동완성(지도 색인) 연결 — 지도 데이터는 백그라운드로 미리 불러 둔다
        const acCtrl = ProspectIndex.attach(wrap.querySelector('#accountForm'), {
          getProspects: () => S.prospects,
          isReady: () => S.prospectsLoaded,
          getAccounts: () => S.accounts,
        });
        // 지도 핀의 '영업처 등록' 프리필·기존 영업처 좌표도 📍 지도 연결됨 배지로 이어서 보여 준다
        const initCoords = getAccountCoords(a) || (prefill && prefill.lat && prefill.lng ? { lat: Number(prefill.lat), lng: Number(prefill.lng) } : null);
        if (initCoords) acCtrl.setLink(initCoords, a ? a.address || '' : (prefill && prefill.address) || '');
        ensureProspects().then(() => {
          if (wrap.isConnected) acCtrl.refresh();
        });
        wrap.querySelector('#accountForm').addEventListener('submit', async (e) => {
          e.preventDefault();
          const fd = new FormData(e.target);
          const name = (fd.get('name') || '').trim();
          if (!name) return toast('업체명을 입력해 주세요');
          const oldAddr = String(v.address || '').trim();
          const newAddr = String(fd.get('address') || '').trim();
          // v4: 지도 후보·지도 핀·기존 좌표로 연결돼 있으면 그 좌표를 그대로 쓰고 Nominatim 재지오코딩을 생략한다.
          let coords = acCtrl.getCoords();
          const btn = wrap.querySelector('button[type="submit"]');
          if (acCtrl.wasCleared()) {
            coords = null;
          } else if (!coords && newAddr && (newAddr !== oldAddr || !getAccountCoords(v))) {
            if (btn) { btn.disabled = true; btn.textContent = '위치 찾는 중...'; }
            coords = await geocodeAddress(newAddr);
          } else if (!newAddr) {
            coords = null;
          }
          if (btn) { btn.disabled = false; btn.textContent = id ? '수정 저장' : '영업처 등록'; }
          const val = (k) => { const s = (fd.get(k) || '').trim(); return s || null; };
          const row = {
            name,
            status: fd.get('status') || '방문한 곳',
            rep_name: (fd.get('rep_name') || '').trim() || null,
            region: val('region'),
            industry: val('industry'),
            phone: val('phone'),
            address: newAddr || null,
            ceo_name: val('ceo_name'),
            source: val('source'),
            current_supplier: val('current_supplier'),
            current_price: val('current_price'),
            mung_price: val('mung_price'),
            bean_price: val('bean_price'),
            price_note: val('price_note'),
            sample_reaction: val('sample_reaction'),
            last_visit_date: fd.get('last_visit_date') || null,
            next_contact_date: fd.get('next_contact_date') || null,
            total_sales_note: packAccountNote(fd.get('total_sales_note'), fd.get('biz_no'), coords),
          };
          try {
            if (id) {
              const before = pickFields(v, ACCOUNT_FIELDS);
              const after = pickFields(row, ACCOUNT_FIELDS);
              const changes = diffFields(before, after, ACCOUNT_FIELDS);
              if (!changes.length) {
                closeSheet();
                toast('변경된 내용이 없어요');
                return;
              }
              await patchAccount(id, row);
            } else {
              await insertRow('accounts', row);
            }
            await loadAll();
            closeSheet();
            render();
            toast(id ? '수정했어요' : '영업처를 등록했어요');
          } catch (err) {
            toast('저장 실패: ' + err.message);
          }
        });
      },
    });
  }

  /* ----- 검색형 영업처 선택 ----- */
  function accountPickerHtml(accId, placeholder) {
    const sel = accId ? S.accounts.find((a) => a.id === accId) : null;
    const selLabel = sel ? `${sel.name}${sel.region ? ' · ' + sel.region : ''}` : '';
    return `
      <div class="field acc-pick" data-acc-pick>
        <label>영업처</label>
        <input type="hidden" name="account_id" value="${esc(accId || '')}">
        <div class="acc-pick-box ${sel ? 'selected' : ''}">
          <input type="search" class="acc-pick-q" placeholder="${esc(placeholder || '업체명·지역 검색 (선택 안 해도 됨)')}" value="${esc(selLabel)}" autocomplete="off">
          <button type="button" class="acc-pick-clear" aria-label="선택 해제" title="선택 해제">×</button>
        </div>
        <div class="acc-pick-drop" hidden></div>
      </div>`;
  }

  function bindAccountPicker(wrap, onPick) {
    const root = wrap.querySelector('[data-acc-pick]');
    if (!root) return;
    const hidden = root.querySelector('input[name="account_id"]');
    const box = root.querySelector('.acc-pick-box');
    const qInput = root.querySelector('.acc-pick-q');
    const clearBtn = root.querySelector('.acc-pick-clear');
    const drop = root.querySelector('.acc-pick-drop');

    const renderList = (query) => {
      const q = String(query || '').trim().toLowerCase();
      const matched = (q
        ? S.accounts.filter((a) =>
            [a.name, a.region, a.industry, a.address, a.phone]
              .filter(Boolean)
              .join(' ')
              .toLowerCase()
              .includes(q)
          )
        : S.accounts
      ).slice(0, 30);
      if (!matched.length) {
        drop.innerHTML = `<div class="acc-pick-empty">찾는 영업처가 없어요</div>`;
      } else {
        drop.innerHTML = matched
          .map(
            (a) => `<button type="button" class="acc-pick-opt ${hidden.value === a.id ? 'on' : ''}" data-pick-id="${a.id}">
              <span class="nm">${esc(a.name)}</span>
              <span class="mt">${[a.region, a.industry, normStatus(a.status)].filter(Boolean).map(esc).join(' · ')}</span>
            </button>`
          )
          .join('');
      }
      drop.hidden = false;
    };

    qInput.addEventListener('focus', () => {
      if (hidden.value) qInput.select();
      renderList(hidden.value ? '' : qInput.value);
    });

    qInput.addEventListener('input', () => {
      hidden.value = '';
      box.classList.remove('selected');
      if (onPick) onPick('');
      renderList(qInput.value);
    });

    clearBtn.addEventListener('click', () => {
      hidden.value = '';
      qInput.value = '';
      box.classList.remove('selected');
      if (onPick) onPick('');
      qInput.focus();
      renderList('');
    });

    drop.addEventListener('click', (e) => {
      const opt = e.target.closest('[data-pick-id]');
      if (!opt) return;
      const a = S.accounts.find((x) => x.id === opt.dataset.pickId);
      if (!a) return;
      hidden.value = a.id;
      qInput.value = `${a.name}${a.region ? ' · ' + a.region : ''}`;
      box.classList.add('selected');
      drop.hidden = true;
      if (onPick) onPick(a.id);
    });

    wrap.addEventListener('click', (e) => {
      if (!root.contains(e.target)) drop.hidden = true;
    });
  }

  /* ============================================================
   * v5: 재고(숙주·콩나물) + 입금·청구·미수금 정산
   *  - inventory_logs : 초도깔기 / 보충 / 판매 / 반품폐기 / 교체입고 (stock_delta는 서버 트리거가 계산)
   *  - payment_logs   : 청구 / 입금 / 차감,  미수금 = 청구 − 입금 − 차감
   *  - 첫 화면(재고 탭)에 전체 재고·이번 달 반품·총 미수금·이번 달 입금 요약과 업체별 카드를 보여 준다.
   * ============================================================ */
  const INV_ITEMS = ['숙주', '콩나물'];
  const MOVE_SIGN = { '초도깔기': 1, '보충': 1, '교체입고': 1, '판매': -1, '반품폐기': -1 };
  const MOVE_SHORT = { '초도깔기': '초도', '보충': '보충', '판매': '판매', '반품폐기': '반품·폐기', '교체입고': '교체' };
  const PAY_TYPES = ['청구', '입금', '차감'];
  const PAY_METHODS = ['계좌이체', '현금', '카드', '기타'];
  const MAX_INT4 = 2147483647;
  const digitsOf = (s) => String(s == null ? '' : s).replace(/\D/g, '').replace(/^0+(?=\d)/, '');
  const commaFmt = (s) => { const d = digitsOf(s); return d ? Number(d).toLocaleString('ko-KR') : ''; };
  const intOf = (v) => { const d = digitsOf(v); if (!d) return 0; const n = Number(d); return Number.isFinite(n) ? n : 0; };
  const itemCls = (item) => (item === '숙주' ? 'mung' : 'bean');
  const moveCls = (mv) => ({ '초도깔기': 'in', '보충': 'in', '교체입고': 'swap', '판매': 'out', '반품폐기': 'bad' }[mv] || '');
  const payCls = (tp) => (tp === '청구' ? 'charge' : tp === '입금' ? 'paid' : 'minus');

  const invLogsOf = (accId, item) => S.inventory.filter((x) => x.account_id === accId && (!item || x.item === item));
  const invDelta = (x) => {
    const sd = Number(x.stock_delta);
    if (Number.isFinite(sd) && sd !== 0) return sd;
    return (MOVE_SIGN[x.move_type] || 0) * Number(x.qty || 0);
  };
  const stockOf = (accId, item) => invLogsOf(accId, item).reduce((s, x) => s + invDelta(x), 0);
  function stockBreakdown(accId, item) {
    const b = { '초도깔기': 0, '보충': 0, '교체입고': 0, '판매': 0, '반품폐기': 0 };
    invLogsOf(accId, item).forEach((x) => { if (b[x.move_type] !== undefined) b[x.move_type] += Number(x.qty || 0); });
    return b;
  }
  const breakdownText = (b) => ['초도깔기', '보충', '교체입고', '판매', '반품폐기'].filter((k) => b[k]).map((k) => `${MOVE_SHORT[k]} ${b[k]}`).join(' · ');
  const payLogsOf = (accId) => S.payments.filter((x) => x.account_id === accId);
  const payEffect = (p) => (p && p.entry_type === '청구' ? 1 : -1) * Number((p && p.amount) || 0);
  const balanceOf = (accId) => payLogsOf(accId).reduce((s, p) => s + payEffect(p), 0);
  const hasReturnOf = (accId) => S.inventory.some((x) => x.account_id === accId && x.move_type === '반품폐기' && Number(x.qty || 0) > 0);
  const curYM = () => todayISO().slice(0, 7);
  const ymOf = (d) => String(d || '').slice(0, 7);

  function invSummary() {
    const ym = curYM();
    let mung = 0, bean = 0, ret = 0, due = 0, paid = 0, dueCnt = 0;
    S.accounts.forEach((a) => {
      mung += stockOf(a.id, '숙주');
      bean += stockOf(a.id, '콩나물');
      const b = balanceOf(a.id);
      if (b > 0) { due += b; dueCnt += 1; }
    });
    S.inventory.forEach((x) => { if (x.move_type === '반품폐기' && ymOf(x.moved_at) === ym) ret += Number(x.qty || 0); });
    S.payments.forEach((p) => { if (p.entry_type === '입금' && ymOf(p.entry_date) === ym) paid += Number(p.amount || 0); });
    return { mung, bean, ret, due, paid, dueCnt };
  }

  function invFilteredAccounts() {
    const q = String(S.invQ || '').trim().toLowerCase();
    const f = S.invFilter || 'all';
    const rows = S.accounts.filter((a) => {
      if (f === 'stock' && !(stockOf(a.id, '숙주') > 0 || stockOf(a.id, '콩나물') > 0)) return false;
      if (f === 'due' && !(balanceOf(a.id) > 0)) return false;
      if (f === 'return' && !hasReturnOf(a.id)) return false;
      if (q) {
        const hay = [a.name, a.region, a.industry, a.address, a.phone].filter(Boolean).join(' ').toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
    const decorated = rows.map((a) => {
      const active =
        stockOf(a.id, '숙주') > 0 || stockOf(a.id, '콩나물') > 0 || balanceOf(a.id) !== 0 ||
        invLogsOf(a.id).length > 0 || payLogsOf(a.id).length > 0;
      return { a, rank: active ? 0 : 1 };
    });
    decorated.sort((x, y) => (x.rank !== y.rank ? x.rank - y.rank : String(x.a.name || '').localeCompare(String(y.a.name || ''), 'ko')));
    return decorated.map((d) => d.a);
  }

  function invStockLine(a, item) {
    const qty = stockOf(a.id, item);
    const txt = breakdownText(stockBreakdown(a.id, item));
    return `<div class="inv-line">
      <span class="inv-item ${itemCls(item)}">${esc(item)}</span>
      <b class="inv-qty ${qty < 0 ? 'neg' : qty === 0 ? 'zero' : ''}">${won(qty)}개</b>
      <span class="inv-break ${txt ? '' : 'none'}">${txt ? esc(txt) : '기록 없음'}</span>
    </div>`;
  }

  function invBalHtml(a) {
    const bal = balanceOf(a.id);
    if (bal > 0) return `<span class="inv-due">미수금 <b>${won(bal)}원</b></span>`;
    if (bal < 0) return `<span class="inv-over">선입금 <b>${won(-bal)}원</b></span>`;
    return `<span class="inv-paid">정산 완료</span>`;
  }

  function invCardHtml(a) {
    const meta = [a.region, a.industry].filter(Boolean).map(esc).join(' · ');
    return `<article class="inv-card card" data-acc="${esc(a.id)}">
      <button type="button" class="inv-card-head" data-act="inv-detail" data-id="${esc(a.id)}">
        <span class="inv-card-name-w"><span class="inv-card-name">${esc(a.name)}</span>${meta ? `<span class="inv-card-meta">${meta}</span>` : ''}</span>
        ${ICON.chev}
      </button>
      <div class="inv-lines">
        ${invStockLine(a, '숙주')}
        ${invStockLine(a, '콩나물')}
      </div>
      <div class="inv-card-bal">
        <span class="inv-bal-k">정산</span>
        ${invBalHtml(a)}
      </div>
      <div class="inv-btns">
        <button type="button" class="inv-btn primary" data-act="inv-add" data-id="${esc(a.id)}">재고 기록</button>
        <button type="button" class="inv-btn warn" data-act="inv-return" data-id="${esc(a.id)}">반품·교체</button>
        <button type="button" class="inv-btn green" data-act="pay-add" data-id="${esc(a.id)}">입금 등록</button>
        <button type="button" class="inv-btn" data-act="inv-detail" data-id="${esc(a.id)}">상세 내역</button>
      </div>
    </article>`;
  }

  function inventoryResultsHtml() {
    const list = invFilteredAccounts();
    const filtered = S.invFilter !== 'all' || !!String(S.invQ || '').trim();
    return `<div class="section" style="margin-top:12px">
      <div class="section-head"><h2>업체별 재고·정산<span class="count">${list.length}곳</span></h2><span class="more">${filtered ? '검색·필터 결과' : '기록 있는 곳 먼저'}</span></div>
      ${
        list.length
          ? `<div class="inv-list">${list.map(invCardHtml).join('')}</div>`
          : S.accounts.length
            ? `<div class="list"><div class="empty"><b>조건에 맞는 업체 없음</b>검색어나 필터를 바꿔 보세요</div></div>`
            : `<div class="list"><div class="empty"><b>등록된 영업처가 없어요</b>영업처 탭에서 업체를 먼저 등록한 뒤 재고·입금을 기록해 보세요</div></div>`
      }
    </div>`;
  }

  function inventoryView() {
    const sum = invSummary();
    const cnt = (key) => S.accounts.filter((a) => {
      if (key === 'stock') return stockOf(a.id, '숙주') > 0 || stockOf(a.id, '콩나물') > 0;
      if (key === 'due') return balanceOf(a.id) > 0;
      if (key === 'return') return hasReturnOf(a.id);
      return true;
    }).length;
    const chip = (key, label, n) =>
      `<button class="chip ${S.invFilter === key ? 'active' : ''}" data-act="inv-filter" data-filter="${key}">${label} <span class="n">${n}</span></button>`;
    return `
      <section class="inv-summary card">
        <div class="inv-sum-top">
          <span class="inv-sum-k">전체 깔린 재고</span>
          <span class="inv-sum-ret">이번 달 반품·폐기 <b>${won(sum.ret)}개</b></span>
        </div>
        <div class="inv-stock-row">
          <div class="inv-stock-box mung"><span class="k">숙주</span><span class="v">${won(sum.mung)}<small>개</small></span></div>
          <div class="inv-stock-box bean"><span class="k">콩나물</span><span class="v">${won(sum.bean)}<small>개</small></span></div>
        </div>
        <div class="inv-due-row">
          <div class="inv-due-main"><span class="k">총 미수금</span><b class="due ${sum.due > 0 ? 'red' : ''}">${won(sum.due)}원</b></div>
          <div class="inv-paid-main"><span class="k">이번 달 입금</span><b>${won(sum.paid)}원</b></div>
        </div>
      </section>
      <div class="quick inv-quick">
        <button class="primary" data-act="inv-add">${ICON.plus}재고 기록</button>
        <button class="green" data-act="pay-add" data-type="입금">${ICON.pay}입금/청구</button>
      </div>
      <div class="search ${S.invQ ? 'filled' : ''}" style="margin-top:12px">
        ${ICON.search}
        <input id="invq" type="search" inputmode="search" placeholder="업체명·지역 검색" value="${esc(S.invQ || '')}">
        <button class="clear" data-act="clear-invq" aria-label="지우기">×</button>
      </div>
      <div class="chips">
        ${chip('all', '전체', S.accounts.length)}
        ${chip('stock', '재고 있음', cnt('stock'))}
        ${chip('due', '미수금 있음', cnt('due'))}
        ${chip('return', '반품 있음', cnt('return'))}
      </div>
      <div id="inv-results">${inventoryResultsHtml()}</div>
    `;
  }

  function parsePrice(text) {
    const m = String(text == null ? '' : text).replace(/,/g, '').match(/\d+/g);
    if (!m || !m.length) return 0;
    const nums = m.map((x) => Number(x)).filter((n) => Number.isFinite(n));
    return nums.length ? Math.max(...nums) : 0;
  }
  const priceFieldOf = (acc, item) => (acc ? parsePrice(item === '숙주' ? acc.mung_price : acc.bean_price) : 0);

  function reopenDetailIfPossible(aid) {
    closeSheet(true);
    if (aid && S.accounts.some((a) => a.id === aid)) openStockDetail(aid);
    else render();
  }

  /* ----- + 재고 기록 모달 (신규/수정, 반품·교체 묶음 포함) ----- */
  function openStockForm({ accountId, editId, mode, returnDetail } = {}) {
    const editRow = editId ? S.inventory.find((x) => x.id === editId) : null;
    if (editId && !editRow) return;
    const accId0 = editRow ? editRow.account_id : accountId || '';
    let item = editRow ? editRow.item : '숙주';
    let move = editRow ? editRow.move_type : mode === 'return' ? '반품·교체' : '초도깔기';
    const isSwap = () => move === '반품·교체';
    const canSettle = () => !editRow && !isSwap() && ['초도깔기', '보충', '판매'].includes(move);
    const ruleFor = () =>
      isSwap()
        ? '상한이 생긴 수량만큼 반품·폐기로 빼고, 새로 깔아준 수량만큼 교체입고로 다시 채워요. 두 건이 한 번에 기록됩니다.'
        : move === '초도깔기' ? '처음으로 업체에 깔아주는 수량이에요. 재고가 + 늘어나요.'
        : move === '보충' ? '나간 만큼 다시 채워주는 수량이에요. 재고가 + 늘어나요.'
        : move === '판매' ? '업체에서 실제로 나간 수량이에요. 재고가 − 줄어요.'
        : move === '반품폐기' ? '상해서 반품·폐기한 수량이에요. 재고가 − 줄어요.'
        : '반품 대신 새로 깔아준 수량이에요. 재고가 + 늘어나요.';
    const moveBtn = (m, label) => {
      const cls = move === m ? (MOVE_SIGN[m] > 0 ? 'on plus' : 'on minus') : '';
      return `<button type="button" class="move-btn ${cls}" data-st-move="${m}">${esc(label)}</button>`;
    };
    const moveBtns = editRow
      ? [moveBtn('초도깔기', '초도깔기 (+)'), moveBtn('보충', '보충 (+)'), moveBtn('판매', '판매 (−)'), moveBtn('반품폐기', '반품폐기 (−)'), moveBtn('교체입고', '교체입고 (+)')].join('')
      : [
          moveBtn('초도깔기', '초도깔기 (+)'),
          moveBtn('보충', '보충 (+)'),
          moveBtn('판매', '판매 (−)'),
          moveBtn('반품폐기', '반품폐기 (−)'),
          `<button type="button" class="move-btn wide ${isSwap() ? 'on swap' : ''}" data-st-move="반품·교체">반품·교체 <small>상한 빼고 새로 깔기</small></button>`,
        ].join('');

    const initAcc = accId0 ? S.accounts.find((a) => a.id === accId0) : null;
    const initPrice = editRow ? (editRow.unit_price != null ? Number(editRow.unit_price) : 0) : priceFieldOf(initAcc, item);

    const body = `<form id="stockForm" novalidate>
      ${accountPickerHtml(accId0, '업체명·지역 검색 (꼭 선택)')}
      <div class="field">
        <label>품목</label>
        <div class="seg" id="stItemSeg" role="group" aria-label="품목">
          ${INV_ITEMS.map((it) => `<button type="button" class="seg-btn ${it === item ? 'on ' + itemCls(it) : ''}" data-st-item="${it}">${esc(it)}</button>`).join('')}
        </div>
      </div>
      <div class="field">
        <label>구분</label>
        <div class="move-grid" id="stMoveGrid">${moveBtns}</div>
        <div class="hint" id="stRule" style="margin-top:6px">${esc(ruleFor())}</div>
      </div>
      <div class="field-row">
        <div class="field"><label id="stQtyLabel" for="stQty">${isSwap() ? '상한 수량(반품)' : '수량'}</label><input id="stQty" type="number" inputmode="numeric" min="1" step="1" placeholder="예) 20" value="${editRow ? editRow.qty : ''}"></div>
        <div class="field"><label for="stDate">날짜</label><input id="stDate" type="date" value="${editRow ? editRow.moved_at || todayISO() : todayISO()}"></div>
      </div>
      <div class="field" id="stRepWrap" ${isSwap() ? '' : 'hidden'}>
        <label for="stRepQty">새로 깔아준 수량(교체)</label>
        <input id="stRepQty" type="number" inputmode="numeric" min="1" step="1" placeholder="상한 수량과 같은 수량">
        <div class="hint">기본은 상한 수량과 같은 수량으로 다시 깝니다. 다르게 깔았을 때만 고치세요.</div>
      </div>
      <div class="field">
        <label for="stPrice">단가(원) · 선택</label>
        <input id="stPrice" type="text" inputmode="numeric" placeholder="단가가 없으면 비워 두세요" value="${initPrice ? initPrice.toLocaleString('ko-KR') : ''}">
        <div class="hint" id="stPriceHint">업체의 ${item === '숙주' ? '숙주' : '콩나물'} 단가를 자동으로 채워요. 다르면 고쳐도 돼요.</div>
      </div>
      <div class="field">
        <label for="stNote">메모 · 선택</label>
        <input id="stNote" type="text" maxlength="200" placeholder="예) 도마동 2차 방문" value="${editRow ? esc(editRow.note || '') : ''}">
      </div>
      <div class="inv-preview" id="stPreviewBox">
        <span class="pv-k">기록 후 예상 재고</span>
        <b class="pv-v" id="stPreview">—</b>
        <span class="pv-sub" id="stPreviewSub"></span>
      </div>
      <div class="settle-box" id="stSettleBox" ${canSettle() ? '' : 'hidden'}>
        <label class="check"><input type="checkbox" id="stSettleChk"><span class="box"><svg viewBox="0 0 24 24"><path d="m5 12 5 5L19 7"/></svg></span>정산 금액도 함께 청구 기록</label>
        <div class="settle-amt">
          <label for="stSettle">청구 금액(원)</label>
          <input id="stSettle" type="text" inputmode="numeric" placeholder="수량 × 단가" disabled>
        </div>
        <div class="hint" id="stSettleHint">체크하면 이 재고 기록과 함께 입금·미수금 장부에 청구로 남아요.</div>
      </div>
    </form>`;
    const foot = `<div class="sheet-actions"><button type="button" class="btn-secondary" data-act="close-sheet">취소</button><button class="btn-primary" type="submit" form="stockForm">${editRow ? '수정 저장' : isSwap() ? '반품·교체 저장' : '기록 저장'}</button></div>${editRow ? `<button type="button" class="danger-btn" data-act="del-inventory" data-id="${esc(editRow.id)}">삭제</button>` : ''}`;
    openSheet({
      title: editRow ? '재고 기록 수정' : isSwap() ? '반품·교체 기록' : '재고 기록',
      body,
      foot,
      onMount: (wrap) => {
        const form = wrap.querySelector('#stockForm');
        const q = (sel) => wrap.querySelector(sel);
        const qtyEl = q('#stQty');
        const repEl = q('#stRepQty');
        const dateEl = q('#stDate');
        const priceEl = q('#stPrice');
        const noteEl = q('#stNote');
        const chk = q('#stSettleChk');
        const settleEl = q('#stSettle');
        const settleHint = q('#stSettleHint');
        const prevEl = q('#stPreview');
        const prevSub = q('#stPreviewSub');
        const prevBox = q('#stPreviewBox');
        const qtyLabel = q('#stQtyLabel');
        const ruleEl = q('#stRule');
        const repWrap = q('#stRepWrap');
        const settleBox = q('#stSettleBox');
        let repTouched = false;
        let settleTouched = false;

        const accNow = () => {
          const id = q('input[name="account_id"]').value;
          return id ? S.accounts.find((a) => a.id === id) || null : null;
        };
        const qtyVal = () => Math.max(0, parseInt(qtyEl.value, 10) || 0);
        const repVal = () => Math.max(0, parseInt(repEl.value, 10) || 0);
        const deltaNow = () => {
          const n = qtyVal();
          if (isSwap()) return -n + (repVal() || n);
          return (MOVE_SIGN[move] || 0) * n;
        };
        const updateSettle = () => {
          if (!canSettle()) return;
          const amt = qtyVal() * intOf(priceEl.value);
          if (!settleTouched) settleEl.value = amt ? amt.toLocaleString('ko-KR') : '';
          const sv = intOf(settleEl.value);
          settleHint.textContent = chk.checked
            ? `이 재고 기록과 함께 청구 ${won(sv)}원이 입금·미수금 장부에 남아요.`
            : '체크하면 이 재고 기록과 함께 입금·미수금 장부에 청구로 남아요.';
        };
        const updatePreview = () => {
          const acc = accNow();
          prevBox.classList.remove('neg');
          if (!acc) {
            prevEl.textContent = '—';
            prevSub.textContent = '영업처를 검색해 선택하면 예상 재고가 표시돼요';
            updateSettle();
            return;
          }
          const cur = stockOf(acc.id, item);
          const excluding = editRow && editRow.account_id === acc.id && editRow.item === item ? invDelta(editRow) : 0;
          const base = cur - excluding;
          const after = base + deltaNow();
          prevEl.textContent = `${won(after)}개`;
          prevSub.textContent = `${editRow ? '기록 전' : '현재'} ${won(base)}개 → ${won(after)}개${after < 0 ? ' · 깔린 재고보다 많이 나가요' : ''}`;
          if (after < 0) prevBox.classList.add('neg');
          updateSettle();
        };
        const applyMoveUI = () => {
          wrap.querySelectorAll('[data-st-move]').forEach((b) => {
            const m = b.dataset.stMove;
            b.classList.remove('on', 'plus', 'minus', 'swap');
            if (m === move) {
              b.classList.add('on');
              b.classList.add(m === '반품·교체' ? 'swap' : MOVE_SIGN[m] > 0 ? 'plus' : 'minus');
            }
          });
          qtyLabel.textContent = isSwap() ? '상한 수량(반품)' : '수량';
          repWrap.hidden = !isSwap();
          if (isSwap() && !repTouched) repEl.value = qtyEl.value;
          settleBox.hidden = !canSettle();
          ruleEl.textContent = ruleFor();
          updatePreview();
        };

        bindAccountPicker(wrap, (aid) => {
          const acc = S.accounts.find((a) => a.id === aid);
          if (acc) {
            const p = priceFieldOf(acc, item);
            priceEl.value = p ? p.toLocaleString('ko-KR') : '';
            settleTouched = false;
          }
          updatePreview();
        });

        wrap.querySelectorAll('[data-st-item]').forEach((b) =>
          b.addEventListener('click', () => {
            if (item === b.dataset.stItem) return;
            item = b.dataset.stItem;
            wrap.querySelectorAll('[data-st-item]').forEach((x) => {
              x.classList.toggle('on', x.dataset.stItem === item);
              x.classList.toggle('mung', x.dataset.stItem === item && itemCls(item) === 'mung');
              x.classList.toggle('bean', x.dataset.stItem === item && itemCls(item) === 'bean');
            });
            const acc = accNow();
            if (acc) {
              const p = priceFieldOf(acc, item);
              priceEl.value = p ? p.toLocaleString('ko-KR') : '';
              settleTouched = false;
            }
            q('#stPriceHint').textContent = `업체의 ${item === '숙주' ? '숙주' : '콩나물'} 단가를 자동으로 채워요. 다르면 고쳐도 돼요.`;
            updatePreview();
          })
        );
        wrap.querySelectorAll('[data-st-move]').forEach((b) =>
          b.addEventListener('click', () => {
            if (move === b.dataset.stMove) return;
            move = b.dataset.stMove;
            if (isSwap()) { repTouched = false; repEl.value = qtyEl.value; }
            applyMoveUI();
          })
        );
        qtyEl.addEventListener('input', () => {
          if (isSwap() && !repTouched) repEl.value = qtyEl.value;
          updatePreview();
        });
        repEl.addEventListener('input', () => { repTouched = true; updatePreview(); });
        priceEl.addEventListener('input', () => { priceEl.value = commaFmt(priceEl.value); settleTouched = false; updatePreview(); });
        settleEl.addEventListener('input', () => { settleEl.value = commaFmt(settleEl.value); settleTouched = true; updateSettle(); });
        chk.addEventListener('change', () => {
          settleEl.disabled = !chk.checked;
          updateSettle();
          if (chk.checked) settleEl.focus();
        });
        updatePreview();

        form.addEventListener('submit', async (e) => {
          e.preventDefault();
          const aid = q('input[name="account_id"]').value;
          const acc = aid ? S.accounts.find((a) => a.id === aid) : null;
          if (!acc) return toast('영업처를 검색해 선택해 주세요');
          const qtyN = qtyVal();
          if (!(qtyN > 0)) return toast('수량을 1 이상 입력해 주세요');
          const date = dateEl.value || todayISO();
          const priceN = intOf(priceEl.value);
          if (priceN > MAX_INT4) return toast('단가가 너무 커요');
          const note = String(noteEl.value || '').trim() || null;
          const priceOrNull = priceN > 0 ? priceN : null;
          let settleAmt = 0;
          if (!editRow && chk.checked) {
            settleAmt = intOf(settleEl.value);
            if (!(settleAmt > 0)) return toast('청구 금액을 입력해 주세요');
            if (settleAmt > MAX_INT4) return toast('청구 금액이 너무 커요');
          }
          const btn = wrap.querySelector('button[type="submit"]');
          if (btn) btn.disabled = true;
          try {
            if (editRow) {
              const row = { account_id: aid, item, move_type: move, qty: qtyN, stock_delta: (MOVE_SIGN[move] || 0) * qtyN, unit_price: priceOrNull, moved_at: date, note };
              await rest(`/inventory_logs?id=eq.${enc(editRow.id)}`, { method: 'PATCH', body: row });
            } else if (isSwap()) {
              const repN = repVal() || qtyN;
              const rows = [
                { account_id: aid, item, move_type: '반품폐기', qty: qtyN, stock_delta: -qtyN, unit_price: priceOrNull, moved_at: date, note },
                { account_id: aid, item, move_type: '교체입고', qty: repN, stock_delta: repN, unit_price: priceOrNull, moved_at: date, note },
              ];
              await rest('/inventory_logs', { method: 'POST', body: rows, prefer: 'return=representation' });
            } else {
              const row = { account_id: aid, item, move_type: move, qty: qtyN, stock_delta: (MOVE_SIGN[move] || 0) * qtyN, unit_price: priceOrNull, moved_at: date, note };
              await insertRow('inventory_logs', row);
            }
            let payFailed = '';
            if (settleAmt > 0) {
              try {
                await insertRow('payment_logs', { account_id: aid, entry_type: '청구', amount: settleAmt, method: null, entry_date: date, note: `${item} ${move} ${qtyN}개 청구` });
              } catch (err2) {
                payFailed = String(err2.message || err2);
              }
            }
            await loadAll();
            if (returnDetail) reopenDetailIfPossible(aid);
            else { closeSheet(); render(); }
            if (payFailed) toast('재고는 저장됐지만 청구 기록은 실패했어요: ' + payFailed.slice(0, 60));
            else if (editRow) toast('재고 기록을 수정했어요');
            else if (isSwap()) toast(`반품 ${qtyN}개 · 교체 ${repVal() || qtyN}개를 기록했어요`);
            else if (settleAmt > 0) toast(`재고 기록 + 청구 ${won(settleAmt)}원을 함께 남겼어요`);
            else toast('재고 기록을 저장했어요');
          } catch (err) {
            toast('저장 실패: ' + err.message);
          } finally {
            if (btn) btn.disabled = false;
          }
        });
      },
    });
  }

  /* ----- + 입금/청구 모달 ----- */
  function openPaymentForm({ accountId, editId, entryType, returnDetail } = {}) {
    const editRow = editId ? S.payments.find((x) => x.id === editId) : null;
    if (editId && !editRow) return;
    const accId0 = editRow ? editRow.account_id : accountId || '';
    let ptype = editRow ? editRow.entry_type : PAY_TYPES.includes(entryType) ? entryType : '입금';
    const method0 = editRow && editRow.method ? editRow.method : '';
    const methods = !method0 || PAY_METHODS.includes(method0) ? PAY_METHODS : [method0, ...PAY_METHODS];
    const ruleFor = () =>
      ptype === '청구' ? '외상으로 나간 물건값을 청구로 올려요. 미수금이 그만큼 늘어요.'
      : ptype === '입금' ? '받은 돈이에요. 미수금이 그만큼 줄어요.'
      : '할인·반품 등으로 빼 줄 금액이에요. 미수금이 그만큼 줄어요.';
    const body = `<form id="payForm" novalidate>
      ${accountPickerHtml(accId0, '업체명·지역 검색 (꼭 선택)')}
      <div class="field">
        <label>구분</label>
        <div class="seg seg-3" id="payTypeSeg" role="group" aria-label="구분">
          ${PAY_TYPES.map((t) => `<button type="button" class="seg-btn ${t === ptype ? 'on ' + payCls(t) : ''}" data-pay-type="${t}">${esc(t)}</button>`).join('')}
        </div>
        <div class="hint" id="payRule" style="margin-top:6px">${esc(ruleFor())}</div>
      </div>
      <div class="field-row">
        <div class="field"><label for="payAmt">금액(원)</label><input id="payAmt" type="text" inputmode="numeric" placeholder="예) 50,000" value="${editRow ? Number(editRow.amount || 0).toLocaleString('ko-KR') : ''}"></div>
        <div class="field"><label for="payDate">날짜</label><input id="payDate" type="date" value="${editRow ? editRow.entry_date || todayISO() : todayISO()}"></div>
      </div>
      <div class="field">
        <label for="payMethod">방법 · 선택</label>
        <select id="payMethod">
          <option value="">선택 안 함</option>
          ${methods.map((m) => `<option value="${esc(m)}" ${m === method0 ? 'selected' : ''}>${esc(m)}</option>`).join('')}
        </select>
      </div>
      <div class="field">
        <label for="payNote">메모 · 선택</label>
        <input id="payNote" type="text" maxlength="200" placeholder="예) 1월분 입금" value="${editRow ? esc(editRow.note || '') : ''}">
      </div>
      <div class="bal-preview" id="payPreviewBox">
        <div class="bp-col"><span class="bp-k" id="payPreviewFromK">${editRow ? '기록 전 미수금' : '현재 미수금'}</span><b class="bp-v" id="payPreviewFrom">—</b></div>
        <span class="bp-arrow">→</span>
        <div class="bp-col"><span class="bp-k" id="payPreviewToK">${editRow ? '수정 후 미수금' : '반영 후 미수금'}</span><b class="bp-v" id="payPreviewTo">—</b></div>
        <div class="bp-sub" id="payPreviewSub"></div>
      </div>
    </form>`;
    const foot = `<div class="sheet-actions"><button type="button" class="btn-secondary" data-act="close-sheet">취소</button><button class="btn-primary" type="submit" form="payForm">${editRow ? '수정 저장' : '기록 저장'}</button></div>${editRow ? `<button type="button" class="danger-btn" data-act="del-payment" data-id="${esc(editRow.id)}">삭제</button>` : ''}`;
    openSheet({
      title: editRow ? '입금·청구 수정' : '입금/청구 기록',
      body,
      foot,
      onMount: (wrap) => {
        const form = wrap.querySelector('#payForm');
        const q = (sel) => wrap.querySelector(sel);
        const amtEl = q('#payAmt');
        const dateEl = q('#payDate');
        const methodEl = q('#payMethod');
        const noteEl = q('#payNote');
        const fromEl = q('#payPreviewFrom');
        const toEl = q('#payPreviewTo');
        const subEl = q('#payPreviewSub');
        const ruleEl = q('#payRule');
        const accNow = () => {
          const id = q('input[name="account_id"]').value;
          return id ? S.accounts.find((a) => a.id === id) || null : null;
        };
        const fmtBal = (n) => `${won(n)}원`;
        const updatePreview = () => {
          const acc = accNow();
          toEl.classList.remove('red', 'green');
          if (!acc) {
            fromEl.textContent = '—';
            toEl.textContent = '—';
            subEl.textContent = '영업처를 검색해 선택하면 미수금 미리보기가 표시돼요';
            return;
          }
          let base = balanceOf(acc.id);
          if (editRow && editRow.account_id === acc.id) base -= payEffect(editRow);
          const amt = intOf(amtEl.value);
          const eff = (ptype === '청구' ? 1 : -1) * amt;
          const after = base + eff;
          fromEl.textContent = fmtBal(base);
          toEl.textContent = fmtBal(after);
          toEl.classList.add(after > 0 ? 'red' : 'green');
          subEl.textContent = after > 0 ? '미수금이 남아요' : after === 0 ? '정산 완료' : `선입금 ${won(-after)}원`;
        };
        bindAccountPicker(wrap, () => updatePreview());
        wrap.querySelectorAll('[data-pay-type]').forEach((b) =>
          b.addEventListener('click', () => {
            if (ptype === b.dataset.payType) return;
            ptype = b.dataset.payType;
            wrap.querySelectorAll('[data-pay-type]').forEach((x) => {
              x.classList.remove('on', 'paid', 'charge', 'minus');
              if (x.dataset.payType === ptype) { x.classList.add('on'); x.classList.add(payCls(ptype)); }
            });
            ruleEl.textContent = ruleFor();
            updatePreview();
          })
        );
        amtEl.addEventListener('input', () => {
          const d = digitsOf(amtEl.value).slice(0, 12);
          amtEl.value = d ? Number(d).toLocaleString('ko-KR') : '';
          updatePreview();
        });
        updatePreview();

        form.addEventListener('submit', async (e) => {
          e.preventDefault();
          const aid = q('input[name="account_id"]').value;
          const acc = aid ? S.accounts.find((a) => a.id === aid) : null;
          if (!acc) return toast('영업처를 검색해 선택해 주세요');
          const amt = intOf(amtEl.value);
          if (!(amt > 0)) return toast('금액을 1원 이상 입력해 주세요');
          if (amt > MAX_INT4) return toast('금액이 너무 커요');
          const date = dateEl.value || todayISO();
          const row = { account_id: aid, entry_type: ptype, amount: amt, method: methodEl.value || null, entry_date: date, note: String(noteEl.value || '').trim() || null };
          const btn = wrap.querySelector('button[type="submit"]');
          if (btn) btn.disabled = true;
          try {
            if (editRow) await rest(`/payment_logs?id=eq.${enc(editRow.id)}`, { method: 'PATCH', body: row });
            else await insertRow('payment_logs', row);
            await loadAll();
            if (returnDetail) reopenDetailIfPossible(aid);
            else { closeSheet(); render(); }
            toast(editRow ? '정산 기록을 수정했어요' : `${ptype} ${won(amt)}원을 기록했어요`);
          } catch (err) {
            toast('저장 실패: ' + err.message);
          } finally {
            if (btn) btn.disabled = false;
          }
        });
      },
    });
  }

  /* ----- 업체별 재고·정산 상세 (타임라인 + 개별 수정/삭제) ----- */
  function openStockDetail(id) {
    const a = S.accounts.find((x) => x.id === id);
    if (!a) return;
    S.detailId = id;
    const inv = S.inventory
      .filter((x) => x.account_id === id)
      .slice()
      .sort((x, y) => String(y.moved_at || '').localeCompare(String(x.moved_at || '')) || String(y.created_at || '').localeCompare(String(x.created_at || '')));
    const pay = S.payments
      .filter((x) => x.account_id === id)
      .slice()
      .sort((x, y) => String(y.entry_date || '').localeCompare(String(x.entry_date || '')) || String(y.created_at || '').localeCompare(String(x.created_at || '')));
    const bal = balanceOf(id);
    const invRow = (r) => {
      const d = invDelta(r);
      const track = trackText(r);
      return `<div class="inv-tl-item">
        <button type="button" class="inv-tl-main" data-act="inv-edit" data-id="${esc(r.id)}">
          <span class="inv-tl-top">
            <span class="inv-tl-date">${esc(r.moved_at ? shortDate(r.moved_at) : '날짜 없음')}</span>
            <span class="it-badge ${itemCls(r.item)}">${esc(r.item)}</span>
            <span class="mv-badge ${moveCls(r.move_type)}">${esc(r.move_type)}</span>
            <b class="inv-tl-qty ${d < 0 ? 'minus' : 'plus'}">${d > 0 ? '+' : ''}${won(d)}개</b>
          </span>
          <span class="inv-tl-meta">${[r.unit_price != null ? `단가 ${won(r.unit_price)}원` : '', track].filter(Boolean).map(esc).join(' · ')}</span>
          ${r.note ? `<span class="inv-tl-note">${esc(r.note)}</span>` : ''}
        </button>
        <button type="button" class="inv-tl-del" data-act="del-inventory" data-id="${esc(r.id)}" aria-label="재고 기록 삭제">삭제</button>
      </div>`;
    };
    const payRow = (r) => {
      const eff = payEffect(r);
      const track = trackText(r);
      return `<div class="inv-tl-item">
        <button type="button" class="inv-tl-main" data-act="pay-edit" data-id="${esc(r.id)}">
          <span class="inv-tl-top">
            <span class="inv-tl-date">${esc(r.entry_date ? shortDate(r.entry_date) : '날짜 없음')}</span>
            <span class="pt-badge ${payCls(r.entry_type)}">${esc(r.entry_type)}</span>
            <b class="inv-tl-qty ${eff < 0 ? 'minus' : 'plus'}">${eff > 0 ? '+' : '−'}${won(Math.abs(Number(r.amount || 0)))}원</b>
          </span>
          <span class="inv-tl-meta">${[r.method || '', track].filter(Boolean).map(esc).join(' · ')}</span>
          ${r.note ? `<span class="inv-tl-note">${esc(r.note)}</span>` : ''}
        </button>
        <button type="button" class="inv-tl-del" data-act="del-payment" data-id="${esc(r.id)}" aria-label="입금·청구 삭제">삭제</button>
      </div>`;
    };
    const body = `
      <div class="detail-head">
        <h2>${esc(a.name)}</h2>
        <div class="tags">${a.region ? pill(a.region) : ''}${a.industry ? pill(a.industry) : ''}${a.status ? pill(normStatus(a.status), statusTone(a.status)) : ''}</div>
      </div>
      <div class="inv-detail-stats">
        <div class="ids-box mung"><span>숙주</span><b>${won(stockOf(id, '숙주'))}개</b></div>
        <div class="ids-box bean"><span>콩나물</span><b>${won(stockOf(id, '콩나물'))}개</b></div>
        <div class="ids-box bal ${bal > 0 ? 'due' : ''}"><span>미수금</span><b>${bal > 0 ? won(bal) + '원' : bal < 0 ? '선입금 ' + won(-bal) + '원' : '정산 완료'}</b></div>
      </div>
      <div class="quick quick-3 inv-quick">
        <button class="primary" data-act="inv-add" data-id="${esc(id)}" data-detail="1">${ICON.plus}재고 기록</button>
        <button class="warn" data-act="inv-return" data-id="${esc(id)}" data-detail="1">반품·교체</button>
        <button class="green" data-act="pay-add" data-id="${esc(id)}" data-detail="1">입금/청구</button>
      </div>
      <section class="section">
        <div class="section-head"><h2>재고 기록<span class="count">${inv.length}</span></h2><span class="more">눌러서 수정</span></div>
        <div class="inv-tl-list">${inv.length ? inv.map(invRow).join('') : '<div class="empty inv-empty">재고 기록 없음</div>'}</div>
      </section>
      <section class="section">
        <div class="section-head"><h2>입금·청구<span class="count">${pay.length}</span></h2><span class="more">눌러서 수정</span></div>
        <div class="inv-tl-list">${pay.length ? pay.map(payRow).join('') : '<div class="empty inv-empty">입금·청구 기록 없음</div>'}</div>
      </section>
      <button type="button" class="close-btn" data-act="close-sheet">닫기</button>
      <div style="height:4px"></div>`;
    openSheet({ title: '재고·정산 상세', body });
  }

  /* ----- 방문 기록 폼 ----- */
  function openVisitForm({ id, accountId } = {}) {
    const l = id ? S.logs.find((x) => x.id === id) : null;
    const v = l || {};
    const accId = accountId || v.account_id || '';
    const my = myName();
    const curRep = v.rep_name || (S.reps.some((r) => r.active && r.name === my) ? my : '');
    const repOpts = (() => {
      const names = activeReps().map((r) => r.name);
      if (curRep && !names.includes(curRep)) names.unshift(curRep);
      return `<option value="">미지정</option>` + names.map((n) => `<option value="${esc(n)}" ${curRep === n ? 'selected' : ''}>${esc(n)}</option>`).join('');
    })();
    const body = `
      <form id="visitForm">
        ${accountPickerHtml(accId)}
        <div class="field-row">
          ${fieldHtml({ label: '영업한 사람', name: 'rep_name', type: 'select', value: curRep, options: repOpts })}
          ${fieldHtml({ label: '날짜', name: 'visit_date', type: 'date', value: v.visit_date || todayISO() })}
        </div>
        ${fieldHtml({ label: '제목', name: 'title', value: v.title || '', placeholder: '예) 우리마트 방문' })}
        <div class="field-row">
          ${fieldHtml({ label: '유형', name: 'log_type', type: 'select', value: v.log_type || '방문', options: ['방문', '문의/통화', '기타'] })}
          ${fieldHtml({ label: '처리 상태', name: 'process_status', type: 'select', value: v.process_status || '접수', options: ['접수', '완료', '취소'] })}
        </div>
        ${fieldHtml({ label: '내용', name: 'content', type: 'textarea', value: v.content || '', placeholder: '상대 반응, 요청사항, 다음에 할 일' })}
        ${fieldHtml({ label: '영업처 마지막 방문일도 이 날짜로 바꾸기', name: 'sync_visit', type: 'checkbox', value: false })}
      </form>`;
    openSheet({
      title: id ? '방문 기록 수정' : '방문·응대 기록',
      body,
      foot: `<div class="sheet-actions"><button type="button" class="btn-secondary" data-act="close-sheet">닫기</button><button class="btn-primary" type="submit" form="visitForm">${id ? '수정 저장' : '기록 저장'}</button></div>${id ? `<button type="button" class="danger-btn" data-act="del-visit" data-id="${id}">삭제</button>` : ''}`,
      onMount: (wrap) => {
        bindAccountPicker(wrap);
        wrap.querySelector('#visitForm').addEventListener('submit', async (e) => {
          e.preventDefault();
          const fd = new FormData(e.target);
          const aid = fd.get('account_id') || null;
          const acc = S.accounts.find((x) => x.id === aid);
          const row = {
            account_id: aid,
            account_name: acc ? acc.name : null,
            rep_name: fd.get('rep_name') || null,
            title: fd.get('title') || null,
            visit_date: fd.get('visit_date') || null,
            log_type: fd.get('log_type') || null,
            process_status: fd.get('process_status') || null,
            content: fd.get('content') || null,
          };
          try {
            if (id) {
              const before = pickFields(v, LOG_FIELDS);
              const after = pickFields(row, LOG_FIELDS);
              const changes = diffFields(before, after, LOG_FIELDS);
              if (!changes.length && !fd.get('sync_visit')) {
                closeSheet();
                toast('변경된 내용이 없어요');
                return;
              }
              await patchLog(id, row);
            } else {
              await insertRow('visit_logs', row);
            }
            if (fd.get('sync_visit') && aid && row.visit_date) {
              await patchAccount(aid, { last_visit_date: row.visit_date });
            }
            await loadAll();
            closeSheet();
            render();
            toast('기록을 저장했어요');
          } catch (err) {
            toast('저장 실패: ' + err.message);
          }
        });
      },
    });
  }

  /* ---------------- 이벤트 ---------------- */
  document.addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-act]');
    if (!btn) return;
    const act = btn.dataset.act;
    const id = btn.dataset.id;

    switch (act) {
      case 'tab': {
        S.tab = btn.dataset.tab;
        if (btn.dataset.filter) S.aFilter = btn.dataset.filter;
        S.q = '';
        closeSheet();
        render();
        window.scrollTo(0, 0);
        break;
      }
      case 'detail':
        if (id) openDetail(id);
        break;
      case 'go-settings':
        closeSheet();
        if (S.tab !== 'settings') {
          S.prevTab = S.tab;
          S.tab = 'settings';
        }
        render();
        window.scrollTo(0, 0);
        break;
      case 'settings-back':
        S.tab = S.prevTab && S.prevTab !== 'settings' ? S.prevTab : 'inventory';
        render();
        window.scrollTo(0, 0);
        break;
      case 'logout':
        if (confirm('로그아웃할까요?')) await doSignOut();
        break;
      case 'inv-filter':
        S.invFilter = btn.dataset.filter || 'all';
        render();
        break;
      case 'clear-invq':
        S.invQ = '';
        render();
        break;
      case 'inv-add':
        openStockForm({ accountId: id || '', returnDetail: btn.dataset.detail === '1' });
        break;
      case 'inv-return':
        openStockForm({ accountId: id || '', mode: 'return', returnDetail: btn.dataset.detail === '1' });
        break;
      case 'pay-add':
        openPaymentForm({ accountId: id || '', entryType: btn.dataset.type || '입금', returnDetail: btn.dataset.detail === '1' });
        break;
      case 'inv-detail':
        if (id) openStockDetail(id);
        break;
      case 'inv-edit':
        if (id) openStockForm({ editId: id, returnDetail: true });
        break;
      case 'pay-edit':
        if (id) openPaymentForm({ editId: id, returnDetail: true });
        break;
      case 'del-inventory': {
        const r = S.inventory.find((x) => x.id === id);
        if (!r) break;
        const acc = S.accounts.find((a) => a.id === r.account_id);
        if (!confirm(`로그인한 [${myName()}] 님 이름으로 삭제 기록이 남습니다. 정말 삭제할까요?\n\n${r.moved_at || ''} ${r.item || ''} ${r.move_type || ''} ${r.qty || ''}개 기록을 삭제합니다.${acc ? `\n(${acc.name})` : ''}`)) break;
        const back = r.account_id;
        try {
          await deleteRow('inventory_logs', id);
          await loadAll();
          reopenDetailIfPossible(back);
          toast('삭제했어요');
        } catch (err) {
          toast('삭제 실패: ' + err.message);
        }
        break;
      }
      case 'del-payment': {
        const r = S.payments.find((x) => x.id === id);
        if (!r) break;
        const acc = S.accounts.find((a) => a.id === r.account_id);
        if (!confirm(`로그인한 [${myName()}] 님 이름으로 삭제 기록이 남습니다. 정말 삭제할까요?\n\n${r.entry_date || ''} ${r.entry_type || ''} ${won(r.amount)}원 기록을 삭제합니다.${acc ? `\n(${acc.name})` : ''}`)) break;
        const back = r.account_id;
        try {
          await deleteRow('payment_logs', id);
          await loadAll();
          reopenDetailIfPossible(back);
          toast('삭제했어요');
        } catch (err) {
          toast('삭제 실패: ' + err.message);
        }
        break;
      }
      case 'back-sheet':
        backSheet();
        break;
      case 'edit-display-name':
        openDisplayNameForm();
        break;
      case 'auth-mode':
        S.authMode = btn.dataset.mode === 'signup' ? 'signup' : 'login';
        S.authError = '';
        S.authNotice = '';
        renderAuth();
        break;
      case 'add-account':
        openAccountForm(null);
        break;
      case 'edit-account':
        openAccountForm(id);
        break;
      case 'show-on-map': {
        if (!id) break;
        closeSheet();
        S.tab = 'map';
        S.mScope = 'mine';
        S.mFilter = 'all';
        S.mStatus = 'all';
        S.mRep = 'all';
        S.mQ = '';
        S._focusMkey = 'a:' + id;
        render();
        window.scrollTo(0, 0);
        break;
      }
      case 'delete-account': {
        const acc = S.accounts.find((a) => a.id === id);
        if (!acc) break;
        const rel = S.logs.filter((l) => l.account_id === id);
        const n = rel.length;
        const msg = `로그인한 [${myName()}] 님 이름으로 삭제 기록이 남습니다. 정말 삭제할까요?\n\n"${acc.name}" 영업처를 삭제합니다.${n ? `\n방문 기록 ${n}건도 함께 삭제됩니다.` : ''}`;
        if (!confirm(msg)) break;
        try {
          await deleteRow('accounts', id);
          await loadAll();
          closeSheet();
          render();
          toast('삭제했어요');
        } catch (err) {
          toast('삭제 실패: ' + err.message);
        }
        break;
      }
      case 'add-visit':
        openVisitForm({ accountId: btn.dataset.account });
        break;
      case 'edit-visit':
        openVisitForm({ id });
        break;
      case 'del-visit': {
        const l = S.logs.find((x) => x.id === id);
        if (!l) break;
        const nm = l.account_name || l.title || '방문 기록';
        if (!confirm(`로그인한 [${myName()}] 님 이름으로 삭제 기록이 남습니다. 정말 삭제할까요?\n\n${l.visit_date || ''} "${nm}" 방문 기록을 삭제합니다.`)) break;
        const prev = S.detailId;
        try {
          await deleteRow('visit_logs', id);
          await loadAll();
          render();
          if (prev && S.accounts.some((a) => a.id === prev)) openDetail(prev);
          else closeSheet();
          toast('삭제했어요');
        } catch (err) {
          toast('삭제 실패: ' + err.message);
        }
        break;
      }
      case 'cycle-status': {
        const l = S.logs.find((x) => x.id === id);
        if (!l) break;
        const order = ['접수', '완료', '취소'];
        const cur = order.indexOf(l.process_status || '접수');
        const next = order[(cur + 1) % order.length];
        try {
          await patchLog(id, { process_status: next });
          await loadAll();
          render();
          toast(`처리 상태 · ${next}`);
        } catch (err) {
          toast('변경 실패: ' + err.message);
        }
        break;
      }
      case 'add-rep':
        openRepForm(null);
        break;
      case 'edit-rep':
        openRepForm(id);
        break;
      case 'toggle-rep': {
        const r = S.reps.find((x) => x.id === id);
        if (!r) break;
        const next = !(r.active !== false);
        try {
          await patchRep(id, { active: next });
          await loadAll();
          render();
          toast(`${r.name} 님을 ${next ? '재활성화' : '비활성화'}했어요`);
        } catch (err) {
          toast('변경 실패: ' + err.message);
        }
        break;
      }
      case 'del-rep': {
        const r = S.reps.find((x) => x.id === id);
        if (!r) break;
        const used = repUsage(r.name);
        if (used.total) {
          toast('기록에 쓰인 담당자는 삭제할 수 없어요. 비활성화를 이용하세요');
          break;
        }
        if (!confirm(`로그인한 [${myName()}] 님 이름으로 삭제 기록이 남습니다. 정말 삭제할까요?\n\n담당자 "${r.name}" 님을 삭제합니다.`)) break;
        try {
          await deleteRow('sales_reps', id);
          await loadAll();
          closeSheet();
          render();
          toast('삭제했어요');
        } catch (err) {
          toast('삭제 실패: ' + err.message);
        }
        break;
      }
      case 'm-scope':
        S.mScope = btn.dataset.scope;
        render();
        break;
      case 'add-prospect': {
        const p = S.prospects[Number(btn.dataset.pidx)];
        if (p) openAccountForm(null, { ...p, region: p.region || p.gu || '', source: p.source || '지도(미방문)' });
        break;
      }
      case 'm-filter':
        S.mFilter = btn.dataset.filter;
        render();
        break;
      case 'a-filter':
        S.aFilter = btn.dataset.filter;
        render();
        break;
      case 'v-filter':
        S.vFilter = btn.dataset.filter;
        render();
        break;
      case 'h-filter':
        S.hFilter = btn.dataset.filter;
        render();
        break;
      case 'clear-q':
        S.q = '';
        render();
        break;
      case 'clear-mq': {
        S.mQ = '';
        const mqEl = $('#mq');
        if (mqEl) {
          mqEl.value = '';
          const box = mqEl.closest('.search');
          if (box) box.classList.remove('filled');
        }
        updateMapMarkers();
        break;
      }
      case 'clear-hq': {
        S.hQ = '';
        const hqEl = $('#hq');
        if (hqEl) {
          hqEl.value = '';
          const box = hqEl.closest('.search');
          if (box) box.classList.remove('filled');
        }
        const res = $('#history-results');
        if (res) res.innerHTML = historyResultsHtml();
        break;
      }
      case 'map-focus': {
        const marker = S._mapMarkers && S._mapMarkers[btn.dataset.mkey];
        if (marker && S._map) {
          S._map.setView(marker.getLatLng(), 16, { animate: true });
          marker.openPopup();
        }
        break;
      }
      case 'back-sheet':
        backSheet();
        break;
      case 'close-sheet':
        closeSheet();
        break;
      case 'noop':
        break;
      default:
        break;
    }
  });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') closeSheet();
  });

  document.querySelectorAll('.tab').forEach((b) =>
    b.addEventListener('click', () => {
      S.tab = b.dataset.tab;
      closeSheet();
      render();
      window.scrollTo(0, 0);
    })
  );

  /* ---------------- 시작 ---------------- */
  async function boot() {
    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.register('sw.js').catch(() => {});
    }
    if (!API || !KEY || /YOUR_|your_project|your-project/i.test(API + KEY)) {
      topbar.innerHTML = `<div><h1>${esc(APP_TITLE)}</h1><span class="sub">${esc(todayLabel())}</span></div>`;
      view.innerHTML = `<div class="empty" style="margin-top:60px"><b>설정(config.js)에 Supabase 연결 정보가 아직 없습니다</b>config.js의 SUPABASE_URL과 SUPABASE_ANON_KEY를 새 Supabase 프로젝트 값으로 채워 주세요.</div>`;
      return;
    }

    // 이메일 확인 링크 등으로 돌아온 주소(#access_token=...)면 세션으로 받아들임
    pickHashSession();
    if (!S.auth) S.auth = authStore.load();
    if (S.auth) {
      try {
        const ok = await ensureAccessToken();
        if (ok === false) { authStore.clear(); S.auth = null; }
      } catch (_) { /* 네트워크 문제면 저장된 세션으로 한 번 더 시도한다 */ }
    }
    if (!S.auth) {
      renderAuth();
      return;
    }

    try {
      await afterLogin();
      document.body.classList.remove('logged-out');
      render();
    } catch (err) {
      if (!S.auth) return; // 세션 만료 → rest() 안에서 renderAuth() 처리
      document.body.classList.remove('logged-out');
      topbar.innerHTML = `<div><h1>${esc(APP_TITLE)}</h1><span class="sub">${esc(S.profile ? S.profile.display_name : '')}</span></div>`;
      view.innerHTML = `<div class="empty" style="margin-top:60px"><b>데이터를 불러오지 못했어요</b>${esc(err.message)}<div style="margin-top:14px;display:flex;justify-content:center"><button class="btn-secondary" data-act="logout">로그아웃</button></div></div>`;
    }
  }
  boot();
})();
