/* 숙주·콩나물 영업관리 앱 · Supabase REST 직접 연동 */
(() => {
  'use strict';

  const CFG = window.SPROUTS_CONFIG || {};
  const SUP = CFG.SUPPLIER || {};
  const APP_TITLE = CFG.APP_TITLE || '숙주·콩나물 영업관리';
  const API = (CFG.SUPABASE_URL || '').replace(/\/+$/, '');
  const KEY = CFG.SUPABASE_ANON_KEY || '';
  const PROSPECT_CATS = [
    { key: '개인마트·식자재마트', label: '개인마트·식자재마트', color: '#7C3AED' },
    { key: '야채·청과·시장', label: '야채·청과·시장', color: '#10B981' },
    { key: '정육점', label: '정육점', color: '#EF4444' },
    { key: '반찬·두부·기타', label: '반찬·두부·기타', color: '#EC4899' },
  ];
  const PROSPECT_COLOR = {};
  PROSPECT_CATS.forEach((c) => { PROSPECT_COLOR[c.key] = c.color; });

  const $ = (sel, root = document) => root.querySelector(sel);
  const view = $('#view');
  const topbar = $('#topbar');
  const sheetRoot = $('#sheet-root');
  const toastEl = $('#toast');

  const S = {
    tab: 'home',
    accounts: [],
    logs: [],
    sales: [],
    contracts: [],
    q: '',
    hQ: '',
    cQ: '',
    aView: 'list',
    mFilter: 'all',
    mScope: 'all',
    mQ: '',
    prospects: [],
    prospectsLoaded: false,
    _prospectIdx: null,
    _unvisitedCache: null,
    aFilter: 'all',
    vFilter: 'all',
    salesView: 'sales',
    month: null,
    detailId: null,
    breakdown: null,
    ready: false,
  };

  /* ---------------- 유틸 ---------------- */
  const won = (n) => (n == null ? '—' : Number(n).toLocaleString('ko-KR'));
  const money = (n) => (n == null ? '—' : won(n) + '원');
  const numSize = (n) => (n >= 10000000 ? 'xs' : n >= 1000000 ? 's' : '');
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
  const currMonth = () => todayISO().slice(0, 7);
  const monthLabel = (ym) => {
    const [y, m] = ym.split('-');
    return `${Number(m)}월`;
  };
  const shiftMonth = (ym, delta) => {
    const [y, m] = ym.split('-').map(Number);
    const d = new Date(y, m - 1 + delta, 1);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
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
  const daysSince = (iso) => {
    if (!iso) return null;
    const t = new Date(todayISO() + 'T00:00:00');
    const s = new Date(iso + 'T00:00:00');
    return Math.round((t - s) / 86400000);
  };
  const lastTouch = (a) => a.last_visit_date || a.sales_date || null;
  const daysAgo = (a) => daysSince(lastTouch(a));
  const esc = (s) =>
    String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  function parseSaleItems(s) {
    if (!s) return [{ name: '', spec: '', qty: 1, unitPrice: '', amount: '', note: '' }];
    if (typeof s.items === 'string' && s.items.trim().startsWith('[')) {
      try {
        const arr = JSON.parse(s.items);
        if (Array.isArray(arr) && arr.length) {
          return arr.map((it) => ({
            name: it.name || '',
            spec: it.spec || '',
            qty: it.qty != null && it.qty !== '' ? it.qty : 1,
            unitPrice: it.unitPrice != null && it.unitPrice !== '' ? it.unitPrice : '',
            amount: it.amount != null && it.amount !== '' ? it.amount : '',
            note: it.note || '',
          }));
        }
      } catch (_) {}
    }
    const nm = (s.items && !String(s.items).trim().startsWith('[')) ? String(s.items) : (s.summary || '품목');
    const amt = s.amount != null ? Number(s.amount) : '';
    return [{ name: nm, spec: s.quantity || '', qty: 1, unitPrice: amt, amount: amt, note: '' }];
  }
  function summarizeItems(items) {
    const valid = items.filter((it) => (it.name || '').trim() || Number(it.amount) > 0);
    if (!valid.length) return { summary: '', quantity: '', total: 0 };
    const first = (valid[0].name || '품목').trim();
    const summary = valid.length === 1 ? first : `${first} 외 ${valid.length - 1}건`;
    const quantity = valid.length === 1
      ? [valid[0].spec, valid[0].qty ? `${valid[0].qty}` : ''].filter(Boolean).join(' × ')
      : `총 ${valid.length}종`;
    const total = valid.reduce((sum, it) => sum + (Number(it.amount) || 0), 0);
    return { summary, quantity, total };
  }
  const isClosedStatus = (st) => st === '보류' || st === '포기' || st === '보류·포기';
  const statusTone = (st) =>
    st === '계약 고객' ? 'g' : st === '잠재 고객' ? 'b' : isClosedStatus(st) ? '' : '';

  function toast(msg) {
    toastEl.textContent = msg;
    toastEl.classList.add('show');
    clearTimeout(toast._t);
    toast._t = setTimeout(() => toastEl.classList.remove('show'), 2200);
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
    const [accounts, logs, sales, contracts] = await Promise.all([
      rest('/accounts?select=*&order=name.asc'),
      rest('/visit_logs?select=*&order=visit_date.desc.nullslast,created_at.desc'),
      rest('/sales?select=*&order=sale_date.desc.nullslast'),
      rest('/contracts?select=*&order=created_at.desc'),
    ]);
    S.accounts = accounts || [];
    S.logs = logs || [];
    S.sales = sales || [];
    S.contracts = contracts || [];
    S.ready = true;
  }

  const patchAccount = (id, patch) => rest(`/accounts?id=eq.${enc(id)}`, { method: 'PATCH', body: patch });
  const patchSale = (id, patch) => rest(`/sales?id=eq.${enc(id)}`, { method: 'PATCH', body: patch });
  const patchLog = (id, patch) => rest(`/visit_logs?id=eq.${enc(id)}`, { method: 'PATCH', body: patch });
  const createRow = (table, row) => rest('/' + table, { method: 'POST', body: row });
  const deleteRow = (table, id) => rest(`/${table}?id=eq.${enc(id)}`, { method: 'DELETE' });

  /* ---------------- 계산 ---------------- */
  const PAID_TAG_RE = /\s*\[일부입금:(\d+)\]\s*/g;
  const stripPaidTag = (memo) => String(memo || '').replace(PAID_TAG_RE, ' ').trim();
  const parsePaidAmount = (s) => {
    if (!s || isExpense(s)) return 0;
    const total = Math.max(0, Math.round(Number(s.amount || 0)));
    if (s.payment_status === '입금 완료') return total;
    if (s.payment_status === '일부 입금') {
      const m = String(s.memo || '').match(/\[일부입금:(\d+)\]/);
      const val = m ? Number(m[1]) : 0;
      return Math.max(0, Math.min(total, Math.round(val)));
    }
    return 0;
  };
  const withPaidTag = (memo, status, paidAmt) => {
    const clean = stripPaidTag(memo);
    const num = Math.max(0, Math.round(Number(paidAmt || 0)));
    if (status === '일부 입금' && num > 0) {
      return clean ? `${clean} [일부입금:${num}]` : `[일부입금:${num}]`;
    }
    return clean || null;
  };
  const saleRemaining = (s) => {
    if (!s || isExpense(s)) return 0;
    return Math.max(0, Math.round(Number(s.amount || 0)) - parsePaidAmount(s));
  };
  const isUnpaidSale = (s) => !isExpense(s) && saleRemaining(s) > 0;
  const saleStatusClass = (s) => (s.payment_status === '입금 완료' ? 'done' : s.payment_status === '일부 입금' ? 'part' : 'warn');
  const isExpense = (s) => s && s.payment_status === '지출';
  const realSales = () => S.sales.filter((s) => !isExpense(s));
  const realExpenses = () => S.sales.filter((s) => isExpense(s));
  const unpaidSales = () => realSales().filter((s) => isUnpaidSale(s));
  const unpaidTotal = () => unpaidSales().reduce((a, s) => a + saleRemaining(s), 0);
  const monthSales = (ym) => realSales().filter((s) => (s.sale_date || '').slice(0, 7) === ym);
  const monthTotal = (ym) => monthSales(ym).reduce((a, s) => a + (s.amount || 0), 0);
  const monthExpenses = (ym) => realExpenses().filter((s) => (s.sale_date || '').slice(0, 7) === ym);
  const monthExpenseTotal = (ym) => monthExpenses(ym).reduce((a, s) => a + (s.amount || 0), 0);

  function needsContact(a) {
    if (!a.contact_alert) return false;
    if (isClosedStatus(a.status)) return false;
    if (a.next_contact_date && a.next_contact_date > todayISO()) return false;
    const d = daysAgo(a);
    return d == null || d >= 30;
  }
  function revisitList() {
    return S.accounts
      .filter((a) => a.status === '잠재 고객' && daysAgo(a) != null)
      .sort((a, b) => daysAgo(b) - daysAgo(a));
  }

  /* ---------------- 공통 조각 ---------------- */
  const ICON = {
    store:
      '<svg viewBox="0 0 24 24"><path d="M4 9h16v10a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V9Zm0 0 1.8-4.2A1 1 0 0 1 6.7 4h10.6a1 1 0 0 1 .9.6L20 9M8 13.5h8"/></svg>',
    phone:
      '<svg viewBox="0 0 24 24"><path d="M6.5 3.5h3l1.5 4-2 1.5a10 10 0 0 0 5 5L15.5 12l4 1.5v3a2 2 0 0 1-2.2 2A15.5 15.5 0 0 1 4.5 5.7a2 2 0 0 1 2-2.2Z"/></svg>',
    calendar:
      '<svg viewBox="0 0 24 24"><path d="M7 3v3M17 3v3M4 8h16M5 6h14a1 1 0 0 1 1 1v12a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1Z"/></svg>',
    money: '<svg viewBox="0 0 24 24"><path d="M6 3h12v18l-3-2-3 2-3-2-3 2V3Z"/><path d="M9 8h6M9 12h4"/></svg>',
    plus: '<svg viewBox="0 0 24 24"><path d="M12 5v14M5 12h14"/></svg>',
    chev: '<svg class="chev" viewBox="0 0 24 24"><path d="m9 5 7 7-7 7"/></svg>',
    search: '<svg viewBox="0 0 24 24"><circle cx="11" cy="11" r="6.5"/><path d="m16 16 4 4"/></svg>',
    doc: '<svg viewBox="0 0 24 24"><path d="M7 3h7l4 4v14a1 1 0 0 1-1 1H7a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1Z"/><path d="M14 3v4h4"/></svg>',
  };

  function pill(text, tone) {
    return `<span class="pill ${tone || ''}">${esc(text)}</span>`;
  }

  function accountRow(a, opts = {}) {
    const unpaid = unpaidSales().filter((s) => s.account_id === a.id).reduce((x, s) => x + (s.amount || 0), 0);
    const d = daysAgo(a);
    const metaParts = [];
    if (a.region) metaParts.push(esc(a.region));
    if (a.industry) metaParts.push(esc(a.industry));
    metaParts.push(d != null ? `${d}일 전` : '기록 없음');
    const right = unpaid
      ? `<div class="amount red">${won(unpaid)}<span style="font-size:12px;font-weight:700">원</span></div>`
      : opts.showStatus !== false
        ? pill(a.status || '미지정', statusTone(a.status))
        : '';
    return `
      <button class="row" data-act="detail" data-id="${a.id}">
        <span class="avatar ${unpaid ? 'warn' : ''}">${ICON.store}</span>
        <span class="body">
          <span class="name">${esc(a.name)}</span>
          <span class="meta">${metaParts.join(' · ')}</span>
        </span>
        <span class="right">${right}${ICON.chev}</span>
      </button>`;
  }

  /* ---------------- 탭별 렌더 ---------------- */
  function renderTopbar() {
    const map = {
      home: { title: APP_TITLE, sub: todayLabel() },
      customers: { title: '계약고객', sub: `계약 ${S.accounts.filter((a) => a.status === '계약 고객').length}곳` },
      accounts: { title: '영업처', sub: `전체 ${S.accounts.length}곳` },
      visits: { title: '방문·응대', sub: `기록 ${activeLogs().length}건` },
      sales: { title: '매출·지출', sub: `매출 ${realSales().length}건 · 지출 ${realExpenses().length}건 · 계약 ${S.contracts.length}건` },
    };
    const t = map[S.tab];
    const salesAct = S.salesView === 'sales' ? 'add-sale' : S.salesView === 'expenses' ? 'add-expense' : 'add-contract';
    const salesLbl = S.salesView === 'sales' ? '매출' : S.salesView === 'expenses' ? '지출' : '계약';
    const action =
      S.tab === 'customers'
        ? `<button class="btn-primary" data-act="add-contract">${ICON.plus}계약</button>`
        : S.tab === 'accounts'
          ? `<button class="icon-btn" data-act="add-account" aria-label="영업처 추가">${ICON.plus}</button>`
          : S.tab === 'visits'
            ? `<button class="btn-primary" data-act="add-visit">${ICON.plus}방문 기록</button>`
            : S.tab === 'sales'
              ? `<button class="btn-primary" data-act="${salesAct}">${ICON.plus}${salesLbl}</button>`
              : `<button class="btn-primary" data-act="add-visit">${ICON.plus}기록</button>`;
    topbar.innerHTML = `<div><h1>${esc(t.title)}</h1><span class="sub">${esc(t.sub)}</span></div><div class="topbar-actions">${action}</div>`;
  }

  function homeBodyHtml() {
    const q = normName(S.hQ);
    if (q) {
      const isNum = /^\d+$/.test(q);
      const hits = S.accounts.filter((a) =>
        normName(a.name).includes(q) || (isNum && normName(a.phone).includes(q))
      );
      return `
        <section class="section" style="margin-top:8px">
          <div class="section-head"><h2>검색 결과<span class="count">${hits.length}곳</span></h2><span class="more">눌러서 상세 보기</span></div>
          <div class="list">
            ${hits.length ? hits.map((a) => accountRow(a, { showStatus: true })).join('') : `<div class="empty"><b>찾는 업체 없음</b>검색어를 바꾸거나 영업처를 추가해 보세요</div>`}
          </div>
        </section>
      `;
    }

    const ym = currMonth();
    const mTotal = monthTotal(ym);
    const uTotal = unpaidTotal();
    const uList = unpaidSales();
    const contact = S.accounts
      .filter((a) => needsContact(a) && a.status !== '계약 고객' && a.status !== '잠재 고객')
      .sort((a, b) => (daysAgo(b) || 0) - (daysAgo(a) || 0));
    const revisit = revisitList();
    const recent = activeLogs().slice(0, 3);

    return `
      <div class="home-top">
        <section class="card hero">
          <div class="cell">
            <div class="label">${monthLabel(ym)} 매출</div>
            <div class="amount"><span class="hero-num ${numSize(mTotal)}">${won(mTotal)}</span><span class="unit">원</span></div>
          </div>
          <div class="cell unpaid">
            <div class="row2"><span class="label">미수</span><span class="badge-count">${uList.length}건</span></div>
            <div class="amount"><span class="hero-num ${numSize(uTotal)}">${won(uTotal)}</span><span class="unit">원</span></div>
          </div>
        </section>

        <div class="quick quick-3">
          <button data-act="add-visit">${ICON.calendar}방문 기록</button>
          <button data-act="add-account">${ICON.store}영업처 추가</button>
          <button class="alt" data-act="add-sale">${ICON.money}매출 등록</button>
        </div>
      </div>

      <div class="home-grid">
      <section class="section">
        <div class="section-head">
          <h2>${uList.length ? '미수금 업체' : '미수금'}<span class="count">${uList.length}건</span></h2>
          <button class="more" data-act="tab" data-tab="sales">전체 보기</button>
        </div>
        <div class="list">
          ${uList.length
            ? uList
                .slice(0, 4)
                .map((s) => {
                  const acc = S.accounts.find((a) => a.id === s.account_id);
                  const rem = saleRemaining(s);
                  const paid = parsePaidAmount(s);
                  return `<button class="row" data-act="${acc ? 'detail' : 'tab'}" ${acc ? `data-id="${acc.id}"` : 'data-tab="sales"'}>
                    <span class="avatar warn">${ICON.store}</span>
                    <span class="body">
                      <span class="name">${esc(s.account_name || (acc && acc.name) || '이름 없음')}</span>
                      <span class="meta"><span class="dot red"></span>${esc(s.summary || '미수')}${paid > 0 ? ` · ${won(paid)}원 입금` : ''} · ${longDate(s.sale_date)}</span>
                    </span>
                    <span class="right"><span class="amount red">${won(rem)}<span style="font-size:12px">원</span></span>${ICON.chev}</span>
                  </button>`;
                })
                .join('')
            : `<div class="empty"><b>미수금 없음</b>입금이 모두 완료됐어요</div>`}
        </div>
      </section>

      <section class="section">
        <div class="section-head">
          <h2>연락 필요<span class="count">${contact.length}곳</span></h2>
          <button class="more" data-act="tab" data-tab="accounts" data-filter="contact">전체 보기</button>
        </div>
        <div class="list">
          ${
            contact.length
              ? contact.slice(0, 3).map((a) => accountRow(a, { showStatus: true })).join('')
              : `<div class="empty"><b>연락할 곳 없음</b>최근에 다 돌았어요</div>`
          }
        </div>
      </section>

      <section class="section">
        <div class="section-head">
          <h2>재방문 우선순위<span class="count">${revisit.length}곳</span></h2>
          <button class="more" data-act="tab" data-tab="accounts" data-filter="잠재 고객">전체 보기</button>
        </div>
        <div class="list">
          ${
            revisit.length
              ? revisit.slice(0, 3).map((a) => accountRow(a)).join('')
              : `<div class="empty"><b>잠재 고객 없음</b>영업처 상태를 '잠재 고객'으로 두면 여기 모여요</div>`
          }
        </div>
      </section>

      <section class="section">
        <div class="section-head">
          <h2>최근 방문</h2>
          <button class="more" data-act="tab" data-tab="visits">전체 보기</button>
        </div>
        <div class="list">
          ${
            recent.length
              ? recent
                  .map(
                    (l) => `<button class="row" data-act="edit-visit" data-id="${l.id}">
                      <span class="avatar ${l.process_status === '완료' ? 'done' : l.process_status === '취소' ? '' : 'warn'}">${ICON.calendar}</span>
                      <span class="body">
                        <span class="name">${esc(l.account_name || l.title || '기록')}</span>
                        <span class="meta">${longDate(l.visit_date)} · ${esc(l.log_type || '방문')}${l.content ? ' · ' + esc(l.content.slice(0, 22)) : ''}</span>
                      </span>
                      <span class="right">${pill(l.process_status || '접수', l.process_status === '완료' ? 'g' : l.process_status === '취소' ? '' : 'b')}${ICON.chev}</span>
                    </button>`
                  )
                  .join('')
              : `<div class="empty"><b>방문 기록 없음</b>첫 방문을 기록해 보세요</div>`
          }
        </div>
      </section>
      </div>
    `;
  }

  function homeView() {
    return `
      <div class="search ${S.hQ ? 'filled' : ''}" style="margin-bottom:10px">
        ${ICON.search}
        <input id="hq" type="search" inputmode="search" placeholder="업체명 검색" value="${esc(S.hQ || '')}">
        <button class="clear" data-act="clear-hq" aria-label="지우기">×</button>
      </div>
      <div id="home-body">${homeBodyHtml()}</div>
    `;
  }

  function filteredAccounts() {
    const q = S.q.trim().toLowerCase();
    let list = S.accounts.slice();
    if (S.aFilter === 'contact') list = list.filter(needsContact).sort((a, b) => (daysAgo(b) || 0) - (daysAgo(a) || 0));
    else if (S.aFilter === '보류') list = list.filter((a) => a.status === '보류' || a.status === '보류·포기');
    else if (S.aFilter !== 'all') list = list.filter((a) => a.status === S.aFilter);
    if (q) {
      list = list.filter((a) =>
        [a.name, a.region, a.industry, a.address, a.phone, a.ceo_name, a.current_supplier, a.total_sales_note, a.status]
          .filter(Boolean)
          .join(' ')
          .toLowerCase()
          .includes(q)
      );
    }
    return list;
  }

  function accountsView() {
    const seg = `<div class="seg acc-seg">
      <button class="${S.aView === 'list' ? 'active' : ''}" data-act="a-view" data-view="list">목록</button>
      <button class="${S.aView === 'map' ? 'active' : ''}" data-act="a-view" data-view="map">지도</button>
    </div>`;
    if (S.aView === 'map') return seg + accountsMapHtml();

    const counts = {
      all: S.accounts.length,
      contact: S.accounts.filter(needsContact).length,
      hold: S.accounts.filter((a) => a.status === '보류' || a.status === '보류·포기').length,
      drop: S.accounts.filter((a) => a.status === '포기').length,
    };
    const chip = (key, label, n) =>
      `<button class="chip ${S.aFilter === key ? 'active' : ''}" data-act="a-filter" data-filter="${key}">${label}${n != null ? ` <span class="n">${n}</span>` : ''}</button>`;
    return `
      ${seg}
      <div class="search ${S.q ? 'filled' : ''}">
        ${ICON.search}
        <input id="q" type="search" inputmode="search" placeholder="업체명·지역·전화번호 검색" value="${esc(S.q)}">
        <button class="clear" data-act="clear-q" aria-label="지우기">×</button>
      </div>
      <div class="chips">
        ${chip('all', '전체', counts.all)}
        ${chip('contact', '연락 필요', counts.contact)}
        ${chip('계약 고객', '계약 고객', S.accounts.filter((a) => a.status === '계약 고객').length)}
        ${chip('잠재 고객', '잠재 고객', S.accounts.filter((a) => a.status === '잠재 고객').length)}
        ${chip('방문한 곳', '방문한 곳', S.accounts.filter((a) => a.status === '방문한 곳').length)}
        ${chip('보류', '보류', counts.hold)}
        ${chip('포기', '포기', counts.drop)}
      </div>
      <div id="accounts-results">${accountsResultsHtml()}</div>
    `;
  }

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
    return (
      normName(item.name).includes(q) ||
      (q.length >= 2 && normName(item.region).includes(q))
    );
  }

  function mapFilteredAccounts() {
    const f = S.mFilter || 'all';
    const base = f === 'all'
      ? S.accounts
      : S.accounts.filter((a) => (a.industry || '') === f);
    return base.filter(mapMatchesQuery);
  }

  function mapFilteredProspects() {
    const base0 = unvisitedProspects();
    const f = S.mFilter || 'all';
    const base = f === 'all'
      ? base0
      : base0.filter((p) => (p.industry || '') === f);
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
        sub: [a.status || '방문한 곳', a.industry || '', a.region || ''].filter(Boolean).join(' · '),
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

  function accountsMapHtml() {
    const scope = S.mScope || 'all';
    const baseAcc = S.accounts;
    const basePro = unvisitedProspects();
    const inCat = (ind, f) => (f === 'all' ? true : (ind || '') === f);
    const cntOf = (ind) => {
      const mCnt = scope === 'prospect' ? 0 : baseAcc.filter((a) => inCat(a.industry, ind)).length;
      const pCnt = scope === 'mine' ? 0 : basePro.filter((p) => inCat(p.industry, ind)).length;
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
              <div class="list">${withoutCoords.slice(0, 12).map((a) => accountRow(a)).join('')}${withoutCoords.length > 12 ? `<div class="empty" style="padding:14px">외 ${withoutCoords.length - 12}곳은 목록 탭에서 검색해 수정할 수 있어요</div>` : ''}</div>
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

    // 2) 내 영업처 마커 (계약: 초록, 잠재: 파랑, 방문: 주황, 보류: 회색)
    if (scope !== 'prospect') {
      const colorOf = (st) =>
        st === '계약 고객' ? '#0F9D58' : st === '잠재 고객' ? '#2563EB' : isClosedStatus(st) ? '#9CA3AF' : '#F59E0B';
      const list = mapFilteredAccounts().filter((a) => !!getAccountCoords(a));
      mineCount = list.length;
      list.forEach((a) => {
        const c = getAccountCoords(a);
        if (!c) return;
        bounds.push([c.lat, c.lng]);
        const d = daysAgo(a);
        const pop = `
          <div class="map-pop">
            <div class="map-pop-head">
              <b>${esc(a.name)}</b>
              <span class="pill ${statusTone(a.status)}">${esc(a.status || '방문한 곳')}</span>
            </div>
            <div class="map-pop-meta">${[a.industry, a.region, d != null ? `${d}일 전 방문` : ''].filter(Boolean).map(esc).join(' · ') || '정보 없음'}</div>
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
      if (!wasLoaded && S.tab === 'accounts' && S.aView === 'map') {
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

  // 검색어 입력 중에는 결과 목록만 다시 그려 입력창의 한글 조합(IME)을 유지한다
  function accountsResultsHtml() {
    const list = filteredAccounts();
    return `
      <div class="section" style="margin-top:14px">
        <div class="section-head"><h2>${list.length}곳</h2>${S.q ? `<span class="more">검색 결과</span>` : ''}</div>
        <div class="list">
          ${list.length ? list.map((a) => accountRow(a)).join('') : `<div class="empty"><b>찾는 영업처 없음</b>검색어를 바꾸거나 새로 등록해 보세요</div>`}
        </div>
      </div>
    `;
  }

  /* ---------------- 계약 고객 ---------------- */
  function clientRows() {
    return S.accounts
      .filter((a) => a.status === '계약 고객')
      .map((a) => {
        const sales = realSales()
          .filter((s) => s.account_id === a.id)
          .sort((x, y) => String(y.sale_date || '').localeCompare(String(x.sale_date || '')));
        const contracts = S.contracts.filter((c) => c.account_id === a.id);
        const contract = contracts.find((c) => c.contract_status !== '중단') || contracts[0] || null;
        const unpaid = sales.filter((s) => isUnpaidSale(s));
        const unpaidSum = unpaid.reduce((x, s) => x + saleRemaining(s), 0);
        const latest = sales[0] || null;
        const logDates = S.logs
          .filter((l) => l.account_id === a.id && !isBlankLog(l) && l.visit_date)
          .map((l) => l.visit_date);
        const lastVisit = [a.last_visit_date, ...logDates].filter(Boolean).sort().pop() || null;
        const items = (contract && contract.contract_items) || (latest && (latest.items || latest.summary)) || '';
        const memo = stripBizNo(a.total_sales_note) || (contract && contract.memo) || '';
        const cycle = (contract && [contract.contract_period, contract.delivery_cycle].filter(Boolean).join(' · ')) || '';
        return { a, latest, unpaid, unpaidSum, contract, items, memo, cycle, lastVisit };
      })
      .sort(
        (x, y) =>
          y.unpaidSum - x.unpaidSum ||
          String((y.latest && y.latest.sale_date) || '').localeCompare(String((x.latest && x.latest.sale_date) || '')) ||
          x.a.name.localeCompare(y.a.name, 'ko')
      );
  }

  function clientCard(r) {
    const a = r.a;
    const d = r.lastVisit ? daysSince(r.lastVisit) : null;
    const tel = (a.phone || '').replace(/[^0-9+]/g, '');
    const metaBits = [a.region, a.industry].filter(Boolean);
    const lines = [];
    lines.push([
      '최근 매출',
      r.latest
        ? `${won(r.latest.amount)}원<em>${shortDate(r.latest.sale_date)}</em>`
        : '<span class="none">매출 없음</span>',
    ]);
    if (r.items) lines.push(['납품 품목', esc(r.items)]);
    if (r.cycle) lines.push(['계약', esc(r.cycle)]);
    if (r.memo && r.memo !== r.items) lines.push(['메모', esc(r.memo)]);
    lines.push([
      '마지막 방문',
      r.lastVisit ? `${longDate(r.lastVisit)}<em>${d}일 전</em>` : '<span class="none">기록 없음</span>',
    ]);

    return `
      <article class="cc">
        <button class="cc-main" data-act="detail" data-id="${a.id}">
          <span class="cc-top">
            <span class="avatar ${r.unpaidSum ? 'warn' : 'done'}">${ICON.store}</span>
            <span class="cc-name-wrap">
              <span class="name">${esc(a.name)}</span>
              <span class="meta">${metaBits.length ? metaBits.map(esc).join(' · ') : '계약 고객'}</span>
            </span>
            ${r.unpaidSum
              ? `<span class="cc-badge"><span class="amount">${won(r.unpaidSum)}<em>원</em></span>${pill('미수', 'r')}</span>`
              : `${pill('입금 완료', 'g')}`}
          </span>
          <span class="cc-info">
            ${lines
              .map(([k, v]) => `<span class="cc-line"><span class="k">${k}</span><span class="v">${v}</span></span>`)
              .join('')}
          </span>
        </button>
        ${
          tel
            ? `<div class="cc-actions">
                <a class="cc-btn" href="tel:${esc(tel)}">${ICON.phone}전화</a>
                <a class="cc-btn ghost" href="sms:${esc(tel)}">문자</a>
              </div>`
            : ''
        }
      </article>`;
  }

  function clientsResultsHtml() {
    const q = normName(S.cQ);
    const isNum = /^\d+$/.test(q);
    const allRows = clientRows();
    const rows = q
      ? allRows.filter((r) =>
          normName(r.a.name).includes(q) ||
          (isNum && normName(r.a.phone).includes(q))
        )
      : allRows;
    const ym = currMonth();
    const ids = new Set(rows.map((r) => r.a.id));
    const monthSum = realSales()
      .filter((s) => ids.has(s.account_id) && String(s.sale_date || '').slice(0, 7) === ym)
      .reduce((x, s) => x + (s.amount || 0), 0);
    const unpaidSum = rows.reduce((x, r) => x + r.unpaidSum, 0);
    const unpaidCnt = rows.reduce((x, r) => x + r.unpaid.length, 0);

    const stats = rows.length
      ? `<div class="cc-sum">
          <span class="s"><span class="k">${monthLabel(ym)} 매출</span><span class="v">${won(monthSum)}<em>원</em></span></span>
          <span class="s"><span class="k">미수 <b>${unpaidCnt}</b>건</span><span class="v ${unpaidSum ? 'red' : ''}">${won(unpaidSum)}<em>원</em></span></span>
        </div>`
      : '';

    const list = rows.length
      ? `${stats}<div class="cc-list">${rows.map(clientCard).join('')}</div>`
      : `<div class="list"><div class="empty"><b>${q ? '찾는 계약 고객 없음' : '계약 고객 없음'}</b>${q ? '검색어를 바꿔 보세요' : "영업처 상태를 '계약 고객'으로 바꾸면 여기에 모여요"}</div></div>`;

    return `
      <section class="section" style="margin-top:6px">
        <div class="section-head"><h2>계약 고객<span class="count">${rows.length}곳</span></h2>${rows.length ? `<span class="more">${q ? '검색 결과' : '미수 많은 순'}</span>` : ''}</div>
        ${list}
      </section>`;
  }

  function clientsView() {
    return `
      <div class="search ${S.cQ ? 'filled' : ''}" style="margin-bottom:8px">
        ${ICON.search}
        <input id="cq" type="search" inputmode="search" placeholder="계약 고객 업체명 검색" value="${esc(S.cQ || '')}">
        <button class="clear" data-act="clear-cq" aria-label="지우기">×</button>
      </div>
      <div id="clients-results">${clientsResultsHtml()}</div>
    `;
  }

  const isBlankLog = (l) => !l.title && !l.visit_date && !l.content && !l.account_id;
  const activeLogs = () => S.logs.filter((l) => !isBlankLog(l));

  function visitsView() {
    let logs = activeLogs();
    if (S.vFilter === '방문' || S.vFilter === '문의/통화') logs = logs.filter((l) => l.log_type === S.vFilter);
    else if (S.vFilter !== 'all') logs = logs.filter((l) => (l.process_status || '접수') === S.vFilter);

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
              return `<div class="tl-item">
                <span class="tl-rail"><span class="avatar ${st === '완료' ? 'done' : st === '취소' ? '' : 'warn'}">${ICON.calendar}</span></span>
                <span class="tl-body">
                  <button class="tl-main" data-act="edit-visit" data-id="${l.id}">
                    <span class="tl-top">
                      <span class="nm">${esc(nm)}</span>
                      ${pill(l.log_type || '방문', l.log_type === '문의/통화' ? 'b' : '')}
                    </span>
                    ${showTitle ? `<div class="tl-title">${esc(t)}</div>` : ''}
                    ${l.content ? `<div class="tl-content">${esc(l.content)}</div>` : ''}
                  </button>
                  <span class="tl-foot">
                    <button class="status-btn ${st === '완료' ? 'done' : st === '취소' ? 'skip' : ''}" data-act="cycle-status" data-id="${l.id}">${esc(st)}</button>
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
      <div class="section" style="margin-top:8px">${body}</div>
    `;
  }

  function salesView() {
    const seg = `<div class="seg">
      <button class="${S.salesView === 'sales' ? 'active' : ''}" data-act="sales-view" data-view="sales">매출</button>
      <button class="${S.salesView === 'expenses' ? 'active' : ''}" data-act="sales-view" data-view="expenses">지출</button>
      <button class="${S.salesView === 'contracts' ? 'active' : ''}" data-act="sales-view" data-view="contracts">계약</button>
    </div>`;

    if (S.salesView === 'contracts') {
      const rows = S.contracts.length
        ? S.contracts
            .map(
              (c) => `<button class="row" data-act="edit-contract" data-id="${c.id}">
                <span class="avatar">${ICON.doc}</span>
                <span class="body">
                  <span class="name">${esc(c.contract_name || c.account_name || '계약')}</span>
                  <span class="meta">${esc(c.account_name || '')}${c.contract_period ? ' · ' + esc(c.contract_period) : ''}${c.delivery_cycle ? ' · ' + esc(c.delivery_cycle) : ''}</span>
                </span>
                <span class="right">${pill(c.contract_status || '진행 중', c.contract_status === '완료' ? 'g' : 'b')}${ICON.chev}</span>
              </button>`
            )
            .join('')
        : `<div class="empty"><b>계약 없음</b>체결한 계약을 등록해 두세요</div>`;
      return `${seg}<div class="list">${rows}</div>`;
    }

    const ym = S.month || currMonth();
    const list = monthSales(ym);
    const expList = monthExpenses(ym);
    const total = list.reduce((a, s) => a + (s.amount || 0), 0);
    const expTotal = expList.reduce((a, s) => a + (s.amount || 0), 0);
    const netProfit = total - expTotal;
    const unpaidM = list.filter((s) => isUnpaidSale(s));
    const unpaidSum = unpaidM.reduce((a, s) => a + saleRemaining(s), 0);

    const yr = ym.slice(0, 4);
    let yearSalesSum = 0;
    let yearExpSum = 0;
    const monthGridCells = Array.from({ length: 12 }, (_, idx) => {
      const mStr = String(idx + 1).padStart(2, '0');
      const cellYm = `${yr}-${mStr}`;
      const mSale = monthTotal(cellYm);
      const mExp = monthExpenseTotal(cellYm);
      yearSalesSum += mSale;
      yearExpSum += mExp;
      const mNet = mSale - mExp;
      const hasData = mSale > 0 || mExp > 0;
      const isCurr = cellYm === ym;
      const cls = mNet < 0 ? 'neg' : mNet > 0 ? 'pos' : '';
      const txt = hasData ? `${mNet < 0 ? '-' : ''}${won(Math.abs(mNet))}` : '—';
      return `<button type="button" class="yr-cell ${isCurr ? 'on' : ''}" data-act="set-month" data-ym="${cellYm}">
        <span class="ym-lbl">${idx + 1}월</span>
        <span class="ym-val ${cls}">${txt}</span>
      </button>`;
    }).join('');
    const yearNet = yearSalesSum - yearExpSum;
    const yearNetCard = `<section class="card yr-card">
      <div class="yr-head">
        <span class="yr-title">${yr}년 1~12월 순이익</span>
        <span class="yr-total ${yearNet < 0 ? 'neg' : 'pos'}">${yearNet < 0 ? '-' : ''}${won(Math.abs(yearNet))}원</span>
      </div>
      <div class="yr-grid">${monthGridCells}</div>
      <button type="button" class="yr-acc-btn" data-act="open-account-monthly" data-year="${yr}">
        <span>거래처별 월별 매출 보기</span>
        ${ICON.chev}
      </button>
    </section>`;

    const monthCard = `<section class="card">
        <div class="month">
          <div class="mv">
            <button data-act="month" data-delta="-1" aria-label="이전 달"><svg viewBox="0 0 24 24"><path d="m15 5-7 7 7 7"/></svg></button>
            <span class="m">${ym.slice(0, 4)}.${ym.slice(5)}</span>
            <button data-act="month" data-delta="1" aria-label="다음 달"><svg viewBox="0 0 24 24"><path d="m9 5 7 7-7 7"/></svg></button>
          </div>
          <div class="sum"><span class="u">${S.salesView === 'expenses' ? expList.length : list.length}건</span></div>
        </div>
      </section>`;

    if (S.salesView === 'expenses') {
      return `${seg}
        <div class="sales-layout">
          <div class="sales-side">
            ${monthCard}
            <div class="mini-stats" style="margin-top:12px">
              <div class="card mini"><div class="k">${monthLabel(ym)} 지출</div><div class="v red">${won(expTotal)}<span style="font-size:13px;font-weight:700;color:var(--red);opacity:.7">원</span></div></div>
              <div class="card mini"><div class="k">${monthLabel(ym)} 순이익</div><div class="v ${netProfit < 0 ? 'red' : ''}">${won(netProfit)}<span style="font-size:13px;font-weight:700;color:${netProfit < 0 ? 'var(--red)' : 'var(--muted)'}">원</span></div></div>
            </div>
            ${yearNetCard}
          </div>
          <div class="sales-main">
            <div class="section" style="margin-top:6px">
              <div class="section-head"><h2>${monthLabel(ym)} 지출 내역 (매입대금)</h2><span class="more">${expList.length}건</span></div>
              <div class="list">
                ${
                  expList.length
                    ? expList
                        .map(
                          (s) => `<button class="row" data-act="edit-expense" data-id="${s.id}" style="align-items:flex-start">
                            <span class="avatar warn">${ICON.money}</span>
                            <span class="body" style="text-align:left">
                              <span class="name">${esc(s.account_name || '물건 매입')}</span>
                              <span class="meta">${shortDate(s.sale_date)} · ${esc(s.summary || '매입대금')}${s.quantity ? ' · ' + esc(s.quantity) : ''}${s.payment_method ? ' · ' + esc(s.payment_method) : ''}</span>
                            </span>
                            <span class="right" style="flex-direction:column;align-items:flex-end;gap:4px">
                              <span class="amount red">-${won(s.amount)}<span style="font-size:12px;font-weight:700">원</span></span>
                              ${ICON.chev}
                            </span>
                          </button>`
                        )
                        .join('')
                    : `<div class="empty"><b>${monthLabel(ym)} 지출 없음</b>물건 매입대금을 등록해 보세요</div>`
                }
              </div>
            </div>
          </div>
        </div>
      `;
    }

    return `${seg}
      <div class="sales-layout">
        <div class="sales-side">
          ${monthCard}
          <div class="mini-stats" style="margin-top:12px">
            <button type="button" class="card mini mini-btn" data-act="open-sales-breakdown" data-ym="${ym}" data-mode="sales">
              <div class="k k-row"><span>${monthLabel(ym)} 매출</span>${ICON.chev}</div>
              <div class="v">${won(total)}<span style="font-size:13px;font-weight:700;color:var(--muted)">원</span></div>
            </button>
            <button type="button" class="card mini mini-btn" data-act="open-sales-breakdown" data-ym="${ym}" data-mode="unpaid">
              <div class="k k-row"><span>미수 ${unpaidM.length}건</span>${ICON.chev}</div>
              <div class="v red">${won(unpaidSum)}<span style="font-size:13px;font-weight:700;color:var(--red);opacity:.7">원</span></div>
            </button>
          </div>
          <div class="mini-stats" style="margin-top:10px">
            <div class="card mini"><div class="k">${monthLabel(ym)} 지출 (매입)</div><div class="v red">${won(expTotal)}<span style="font-size:13px;font-weight:700;color:var(--red);opacity:.7">원</span></div></div>
            <div class="card mini"><div class="k">${monthLabel(ym)} 순이익</div><div class="v ${netProfit < 0 ? 'red' : ''}">${won(netProfit)}<span style="font-size:13px;font-weight:700;color:${netProfit < 0 ? 'var(--red)' : 'var(--muted)'}">원</span></div></div>
          </div>
          ${yearNetCard}
        </div>
        <div class="sales-main">
          <div class="section" style="margin-top:6px">
            <div class="section-head"><h2>${monthLabel(ym)} 매출 내역</h2><span class="more">${list.length}건</span></div>
            <div class="list">
              ${
                list.length
                  ? list
                      .map((s) => {
                        const paid = parsePaidAmount(s);
                        const rem = saleRemaining(s);
                        const isPart = s.payment_status === '일부 입금' && paid > 0 && rem > 0;
                        return `<div class="row" style="align-items:flex-start">
                          <button class="avatar ${isUnpaidSale(s) ? 'warn' : 'done'}" data-act="${S.accounts.find((a) => a.id === s.account_id) ? 'detail' : 'noop'}" data-id="${s.account_id || ''}">${ICON.money}</button>
                          <button class="body" data-act="${S.accounts.find((a) => a.id === s.account_id) ? 'detail' : 'edit-sale'}" data-id="${s.account_id || s.id}" style="text-align:left">
                            <span class="name">${esc(s.account_name || '이름 없음')}</span>
                            <span class="meta">${shortDate(s.sale_date)} · ${esc(s.summary || '매출')}${s.payment_method ? ' · ' + esc(s.payment_method) : ''}${isPart ? ` · 입금 ${won(paid)}원` : ''}</span>
                          </button>
                          <span class="right" style="flex-direction:column;align-items:flex-end;gap:5px">
                            <span class="amount">${won(s.amount)}<span style="font-size:12px;font-weight:700">원</span></span>
                            ${isPart ? `<span style="font-size:11px;font-weight:700;color:var(--red);margin-top:-2px">미수 ${won(rem)}원</span>` : ''}
                            <span style="display:flex;align-items:center;gap:4px">
                              <button class="stmt-chip-btn" data-act="open-statement" data-id="${s.id}">명세서</button>
                              <button class="status-btn ${saleStatusClass(s)}" data-act="toggle-paid" data-id="${s.id}">${esc(s.payment_status || '미수')}</button>
                            </span>
                          </span>
                        </div>`;
                      })
                      .join('')
                  : `<div class="empty"><b>${monthLabel(ym)} 매출 없음</b>매출을 등록해 보세요</div>`
              }
            </div>
          </div>
        </div>
      </div>
    `;
  }

  function openAccountMonthlySales(year) {
    let currYear = String(year || (S.month || currMonth()).slice(0, 4));
    let q = '';
    const renderBody = () => {
      const ySales = realSales().filter((s) => String(s.sale_date || '').slice(0, 4) === currYear);
      const accMap = new Map();
      ySales.forEach((s) => {
        const key = s.account_id || s.account_name || '기타';
        if (!accMap.has(key)) {
          accMap.set(key, {
            account_id: s.account_id,
            name: s.account_name || '이름 없음',
            total: 0,
            unpaid: 0,
            count: 0,
            months: Array(12).fill(0),
          });
        }
        const g = accMap.get(key);
        const amt = Number(s.amount || 0);
        g.total += amt;
        g.count += 1;
        g.unpaid += saleRemaining(s);
        const mIdx = Number(String(s.sale_date || '').slice(5, 7)) - 1;
        if (mIdx >= 0 && mIdx < 12) g.months[mIdx] += amt;
      });
      const normQ = q.trim().toLowerCase();
      const rows = [...accMap.values()]
        .filter((g) => !normQ || g.name.toLowerCase().includes(normQ))
        .sort((a, b) => b.total - a.total);
      const yearSum = rows.reduce((a, g) => a + g.total, 0);

      const cardsHtml = rows.length
        ? rows.map((g) => {
            const hasAcc = !!S.accounts.find((a) => a.id === g.account_id);
            const grid = g.months.map((mv, idx) => {
              const mm = String(idx + 1).padStart(2, '0');
              const ymStr = `${currYear}-${mm}`;
              if (mv > 0) {
                return `<button type="button" class="acm-cell has" data-act="open-sales-breakdown" data-ym="${ymStr}" data-mode="sales">
                  <span class="acm-m">${idx + 1}월</span>
                  <span class="acm-v">${won(mv)}</span>
                </button>`;
              }
              return `<div class="acm-cell"><span class="acm-m">${idx + 1}월</span><span class="acm-v dim">—</span></div>`;
            }).join('');
            return `<div class="acm-card">
              <div class="acm-head">
                <button type="button" class="acm-name-btn" data-act="${hasAcc ? 'detail' : 'noop'}" data-id="${g.account_id || ''}">
                  <span class="acm-name">${esc(g.name)}</span>
                  <span class="acm-meta">${g.count}건${g.unpaid > 0 ? ` · 미수 ${won(g.unpaid)}원` : ' · 완납'}</span>
                </button>
                <div class="acm-total">${won(g.total)}<span>원</span></div>
              </div>
              <div class="acm-grid">${grid}</div>
            </div>`;
          }).join('')
        : `<div class="empty" style="padding:28px 12px"><b>${currYear}년 매출 없음</b>${normQ ? '검색어와 맞는 거래처가 없어요' : '다른 연도를 확인해 보세요'}</div>`;

      return `
        <div class="acm-top">
          <div class="acm-yr-nav">
            <button type="button" class="icon-btn" id="acmPrevYr" aria-label="이전 연도">‹</button>
            <b>${currYear}년</b>
            <button type="button" class="icon-btn" id="acmNextYr" aria-label="다음 연도">›</button>
          </div>
          <div class="acm-sum">합계 <b>${won(yearSum)}원</b> (${rows.length}곳)</div>
        </div>
        <div class="search" style="margin:0 0 12px">
          <input type="search" id="acmQuery" value="${esc(q)}" placeholder="거래처명 검색" autocomplete="off">
        </div>
        <div class="acm-list">${cardsHtml}</div>
      `;
    };

    openSheet({
      title: '거래처별 월별 매출',
      key: `account-monthly-${currYear}`,
      body: `<div id="acmWrap">${renderBody()}</div>`,
      foot: `<button type="button" class="close-btn" style="margin-top:0" data-act="close-sheet">닫기</button>`,
      onMount: (wrap) => {
        const host = wrap.querySelector('#acmWrap');
        const rebind = () => {
          const prevBtn = host.querySelector('#acmPrevYr');
          const nextBtn = host.querySelector('#acmNextYr');
          const qInp = host.querySelector('#acmQuery');
          if (prevBtn) prevBtn.addEventListener('click', () => { currYear = String(Number(currYear) - 1); host.innerHTML = renderBody(); rebind(); });
          if (nextBtn) nextBtn.addEventListener('click', () => { currYear = String(Number(currYear) + 1); host.innerHTML = renderBody(); rebind(); });
          if (qInp) {
            qInp.addEventListener('input', () => {
              const pos = qInp.selectionStart;
              q = qInp.value;
              host.innerHTML = renderBody();
              const nextInp = host.querySelector('#acmQuery');
              if (nextInp) {
                nextInp.focus();
                try { nextInp.setSelectionRange(pos, pos); } catch (e) {}
              }
              rebind();
            });
          }
        };
        rebind();
      },
    });
  }

  function openSalesBreakdown({ ym, mode = 'sales' }) {
    const targetYm = ym || S.month || currMonth();
    const mLabel = `${targetYm.slice(0, 4)}.${targetYm.slice(5)} (${monthLabel(targetYm)})`;
    const saleRowHtml = (s) => {
      const hasAcc = !!S.accounts.find((a) => a.id === s.account_id);
      const paid = parsePaidAmount(s);
      const rem = saleRemaining(s);
      const isPart = s.payment_status === '일부 입금' && paid > 0 && rem > 0;
      const showUnpaidAmt = mode === 'unpaid' && isPart;
      return `<div class="row" style="align-items:flex-start;padding-left:4px;padding-right:4px">
        <button class="avatar ${isUnpaidSale(s) ? 'warn' : 'done'}" data-act="${hasAcc ? 'detail' : 'noop'}" data-id="${s.account_id || ''}">${ICON.money}</button>
        <button class="body" data-act="${hasAcc ? 'detail' : 'edit-sale'}" data-id="${hasAcc ? s.account_id : s.id}" style="text-align:left">
          <span class="name">${esc(s.account_name || '이름 없음')}</span>
          <span class="meta">${shortDate(s.sale_date)} · ${esc(s.summary || '매출')}${s.payment_method ? ' · ' + esc(s.payment_method) : ''}${isPart ? ` · 입금 ${won(paid)}원` : ''}</span>
        </button>
        <span class="right" style="flex-direction:column;align-items:flex-end;gap:5px">
          <span class="amount ${isUnpaidSale(s) ? 'red' : ''}">${won(showUnpaidAmt ? rem : s.amount)}<span style="font-size:12px;font-weight:700">원</span></span>
          ${isPart ? `<span style="font-size:11px;font-weight:700;color:var(--muted);margin-top:-2px">${showUnpaidAmt ? `총 ${won(s.amount)}원` : `미수 ${won(rem)}원`}</span>` : ''}
          <span style="display:flex;align-items:center;gap:4px">
            <button class="stmt-chip-btn" data-act="open-statement" data-id="${s.id}">명세서</button>
            <button class="status-btn ${saleStatusClass(s)}" data-act="toggle-paid" data-id="${s.id}">${esc(s.payment_status || '미수')}</button>
          </span>
        </span>
      </div>`;
    };

    if (mode === 'unpaid') {
      const monthAllSales = monthSales(targetYm);
      const monthUnpaid = monthAllSales.filter((s) => isUnpaidSale(s));
      const otherUnpaid = realSales()
        .filter((s) => isUnpaidSale(s) && String(s.sale_date || '').slice(0, 7) !== targetYm)
        .sort((a, b) => String(b.sale_date || '').localeCompare(String(a.sale_date || '')));
      const allUnpaid = [...monthUnpaid, ...otherUnpaid];
      const mSum = monthUnpaid.reduce((a, s) => a + saleRemaining(s), 0);
      const oSum = otherUnpaid.reduce((a, s) => a + saleRemaining(s), 0);
      const allSum = mSum + oSum;

      const accSalesMap = new Map();
      monthAllSales.forEach((s) => {
        const key = s.account_id || s.account_name || '기타';
        accSalesMap.set(key, (accSalesMap.get(key) || 0) + (s.amount || 0));
      });
      const byUnpaidMap = new Map();
      allUnpaid.forEach((s) => {
        const key = s.account_id || s.account_name || '기타';
        if (!byUnpaidMap.has(key)) {
          byUnpaidMap.set(key, {
            account_id: s.account_id,
            name: s.account_name || '이름 없음',
            unpaidSum: 0,
            unpaidCount: 0,
            monthSalesSum: accSalesMap.get(key) || 0,
          });
        }
        const g = byUnpaidMap.get(key);
        g.unpaidSum += saleRemaining(s);
        g.unpaidCount += 1;
      });
      const byUnpaidAcc = [...byUnpaidMap.values()].sort((a, b) => b.unpaidSum - a.unpaidSum);

      let body = `
        <div class="bd-sum">
          <span class="k">${monthLabel(targetYm)} 미수 ${monthUnpaid.length}건${otherUnpaid.length ? ` · 전체 ${allUnpaid.length}건` : ''}</span>
          <span class="v red">${won(mSum)}원</span>
        </div>
      `;
      if (byUnpaidAcc.length) {
        body += `
          <div class="bd-sec-title">영업처별 미수 (${byUnpaidAcc.length}곳 · 합계 ${won(allSum)}원)</div>
          <div class="list" style="box-shadow:none;border:1px solid var(--line)">
            ${byUnpaidAcc
              .map((g) => {
                const hasAcc = !!S.accounts.find((a) => a.id === g.account_id);
                return `<button class="row" data-act="${hasAcc ? 'detail' : 'noop'}" data-id="${g.account_id || ''}" style="padding-left:10px;padding-right:10px">
                  <span class="avatar warn">${ICON.store}</span>
                  <span class="body" style="text-align:left">
                    <span class="name">${esc(g.name)}</span>
                    <span class="meta">미수 ${g.unpaidCount}건${g.monthSalesSum ? ` · ${monthLabel(targetYm)} 매출 ${won(g.monthSalesSum)}원` : ''}</span>
                  </span>
                  <span class="right">
                    <span class="amount red">${won(g.unpaidSum)}<span style="font-size:12px;font-weight:700">원</span></span>
                    ${hasAcc ? ICON.chev : ''}
                  </span>
                </button>`;
              })
              .join('')}
          </div>
        `;
      }
      if (monthUnpaid.length) {
        body += `<div class="bd-sec-title">${monthLabel(targetYm)} 미수 상세 (${monthUnpaid.length}건)</div>
          <div class="list" style="box-shadow:none;border:1px solid var(--line)">${monthUnpaid.map(saleRowHtml).join('')}</div>`;
      } else {
        body += `<div class="empty" style="padding:22px 12px"><b>${monthLabel(targetYm)} 미수 없음</b>이 달은 모두 입금 완료됐어요</div>`;
      }
      if (otherUnpaid.length) {
        body += `<div class="bd-sec-title">다른 달 미수 상세 (${otherUnpaid.length}건 · ${won(oSum)}원 / 전체 합계 ${won(allSum)}원)</div>
          <div class="list" style="box-shadow:none;border:1px solid var(--line)">${otherUnpaid.map(saleRowHtml).join('')}</div>`;
      }
      S.breakdown = { ym: targetYm, mode: 'unpaid' };
      openSheet({
        title: `${monthLabel(targetYm)} 미수 내역`,
        body,
        foot: `<button type="button" class="close-btn" style="margin-top:0" data-act="close-sheet">닫기</button>`,
      });
      return;
    }

    const list = monthSales(targetYm);
    const total = list.reduce((a, s) => a + (s.amount || 0), 0);
    const unpaid = list.filter((s) => isUnpaidSale(s));
    const unpaidSum = unpaid.reduce((a, s) => a + saleRemaining(s), 0);

    const byAccMap = new Map();
    list.forEach((s) => {
      const key = s.account_id || s.account_name || '기타';
      if (!byAccMap.has(key)) {
        byAccMap.set(key, { account_id: s.account_id, name: s.account_name || '이름 없음', sum: 0, unpaidSum: 0, count: 0, unpaid: 0 });
      }
      const g = byAccMap.get(key);
      g.sum += s.amount || 0;
      g.count += 1;
      if (isUnpaidSale(s)) {
        g.unpaid += 1;
        g.unpaidSum += saleRemaining(s);
      }
    });
    const byAcc = [...byAccMap.values()].sort((a, b) => b.sum - a.sum);

    let body = `
      <div class="bd-sum">
        <span class="k">${mLabel} 매출 ${list.length}건${unpaid.length ? ` (미수 ${unpaid.length}건 · ${won(unpaidSum)}원)` : ''}</span>
        <span class="v blue">${won(total)}원</span>
      </div>
    `;
    if (list.length) {
      body += `
        <div class="bd-sec-title">영업처별 매출 · 미수 (${byAcc.length}곳)</div>
        <div class="list" style="box-shadow:none;border:1px solid var(--line)">
          ${byAcc
            .map((g) => {
              const hasAcc = !!S.accounts.find((a) => a.id === g.account_id);
              return `<button class="row" data-act="${hasAcc ? 'detail' : 'noop'}" data-id="${g.account_id || ''}" style="padding-left:10px;padding-right:10px">
                <span class="avatar ${g.unpaid ? 'warn' : 'done'}">${ICON.store}</span>
                <span class="body" style="text-align:left">
                  <span class="name">${esc(g.name)}</span>
                  <span class="meta">${g.count}건${g.unpaid ? ` · 미수 ${g.unpaid}건 (${won(g.unpaidSum)}원)` : ' · 입금 완료'}</span>
                </span>
                <span class="right" style="flex-direction:column;align-items:flex-end;gap:2px">
                  <span class="amount">${won(g.sum)}<span style="font-size:12px;font-weight:700">원</span></span>
                  ${g.unpaidSum ? `<span style="font-size:11px;font-weight:700;color:var(--red)">미수 ${won(g.unpaidSum)}원</span>` : `<span style="font-size:11px;font-weight:600;color:var(--green)">완납</span>`}
                </span>
              </button>`;
            })
            .join('')}
        </div>
        <div class="bd-sec-title">상세 내역 (${list.length}건)</div>
        <div class="list" style="box-shadow:none;border:1px solid var(--line)">
          ${list.map(saleRowHtml).join('')}
        </div>
      `;
    } else {
      body += `<div class="empty" style="padding:28px 12px"><b>${monthLabel(targetYm)} 매출 없음</b>이 달에 등록된 매출이 없어요</div>`;
    }
    S.breakdown = { ym: targetYm, mode: 'sales' };
    openSheet({
      title: `${monthLabel(targetYm)} 매출 내역`,
      body,
      foot: `<button type="button" class="close-btn" style="margin-top:0" data-act="close-sheet">닫기</button>`,
    });
  }

  function render() {
    renderTopbar();
    const html =
      S.tab === 'home'
        ? homeView()
        : S.tab === 'customers'
          ? clientsView()
          : S.tab === 'accounts'
            ? accountsView()
            : S.tab === 'visits'
              ? visitsView()
              : salesView();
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
    const hq = $('#hq');
    if (hq) {
      hq.addEventListener('input', (e) => {
        S.hQ = e.target.value;
        const box = hq.closest('.search');
        if (box) box.classList.toggle('filled', !!S.hQ);
        const res = $('#home-body');
        if (res) res.innerHTML = homeBodyHtml();
      });
    }
    const cq = $('#cq');
    if (cq) {
      cq.addEventListener('input', (e) => {
        S.cQ = e.target.value;
        const box = cq.closest('.search');
        if (box) box.classList.toggle('filled', !!S.cQ);
        const res = $('#clients-results');
        if (res) res.innerHTML = clientsResultsHtml();
      });
    }
    window.scrollTo(0, window.scrollY);
    if (S.tab === 'accounts' && S.aView === 'map') initAccountsMap();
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
    currSheetSpec = { title, body, foot, onMount, className, key, detailId: S.detailId, breakdown: S.breakdown ? { ...S.breakdown } : null };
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
    S.breakdown = prev.breakdown ? { ...prev.breakdown } : null;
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
      S.breakdown = null;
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

  const accountOptions = (selected) =>
    `<option value="">선택</option>` +
    S.accounts
      .slice()
      .sort((a, b) => a.name.localeCompare(b.name, 'ko'))
      .map((a) => `<option value="${a.id}" ${a.id === selected ? 'selected' : ''}>${esc(a.name)}</option>`)
      .join('');

  /* ----- 영업처 상세 ----- */
  function openDetail(id) {
    const a = S.accounts.find((x) => x.id === id);
    if (!a) return;
    S.detailId = id;
    const logs = S.logs.filter((l) => l.account_id === a.id);
    const sales = realSales().filter((s) => s.account_id === a.id);
    const contracts = S.contracts.filter((c) => c.account_id === a.id);
    const unpaid = sales.filter((s) => isUnpaidSale(s)).reduce((x, s) => x + saleRemaining(s), 0);
    const d = daysAgo(a);

    const infoRow = (k, v, extra = '') => (v ? `<div class="info-row"><span class="k">${k}</span><span class="v ${extra}">${v}</span></div>` : '');

    const body = `
      <div class="detail-head">
        <h2>${esc(a.name)}</h2>
        <div class="tags">
          ${a.status ? pill(a.status, statusTone(a.status)) : ''}
          ${unpaid ? pill('미수 ' + money(unpaid), 'r') : ''}
          ${a.contact_alert ? pill(a.contact_alert, 'a') : ''}
        </div>
      </div>
      ${
        a.phone
          ? `<div class="call-row"><a class="call-btn" href="tel:${esc(a.phone.replace(/[^0-9+]/g, ''))}">${ICON.phone}전화 걸기</a>
             <a class="call-btn ghost" href="sms:${esc(a.phone.replace(/[^0-9+]/g, ''))}">문자</a></div>`
          : ''
      }
      <div class="info" style="margin-top:${a.phone ? '12px' : '0'}">
        ${infoRow('전화번호', a.phone)}
        ${infoRow('지역', esc(a.region))}
        ${infoRow('업종', esc(a.industry))}
        ${infoRow('주소', a.address ? `${esc(a.address)} <a href="${naverMapUrl(a)}" target="_blank" rel="noopener" style="color:var(--blue);font-weight:700;margin-left:6px;text-decoration:none">네이버지도 ↗</a>` : `<a href="${naverMapUrl(a)}" target="_blank" rel="noopener" style="color:var(--blue);font-weight:700;text-decoration:none">네이버지도로 찾기 ↗</a>`)}
        ${infoRow('사업자등록번호', esc(getAccountBizNo(a)))}
        ${infoRow('대표자', esc(a.ceo_name))}
        ${infoRow('유입경로', esc(a.source))}
        ${infoRow('현재 거래처', esc(a.current_supplier))}
        ${infoRow('현재 단가', esc(a.current_price), 'num')}
        ${infoRow('샘플 반응', esc(a.sample_reaction))}
        ${infoRow('마지막 방문', a.last_visit_date ? `${longDate(a.last_visit_date)}${d != null ? ` · ${d}일 전` : ''}` : '')}
        ${infoRow('다음 연락일', a.next_contact_date ? longDate(a.next_contact_date) : '')}
        ${infoRow('영업일', a.sales_date ? longDate(a.sales_date) : '')}
        ${infoRow('총 매출 메모', esc(stripBizNo(a.total_sales_note)))}
      </div>

      <section class="section">
        <div class="section-head"><h2>방문·응대<span class="count">${logs.filter((l) => !isBlankLog(l)).length}</span></h2>
          <button class="more" data-act="add-visit" data-account="${a.id}">+ 기록</button></div>
        <div class="list">
          ${
            logs.filter((l) => !isBlankLog(l)).length
              ? logs
                  .filter((l) => !isBlankLog(l))
                  .map(
                    (l) => `<button class="row" data-act="edit-visit" data-id="${l.id}">
                      <span class="avatar">${ICON.calendar}</span>
                      <span class="body"><span class="name">${esc(l.title || l.log_type || '기록')}</span>
                      <span class="meta">${longDate(l.visit_date)} · ${esc(l.log_type || '')}${l.content ? ' · ' + esc(l.content.slice(0, 20)) : ''}</span></span>
                      <span class="right">${pill(l.process_status || '접수', l.process_status === '완료' ? 'g' : l.process_status === '취소' ? '' : 'b')}</span>
                    </button>`
                  )
                  .join('')
              : `<div class="empty">기록 없음</div>`
          }
        </div>
      </section>

      <section class="section">
        <div class="section-head"><h2>매출<span class="count">${sales.length}</span></h2>
          <button class="more" data-act="add-sale" data-account="${a.id}">+ 매출</button></div>
        <div class="list">
          ${
            sales.length
              ? sales
                  .map((s) => {
                    const paid = parsePaidAmount(s);
                    const rem = saleRemaining(s);
                    const isPart = s.payment_status === '일부 입금' && paid > 0 && rem > 0;
                    return `<div class="row">
                      <span class="avatar ${isUnpaidSale(s) ? 'warn' : 'done'}">${ICON.money}</span>
                      <button class="body" style="text-align:left" data-act="edit-sale" data-id="${s.id}">
                        <span class="name">${won(s.amount)}원</span>
                        <span class="meta">${shortDate(s.sale_date)} · ${esc(s.summary || '매출')}${isPart ? ` · 입금 ${won(paid)} / 미수 ${won(rem)}원` : ''}</span>
                      </button>
                      <span class="right" style="gap:4px"><button class="stmt-chip-btn" data-act="open-statement" data-id="${s.id}">명세서</button><button class="status-btn ${saleStatusClass(s)}" data-act="toggle-paid" data-id="${s.id}">${esc(s.payment_status || '미수')}</button></span>
                    </div>`;
                  })
                  .join('')
              : `<div class="empty">매출 없음</div>`
          }
        </div>
      </section>

      ${
        contracts.length
          ? `<section class="section">
              <div class="section-head"><h2>계약<span class="count">${contracts.length}</span></h2><span class="more"></span></div>
              <div class="list">${contracts
                .map(
                  (c) => `<button class="row" data-act="edit-contract" data-id="${c.id}">
                    <span class="avatar">${ICON.doc}</span>
                    <span class="body"><span class="name">${esc(c.contract_name || '계약')}</span>
                    <span class="meta">${esc(c.contract_period || '')} ${esc(c.delivery_cycle || '')}</span></span>
                    <span class="right">${pill(c.contract_status || '진행 중', 'b')}</span></button>`
                )
                .join('')}</div>
            </section>`
          : ''
      }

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
    const body = `
      <form id="accountForm">
        ${fieldHtml({ label: '업체명', name: 'name', value: v.name || '', required: true, placeholder: '예) 우리마트 본점' })}
        ${fieldHtml({ label: '영업 상태', name: 'status', type: 'select', value: v.status === '보류·포기' ? '보류' : (v.status || '방문한 곳'), options: ['방문한 곳', '잠재 고객', '계약 고객', '보류', '포기'] })}
        <div class="field-row">
          ${fieldHtml({ label: '지역', name: 'region', value: v.region || '', placeholder: '예) 도마동' })}
          ${fieldHtml({ label: '업종', name: 'industry', value: v.industry || '', placeholder: '예) 정육점' })}
        </div>
        ${fieldHtml({ label: '전화번호', name: 'phone', type: 'tel', value: v.phone || '', placeholder: '010-0000-0000' })}
        ${fieldHtml({ label: '주소', name: 'address', value: v.address || '', placeholder: '도로명 주소' })}
        ${fieldHtml({ label: '사업자등록번호', name: 'biz_no', value: getAccountBizNo(v), placeholder: '000-00-00000' })}
        <div class="field-row">
          ${fieldHtml({ label: '대표자명', name: 'ceo_name', value: v.ceo_name || '' })}
          ${fieldHtml({ label: '유입경로', name: 'source', value: v.source || '', placeholder: '방문영업' })}
        </div>
        <div class="field-row">
          ${fieldHtml({ label: '현재 거래처', name: 'current_supplier', value: v.current_supplier || '', placeholder: '예) 거래처명' })}
          ${fieldHtml({ label: '현재 단가', name: 'current_price', value: v.current_price || '', placeholder: '₩9,500' })}
        </div>
        ${fieldHtml({ label: '샘플', name: 'sample_reaction', value: v.sample_reaction || '', placeholder: '반응 좋음 / 전달함 / 사용 전' })}
        <div class="field-row">
          ${fieldHtml({ label: '마지막 방문일', name: 'last_visit_date', type: 'date', value: v.last_visit_date || '' })}
          ${fieldHtml({ label: '다음 연락일', name: 'next_contact_date', type: 'date', value: v.next_contact_date || '' })}
        </div>
        <div class="field-row">
          ${fieldHtml({ label: '영업일', name: 'sales_date', type: 'date', value: v.sales_date || todayISO() })}
          ${fieldHtml({ label: '총 매출 메모', name: 'total_sales_note', value: stripBizNo(v.total_sales_note), placeholder: '예) 거래 메모' })}
        </div>
        ${fieldHtml({ label: '연락 알림', name: 'contact_alert', type: 'checkbox', value: !!v.contact_alert })}
      </form>`;
    openSheet({
      title: id ? '영업처 수정' : '새 영업처',
      body,
      foot: `<div class="sheet-actions"><button type="button" class="btn-secondary" data-act="close-sheet">취소</button><button class="btn-primary" type="submit" form="accountForm">${id ? '수정 저장' : '영업처 등록'}</button></div>`,
      onMount: (wrap) => {
        wrap.querySelector('#accountForm').addEventListener('submit', async (e) => {
          e.preventDefault();
          const fd = new FormData(e.target);
          const row = {
            name: (fd.get('name') || '').trim(),
            status: fd.get('status') || null,
            possibility: v.possibility || null,
            region: fd.get('region') || null,
            industry: fd.get('industry') || null,
            phone: fd.get('phone') || null,
            address: fd.get('address') || null,
            ceo_name: fd.get('ceo_name') || null,
            source: fd.get('source') || null,
            current_supplier: fd.get('current_supplier') || null,
            current_price: fd.get('current_price') || null,
            sample_reaction: fd.get('sample_reaction') || null,
            last_visit_date: fd.get('last_visit_date') || null,
            next_contact_date: fd.get('next_contact_date') || null,
            sales_date: fd.get('sales_date') || null,
            contact_alert: fd.get('contact_alert') ? '⏰ 연락 필요' : null,
          };
          if (!row.name) return toast('업체명을 입력해 주세요');
          const oldAddr = (v.address || '').trim();
          const newAddr = (row.address || '').trim();
          let coords = getAccountCoords(v) || (prefill && prefill.lat && prefill.lng ? { lat: Number(prefill.lat), lng: Number(prefill.lng) } : null);
          if (newAddr && (newAddr !== oldAddr || !coords)) {
            const btn = wrap.querySelector('button[type="submit"]');
            if (btn) { btn.disabled = true; btn.textContent = '위치 찾는 중...'; }
            coords = await geocodeAddress(newAddr);
          } else if (!newAddr) {
            coords = null;
          }
          row.total_sales_note = packAccountNote(fd.get('total_sales_note'), fd.get('biz_no'), coords);
          try {
            if (id) await patchAccount(id, row);
            else await createRow('accounts', row);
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
              <span class="mt">${[a.region, a.industry, a.status].filter(Boolean).map(esc).join(' · ')}</span>
            </button>`
          )
          .join('');
      }
      drop.hidden = false;
    };

    qInput.addEventListener('focus', () => {
      if (hidden.value) {
        qInput.select();
      }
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
    const body = `
      <form id="visitForm">
        ${accountPickerHtml(accId)}
        ${fieldHtml({ label: '제목', name: 'title', value: v.title || '', placeholder: '예) 우리마트 방문' })}
        <div class="field-row">
          ${fieldHtml({ label: '날짜', name: 'visit_date', type: 'date', value: v.visit_date || todayISO() })}
          ${fieldHtml({ label: '유형', name: 'log_type', type: 'select', value: v.log_type || '방문', options: ['방문', '문의/통화', '기타'] })}
        </div>
        ${fieldHtml({ label: '처리 상태', name: 'process_status', type: 'select', value: v.process_status || '접수', options: ['접수', '완료', '취소'] })}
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
            title: fd.get('title') || null,
            visit_date: fd.get('visit_date') || null,
            log_type: fd.get('log_type') || null,
            process_status: fd.get('process_status') || null,
            content: fd.get('content') || null,
          };
          try {
            if (id) await patchLog(id, row);
            else await createRow('visit_logs', row);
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

  /* ----- 매출 폼 ----- */
  function openSaleForm({ id, accountId } = {}) {
    const s = id ? S.sales.find((x) => x.id === id) : null;
    const v = s || {};
    const accId = accountId || v.account_id || '';
    let lineItems = s ? parseSaleItems(s) : [{ name: '', spec: '', qty: 1, unitPrice: '', amount: '', note: '' }];

    const renderItemRows = () => lineItems.map((it, idx) => `
      <div class="item-card" data-idx="${idx}">
        <div class="item-card-top">
          <span class="num-badge">${idx + 1}</span>
          <input type="text" data-k="name" value="${esc(it.name)}" placeholder="품목명 (예: 숙주 1박스)">
          ${lineItems.length > 1 ? `<button type="button" class="item-del" data-del-idx="${idx}" aria-label="품목 삭제">×</button>` : ''}
        </div>
        <div class="item-grid2">
          <div><div class="item-sub-lbl">규격 / 단위</div><input type="text" data-k="spec" value="${esc(it.spec)}" placeholder="예: 5kg, 1포대"></div>
          <div><div class="item-sub-lbl">수량</div><input type="number" step="any" data-k="qty" value="${esc(it.qty)}" placeholder="1"></div>
        </div>
        <div class="item-grid2">
          <div><div class="item-sub-lbl">단가(원)</div><input type="number" step="1" data-k="unitPrice" value="${esc(it.unitPrice)}" placeholder="0"></div>
          <div><div class="item-sub-lbl">금액(원)</div><input type="number" step="1" data-k="amount" value="${esc(it.amount)}" placeholder="0"></div>
        </div>
      </div>`).join('');

    const body = `
      <form id="saleForm">
        ${accountPickerHtml(accId)}
        <div id="recentItemsBox" class="recent-items-box" style="display:none"></div>
        <div class="items-box">
          <div class="items-head">
            <label>품목 내역 (거래명세서 연동)</label>
            <button type="button" class="btn-mini" id="addSaleItemBtn">+ 품목 추가</button>
          </div>
          <div id="saleItemsList">${renderItemRows()}</div>
        </div>
        ${fieldHtml({ label: '내역 요약', name: 'summary', value: v.summary || '', placeholder: '품목 입력 시 자동 생성 (예: 숙주 1박스)' })}
        <div class="field-row">
          ${fieldHtml({ label: '총 금액(원)', name: 'amount', type: 'number', value: v.amount != null ? v.amount : '', placeholder: '0', step: '1' })}
          ${fieldHtml({ label: '수량 요약', name: 'quantity', value: v.quantity || '', placeholder: '예: 5kg × 1' })}
        </div>
        <div class="field-row">
          ${fieldHtml({ label: '매출일', name: 'sale_date', type: 'date', value: v.sale_date || todayISO() })}
          ${fieldHtml({ label: '결제 방법', name: 'payment_method', type: 'select', value: v.payment_method || '', options: [{ value: '', label: '미지정' }, '계좌이체', '현금', '카드'] })}
        </div>
        <div class="field-row">
          ${fieldHtml({ label: '입금 상태', name: 'payment_status', type: 'select', value: v.payment_status || '입금 완료', options: ['입금 완료', '일부 입금', '미수'] })}
          ${fieldHtml({ label: '입금일', name: 'paid_date', type: 'date', value: v.paid_date || '' })}
        </div>
        <div id="partialPaidBox" style="display:${v.payment_status === '일부 입금' ? 'block' : 'none'};background:#FFF8E6;border:1px solid #F5DF9A;border-radius:12px;padding:10px 12px;margin-bottom:12px">
          ${fieldHtml({ label: '입금한 금액(원)', name: 'paid_amount', type: 'number', value: v.payment_status === '일부 입금' ? parsePaidAmount(v) : '', placeholder: '예: 100000', step: '1' })}
          <div id="partialRemText" style="font-size:12.5px;font-weight:700;color:#B45309;margin-top:4px"></div>
        </div>
        ${fieldHtml({ label: '메모 (참고사항)', name: 'memo', type: 'textarea', rows: 3, value: stripPaidTag(v.memo || ''), placeholder: '엔터로 줄바꿈해서 여러 줄로 입력할 수 있어요' })}
      </form>`;

    const stmtBtn = id ? `<button type="button" class="btn-secondary" data-act="open-statement" data-id="${id}">📄 명세서</button>` : '';
    openSheet({
      title: id ? '매출 수정' : '매출 등록',
      body,
      foot: `<div class="sheet-actions">${stmtBtn}<button type="button" class="btn-secondary" data-act="close-sheet">닫기</button><button class="btn-primary" type="submit" form="saleForm">${id ? '수정 저장' : '매출 저장'}</button></div>${id ? `<button type="button" class="danger-btn" data-act="del-sale" data-id="${id}">삭제</button>` : ''}`,
      onMount: (wrap) => {
        const listEl = wrap.querySelector('#saleItemsList');
        const recentBox = wrap.querySelector('#recentItemsBox');
        let updatePartialUi = () => {};
        const syncSummary = () => {
          const { summary, quantity, total } = summarizeItems(lineItems);
          const fAmt = wrap.querySelector('#f_amount');
          const fSum = wrap.querySelector('#f_summary');
          const fQty = wrap.querySelector('#f_quantity');
          if (fAmt && total > 0) fAmt.value = String(total);
          if (fSum && summary) fSum.value = summary;
          if (fQty && quantity) fQty.value = quantity;
          updatePartialUi();
        };
        const getRecentAccountData = (aid) => {
          if (!aid) return { latestSale: null, items: [] };
          const accObj = S.accounts.find((a) => a.id === aid);
          const accName = accObj ? accObj.name : '';
          const hist = realSales()
            .filter((x) => x.id !== id && (x.account_id === aid || (accName && x.account_name === accName)))
            .sort((a, b) => String(b.sale_date || b.created_at || '').localeCompare(String(a.sale_date || a.created_at || '')));
          const seen = new Set();
          const uniqueItems = [];
          let latestSale = null;
          hist.forEach((sale) => {
            const parsed = parseSaleItems(sale).filter((it) => (it.name || '').trim() || Number(it.amount) > 0);
            if (!latestSale && parsed.length) latestSale = { sale, items: parsed };
            parsed.forEach((it) => {
              const nm = (it.name || '').trim();
              const sp = (it.spec || '').trim();
              const key = `${nm}|${sp}`.toLowerCase();
              if (!nm || seen.has(key)) return;
              seen.add(key);
              const q = it.qty !== '' && it.qty != null ? Number(it.qty) : 1;
              const up = Number(it.unitPrice || 0);
              const amt = Number(it.amount || 0);
              const effUp = up > 0 ? up : (q > 0 && amt > 0 ? Math.round(amt / q) : 0);
              uniqueItems.push({
                name: nm,
                spec: sp,
                qty: q > 0 ? q : 1,
                unitPrice: effUp,
                amount: amt > 0 ? amt : Math.round((q > 0 ? q : 1) * effUp),
                note: (it.note || '').trim(),
                saleDate: sale.sale_date || '',
              });
            });
          });
          return { latestSale, items: uniqueItems.slice(0, 12) };
        };
        const renderRecentItems = (aid) => {
          if (!recentBox) return;
          const { latestSale, items } = getRecentAccountData(aid);
          if (!items.length) {
            recentBox.style.display = 'none';
            recentBox.innerHTML = '';
            return;
          }
          recentBox.style.display = 'block';
          recentBox.innerHTML = `
            <div class="recent-items-head">
              <span>최근 거래 품목 <small>(누르면 자동 입력)</small></span>
              ${latestSale && latestSale.items.length ? `<button type="button" class="recent-all-btn" id="fillLatestSaleBtn">직전 거래 불러오기</button>` : ''}
            </div>
            <div class="recent-chips">
              ${items.map((it, i) => {
                const sub = [it.spec, it.unitPrice > 0 ? `${won(it.unitPrice)}원` : (it.amount > 0 ? `${won(it.amount)}원` : '')].filter(Boolean).join(' · ');
                return `<button type="button" class="recent-chip" data-ridx="${i}">
                  <span class="rc-name">+ ${esc(it.name)}</span>
                  ${sub ? `<span class="rc-sub">${esc(sub)}</span>` : ''}
                </button>`;
              }).join('')}
            </div>`;
          const applyItems = (arr, replaceAll = false) => {
            if (replaceAll) {
              lineItems = arr.map((it) => ({
                name: it.name || '',
                spec: it.spec || '',
                qty: it.qty !== '' && it.qty != null ? it.qty : 1,
                unitPrice: it.unitPrice || '',
                amount: it.amount || '',
                note: it.note || '',
              }));
            } else {
              arr.forEach((it) => {
                const rowObj = {
                  name: it.name || '',
                  spec: it.spec || '',
                  qty: it.qty !== '' && it.qty != null ? it.qty : 1,
                  unitPrice: it.unitPrice || '',
                  amount: it.amount || '',
                  note: it.note || '',
                };
                const isFirstEmpty = lineItems.length === 1 && !(lineItems[0].name || '').trim() && !(Number(lineItems[0].amount) > 0);
                if (isFirstEmpty) lineItems[0] = rowObj;
                else lineItems.push(rowObj);
              });
            }
            listEl.innerHTML = renderItemRows();
            bindList();
            syncSummary();
          };
          recentBox.querySelectorAll('.recent-chip').forEach((chip) => {
            chip.addEventListener('click', () => {
              const it = items[Number(chip.dataset.ridx)];
              if (!it) return;
              applyItems([it], false);
              toast(`${it.name} 추가했어요`);
            });
          });
          const fillBtn = recentBox.querySelector('#fillLatestSaleBtn');
          if (fillBtn && latestSale) {
            fillBtn.addEventListener('click', () => {
              applyItems(latestSale.items, true);
              toast(`${shortDate(latestSale.sale.sale_date)} 거래 품목 불러왔어요`);
            });
          }
        };
        bindAccountPicker(wrap, (pickedId) => renderRecentItems(pickedId));
        renderRecentItems(accId);
        const bindList = () => {
          listEl.querySelectorAll('.item-card').forEach((card) => {
            const idx = Number(card.dataset.idx);
            card.querySelectorAll('input').forEach((inp) => {
              inp.addEventListener('input', () => {
                const k = inp.dataset.k;
                lineItems[idx][k] = inp.value;
                if (k === 'qty' || k === 'unitPrice') {
                  const q = Number(lineItems[idx].qty);
                  const up = Number(lineItems[idx].unitPrice);
                  if (!Number.isNaN(q) && !Number.isNaN(up) && lineItems[idx].unitPrice !== '') {
                    const calc = Math.round(q * up);
                    lineItems[idx].amount = calc;
                    const amtEl = card.querySelector('input[data-k="amount"]');
                    if (amtEl) amtEl.value = String(calc);
                  }
                }
                syncSummary();
              });
            });
            const delBtn = card.querySelector('.item-del');
            if (delBtn) {
              delBtn.addEventListener('click', () => {
                lineItems.splice(idx, 1);
                listEl.innerHTML = renderItemRows();
                bindList();
                syncSummary();
              });
            }
          });
        };
        bindList();
        wrap.querySelector('#addSaleItemBtn').addEventListener('click', () => {
          lineItems.push({ name: '', spec: '', qty: 1, unitPrice: '', amount: '', note: '' });
          listEl.innerHTML = renderItemRows();
          bindList();
        });

        const statusSel = wrap.querySelector('#f_payment_status');
        const partialBox = wrap.querySelector('#partialPaidBox');
        const paidAmtInp = wrap.querySelector('#f_paid_amount');
        const remText = wrap.querySelector('#partialRemText');
        updatePartialUi = () => {
          if (!statusSel || !partialBox) return;
          const isPart = statusSel.value === '일부 입금';
          partialBox.style.display = isPart ? 'block' : 'none';
          if (isPart && remText) {
            const amtElMain = wrap.querySelector('#f_amount');
            const totalVal = Math.max(0, Math.round(Number((amtElMain && amtElMain.value) || 0)));
            const paidVal = Math.max(0, Math.round(Number((paidAmtInp && paidAmtInp.value) || 0)));
            const remVal = Math.max(0, totalVal - paidVal);
            remText.textContent = totalVal > 0 ? `남은 미수금: ${won(remVal)}원 (총 ${won(totalVal)}원 중 ${won(Math.min(paidVal, totalVal))}원 입금)` : '총 금액을 먼저 입력해 주세요';
          }
        };
        if (statusSel) statusSel.addEventListener('change', updatePartialUi);
        if (paidAmtInp) paidAmtInp.addEventListener('input', updatePartialUi);
        const fAmtMain = wrap.querySelector('#f_amount');
        if (fAmtMain) fAmtMain.addEventListener('input', updatePartialUi);
        updatePartialUi();

        wrap.querySelector('#saleForm').addEventListener('submit', async (e) => {
          e.preventDefault();
          const fd = new FormData(e.target);
          const aid = fd.get('account_id') || null;
          const acc = S.accounts.find((x) => x.id === aid);
          const totalAmt = fd.get('amount') ? Math.round(Number(fd.get('amount'))) : 0;
          let status = fd.get('payment_status') || '입금 완료';
          let paidAmt = fd.get('paid_amount') !== '' && fd.get('paid_amount') != null ? Math.max(0, Math.round(Number(fd.get('paid_amount')))) : 0;
          if (status === '일부 입금') {
            if (paidAmt <= 0) status = '미수';
            else if (totalAmt > 0 && paidAmt >= totalAmt) {
              status = '입금 완료';
              paidAmt = totalAmt;
            }
          }
          const cleanItems = lineItems
            .filter((it) => (it.name || '').trim() || Number(it.amount) > 0)
            .map((it) => ({
              name: (it.name || '').trim(),
              spec: (it.spec || '').trim(),
              qty: it.qty !== '' ? Number(it.qty) : 1,
              unitPrice: it.unitPrice !== '' ? Number(it.unitPrice) : 0,
              amount: it.amount !== '' ? Number(it.amount) : 0,
              note: (it.note || '').trim(),
            }));
          const sumInfo = summarizeItems(cleanItems);
          const finalAmt = fd.get('amount') ? Number(fd.get('amount')) : (sumInfo.total || null);
          const row = {
            account_id: aid,
            account_name: acc ? acc.name : v.account_name || null,
            summary: (fd.get('summary') || '').trim() || sumInfo.summary || null,
            amount: finalAmt,
            quantity: (fd.get('quantity') || '').trim() || sumInfo.quantity || null,
            sale_date: fd.get('sale_date') || null,
            payment_method: fd.get('payment_method') || null,
            payment_status: status,
            paid_date: status === '입금 완료' || status === '일부 입금' ? fd.get('paid_date') || fd.get('sale_date') || todayISO() : null,
            items: cleanItems.length ? JSON.stringify(cleanItems) : (v.items || null),
            memo: withPaidTag(fd.get('memo'), status, paidAmt),
          };
          try {
            if (id) await patchSale(id, row);
            else await createRow('sales', row);
            await loadAll();
            closeSheet();
            render();
            toast('매출을 저장했어요');
          } catch (err) {
            toast('저장 실패: ' + err.message);
          }
        });
      },
    });
  }

  /* ----- 지출(매입대금) 폼 ----- */
  function openExpenseForm({ id } = {}) {
    const s = id ? S.sales.find((x) => x.id === id) : null;
    const v = s || {};
    const body = `
      <form id="expenseForm">
        ${fieldHtml({ label: '매입처', name: 'account_name', value: v.account_name || '', placeholder: '예) 청양농협, 고추방앗간' })}
        ${fieldHtml({ label: '품목·내역', name: 'summary', value: v.summary || '', placeholder: '예) 건고추 매입대금' })}
        <div class="field-row">
          ${fieldHtml({ label: '매입 금액(원)', name: 'amount', type: 'number', value: v.amount != null ? v.amount : '', required: true, placeholder: '0', step: '1' })}
          ${fieldHtml({ label: '수량', name: 'quantity', value: v.quantity || '', placeholder: '예) 10포대' })}
        </div>
        <div class="field-row">
          ${fieldHtml({ label: '지출일', name: 'sale_date', type: 'date', value: v.sale_date || todayISO() })}
          ${fieldHtml({ label: '결제 방법', name: 'payment_method', type: 'select', value: v.payment_method || '계좌이체', options: [{ value: '', label: '미지정' }, '계좌이체', '카드', '현금'] })}
        </div>
        ${fieldHtml({ label: '메모', name: 'memo', type: 'textarea', value: v.memo || '', placeholder: '매입 단가, 참고사항' })}
      </form>`;
    openSheet({
      title: id ? '지출 수정' : '지출(매입대금) 등록',
      body,
      foot: `<div class="sheet-actions"><button type="button" class="btn-secondary" data-act="close-sheet">닫기</button><button class="btn-primary" type="submit" form="expenseForm">${id ? '수정 저장' : '지출 저장'}</button></div>${id ? `<button type="button" class="danger-btn" data-act="del-expense" data-id="${id}">삭제</button>` : ''}`,
      onMount: (wrap) => {
        wrap.querySelector('#expenseForm').addEventListener('submit', async (e) => {
          e.preventDefault();
          const fd = new FormData(e.target);
          const amt = fd.get('amount') ? Number(fd.get('amount')) : null;
          if (!amt || amt <= 0) return toast('매입 금액을 입력해 주세요');
          const row = {
            account_id: null,
            account_name: (fd.get('account_name') || '').trim() || '물건 매입',
            summary: (fd.get('summary') || '').trim() || '매입대금',
            amount: amt,
            quantity: (fd.get('quantity') || '').trim() || null,
            sale_date: fd.get('sale_date') || todayISO(),
            payment_method: fd.get('payment_method') || null,
            payment_status: '지출',
            paid_date: fd.get('sale_date') || todayISO(),
            memo: (fd.get('memo') || '').trim() || null,
          };
          try {
            if (id) await patchSale(id, row);
            else await createRow('sales', row);
            await loadAll();
            closeSheet();
            render();
            toast('지출을 저장했어요');
          } catch (err) {
            toast('저장 실패: ' + err.message);
          }
        });
      },
    });
  }

  /* ----- 계약 폼 ----- */
  function openContractForm({ id } = {}) {
    const c = id ? S.contracts.find((x) => x.id === id) : null;
    const v = c || {};
    const body = `
      <form id="contractForm">
        ${fieldHtml({ label: '영업처', name: 'account_id', type: 'select', value: v.account_id || '', options: accountOptions(v.account_id) })}
        ${fieldHtml({ label: '계약명', name: 'contract_name', value: v.contract_name || '', placeholder: '예) 숙주·콩나물 월 납품' })}
        <div class="field-row">
          ${fieldHtml({ label: '계약 금액(원)', name: 'contract_amount', type: 'number', value: v.contract_amount != null ? v.contract_amount : '', step: '1' })}
          ${fieldHtml({ label: '계약 상태', name: 'contract_status', type: 'select', value: v.contract_status || '진행 중', options: ['진행 중', '완료', '중단'] })}
        </div>
        <div class="field-row">
          ${fieldHtml({ label: '계약일', name: 'contract_date', type: 'date', value: v.contract_date || todayISO() })}
          ${fieldHtml({ label: '납품 주기', name: 'delivery_cycle', value: v.delivery_cycle || '', placeholder: '예) 월 1회' })}
        </div>
        ${fieldHtml({ label: '계약 기간', name: 'contract_period', value: v.contract_period || '', placeholder: '예) 2026.12 ~ 2027.11' })}
        ${fieldHtml({ label: '계약 품목', name: 'contract_items', value: v.contract_items || '', placeholder: '예) 숙주 1박스 / 콩나물 1박스' })}
        ${fieldHtml({ label: '메모', name: 'memo', value: v.memo || '' })}
      </form>`;
    openSheet({
      title: id ? '계약 수정' : '계약 등록',
      body,
      foot: `<div class="sheet-actions"><button type="button" class="btn-secondary" data-act="close-sheet">닫기</button><button class="btn-primary" type="submit" form="contractForm">${id ? '수정 저장' : '계약 저장'}</button></div>${id ? `<button type="button" class="danger-btn" data-act="del-contract" data-id="${id}">삭제</button>` : ''}`,
      onMount: (wrap) => {
        wrap.querySelector('#contractForm').addEventListener('submit', async (e) => {
          e.preventDefault();
          const fd = new FormData(e.target);
          const aid = fd.get('account_id') || null;
          const acc = S.accounts.find((x) => x.id === aid);
          const row = {
            account_id: aid,
            account_name: acc ? acc.name : null,
            contract_name: fd.get('contract_name') || null,
            contract_amount: fd.get('contract_amount') ? Number(fd.get('contract_amount')) : null,
            contract_status: fd.get('contract_status') || null,
            contract_date: fd.get('contract_date') || null,
            delivery_cycle: fd.get('delivery_cycle') || null,
            contract_period: fd.get('contract_period') || null,
            contract_items: fd.get('contract_items') || null,
            memo: fd.get('memo') || null,
          };
          try {
            if (id) await rest(`/contracts?id=eq.${enc(id)}`, { method: 'PATCH', body: row });
            else await createRow('contracts', row);
            await loadAll();
            closeSheet();
            render();
            toast('계약을 저장했어요');
          } catch (err) {
            toast('저장 실패: ' + err.message);
          }
        });
      },
    });
  }

  /* ----- 거래명세서 미리보기 · 출력 · 이미지 저장 ----- */
  function openStatement(id) {
    const s = S.sales.find((x) => x.id === id);
    if (!s) return;
    const acc = S.accounts.find((a) => a.id === s.account_id) || {};
    const items = parseSaleItems(s).filter((it) => (it.name || '').trim() || Number(it.amount) > 0);
    const todayAmt = Number(s.amount) || items.reduce((sum, it) => sum + (Number(it.amount) || 0), 0);
    const prevUnpaidDefault = s.account_id
      ? unpaidSales().filter((x) => x.account_id === s.account_id && x.id !== s.id).reduce((sum, x) => sum + saleRemaining(x), 0)
      : 0;
    const state = {
      mode: 'both',
      bizNo: getAccountBizNo(acc),
      custName: acc.name || s.account_name || '',
      custCeo: acc.ceo_name || '',
      custAddr: acc.address || '',
      date: s.sale_date || todayISO(),
      prevUnpaid: prevUnpaidDefault,
      todayPaid: parsePaidAmount(s),
      memo: stripPaidTag(s.memo || ''),
    };

    const buildSlipHtml = (color, label) => {
      const totalSum = Number(state.prevUnpaid || 0) + todayAmt;
      const totalUnpaid = totalSum - Number(state.todayPaid || 0);
      const rowsHtml = Array.from({ length: Math.max(15, items.length) }, (_, i) => {
        const it = items[i];
        return `<tr>
          <td class="ctr">${i + 1}</td>
          <td>${it ? esc(it.name) : ''}</td>
          <td class="ctr">${it ? esc(it.spec) : ''}</td>
          <td class="num">${it && it.qty !== '' ? won(it.qty) : ''}</td>
          <td class="num">${it && it.unitPrice !== '' && Number(it.unitPrice) > 0 ? won(it.unitPrice) : ''}</td>
          <td class="num">${it && it.amount !== '' && Number(it.amount) > 0 ? won(it.amount) : ''}</td>
          ${i === 0 ? `<td rowspan="${Math.max(15, items.length) + 3}" style="vertical-align:top;padding:6px;white-space:pre-wrap;word-break:break-word;line-height:1.35">${esc(state.memo)}</td>` : ''}
        </tr>`;
      }).join('');
      return `
        <div class="stmt-slip ${color}">
          <div class="stmt-title"><b>거래명세서</b><span>(${label})</span></div>
          <table class="stmt-tbl" style="border-bottom:0">
            <colgroup>
              <col style="width:28px"><col style="width:68px"><col><col style="width:28px"><col style="width:68px"><col>
            </colgroup>
            <tr>
              <td class="lbl" rowspan="4" style="line-height:1.3">공<br>급<br>자</td>
              <td class="lbl">사업자번호</td><td>${esc(SUP.bizNo || '')}</td>
              <td class="lbl" rowspan="4" style="line-height:1.15">공<br>급<br>받<br>는<br>자</td>
              <td class="lbl">사업자번호</td><td>${esc(state.bizNo)}</td>
            </tr>
            <tr>
              <td class="lbl">상 호</td><td>${esc(SUP.name || '')}</td>
              <td class="lbl">상 호</td><td><b>${esc(state.custName)}</b></td>
            </tr>
            <tr>
              <td class="lbl">성 명</td><td>${esc(SUP.ceo || '')}</td>
              <td class="lbl">성 명</td><td>${esc(state.custCeo)}</td>
            </tr>
            <tr>
              <td class="lbl">주 소</td><td style="font-size:10.5px">${esc(SUP.address || '')}</td>
              <td class="lbl">주 소</td><td style="font-size:10.5px">${esc(state.custAddr)}</td>
            </tr>
            <tr>
              <td class="lbl" colspan="2">거래일자-NO</td><td>${esc(state.date)}</td>
              <td class="lbl" colspan="2">담당자</td><td>${esc(SUP.manager || '')}</td>
            </tr>
          </table>
          <table class="stmt-tbl">
            <colgroup>
              <col style="width:30px"><col style="width:155px"><col style="width:58px"><col style="width:42px"><col style="width:68px"><col style="width:75px"><col>
            </colgroup>
            <tr>
              <td class="lbl">순번</td><td class="lbl">품 목</td><td class="lbl">규 격</td><td class="lbl">수 량</td>
              <td class="lbl">단 가</td><td class="lbl">금 액</td><td class="lbl">참고사항</td>
            </tr>
            ${rowsHtml}
            <tr>
              <td class="lbl" colspan="2">전 미 수 금</td><td class="num">${won(state.prevUnpaid)}</td>
              <td class="lbl" colspan="2">금 일 입 금</td><td class="lbl">총 미 수 금</td>
            </tr>
            <tr>
              <td class="lbl" colspan="2">금일매출액</td><td class="num">${money(todayAmt)}</td>
              <td class="num" colspan="2" rowspan="2">${won(state.todayPaid)}원</td>
              <td class="num" rowspan="2"><b>${won(totalUnpaid)}원</b></td>
            </tr>
            <tr>
              <td class="lbl" colspan="2">총 합 계</td><td class="num">${money(totalSum)}</td>
            </tr>
          </table>
          <div class="stmt-bank">입금계좌 : ${esc(SUP.bank || '')}</div>
        </div>`;
    };

    const buildPageHtml = () => {
      if (state.mode === 'blue') return `<div class="stmt-page">${buildSlipHtml('blue', '공급받는자용')}</div>`;
      if (state.mode === 'red') return `<div class="stmt-page">${buildSlipHtml('red', '공급자용')}</div>`;
      return `<div class="stmt-page">${buildSlipHtml('red', '공급자용')}<div class="stmt-cut"></div>${buildSlipHtml('blue', '공급받는자용')}</div>`;
    };

    const renderStmtBlob = (cb) => {
      const slips = state.mode === 'both'
        ? [{ color: '#c62828', bg: '#fff5f5', label: '공급자용' }, { color: '#1d4ed8', bg: '#f2f6ff', label: '공급받는자용' }]
        : state.mode === 'blue'
          ? [{ color: '#1d4ed8', bg: '#f2f6ff', label: '공급받는자용' }]
          : [{ color: '#c62828', bg: '#fff5f5', label: '공급자용' }];
      const W = 1240;
      const H = slips.length === 2 ? 1754 : 900;
      const canvas = document.createElement('canvas');
      canvas.width = W;
      canvas.height = H;
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, W, H);

      const drawSlip = (ox, oy, sw, opt) => {
        const sc = opt.color;
        const sbg = opt.bg;
        ctx.fillStyle = sc;
        ctx.font = 'bold 32px "Malgun Gothic", "Apple SD Gothic Neo", sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText('거  래  명  세  서', ox + sw / 2, oy + 22);
        ctx.strokeStyle = sc;
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.moveTo(ox + sw / 2 - 145, oy + 42);
        ctx.lineTo(ox + sw / 2 + 145, oy + 42);
        ctx.moveTo(ox + sw / 2 - 145, oy + 47);
        ctx.lineTo(ox + sw / 2 + 145, oy + 47);
        ctx.stroke();
        ctx.font = 'bold 19px "Malgun Gothic", sans-serif';
        ctx.fillText(`(${opt.label})`, ox + sw / 2, oy + 65);

        const tx = ox;
        const ty = oy + 82;

        const box = (x, y, w, h, text, { fill, align = 'left', color = '#111', bold = false, fontSize = 15 } = {}) => {
          if (fill) { ctx.fillStyle = fill; ctx.fillRect(x, y, w, h); }
          ctx.strokeStyle = sc;
          ctx.lineWidth = 1.2;
          ctx.strokeRect(x, y, w, h);
          if (text !== undefined && text !== null && String(text) !== '') {
            ctx.fillStyle = color;
            ctx.font = `${bold ? 'bold ' : ''}${fontSize}px "Malgun Gothic", sans-serif`;
            ctx.textAlign = align;
            ctx.textBaseline = 'middle';
            const pad = 9;
            const txPos = align === 'center' ? x + w / 2 : align === 'right' ? x + w - pad : x + pad;
            let sTxt = String(text);
            while (sTxt.length > 4 && ctx.measureText(sTxt).width > w - pad * 2) {
              sTxt = sTxt.slice(0, -1);
            }
            if (sTxt !== String(text) && sTxt.length > 1) sTxt = sTxt.slice(0, -1) + '…';
            ctx.fillText(sTxt, txPos, y + h / 2);
          }
        };

        // Top section: independent 50% / 50% split for 공급자 and 공급받는자
        // Each half: 38px (세로제목) | 96px (항목라벨) | remaining (~436px) (값)
        const half = sw / 2;
        const wTag = 38;
        const wLbl = 96;
        const wVal = half - wTag - wLbl;
        const rh = 30;

        const vBox = (x, y, w, h, chars, { fill, color = '#111', bold = true, fontSize = 14, gap = 20 } = {}) => {
          box(x, y, w, h, '', { fill });
          ctx.fillStyle = color;
          ctx.font = `${bold ? 'bold ' : ''}${fontSize}px "Malgun Gothic", sans-serif`;
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          const totalH = (chars.length - 1) * gap;
          const startY = y + h / 2 - totalH / 2;
          chars.forEach((ch, idx) => ctx.fillText(ch, x + w / 2, startY + idx * gap));
        };

        // 공급자 (left half)
        vBox(tx, ty, wTag, rh * 4, ['공', '급', '자'], { fill: sbg, color: sc, fontSize: 15, gap: 24 });
        box(tx + wTag, ty, wLbl, rh, '사업자번호', { fill: sbg, align: 'center', color: sc, bold: true, fontSize: 15 });
        box(tx + wTag + wLbl, ty, wVal, rh, SUP.bizNo || '', { fontSize: 17 });
        box(tx + wTag, ty + rh, wLbl, rh, '상  호', { fill: sbg, align: 'center', color: sc, bold: true, fontSize: 15 });
        box(tx + wTag + wLbl, ty + rh, wVal, rh, SUP.name || '', { fontSize: 17, bold: true });
        box(tx + wTag, ty + rh * 2, wLbl, rh, '성  명', { fill: sbg, align: 'center', color: sc, bold: true, fontSize: 15 });
        box(tx + wTag + wLbl, ty + rh * 2, wVal, rh, SUP.ceo || '', { fontSize: 17 });
        box(tx + wTag, ty + rh * 3, wLbl, rh, '주  소', { fill: sbg, align: 'center', color: sc, bold: true, fontSize: 15 });
        box(tx + wTag + wLbl, ty + rh * 3, wVal, rh, SUP.address || '', { fontSize: 15 });

        // 공급받는자 (right half)
        const rx = tx + half;
        vBox(rx, ty, wTag, rh * 4, ['공', '급', '받', '는', '자'], { fill: sbg, color: sc, fontSize: 14, gap: 19 });
        box(rx + wTag, ty, wLbl, rh, '사업자번호', { fill: sbg, align: 'center', color: sc, bold: true, fontSize: 15 });
        box(rx + wTag + wLbl, ty, wVal, rh, state.bizNo, { fontSize: 17 });
        box(rx + wTag, ty + rh, wLbl, rh, '상  호', { fill: sbg, align: 'center', color: sc, bold: true, fontSize: 15 });
        box(rx + wTag + wLbl, ty + rh, wVal, rh, state.custName, { fontSize: 17, bold: true });
        box(rx + wTag, ty + rh * 2, wLbl, rh, '성  명', { fill: sbg, align: 'center', color: sc, bold: true, fontSize: 15 });
        box(rx + wTag + wLbl, ty + rh * 2, wVal, rh, state.custCeo, { fontSize: 17 });
        box(rx + wTag, ty + rh * 3, wLbl, rh, '주  소', { fill: sbg, align: 'center', color: sc, bold: true, fontSize: 15 });
        box(rx + wTag + wLbl, ty + rh * 3, wVal, rh, state.custAddr, { fontSize: 15 });

        // Date / Manager row (same 50% / 50% split)
        const y5 = ty + rh * 4;
        box(tx, y5, wTag + wLbl, rh, '거래일자-NO', { fill: sbg, align: 'center', color: sc, bold: true, fontSize: 15 });
        box(tx + wTag + wLbl, y5, wVal, rh, state.date, { fontSize: 17 });
        box(rx, y5, wTag + wLbl, rh, '담당자', { fill: sbg, align: 'center', color: sc, bold: true, fontSize: 15 });
        box(rx + wTag + wLbl, y5, wVal, rh, SUP.manager || '', { fontSize: 17 });

        // Items table (7 columns, no 비고): 순번 | 품목 | 규격 | 수량 | 단가 | 금액 | 참고사항
        const cols = [52, 278, 108, 76, 134, 152, 200]; // sum = 1000
        const scale = sw / 1000;
        const cw = cols.map((c) => c * scale);
        const cx = [tx];
        for (let i = 0; i < cw.length; i++) cx.push(cx[i] + cw[i]);

        const cell = (c0, c1, y, h, text, opts = {}) => box(cx[c0], y, cx[c1] - cx[c0], h, text, opts);

        const y6 = y5 + rh;
        const hdrs = ['순번', '품  목', '규  격', '수  량', '단  가', '금  액', '참 고 사 항'];
        hdrs.forEach((hTxt, i) => cell(i, i + 1, y6, rh, hTxt, { fill: sbg, align: 'center', color: sc, bold: true, fontSize: 17 }));

        const irh = 27;
        const rowCnt = Math.max(15, items.length);
        const y7 = y6 + rh;
        for (let i = 0; i < rowCnt; i++) {
          const ry = y7 + i * irh;
          const it = items[i];
          cell(0, 1, ry, irh, String(i + 1), { align: 'center', color: sc, fontSize: 16 });
          cell(1, 2, ry, irh, it ? it.name : '', { fontSize: 16 });
          cell(2, 3, ry, irh, it ? it.spec : '', { align: 'center', fontSize: 16 });
          cell(3, 4, ry, irh, it && it.qty !== '' ? won(it.qty) : '', { align: 'right', fontSize: 16 });
          cell(4, 5, ry, irh, it && Number(it.unitPrice) > 0 ? won(it.unitPrice) : '', { align: 'right', fontSize: 16 });
          cell(5, 6, ry, irh, it && Number(it.amount) > 0 ? won(it.amount) : '', { align: 'right', fontSize: 16 });
        }
        // 참고사항 column spanning item rows + 3 summary rows (multiline + wrap)
        const drawMemoBox = (x, y, w, h, text, { color = '#111', fontSize = 15 } = {}) => {
          ctx.strokeStyle = sc;
          ctx.lineWidth = 1.2;
          ctx.strokeRect(x, y, w, h);
          const raw = String(text || '');
          if (!raw) return;
          ctx.fillStyle = color;
          ctx.font = `${fontSize}px "Malgun Gothic", sans-serif`;
          ctx.textAlign = 'left';
          ctx.textBaseline = 'top';
          const padX = 9;
          const padY = 10;
          const maxW = w - padX * 2;
          const lineH = Math.round(fontSize * 1.4);
          const lines = [];
          raw.split(/\r?\n/).forEach((para) => {
            if (!para) {
              lines.push('');
              return;
            }
            let cur = '';
            for (const ch of para) {
              const next = cur + ch;
              if (cur && ctx.measureText(next).width > maxW) {
                lines.push(cur);
                cur = ch;
              } else {
                cur = next;
              }
            }
            if (cur) lines.push(cur);
          });
          const maxLines = Math.max(1, Math.floor((h - padY * 2) / lineH));
          const drawLines = lines.slice(0, maxLines);
          if (lines.length > maxLines) {
            let last = drawLines[drawLines.length - 1];
            while (last.length > 1 && ctx.measureText(last + '…').width > maxW) {
              last = last.slice(0, -1);
            }
            drawLines[drawLines.length - 1] = last + '…';
          }
          drawLines.forEach((ln, idx) => {
            if (ln) ctx.fillText(ln, x + padX, y + padY + idx * lineH);
          });
        };
        drawMemoBox(cx[6], y7, cx[7] - cx[6], irh * rowCnt + rh * 3, state.memo || '', { fontSize: 15 });

        // Summary 3 rows (no 인수자): 전미수금/금일매출액/총합계 | 금액 | 금일입금 | 총미수금
        const ys = y7 + irh * rowCnt;
        const totalSum = Number(state.prevUnpaid || 0) + todayAmt;
        const totalUnpaid = totalSum - Number(state.todayPaid || 0);
        cell(0, 2, ys, rh, '전 미 수 금', { fill: sbg, align: 'center', color: sc, bold: true, fontSize: 16 });
        cell(2, 3, ys, rh, won(state.prevUnpaid), { align: 'right', fontSize: 16 });
        cell(3, 5, ys, rh, '금 일 입 금', { fill: sbg, align: 'center', color: sc, bold: true, fontSize: 16 });
        cell(5, 6, ys, rh, '총 미 수 금', { fill: sbg, align: 'center', color: sc, bold: true, fontSize: 16 });

        cell(0, 2, ys + rh, rh, '금일매출액', { fill: sbg, align: 'center', color: sc, bold: true, fontSize: 16 });
        cell(2, 3, ys + rh, rh, money(todayAmt), { align: 'right', bold: true, fontSize: 16 });
        cell(0, 2, ys + rh * 2, rh, '총  합  계', { fill: sbg, align: 'center', color: sc, bold: true, fontSize: 16 });
        cell(2, 3, ys + rh * 2, rh, money(totalSum), { align: 'right', bold: true, fontSize: 16 });

        cell(3, 5, ys + rh, rh * 2, `${won(state.todayPaid)}원`, { align: 'right', fontSize: 17 });
        cell(5, 6, ys + rh, rh * 2, `${won(totalUnpaid)}원`, { align: 'right', bold: true, fontSize: 17 });

        ctx.strokeStyle = sc;
        ctx.lineWidth = 2.5;
        ctx.strokeRect(tx, ty, sw, (ys + rh * 3) - ty);

        ctx.fillStyle = '#111';
        ctx.font = 'bold 25px "Malgun Gothic", sans-serif';
        ctx.textAlign = 'center';
        ctx.fillText(`입금계좌 : ${SUP.bank || ''}`, ox + sw / 2, ys + rh * 3 + 30);
      };

      const padX = 50;
      const sw = W - padX * 2;
      if (slips.length === 2) {
        drawSlip(padX, 30, sw, slips[0]);
        ctx.strokeStyle = '#9ca3af';
        ctx.setLineDash([8, 6]);
        ctx.beginPath();
        ctx.moveTo(30, 875);
        ctx.lineTo(W - 30, 875);
        ctx.stroke();
        ctx.setLineDash([]);
        drawSlip(padX, 900, sw, slips[1]);
      } else {
        drawSlip(padX, 30, sw, slips[0]);
      }

      const fn = `${String(SUP.name || APP_TITLE).replace(/[\/:*?"<>|\s]+/g, '_')}_거래명세서_${(state.custName || '거래처').replace(/[\/:*?"<>|\s]+/g, '_')}_${state.date}.png`;
      canvas.toBlob((blob) => {
        if (!blob) return toast('이미지 생성에 실패했어요');
        cb(blob, fn);
      }, 'image/png');
    };

    const drawPngAndDownload = () => {
      renderStmtBlob((blob, fn) => {
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = fn;
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 4000);
        toast('거래명세서 이미지를 저장했어요');
      });
    };

    const copyStmtImage = () => {
      if (!navigator.clipboard || typeof ClipboardItem === 'undefined') {
        toast('이 브라우저는 이미지 복사를 지원하지 않아요. 이미지 저장을 이용해 주세요');
        return;
      }
      renderStmtBlob(async (blob) => {
        try {
          await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
          toast('이미지를 복사했어요! 카톡에 붙여넣기 하세요');
        } catch (err) {
          toast('복사에 실패했어요. 이미지 저장을 이용해 주세요');
        }
      });
    };

    const body = `
      <div class="stmt-opts">
        <div class="stmt-opts-grid">
          <div class="stmt-opt-item"><div class="item-sub-lbl">용도</div>
            <select id="st_mode">
              <option value="both">공급자용 + 공급받는자용 (2매)</option>
              <option value="blue">공급받는자용만</option>
              <option value="red">공급자용만</option>
            </select>
          </div>
          <div class="stmt-opt-item"><div class="item-sub-lbl">받는분 사업자번호</div><input id="st_biz" value="${esc(state.bizNo)}" placeholder="000-00-00000"></div>
          <div class="stmt-opt-item"><div class="item-sub-lbl">전 미수금(원)</div><input id="st_prev" type="number" value="${state.prevUnpaid}"></div>
          <div class="stmt-opt-item"><div class="item-sub-lbl">금일 입금(원)</div><input id="st_paid" type="number" value="${state.todayPaid}"></div>
          <div class="stmt-opt-item stmt-opt-memo"><div class="item-sub-lbl">참고사항</div><textarea id="st_memo" rows="2" placeholder="선택 (엔터로 줄바꿈)">${esc(state.memo)}</textarea></div>
        </div>
      </div>
      <div class="stmt-preview-wrap" id="stmtPreviewWrap">${buildPageHtml()}</div>`;

    openSheet({
      title: '거래명세서 미리보기',
      className: 'sheet-stmt',
      body,
      foot: `<div class="sheet-actions stmt-foot-actions">
        <button type="button" class="btn-secondary" id="stmtPrintBtn">🖨️ 인쇄 / PDF</button>
        <button type="button" class="btn-copy-img" id="stmtCopyBtn">📋 이미지 복사</button>
        <button type="button" class="btn-primary" id="stmtImgBtn">🖼️ 이미지 저장</button>
        <button type="button" class="close-btn stmt-close-inline" data-act="close-sheet">닫기</button>
      </div>`,
      onMount: (wrap) => {
        const previewEl = wrap.querySelector('#stmtPreviewWrap');
        const refresh = () => { previewEl.innerHTML = buildPageHtml(); };
        wrap.querySelector('#st_mode').addEventListener('change', (e) => { state.mode = e.target.value; refresh(); });
        wrap.querySelector('#st_biz').addEventListener('input', (e) => { state.bizNo = e.target.value; refresh(); });
        wrap.querySelector('#st_prev').addEventListener('input', (e) => { state.prevUnpaid = Number(e.target.value) || 0; refresh(); });
        wrap.querySelector('#st_paid').addEventListener('input', (e) => { state.todayPaid = Number(e.target.value) || 0; refresh(); });
        wrap.querySelector('#st_memo').addEventListener('input', (e) => { state.memo = e.target.value; refresh(); });

        wrap.querySelector('#stmtImgBtn').addEventListener('click', drawPngAndDownload);
        wrap.querySelector('#stmtCopyBtn').addEventListener('click', copyStmtImage);
        wrap.querySelector('#stmtPrintBtn').addEventListener('click', () => {
          let pa = document.getElementById('print-area');
          if (!pa) {
            pa = document.createElement('div');
            pa.id = 'print-area';
            document.body.appendChild(pa);
          }
          pa.innerHTML = buildPageHtml();
          window.print();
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
      case 'add-account':
        openAccountForm(null);
        break;
      case 'edit-account':
        openAccountForm(id);
        break;
      case 'delete-account': {
        const acc = S.accounts.find((a) => a.id === id);
        if (!acc) break;
        const n = S.logs.filter((l) => l.account_id === id).length;
        if (!confirm(`"${acc.name}" 영업처를 삭제할까요?${n ? `\n방문 기록 ${n}건도 함께 사라집니다.` : ''}`)) break;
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
      case 'add-sale':
        openSaleForm({ accountId: btn.dataset.account });
        break;
      case 'edit-sale':
        openSaleForm({ id });
        break;
      case 'open-statement':
        if (id) openStatement(id);
        break;
      case 'open-sales-breakdown':
        openSalesBreakdown({ ym: btn.dataset.ym || S.month || currMonth(), mode: btn.dataset.mode || 'sales' });
        break;
      case 'open-account-monthly':
        openAccountMonthlySales(btn.dataset.year);
        break;
      case 'add-expense':
        openExpenseForm({});
        break;
      case 'edit-expense':
        openExpenseForm({ id });
        break;
      case 'add-contract':
        openContractForm({});
        break;
      case 'edit-contract':
        openContractForm({ id });
        break;
      case 'a-view':
        S.aView = btn.dataset.view;
        render();
        break;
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
        const res = $('#home-body');
        if (res) res.innerHTML = homeBodyHtml();
        break;
      }
      case 'clear-cq': {
        S.cQ = '';
        const cqEl = $('#cq');
        if (cqEl) {
          cqEl.value = '';
          const box = cqEl.closest('.search');
          if (box) box.classList.remove('filled');
        }
        const res = $('#clients-results');
        if (res) res.innerHTML = clientsResultsHtml();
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
      case 'sales-view':
        S.salesView = btn.dataset.view;
        render();
        break;
      case 'month':
        S.month = shiftMonth(S.month || currMonth(), Number(btn.dataset.delta));
        render();
        break;
      case 'set-month':
        S.month = btn.dataset.ym;
        render();
        if (S.salesView === 'sales') openSalesBreakdown({ ym: S.month, mode: 'sales' });
        break;
      case 'toggle-paid': {
        const s = S.sales.find((x) => x.id === id);
        if (!s) break;
        const total = Math.max(0, Math.round(Number(s.amount || 0)));
        const curPaid = parsePaidAmount(s);
        const curRem = saleRemaining(s);
        const prevDetailId = S.detailId;
        const prevBreakdown = S.breakdown ? { ...S.breakdown } : null;
        const afterSave = async (msg) => {
          await loadAll();
          render();
          if (prevDetailId && S.accounts.some((a) => a.id === prevDetailId)) openDetail(prevDetailId);
          else if (prevBreakdown) openSalesBreakdown(prevBreakdown);
          else closeSheet();
          toast(msg);
        };
        const body = `
          <div style="background:#F8FAFC;border:1px solid var(--line);border-radius:12px;padding:12px 14px;margin-bottom:12px">
            <div style="font-size:15px;font-weight:800;color:var(--ink)">${esc(s.account_name || '매출')}</div>
            <div style="font-size:12.5px;color:var(--muted);margin-top:2px">${shortDate(s.sale_date)} · ${esc(s.summary || '매출')}</div>
            <div style="display:flex;justify-content:space-between;margin-top:10px;font-size:13.5px">
              <span style="color:var(--muted)">총 금액</span><b>${won(total)}원</b>
            </div>
            <div style="display:flex;justify-content:space-between;margin-top:4px;font-size:13.5px">
              <span style="color:var(--muted)">현재 입금</span><b style="color:var(--green)">${won(curPaid)}원</b>
            </div>
            <div style="display:flex;justify-content:space-between;margin-top:4px;font-size:14px">
              <span style="color:var(--muted)">남은 미수</span><b style="color:${curRem ? 'var(--red)' : 'var(--green)'}">${won(curRem)}원</b>
            </div>
          </div>
          <form id="payForm">
            ${fieldHtml({ label: '이번에 추가로 받은 금액(원)', name: 'add_paid', type: 'number', value: '', placeholder: curRem > 0 ? `예: ${Math.min(100000, curRem)}` : '0', step: '1' })}
            <div id="payPreview" style="font-size:12.5px;font-weight:700;color:#B45309;margin:-4px 0 10px"></div>
            <div style="display:flex;gap:8px;margin-top:6px">
              <button type="submit" class="btn-primary" style="flex:1">일부 입금 반영</button>
              <button type="button" class="btn-secondary" id="payFullBtn" style="flex:1;background:#F2F4F6;color:var(--ink);border:1px solid var(--line)">전액 입금 완료</button>
            </div>
            ${s.payment_status !== '미수' ? `<button type="button" class="danger-btn" id="payResetBtn" style="margin-top:10px">미수(0원 입금)로 되돌리기</button>` : ''}
          </form>
        `;
        openSheet({
          title: '입금 처리',
          body,
          foot: `<button type="button" class="close-btn" style="margin-top:0" data-act="close-sheet">닫기</button>`,
          onMount: (wrap) => {
            const inp = wrap.querySelector('#f_add_paid');
            const prevEl = wrap.querySelector('#payPreview');
            const syncPrev = () => {
              const add = Math.max(0, Math.round(Number((inp && inp.value) || 0)));
              if (!add) { prevEl.textContent = ''; return; }
              const nextPaid = Math.min(total, curPaid + add);
              const nextRem = Math.max(0, total - nextPaid);
              prevEl.textContent = nextRem === 0
                ? `반영 후: 전액 입금 완료 (${won(total)}원)`
                : `반영 후: 누적 입금 ${won(nextPaid)}원 · 남은 미수 ${won(nextRem)}원`;
            };
            if (inp) inp.addEventListener('input', syncPrev);
            wrap.querySelector('#payForm').addEventListener('submit', async (e) => {
              e.preventDefault();
              const add = Math.max(0, Math.round(Number((inp && inp.value) || 0)));
              if (!add) { toast('입금할 금액을 입력해 주세요'); return; }
              const nextPaid = Math.min(total, curPaid + add);
              const nextStatus = nextPaid >= total ? '입금 완료' : '일부 입금';
              try {
                await patchSale(id, {
                  payment_status: nextStatus,
                  paid_date: todayISO(),
                  memo: withPaidTag(s.memo, nextStatus, nextPaid),
                });
                await afterSave(nextStatus === '입금 완료' ? '전액 입금 완료로 처리했어요' : `${won(add)}원 일부 입금 반영했어요 (남은 미수 ${won(total - nextPaid)}원)`);
              } catch (err) {
                toast('변경 실패: ' + err.message);
              }
            });
            wrap.querySelector('#payFullBtn').addEventListener('click', async () => {
              try {
                await patchSale(id, {
                  payment_status: '입금 완료',
                  paid_date: todayISO(),
                  memo: withPaidTag(s.memo, '입금 완료', 0),
                });
                await afterSave('전액 입금 완료로 바꿨어요');
              } catch (err) {
                toast('변경 실패: ' + err.message);
              }
            });
            const resetBtn = wrap.querySelector('#payResetBtn');
            if (resetBtn) {
              resetBtn.addEventListener('click', async () => {
                try {
                  await patchSale(id, {
                    payment_status: '미수',
                    paid_date: null,
                    memo: withPaidTag(s.memo, '미수', 0),
                  });
                  await afterSave('미수(0원 입금)로 되돌렸어요');
                } catch (err) {
                  toast('변경 실패: ' + err.message);
                }
              });
            }
          },
        });
        break;
      }
      case 'del-visit':
      case 'del-sale':
      case 'del-expense':
      case 'del-contract': {
        const table = act === 'del-visit' ? 'visit_logs' : act === 'del-contract' ? 'contracts' : 'sales';
        const label = act === 'del-visit' ? '방문 기록' : act === 'del-sale' ? '매출' : act === 'del-expense' ? '지출' : '계약';
        if (!confirm(`${label}을 삭제할까요?`)) break;
        const prev = S.detailId;
        try {
          await deleteRow(table, id);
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
    S.month = currMonth();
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
