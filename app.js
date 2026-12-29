/* 숙주·콩나물 영업관리 앱 v2 · Supabase REST 직접 연동
 *  - 매출/지출/거래명세서 제거 → 지도·영업처·방문·이력(감사 로그)·설정(담당자 관리)
 *  - 단가(숙주/콩나물/현재 단가/단가 메모) · 담당자(sales_reps) · 작업자 선택
 *  - 작성·수정·삭제 감사 로그(activity_logs, insert/select 전용)
 */
(() => {
  'use strict';

  const CFG = window.SPROUTS_CONFIG || {};
  const APP_TITLE = CFG.APP_TITLE || '숙주·콩나물 영업관리';
  const API = (CFG.SUPABASE_URL || '').replace(/\/+$/, '');
  const KEY = CFG.SUPABASE_ANON_KEY || '';
  const WORKER_KEY = 'sprouts_current_worker_v2';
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
    tab: 'map',
    ready: false,
    rep: safeGet(WORKER_KEY),
    accounts: [],
    logs: [],
    reps: [],
    activity: [],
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

  /* ---------------- API ---------------- */
  async function rest(path, { method = 'GET', body, prefer } = {}) {
    const headers = { apikey: KEY, Authorization: 'Bearer ' + KEY, 'Content-Type': 'application/json' };
    if (prefer) headers.Prefer = prefer;
    const res = await fetch(API + '/rest/v1' + path, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    if (!res.ok) throw new Error((text || res.statusText || '요청 실패').slice(0, 200));
    return text ? JSON.parse(text) : null;
  }
  const enc = (v) => encodeURIComponent(v);

  async function loadAll() {
    const [accounts, logs, reps, activity] = await Promise.all([
      rest('/accounts?select=*&order=name.asc'),
      rest('/visit_logs?select=*&order=visit_date.desc.nullslast,created_at.desc'),
      rest('/sales_reps?select=*&order=created_at.asc'),
      rest('/activity_logs?select=*&order=created_at.desc&limit=500'),
    ]);
    S.accounts = accounts || [];
    S.logs = logs || [];
    S.reps = reps || [];
    S.activity = activity || [];
    S.ready = true;
  }

  const insertRow = (table, row) => rest('/' + table, { method: 'POST', body: row, prefer: 'return=representation' }).then((res) => (Array.isArray(res) ? res[0] : res));
  const patchAccount = (id, patch) => rest(`/accounts?id=eq.${enc(id)}`, { method: 'PATCH', body: patch });
  const patchLog = (id, patch) => rest(`/visit_logs?id=eq.${enc(id)}`, { method: 'PATCH', body: patch });
  const patchRep = (id, patch) => rest(`/sales_reps?id=eq.${enc(id)}`, { method: 'PATCH', body: patch });
  const deleteRow = (table, id) => rest(`/${table}?id=eq.${enc(id)}`, { method: 'DELETE' });

  /* ---------------- 작업자(현재 이름) ---------------- */
  const findActiveRep = (name) => S.reps.find((r) => r.name === name && r.active);
  const activeReps = () => S.reps.filter((r) => r.active);
  const workerValid = () => !!(S.rep && findActiveRep(S.rep));

  function ensureWorker() {
    if (workerValid()) return true;
    toast(S.rep ? '비활성 상태인 담당자입니다. 작업자를 다시 선택해 주세요' : '먼저 작업자 이름을 선택해 주세요');
    openWorkerPicker();
    return false;
  }

  function setWorker(name) {
    S.rep = name;
    safeSet(WORKER_KEY, name);
    closeSheet();
    render();
    toast(`현재 작업자: ${name}`);
  }

  /* ---------------- 감사 로그 기록 ---------------- */
  async function writeLog({ action, target_type, target_id, target_name, summary, snapshot, actor }) {
    const row = {
      actor_name: actor || S.rep,
      action,
      target_type,
      target_id: target_id ? String(target_id) : null,
      target_name: target_name || null,
      summary,
      snapshot: snapshot || null,
    };
    if (!row.actor_name) throw new Error('작업자 이름이 없습니다');
    return rest('/activity_logs', { method: 'POST', body: row, prefer: 'return=minimal' });
  }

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
  };
  const ACCOUNT_FIELDS = ['name', 'status', 'rep_name', 'region', 'industry', 'phone', 'address', 'ceo_name', 'source', 'current_supplier', 'current_price', 'mung_price', 'bean_price', 'price_note', 'sample_reaction', 'last_visit_date', 'next_contact_date', 'total_sales_note'];
  const LOG_FIELDS = ['account_name', 'rep_name', 'title', 'visit_date', 'log_type', 'process_status', 'content'];
  const ACCOUNT_DISPLAY = ['name', 'status', 'rep_name', 'region', 'industry', 'phone', 'address', 'ceo_name', 'source', 'current_supplier', 'current_price', 'mung_price', 'bean_price', 'price_note', 'sample_reaction', 'last_visit_date', 'next_contact_date', 'total_sales_note'];
  const LOG_DISPLAY = ['account_name', 'rep_name', 'title', 'visit_date', 'log_type', 'process_status', 'content'];
  const REP_DISPLAY = ['name', 'role', 'phone', 'active'];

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
    const map = {
      map: { title: '지도', sub: `내 영업처 ${S.accounts.length}곳` },
      accounts: { title: '영업처', sub: `전체 ${S.accounts.length}곳` },
      visits: { title: '방문·응대', sub: `기록 ${activeLogs().length}건` },
      history: { title: '이력', sub: `기록 ${S.activity.length}건` },
      settings: { title: '설정', sub: `담당자 ${activeReps().length}명 활동 중` },
    };
    const t = map[S.tab] || map.map;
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
    const worker = `
      <button class="worker-chip ${workerValid() ? '' : 'unset'}" data-act="pick-worker" aria-label="작업자 선택">
        ${ICON.user}<span class="wc-k">작업자:</span><span class="wc-name">${S.rep ? esc(S.rep) : '선택'}</span>
        <svg viewBox="0 0 24 24" style="width:12px;height:12px;flex:0 0 12px"><path d="m6 9 6 6 6-6"/></svg>
      </button>`;
    topbar.innerHTML = `<div><h1>${esc(t.title)}</h1><span class="sub">${esc(t.sub)}</span></div><div class="topbar-actions">${worker}${action}</div>`;
  }

  function workerBannerHtml() {
    if (workerValid()) return '';
    const msg = S.rep
      ? `현재 작업자 [${esc(S.rep)}] 님이 비활성 상태예요. 다른 작업자를 선택해 주세요.`
      : '영업 담당자(작업자)를 선택하면 등록·수정·삭제 기록에 이름이 남아요. 지도·목록 보기는 이름 선택 전에도 그대로 쓸 수 있어요.';
    return `<div class="worker-banner"><span>${msg}</span><button type="button" data-act="pick-worker">${S.rep ? '작업자 변경' : '이름 선택'}</button></div>`;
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
  const TARGET_LABEL = { account: '영업처', visit_log: '방문 기록', sales_rep: '담당자' };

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
      const keys = l.target_type === 'account' ? ACCOUNT_DISPLAY : l.target_type === 'visit_log' ? LOG_DISPLAY : REP_DISPLAY;
      return `<details class="act-snap"><summary>등록 내용 보기</summary><div class="snap-box">${snapshotFieldsHtml(after, keys)}</div></details>`;
    }
    if (l.action === 'delete') {
      const rec = snap.record || {};
      const keys = l.target_type === 'account' ? ACCOUNT_DISPLAY : l.target_type === 'visit_log' ? LOG_DISPLAY : REP_DISPLAY;
      let html = `<div class="snap-box">${snapshotFieldsHtml(rec, keys)}${snap.record && snap.record.created_by ? snapRow('작성자', esc(snap.record.created_by)) : ''}${snap.record && snap.record.updated_by ? snapRow('수정자', esc(snap.record.updated_by)) : ''}</div>`;
      const rel = Array.isArray(snap.related_visit_logs) ? snap.related_visit_logs : [];
      if (rel.length) {
        html += `<div class="snap-related">함께 삭제된 방문 기록 ${rel.length}건</div>`;
        html += rel
          .map((r) => `<div class="snap-rel-item">${esc(r.visit_date || '날짜 없음')} · ${esc(r.title || r.log_type || '기록')}${r.rep_name ? ` · ${esc(r.rep_name)}` : ''}${r.content ? `<br>${esc(String(r.content).slice(0, 120))}` : ''}</div>`)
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
            <div class="act-meta">${esc(fmtDateTime(l.created_at))} · ${esc(ACTION_LABEL[act] || act)} · ${esc(TARGET_LABEL[l.target_type] || l.target_type || '')}${l.actor_name ? ` · 작업자 ${esc(l.actor_name)}` : ''}</div>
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
    const cur = S.reps.find((r) => r.name === S.rep);
    const repRow = (r) => {
      const isCur = r.name === S.rep;
      return `
        <div class="rep-row">
          <span class="avatar ${r.active ? '' : 'off'}">${ICON.user}</span>
          <button class="rep-body" data-act="edit-rep" data-id="${r.id}">
            <span class="name">${esc(r.name)}${isCur ? ' <span class="pill b">현재 작업자</span>' : ''}${r.active ? '' : ' <span class="pill">비활성</span>'}</span>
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
        <div class="cw-label">현재 작업자 (내 이름)</div>
        <div class="cw-name">${S.rep ? esc(S.rep) : '아직 선택 안 함'}</div>
        <div class="cw-sub">${cur ? `${esc(cur.role || '영업')}${cur.phone ? ' · ' + esc(cur.phone) : ''}${cur.active ? '' : ' · 비활성'}` : '아래 담당자 목록에서 이름을 등록하고 선택하세요'}</div>
        <button type="button" class="btn-primary" data-act="pick-worker">작업자 선택 / 변경</button>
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
            · 앱 위쪽 <b>작업자</b> 배지에 지금 일하는 사람 이름이 표시됩니다.<br>
            · 영업처·방문 기록을 <b>등록·수정·삭제</b>하면 작업자 이름으로 <b>이력</b>에 남습니다.<br>
            · 이미 기록에 쓰인 담당자는 삭제할 수 없고 <b>비활성화</b>만 됩니다(과거 기록 보존).
          </div>
        </div>
      </section>
    `;
  }

  /* ---------------- 작업자 선택 시트 ---------------- */
  function openWorkerPicker() {
    const active = activeReps();
    const body = `
      <p class="sheet-lead">영업처·방문 기록을 등록·수정·삭제할 때 <b>작성자 이름</b>으로 이력에 남습니다. 지금 일하는 분을 선택해 주세요.</p>
      <div class="rep-pick-list">
        ${
          active.length
            ? active
                .map(
                  (r) => `<button type="button" class="rep-pick ${r.name === S.rep ? 'on' : ''}" data-act="set-worker" data-name="${esc(r.name)}">
                    <span class="rp-avatar">${esc(String(r.name || '?').slice(0, 1))}</span>
                    <span class="rp-main"><b>${esc(r.name)}</b><span>${[r.role || '영업', r.phone].filter(Boolean).map(esc).join(' · ')}</span></span>
                    ${r.name === S.rep ? '<span class="pill b">현재</span>' : ''}
                  </button>`
                )
                .join('')
            : `<div class="empty"><b>등록된 담당자가 없어요</b>아래에 이름을 먼저 등록해 주세요</div>`
        }
      </div>
      <form id="quickRepForm" class="quick-rep">
        <label>새 담당자 이름으로 바로 시작</label>
        <div class="field-row">
          <input name="name" placeholder="이름 (예: 김대연)" required>
          <input name="phone" placeholder="연락처 (선택)">
        </div>
        <button type="submit" class="btn-secondary">이 이름으로 등록하고 작업자로 선택</button>
      </form>
    `;
    openSheet({
      title: '작업자 선택',
      body,
      onMount: (wrap) => {
        const form = wrap.querySelector('#quickRepForm');
        form.addEventListener('submit', async (e) => {
          e.preventDefault();
          const fd = new FormData(form);
          const name = (fd.get('name') || '').trim();
          const phone = (fd.get('phone') || '').trim() || null;
          if (!name) return toast('이름을 입력해 주세요');
          const exists = S.reps.find((r) => r.name === name);
          if (exists) {
            if (!exists.active) return toast('비활성화된 담당자입니다. 설정에서 재활성화해 주세요');
            return setWorker(exists.name);
          }
          try {
            const created = await insertRow('sales_reps', { name, phone, role: '영업', active: true });
            try {
              await writeLog({
                action: 'create',
                target_type: 'sales_rep',
                target_id: created && created.id,
                target_name: name,
                summary: `${name} 님이 담당자 [${name}] 님을 등록했습니다.`,
                snapshot: { after: { name, role: '영업', phone: phone || '', active: true } },
                actor: name,
              });
            } catch (le) {
              toast('담당자 등록은 됐지만 이력 기록 실패: ' + le.message);
            }
            await loadAll();
            setWorker(name);
          } catch (err) {
            toast('등록 실패: ' + err.message);
          }
        });
      },
    });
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
          if (!ensureWorker()) return;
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
            let logErr = '';
            try {
              await patchRep(id, { name, role, phone, active });
            } catch (err) {
              toast('저장 실패: ' + err.message);
              return;
            }
            try {
              await writeLog({ action: 'update', target_type: 'sales_rep', target_id: id, target_name: name, summary: `${S.rep} 님이 담당자 [${name}] 정보를 수정했습니다.`, snapshot: { before, after, changes } });
            } catch (le) { logErr = le.message; }
            if (r && r.name !== name && S.rep === r.name) { S.rep = name; safeSet(WORKER_KEY, name); }
            await loadAll();
            closeSheet();
            render();
            toast(logErr ? `수정 완료 · 이력 기록 실패: ${logErr}` : '담당자 정보를 수정했어요');
          } else {
            let created;
            try {
              created = await insertRow('sales_reps', { name, role, phone, active });
            } catch (err) {
              toast('등록 실패: ' + err.message);
              return;
            }
            let logErr = '';
            try {
              await writeLog({ action: 'create', target_type: 'sales_rep', target_id: created && created.id, target_name: name, summary: `${S.rep} 님이 담당자 [${name}] 님을 등록했습니다.`, snapshot: { after: { name, role, phone: phone || '', active } } });
            } catch (le) { logErr = le.message; }
            await loadAll();
            closeSheet();
            render();
            toast(logErr ? `등록 완료 · 이력 기록 실패: ${logErr}` : `${name} 님을 담당자로 등록했어요`);
          }
        });
      },
    });
  }

  /* ---------------- 탭 렌더 ---------------- */
  function render() {
    renderTopbar();
    const html =
      S.tab === 'map'
        ? mapView()
        : S.tab === 'accounts'
          ? accountsView()
          : S.tab === 'visits'
            ? visitsView()
            : S.tab === 'history'
              ? historyView()
              : settingsView();
    view.innerHTML = workerBannerHtml() + html;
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

    const body = `
      <div class="detail-head">
        <h2>${esc(a.name)}</h2>
        <div class="tags">
          ${pill(normStatus(a.status), statusTone(a.status))}
          ${a.rep_name ? repBadge(a.rep_name) : repBadgeNone()}
          ${coords ? `<button type="button" class="rep-badge" style="border:0" data-act="show-on-map" data-id="${a.id}">📍 지도에서 보기</button>` : ''}
        </div>
      </div>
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
    const repOpts =
      `<option value="">미지정</option>` +
      (() => {
        const names = activeReps().map((r) => r.name);
        const cur = v.rep_name || (!id ? S.rep || '' : '');
        if (cur && !names.includes(cur)) names.push(cur);
        return names.map((n) => `<option value="${esc(n)}" ${cur === n ? 'selected' : ''}>${esc(n)}</option>`).join('');
      })();
    const statusOpts = STATUSES.map((s) => `<option value="${esc(s)}" ${normStatus(v.status) === s ? 'selected' : ''}>${esc(s)}</option>`).join('');
    const body = `
      <form id="accountForm">
        ${fieldHtml({ label: '업체명', name: 'name', value: v.name || '', required: true, placeholder: '예) 우리마트 본점' })}
        <div class="field-row">
          ${fieldHtml({ label: '영업 상태', name: 'status', type: 'select', value: normStatus(v.status), options: statusOpts })}
          ${fieldHtml({ label: '영업 담당자', name: 'rep_name', type: 'select', value: v.rep_name || (!id ? S.rep || '' : ''), options: repOpts })}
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
        wrap.querySelector('#accountForm').addEventListener('submit', async (e) => {
          e.preventDefault();
          if (!ensureWorker()) return;
          const fd = new FormData(e.target);
          const name = (fd.get('name') || '').trim();
          if (!name) return toast('업체명을 입력해 주세요');
          const oldAddr = String(v.address || '').trim();
          const newAddr = String(fd.get('address') || '').trim();
          let coords = getAccountCoords(v) || (prefill && prefill.lat && prefill.lng ? { lat: Number(prefill.lat), lng: Number(prefill.lng) } : null);
          const btn = wrap.querySelector('button[type="submit"]');
          if (newAddr && (newAddr !== oldAddr || !coords)) {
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
          const nowIso = new Date().toISOString();
          let logErr = '';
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
              await patchAccount(id, { ...row, updated_by: S.rep, updated_at: nowIso });
              try {
                await writeLog({ action: 'update', target_type: 'account', target_id: id, target_name: row.name, summary: `${S.rep} 님이 [${row.name}] 영업처를 수정했습니다.`, snapshot: { before, after, changes } });
              } catch (le) { logErr = le.message; }
            } else {
              const created = await insertRow('accounts', { ...row, created_by: S.rep, updated_at: nowIso });
              try {
                await writeLog({ action: 'create', target_type: 'account', target_id: created && created.id, target_name: row.name, summary: `${S.rep} 님이 [${row.name}] 영업처를 등록했습니다.`, snapshot: { after: pickFields(row, ACCOUNT_FIELDS) } });
              } catch (le) { logErr = le.message; }
            }
            await loadAll();
            closeSheet();
            render();
            toast(logErr ? `저장 완료 · 이력 기록 실패: ${logErr}` : id ? '수정했어요' : '영업처를 등록했어요');
          } catch (err) {
            toast('저장 실패: ' + err.message);
          }
        });
      },
    });
  }

  /* ----- 검색형 영업처 선택 ----- */
  function accountPickerHtml(accId) {
    const sel = accId ? S.accounts.find((a) => a.id === accId) : null;
    const selLabel = sel ? `${sel.name}${sel.region ? ' · ' + sel.region : ''}` : '';
    return `
      <div class="field acc-pick" data-acc-pick>
        <label>영업처</label>
        <input type="hidden" name="account_id" value="${esc(accId || '')}">
        <div class="acc-pick-box ${sel ? 'selected' : ''}">
          <input type="search" class="acc-pick-q" placeholder="업체명·지역 검색 (선택 안 해도 됨)" value="${esc(selLabel)}" autocomplete="off">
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

  /* ----- 방문 기록 폼 ----- */
  function openVisitForm({ id, accountId } = {}) {
    const l = id ? S.logs.find((x) => x.id === id) : null;
    const v = l || {};
    const accId = accountId || v.account_id || '';
    const curRep = v.rep_name || S.rep || '';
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
          if (!ensureWorker()) return;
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
          const nowIso = new Date().toISOString();
          const tname = row.account_name || row.title || '방문 기록';
          let logErr = '';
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
              await patchLog(id, { ...row, updated_by: S.rep, updated_at: nowIso });
              if (changes.length) {
                try {
                  await writeLog({ action: 'update', target_type: 'visit_log', target_id: id, target_name: tname, summary: `${S.rep} 님이 [${tname}] 방문 기록을 수정했습니다.`, snapshot: { before, after, changes } });
                } catch (le) { logErr = le.message; }
              }
            } else {
              const created = await insertRow('visit_logs', { ...row, created_by: S.rep, updated_at: nowIso });
              try {
                await writeLog({ action: 'create', target_type: 'visit_log', target_id: created && created.id, target_name: tname, summary: `${S.rep} 님이 [${tname}] 방문 기록을 등록했습니다.`, snapshot: { after: pickFields(row, LOG_FIELDS) } });
              } catch (le) { logErr = le.message; }
            }
            if (fd.get('sync_visit') && aid && row.visit_date) {
              try {
                await patchAccount(aid, { last_visit_date: row.visit_date, updated_by: S.rep, updated_at: nowIso });
                await writeLog({
                  action: 'update',
                  target_type: 'account',
                  target_id: aid,
                  target_name: acc ? acc.name : '영업처',
                  summary: `${S.rep} 님이 [${acc ? acc.name : '영업처'}] 영업처 마지막 방문일을 ${row.visit_date}(으)로 바꿨습니다.`,
                  snapshot: { before: { last_visit_date: (acc && acc.last_visit_date) || '' }, after: { last_visit_date: row.visit_date }, changes: [{ field: 'last_visit_date', label: '마지막 방문일', before: (acc && acc.last_visit_date) || '', after: row.visit_date }] },
                });
              } catch (le2) { logErr = logErr || le2.message; }
            }
            await loadAll();
            closeSheet();
            render();
            toast(logErr ? `저장 완료 · 이력 기록 실패: ${logErr}` : '기록을 저장했어요');
          } catch (err) {
            toast('저장 실패: ' + err.message);
          }
        });
      },
    });
  }

  /* ---------------- 이벤트 ---------------- */
  // 폼 열기(add-*/edit-*)는 작업자 선택 전에도 볼 수 있고, 실제 저장(제출) 시점의
  // 각 폼 핸들러에서 ensureWorker() 로 막는다. 아래는 즉시 실행되는 쓰기 동작만.
  const WRITE_ACTS = new Set([
    'delete-account', 'del-visit', 'cycle-status', 'toggle-rep', 'del-rep',
  ]);

  document.addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-act]');
    if (!btn) return;
    const act = btn.dataset.act;
    const id = btn.dataset.id;
    if (WRITE_ACTS.has(act) && !ensureWorker()) return;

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
      case 'pick-worker':
        openWorkerPicker();
        break;
      case 'set-worker': {
        const nm = btn.dataset.name;
        if (nm && findActiveRep(nm)) setWorker(nm);
        else toast('선택할 수 없는 담당자입니다');
        break;
      }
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
        if (!ensureWorker()) break;
        const rel = S.logs.filter((l) => l.account_id === id);
        const n = rel.length;
        const msg = `현재 작업자 [${S.rep}] 이름으로 삭제 기록이 남습니다. 정말 삭제할까요?\n\n"${acc.name}" 영업처를 삭제합니다.${n ? `\n방문 기록 ${n}건도 함께 삭제됩니다.` : ''}`;
        if (!confirm(msg)) break;
        try {
          await writeLog({
            action: 'delete',
            target_type: 'account',
            target_id: id,
            target_name: acc.name,
            summary: `${S.rep} 님이 [${acc.name}] 영업처를 삭제했습니다.${n ? ` (방문 기록 ${n}건 함께 삭제)` : ''}`,
            snapshot: { record: { ...acc }, related_visit_logs: rel },
          });
        } catch (le) {
          toast('이력 기록에 실패해 삭제하지 않았어요: ' + le.message);
          break;
        }
        try {
          await deleteRow('accounts', id);
          await loadAll();
          closeSheet();
          render();
          toast('삭제했어요');
        } catch (err) {
          toast('삭제 실패(이력에는 삭제 시도가 기록됨): ' + err.message);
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
        if (!ensureWorker()) break;
        const nm = l.account_name || l.title || '방문 기록';
        if (!confirm(`현재 작업자 [${S.rep}] 이름으로 삭제 기록이 남습니다. 정말 삭제할까요?\n\n${l.visit_date || ''} "${nm}" 방문 기록을 삭제합니다.`)) break;
        try {
          await writeLog({
            action: 'delete',
            target_type: 'visit_log',
            target_id: id,
            target_name: nm,
            summary: `${S.rep} 님이 [${nm}] 방문 기록을 삭제했습니다.`,
            snapshot: { record: { ...l } },
          });
        } catch (le) {
          toast('이력 기록에 실패해 삭제하지 않았어요: ' + le.message);
          break;
        }
        const prev = S.detailId;
        try {
          await deleteRow('visit_logs', id);
          await loadAll();
          render();
          if (prev && S.accounts.some((a) => a.id === prev)) openDetail(prev);
          else closeSheet();
          toast('삭제했어요');
        } catch (err) {
          toast('삭제 실패(이력에는 삭제 시도가 기록됨): ' + err.message);
        }
        break;
      }
      case 'cycle-status': {
        const l = S.logs.find((x) => x.id === id);
        if (!l) break;
        const order = ['접수', '완료', '취소'];
        const cur = order.indexOf(l.process_status || '접수');
        const next = order[(cur + 1) % order.length];
        const nowIso = new Date().toISOString();
        const nm = l.account_name || l.title || '방문 기록';
        try {
          await patchLog(id, { process_status: next, updated_by: S.rep, updated_at: nowIso });
          try {
            await writeLog({
              action: 'update',
              target_type: 'visit_log',
              target_id: id,
              target_name: nm,
              summary: `${S.rep} 님이 [${nm}] 방문 기록의 처리 상태를 '${next}'(으)로 바꿨습니다.`,
              snapshot: { before: { process_status: l.process_status || '' }, after: { process_status: next }, changes: [{ field: 'process_status', label: '처리 상태', before: l.process_status || '', after: next }] },
            });
          } catch (le) { toast('변경했지만 이력 기록 실패: ' + le.message); }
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
        const before = { active: r.active !== false };
        const next = !(r.active !== false);
        const after = { active: next };
        try {
          await patchRep(id, { active: next });
          try {
            await writeLog({
              action: 'update',
              target_type: 'sales_rep',
              target_id: id,
              target_name: r.name,
              summary: `${S.rep} 님이 담당자 [${r.name}] 님을 ${next ? '재활성화' : '비활성화'}했습니다.`,
              snapshot: { before, after, changes: [{ field: 'active', label: '사용 여부', before: next ? '비활성' : '활성', after: next ? '활성' : '비활성' }] },
            });
          } catch (le) { toast('변경했지만 이력 기록 실패: ' + le.message); }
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
        if (!ensureWorker()) break;
        const used = repUsage(r.name);
        if (used.total) {
          toast('기록에 쓰인 담당자는 삭제할 수 없어요. 비활성화를 이용하세요');
          break;
        }
        if (!confirm(`현재 작업자 [${S.rep}] 이름으로 삭제 기록이 남습니다. 정말 삭제할까요?\n\n담당자 "${r.name}" 님을 삭제합니다.`)) break;
        try {
          await writeLog({
            action: 'delete',
            target_type: 'sales_rep',
            target_id: id,
            target_name: r.name,
            summary: `${S.rep} 님이 담당자 [${r.name}] 님을 삭제했습니다.`,
            snapshot: { record: { ...r } },
          });
        } catch (le) {
          toast('이력 기록에 실패해 삭제하지 않았어요: ' + le.message);
          break;
        }
        try {
          await deleteRow('sales_reps', id);
          if (S.rep === r.name) { S.rep = ''; safeSet(WORKER_KEY, ''); }
          await loadAll();
          closeSheet();
          render();
          toast('삭제했어요');
        } catch (err) {
          toast('삭제 실패(이력에는 삭제 시도가 기록됨): ' + err.message);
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
    try {
      await loadAll();
      render();
    } catch (err) {
      view.innerHTML = `<div class="empty" style="margin-top:60px"><b>데이터를 불러오지 못했어요</b>${esc(err.message)}</div>`;
    }
  }
  boot();
})();
