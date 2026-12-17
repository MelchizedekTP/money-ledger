/* Google sign-in (full-page OAuth redirect) and the Google Sheets "database".
   The spreadsheet holds one tab per table (transactions: one tab per month, e.g. "2026-12"). Row 1 is the header; every row below is a record.
   Money is stored in rupees (e.g. 1234.5) so the sheet is readable; the app works in paise. */
(function (root) {
  'use strict';
  const L = root.Ledger;
  const CFG = root.LEDGER_CONFIG || {};

  /* ---------------------------------------------------------------- schema */
  const SCHEMA = {
    people: ['id', 'name', 'relation', 'color', 'created_at'],
    accounts: ['id', 'person_id', 'name', 'type', 'opening_balance', 'institution', 'last4', 'color', 'notes',
      'include_in_total', 'is_archived', 'created_by', 'created_at'],
    categories: ['id', 'name', 'type', 'parent_id', 'color'],
    transactions: ['id', 'date', 'time', 'amount', 'type', 'account_id', 'to_account_id', 'category_id', 'description',
      'payment_method', 'tags', 'created_by', 'created_at', 'updated_at', 'notes'],
    budgets: ['id', 'category_id', 'person_id', 'month', 'amount_limit', 'category_ids'],
    cash_counts: ['id', 'account_id', 'counted_on', 'total', 'book_balance', 'note', 'adjustment_txn_id', 'created_at'],
    cash_count_items: ['count_id', 'kind', 'denomination', 'quantity'],
  };
  const TABLES = Object.keys(SCHEMA);
  // columns older sheets may lack; budgets.category_ids and transactions.notes are added to the sheet on the next save
  const OPTIONAL_COLS = { accounts: ['created_by'], budgets: ['category_ids'], transactions: ['notes'] };
  const INT = new Set(['id', 'person_id', 'parent_id', 'account_id', 'to_account_id', 'category_id', 'adjustment_txn_id',
    'count_id', 'quantity']);
  const MONEY = new Set(['opening_balance', 'amount', 'amount_limit', 'total', 'book_balance', 'denomination']);
  const BOOL = new Set(['include_in_total', 'is_archived']);
  const DATE = new Set(['date', 'counted_on']);
  const keyOf = (table, r) => table === 'cash_count_items' ? r.count_id + '|' + r.kind + '|' + r.denomination : r.id;

  /* ---------------------------------------------------------------- auth */
  const SCOPES = 'https://www.googleapis.com/auth/spreadsheets email';
  let token = null, tokenExp = 0;
  const auth = { email: '' };
  const authError = () => Object.assign(new Error('session_expired'), { auth: true });
  const redirectUri = () => location.origin + location.pathname;

  function loadToken() {
    try {
      const s = JSON.parse(localStorage.getItem('ml_tok') || 'null');
      if (s && s.exp > Date.now() + 60000) { token = s.t; tokenExp = s.exp; auth.email = s.email || ''; }
    } catch (e) { /* storage unavailable */ }
    return !!token;
  }
  function saveToken() {
    try { localStorage.setItem('ml_tok', JSON.stringify({ t: token, exp: tokenExp, email: auth.email })); } catch (e) { /* ignore */ }
  }
  function signIn(prompt) {
    const st = Math.random().toString(36).slice(2) + Date.now().toString(36);
    try {
      sessionStorage.setItem('ml_oauthState', st);
      sessionStorage.setItem('ml_returnTo', location.hash || '#/');
    } catch (e) { /* ignore */ }
    const p = new URLSearchParams({ client_id: CFG.CLIENT_ID, redirect_uri: redirectUri(), response_type: 'token',
      scope: SCOPES, include_granted_scopes: 'true', state: st });
    if (prompt) p.set('prompt', prompt);
    else if (auth.email) p.set('login_hint', auth.email);
    location.href = 'https://accounts.google.com/o/oauth2/v2/auth?' + p;
  }
  /* null, {ok:true} or {error}. Restores the page the person was on before signing in. */
  function readRedirectToken() {
    if (!/(^|[#&])(access_token|error)=/.test(location.hash)) return null;
    const p = new URLSearchParams(location.hash.slice(1));
    let st = null, back = '#/';
    try {
      st = sessionStorage.getItem('ml_oauthState'); sessionStorage.removeItem('ml_oauthState');
      back = sessionStorage.getItem('ml_returnTo') || '#/'; sessionStorage.removeItem('ml_returnTo');
    } catch (e) { /* ignore */ }
    if (/access_token|error=/.test(back)) back = '#/';
    history.replaceState(null, '', location.pathname + location.search + back);
    if (p.get('error')) return { error: p.get('error') };
    if (!st || p.get('state') !== st) return { error: 'state_mismatch' };
    token = p.get('access_token');
    tokenExp = Date.now() + ((+p.get('expires_in') || 3600) - 60) * 1000;
    saveToken();
    return { ok: true };
  }
  function signOut() {
    if (token) {
      try { fetch('https://oauth2.googleapis.com/revoke?token=' + encodeURIComponent(token), { method: 'POST', mode: 'no-cors', keepalive: true }); } catch (e) { /* ignore */ }
    }
    token = null; tokenExp = 0; auth.email = '';
    try { localStorage.removeItem('ml_tok'); } catch (e) { /* ignore */ }
  }
  async function fetchEmail() {
    try {
      const u = await api('https://www.googleapis.com/oauth2/v3/userinfo');
      auth.email = u.email || ''; saveToken();
    } catch (e) { /* email is only for display and "added by" */ }
    return auth.email;
  }
  const hasToken = () => !!token && Date.now() < tokenExp;

  /* ---------------------------------------------------------------- Sheets API */
  const base = () => (CFG.API_BASE || 'https://sheets.googleapis.com/v4/spreadsheets/') + CFG.SHEET_ID;
  async function api(path, opts) {
    const o = opts || {};
    if (!hasToken()) throw authError();
    const res = await fetch(path.startsWith('http') ? path : base() + path, {
      method: o.method || 'GET',
      headers: Object.assign({ Authorization: 'Bearer ' + token }, o.body ? { 'Content-Type': 'application/json' } : {}),
      body: o.body ? JSON.stringify(o.body) : undefined,
    });
    if (res.status === 401) { token = null; throw authError(); }
    if (!res.ok) {
      let msg = res.statusText;
      try { msg = (await res.json()).error.message; } catch (e) { /* not json */ }
      const err = new Error(msg); err.status = res.status; err.write = (o.method || 'GET') !== 'GET';
      throw err;
    }
    return res.json();
  }
  const store = { D: null, meta: null, readOnly: false, loadedAt: 0, title: '' };

  function friendly(e) {
    if (e.auth) return 'Your Google sign-in has expired. Sign in again to continue.';
    if (e instanceof L.ValidationError) return e.message;
    if (e.status === 403 && e.write) { store.readOnly = true; return 'You have view-only access to the ledger sheet. Ask the owner to share it with you as Editor.'; }
    if (/has not been used|is disabled|SERVICE_DISABLED/i.test(e.message)) return 'The Google Sheets API is not enabled in your Google Cloud project. Enable it under APIs & Services → Library, wait 2 minutes, then try again.';
    if (/insufficient.*scope|ACCESS_TOKEN_SCOPE_INSUFFICIENT/i.test(e.message)) return 'Google Sheets permission was not granted at sign-in. Sign out, sign in again and tick the "See, edit, create and delete your Google Sheets" box.';
    if (/not supported for this document/i.test(e.message)) return 'SHEET_ID points to an Excel (.xlsx) file. Open it in Drive, use File → Save as Google Sheets, and use the new sheet\'s ID.';
    if (e.status === 404) return 'Ledger sheet not found. Check SHEET_ID in js/config.js. (Google says: ' + e.message + ')';
    if (e.status === 403) return 'This Google account does not have access to the ledger sheet. Ask the owner to share it with you. (Google says: ' + e.message + ')';
    if (e.conflict) return e.message;
    return e.message || 'Something went wrong.';
  }

  const q = name => "'" + String(name).replace(/'/g, "''") + "'";
  function colLetter(i) { let s = ''; i += 1; while (i > 0) { const m = (i - 1) % 26; s = String.fromCharCode(65 + m) + s; i = Math.floor((i - 1) / 26); } return s; }
  const serialToIso = s => { const d = new Date(Date.UTC(1899, 11, 30) + Math.round(s) * 86400000); return d.toISOString().slice(0, 10); };

  /* ---------------------------------------------------------------- cell conversion */
  function fromCell(col, v) {
    const blank = v === '' || v == null;
    if (BOOL.has(col)) {
      if (blank) return col === 'include_in_total' ? 1 : 0;
      return (v === true || /^(true|1|yes|y)$/i.test(String(v))) ? 1 : 0;
    }
    if (blank) return MONEY.has(col) && col !== 'denomination' ? 0 : null;
    if (MONEY.has(col)) {
      if (typeof v === 'number') return Math.round(v * 100);
      try { return L.toPaise(v, { allowNegative: true, allowZero: true }); } catch (e) { return 0; }
    }
    if (INT.has(col)) { const n = Number(v); return isFinite(n) ? Math.trunc(n) : null; }
    if (DATE.has(col)) {
      if (typeof v === 'number') return serialToIso(v);
      try { return L.parseDate(v); } catch (e) { return String(v); }
    }
    if (col === 'time') {
      if (typeof v === 'number') { const mins = Math.round((v % 1) * 1440) % 1440; return String(Math.floor(mins / 60)).padStart(2, '0') + ':' + String(mins % 60).padStart(2, '0'); }
      try { return L.parseTime(v); } catch (e) { return null; }
    }
    if (col === 'month' && typeof v === 'number') return serialToIso(v).slice(0, 7);
    if ((col === 'created_at' || col === 'updated_at') && typeof v === 'number') return serialToIso(v);
    return String(v);
  }
  function toCell(col, v) {
    if (BOOL.has(col)) return { userEnteredValue: { boolValue: !!v } };
    if (v == null || v === '') return {};
    if (MONEY.has(col)) return { userEnteredValue: { numberValue: v / 100 } };
    if (INT.has(col)) return { userEnteredValue: { numberValue: Number(v) } };
    return { userEnteredValue: { stringValue: String(v) } };
  }
  function toRaw(col, v) { // for the values API (bulk import)
    if (BOOL.has(col)) return !!v;
    if (v == null || v === '') return '';
    if (MONEY.has(col)) return v / 100;
    if (INT.has(col)) return Number(v);
    return String(v);
  }

  /* ---------------------------------------------------------------- loading
     Fixed tabs: people, accounts, categories, budgets, cash_counts, cash_count_items.
     Transactions live in one tab PER MONTH, named like "2026-12". (An old single "transactions"
     tab is still read, and is moved into month tabs by migrateLegacy().) */
  const MONTH_TAB = /^\d{4}-(0[1-9]|1[0-2])$/;
  const LEGACY_TAB = 'transactions';
  const FIXED = TABLES.filter(t => t !== 'transactions');
  const monthOf = o => String(o.date || '').slice(0, 7);
  const tabMonth = p => (MONTH_TAB.test(p.title.trim()) ? p.title.trim() : null);
  const headerOf = row => (row || []).map(h => String(h).trim().toLowerCase());
  function txnTabsOf(tabs) {
    return Object.values(tabs).filter(p => p.title.trim().toLowerCase() === LEGACY_TAB || tabMonth(p))
      .sort((a, b) => (a.title < b.title ? -1 : a.title > b.title ? 1 : 0));
  }
  const tabSig = list => list.map(p => p.sheetId + ':' + p.title).join('|');
  const newSheetId = used => { let id; do { id = 1000 + Math.floor(Math.random() * 2e9); } while (used.has(id)); return id; };

  async function loadMeta() {
    const m = await api('?fields=properties.title,sheets.properties(sheetId,title,index,gridProperties)');
    const tabs = {};
    m.sheets.forEach(s => { tabs[s.properties.title.toLowerCase()] = s.properties; });
    store.title = m.properties.title;
    return tabs;
  }

  /* batchGet in chunks, so a ledger with many month tabs never makes the URL too long */
  async function getRanges(ranges, params) {
    const out = [];
    for (let i = 0; i < ranges.length; i += 40) {
      const qs = ranges.slice(i, i + 40).map(r => 'ranges=' + encodeURIComponent(r)).join('&');
      const r = await api('/values:batchGet?' + qs + '&' + params);
      out.push(...r.valueRanges);
    }
    return out;
  }

  function checkHeader(label, t, header) {
    const missingCols = SCHEMA[t].filter(c => !header.includes(c));
    if (missingCols.length && !missingCols.every(c => OPTIONAL_COLS[t] && OPTIONAL_COLS[t].includes(c)))
      throw Object.assign(new Error(`The "${label}" tab is missing column(s): ${missingCols.join(', ')}. Row 1 of each tab must hold the column names.`), { conflict: true });
  }
  function parseRows(t, header, values) {
    const idx = {};
    SCHEMA[t].forEach(c => { idx[c] = header.indexOf(c); });
    const keyCol = t === 'cash_count_items' ? 'count_id' : 'id';
    const out = [];
    for (let k = 1; k < values.length; k++) {
      const row = values[k];
      const key = row[idx[keyCol]];
      if (key === '' || key == null) continue;
      const o = {};
      SCHEMA[t].forEach(c => { o[c] = fromCell(c, idx[c] >= 0 ? row[idx[c]] : ''); });
      out.push(o);
    }
    return out;
  }

  /* Reads every tab. Returns {needsSetup, missing} when the fixed tabs are missing. */
  async function load() {
    const tabs = await loadMeta();
    const missing = FIXED.filter(t => !tabs[t]);
    if (missing.length) return { needsSetup: true, missing, empty: missing.length === FIXED.length };
    const sources = FIXED.map(t => ({ t, props: tabs[t] })).concat(txnTabsOf(tabs).map(p => ({ t: 'transactions', props: p })));
    const vr = await getRanges(sources.map(s => q(s.props.title)), 'valueRenderOption=UNFORMATTED_VALUE&dateTimeRenderOption=SERIAL_NUMBER');
    const D = {}, meta = { tabs: {}, headers: {}, txn: [] };
    TABLES.forEach(t => { D[t] = []; });
    const seen = new Set();
    sources.forEach((s, i) => {
      const t = s.t, header = headerOf((vr[i].values || [])[0]);
      checkHeader(s.props.title, t, header);
      if (t === 'transactions') meta.txn.push({ props: s.props, header, month: tabMonth(s.props) });
      else { meta.tabs[t] = s.props; meta.headers[t] = header; }
      parseRows(t, header, vr[i].values || []).forEach(o => {
        if (t === 'transactions') { if (seen.has(o.id)) return; seen.add(o.id); }
        D[t].push(o);
      });
    });
    store.D = L.buildIndex(D);
    store.meta = meta;
    store.loadedAt = Date.now();
    return { ok: true };
  }
  const legacyTxns = () => !!store.meta && store.meta.txn.some(i => !i.month);

  const rowCells = (t, header, o) => header.map(h => (SCHEMA[t].includes(h) ? toCell(h, o[h]) : {}));
  function headerRowCells(header) {
    return header.map(h => ({ userEnteredValue: { stringValue: h }, userEnteredFormat: { textFormat: { bold: true } } }));
  }
  /* requests that create a month tab (header, bold, 1,234.50 money columns) */
  function newMonthTab(month, used, rowCount) {
    const sid = newSheetId(used); used.add(sid);
    const header = SCHEMA.transactions.slice();
    const info = { props: { sheetId: sid, title: month }, header, month };
    const reqs = [
      { addSheet: { properties: { sheetId: sid, title: month, gridProperties: {
        frozenRowCount: 1, rowCount: Math.max(rowCount + 200, 1000), columnCount: Math.max(header.length, 10) } } } },
      { appendCells: { sheetId: sid, fields: 'userEnteredValue,userEnteredFormat.textFormat', rows: [{ values: headerRowCells(header) }] } },
    ];
    header.forEach((c, i) => {
      if (MONEY.has(c)) reqs.push({ repeatCell: { range: { sheetId: sid, startRowIndex: 1, startColumnIndex: i, endColumnIndex: i + 1 },
        cell: { userEnteredFormat: { numberFormat: { type: 'NUMBER', pattern: '#,##0.00' } } }, fields: 'userEnteredFormat.numberFormat' } });
    });
    return { info, reqs };
  }
  function appendRowsReqs(t, sid, header, objs) {
    const out = [];
    for (let i = 0; i < objs.length; i += 1000)
      out.push({ appendCells: { sheetId: sid, fields: 'userEnteredValue', rows: objs.slice(i, i + 1000).map(o => ({ values: rowCells(t, header, o) })) } });
    return out;
  }
  const sameName = e => e.status === 400 && /already exists/i.test(e.message || '');
  const tabClash = e => Object.assign(new Error('Someone else just created a tab with the same name. Tap Refresh, then try again.'), { conflict: true });

  /* ---------------------------------------------------------------- writing
     commit(tables, build): reads the current id/key columns of `tables` straight from the sheet
     (so rows other people added or removed since we loaded are respected), lets `build(ctx)` queue
     inserts/updates/deletes, then sends everything as ONE atomic batchUpdate. Transactions are
     written to the tab of their month (created if needed); editing a date into another month
     moves the row to that month's tab. */
  async function commit(tables, build) {
    if (store.readOnly) throw Object.assign(new Error('You have view-only access to the ledger sheet.'), { conflict: true });
    if (tables.includes('transactions')) {
      // new month tabs created by someone else since we loaded? pick them up first
      if (tabSig(txnTabsOf(await loadMeta())) !== tabSig(store.meta.txn.map(i => i.props))) await load();
    }
    const D = store.D, meta = store.meta;
    const sources = [];
    tables.forEach(t => {
      if (t === 'transactions') meta.txn.forEach(i => sources.push({ t, sid: i.props.sheetId, title: i.props.title, header: i.header, month: i.month, props: i.props }));
      else sources.push({ t, sid: meta.tabs[t].sheetId, title: meta.tabs[t].title, header: meta.headers[t], month: null, props: meta.tabs[t] });
    });
    const ranges = [];
    sources.forEach(s => {
      ranges.push(q(s.title) + '!1:1');
      (s.t === 'cash_count_items' ? ['count_id', 'kind', 'denomination'] : ['id']).forEach(c => {
        const L1 = colLetter(s.header.indexOf(c));
        ranges.push(q(s.title) + '!' + L1 + '2:' + L1);
      });
    });
    const fresh = await getRanges(ranges, 'valueRenderOption=UNFORMATTED_VALUE&majorDimension=COLUMNS');
    const rowsOf = {}, maxId = {};
    tables.forEach(t => { rowsOf[t] = new Map(); maxId[t] = 0; });
    let k = 0;
    sources.forEach(s => {
      const t = s.t, map = rowsOf[t];
      const header = ((fresh[k++].values || []).map(c => c[0])).map(h => String(h).trim().toLowerCase());
      if (header.join() !== s.header.join())
        throw Object.assign(new Error(`The columns of the "${s.title}" tab were changed in the sheet. Tap Refresh, then try again.`), { conflict: true });
      if (t === 'cash_count_items') {
        const cId = (fresh[k++].values || [[]])[0] || [], cKind = (fresh[k++].values || [[]])[0] || [],
          cDen = (fresh[k++].values || [[]])[0] || [];
        cId.forEach((v, i) => {
          if (v === '' || v == null) return;
          const key = fromCell('count_id', v) + '|' + cKind[i] + '|' + fromCell('denomination', cDen[i]);
          map.set(key, { sid: s.sid, row: i + 1, month: null }); // 0-based sheet row index (row 0 is the header)
        });
      } else {
        const ids = (fresh[k++].values || [[]])[0] || [];
        ids.forEach((v, i) => {
          const id = fromCell('id', v);
          if (id == null) return;
          if (!map.has(id)) map.set(id, { sid: s.sid, row: i + 1, month: s.month });
          if (id > maxId[t]) maxId[t] = id;
        });
      }
    });
    tables.forEach(t => { if (t !== 'cash_count_items') D[t].forEach(r => { if (r.id > maxId[t]) maxId[t] = r.id; }); });

    const inserts = [], updates = [], deletes = [];
    const gone = () => Object.assign(new Error('Someone else changed or deleted this record in the meantime. Tap Refresh and try again.'), { conflict: true });
    const ctx = {
      D, email: auth.email,
      insert(t, obj) {
        if (!rowsOf[t]) throw new Error('commit: table not declared ' + t);
        if (SCHEMA[t][0] === 'id') obj.id = ++maxId[t];
        SCHEMA[t].forEach(c => { if (obj[c] === undefined) obj[c] = c === 'created_at' || c === 'updated_at' ? L.nowStamp() : null; });
        if (obj.created_by === null && SCHEMA[t].includes('created_by')) obj.created_by = auth.email || null;
        inserts.push([t, obj]);
        return obj;
      },
      update(t, id, patch) {
        const cur = D.X[t] && D.X[t].get(id);
        const loc = rowsOf[t].get(id);
        if (!cur || loc == null) throw gone();
        const next = Object.assign({}, cur, patch);
        if (t === 'transactions' && loc.month && monthOf(next) !== loc.month) { deletes.push([t, id, loc]); inserts.push([t, next]); } // date moved to another month
        else updates.push([t, id, loc, next]);
      },
      remove(t, rec) {
        const key = keyOf(t, rec);
        const loc = rowsOf[t].get(key);
        if (loc == null) return; // already gone from the sheet
        deletes.push([t, key, loc]);
      },
    };
    // Did someone else add or remove rows since we loaded? Then reload everything after saving.
    let othersChanged = false;
    tables.forEach(t => {
      const local = new Set(D[t].map(r => keyOf(t, r)));
      if (local.size !== rowsOf[t].size || [...rowsOf[t].keys()].some(k => !local.has(k))) othersChanged = true;
    });
    const result = build(ctx);

    const requests = [], addedCols = [], newInfos = [];
    // older sheets lack some newer columns (budgets.category_ids, transactions.notes): add them to the header now
    sources.forEach(s => {
      (OPTIONAL_COLS[s.t] || []).forEach(c => {
        if (!SCHEMA[s.t].includes(c) || s.header.includes(c)) return;
        const col = s.header.length;
        if (s.props && s.props.gridProperties && s.props.gridProperties.columnCount <= col)
          requests.push({ appendDimension: { sheetId: s.sid, dimension: 'COLUMNS', length: 1 } });
        requests.push({ updateCells: { start: { sheetId: s.sid, rowIndex: 0, columnIndex: col },
          rows: [{ values: [{ userEnteredValue: { stringValue: c }, userEnteredFormat: { textFormat: { bold: true } } }] }], fields: 'userEnteredValue,userEnteredFormat.textFormat' } });
        s.header.push(c); addedCols.push(s.header);
      });
    });
    const headerBySid = new Map(sources.map(s => [s.sid, s.header]));
    // group the inserts by destination tab (creating month tabs that do not exist yet)
    const groups = new Map(), used = new Set(Object.values(meta.tabs).map(p => p.sheetId).concat(meta.txn.map(i => i.props.sheetId)));
    const createReqs = [];
    inserts.forEach(([t, obj]) => {
      let sid, header;
      if (t === 'transactions') {
        const m = monthOf(obj);
        if (!MONTH_TAB.test(m)) throw new L.ValidationError('That transaction needs a valid date.');
        let info = meta.txn.find(i => i.month === m) || newInfos.find(i => i.month === m);
        if (!info) { const n = newMonthTab(m, used, 0); info = n.info; newInfos.push(info); createReqs.push(...n.reqs); }
        sid = info.props.sheetId; header = info.header;
      } else { sid = meta.tabs[t].sheetId; header = meta.headers[t]; }
      const key = t + '|' + sid;
      if (!groups.has(key)) groups.set(key, { t, sid, header, objs: [] });
      groups.get(key).objs.push(obj);
    });
    requests.push(...createReqs);
    updates.forEach(([t, , loc, obj]) => {
      const header = headerBySid.get(loc.sid);
      // write each contiguous run of known columns, so extra columns you add in the sheet are kept
      let start = -1;
      for (let c = 0; c <= header.length; c++) {
        const known = c < header.length && SCHEMA[t].includes(header[c]);
        if (known && start < 0) start = c;
        if (!known && start >= 0) {
          requests.push({ updateCells: {
            start: { sheetId: loc.sid, rowIndex: loc.row, columnIndex: start },
            rows: [{ values: header.slice(start, c).map(h => toCell(h, obj[h])) }], fields: 'userEnteredValue' } });
          start = -1;
        }
      }
    });
    deletes.sort((a, b) => (a[2].sid - b[2].sid) || b[2].row - a[2].row).forEach(([, , loc]) => {
      requests.push({ deleteDimension: { range: { sheetId: loc.sid, dimension: 'ROWS', startIndex: loc.row, endIndex: loc.row + 1 } } });
    });
    groups.forEach(g => requests.push(...appendRowsReqs(g.t, g.sid, g.header, g.objs)));
    try { if (requests.length) await api(':batchUpdate', { method: 'POST', body: { requests } }); }
    catch (e) {
      addedCols.forEach(h => h.pop());
      throw sameName(e) ? tabClash(e) : e;
    }
    newInfos.forEach(i => meta.txn.push(i));
    meta.txn.sort((a, b) => (a.props.title < b.props.title ? -1 : a.props.title > b.props.title ? 1 : 0));

    // apply locally
    updates.forEach(([t, id, , obj]) => { const i = D[t].findIndex(r => r.id === id); if (i >= 0) D[t][i] = obj; });
    deletes.forEach(([t, key]) => { D[t] = D[t].filter(r => keyOf(t, r) !== key); });
    inserts.forEach(([t, obj]) => D[t].push(obj));
    L.buildIndex(D);
    if (othersChanged) { try { await load(); } catch (e) { /* the save worked; the next refresh will catch up */ } }
    return result;
  }

  /* One-time move of an old single "transactions" tab into month tabs, in ONE atomic request.
     The old tab is kept (renamed) as a backup. Returns how many transactions were moved. */
  async function migrateLegacy(onProgress) {
    if (store.readOnly) return 0;
    const tabs = await loadMeta();
    const legacy = tabs[LEGACY_TAB];
    if (!legacy) return 0;
    const progress = onProgress || (() => {});
    progress('Reading the old transactions tab…');
    const [vr] = await getRanges([q(legacy.title)], 'valueRenderOption=UNFORMATTED_VALUE&dateTimeRenderOption=SERIAL_NUMBER');
    const values = vr.values || [], header = headerOf(values[0]);
    checkHeader(legacy.title, 'transactions', header);
    const rows = parseRows('transactions', header, values);
    if (!rows.length) return 0;
    const bad = rows.filter(r => !MONTH_TAB.test(monthOf(r)));
    if (bad.length) throw Object.assign(new Error(`${bad.length} transaction(s) in the old "transactions" tab have no valid date (first id: ${bad[0].id}), so they were not moved into monthly tabs. Fix the dates in the sheet and refresh.`), { conflict: true });
    const byMonth = new Map();
    rows.forEach(r => { const m = monthOf(r); if (!byMonth.has(m)) byMonth.set(m, []); byMonth.get(m).push(r); });
    const existing = new Map(txnTabsOf(tabs).filter(p => tabMonth(p)).map(p => [p.title.trim(), p]));
    const used = new Set(Object.values(tabs).map(p => p.sheetId));
    const reqs = [];
    progress('Creating monthly tabs…');
    [...byMonth.keys()].sort().forEach(m => {
      const objs = byMonth.get(m);
      if (existing.has(m)) {
        const info = store.meta.txn.find(i => i.month === m);
        if (!info) throw Object.assign(new Error('The sheet changed while moving transactions. Tap Refresh and try again.'), { conflict: true });
        reqs.push(...appendRowsReqs('transactions', info.props.sheetId, info.header, objs));
      } else {
        const n = newMonthTab(m, used, objs.length);
        reqs.push(...n.reqs, ...appendRowsReqs('transactions', n.info.props.sheetId, n.info.header, objs));
      }
    });
    const taken = new Set(Object.keys(tabs));
    let title = 'transactions (old ' + L.todayIso() + ')';
    for (let n = 2; taken.has(title.toLowerCase()); n++) title = 'transactions (old ' + L.todayIso() + ' ' + n + ')';
    reqs.push({ updateSheetProperties: { properties: { sheetId: legacy.sheetId, title }, fields: 'title' } });
    progress(`Moving ${rows.length} transactions into ${byMonth.size} monthly tab${byMonth.size !== 1 ? 's' : ''}…`);
    try { await api(':batchUpdate', { method: 'POST', body: { requests: reqs } }); }
    catch (e) { throw sameName(e) ? tabClash(e) : e; }
    await load();
    return rows.length;
  }

  /* ---------------------------------------------------------------- setup + bulk import */
  async function ensureTabs() {
    const tabs = await loadMeta();
    const missing = FIXED.filter(t => !tabs[t]);
    if (missing.length) {
      await api(':batchUpdate', { method: 'POST', body: { requests: missing.map(t => ({ addSheet: { properties: {
        title: t, gridProperties: { frozenRowCount: 1, rowCount: 1000, columnCount: Math.max(SCHEMA[t].length, 10) } } } })) } });
    }
    const after = await loadMeta();
    // header row for new tabs, money columns shown as 1,234.50, bold headers
    const data = missing.map(t => ({ range: q(after[t].title) + '!A1', values: [SCHEMA[t]] }));
    if (data.length) await api('/values:batchUpdate', { method: 'POST', body: { valueInputOption: 'RAW', data } });
    const fmt = [];
    missing.forEach(t => {
      const sid = after[t].sheetId;
      fmt.push({ repeatCell: { range: { sheetId: sid, startRowIndex: 0, endRowIndex: 1 },
        cell: { userEnteredFormat: { textFormat: { bold: true } } }, fields: 'userEnteredFormat.textFormat.bold' } });
      SCHEMA[t].forEach((c, i) => {
        if (MONEY.has(c)) fmt.push({ repeatCell: { range: { sheetId: sid, startRowIndex: 1, startColumnIndex: i, endColumnIndex: i + 1 },
          cell: { userEnteredFormat: { numberFormat: { type: 'NUMBER', pattern: '#,##0.00' } } }, fields: 'userEnteredFormat.numberFormat' } });
      });
    });
    if (fmt.length) await api(':batchUpdate', { method: 'POST', body: { requests: fmt } });
    return after;
  }

  /* Replace the contents of the whole ledger with `data` ({table: [objects]}):
     the fixed tabs are rewritten and every transactions tab is replaced by one tab per month. */
  async function replaceAll(data, onProgress) {
    const progress = onProgress || (() => {});
    const byMonth = new Map();
    (data.transactions || []).forEach(o => {
      const m = monthOf(o);
      if (!MONTH_TAB.test(m)) throw new L.ValidationError('A transaction (id ' + o.id + ') has no valid date.');
      if (!byMonth.has(m)) byMonth.set(m, []);
      byMonth.get(m).push(o);
    });
    const tabs = await ensureTabs();
    const reqs = [];
    FIXED.forEach(t => {
      const n = (data[t] || []).length;
      reqs.push({ updateCells: { range: { sheetId: tabs[t].sheetId }, fields: 'userEnteredValue' } });
      reqs.push({ updateSheetProperties: { properties: { sheetId: tabs[t].sheetId, gridProperties: {
        rowCount: Math.max(n + 200, 1000), columnCount: Math.max(SCHEMA[t].length, (tabs[t].gridProperties || {}).columnCount || 0),
        frozenRowCount: 1 } }, fields: 'gridProperties.rowCount,gridProperties.columnCount,gridProperties.frozenRowCount' } });
    });
    txnTabsOf(tabs).forEach(p => reqs.push({ deleteSheet: { sheetId: p.sheetId } }));
    progress('Clearing the tabs…');
    await api(':batchUpdate', { method: 'POST', body: { requests: reqs } });
    const CHUNK = 4000;
    for (const t of FIXED) {
      const rows = data[t] || [];
      progress(`Writing ${t} (${rows.length})…`);
      await api('/values:batchUpdate', { method: 'POST', body: { valueInputOption: 'RAW',
        data: [{ range: q(tabs[t].title) + '!A1', values: [SCHEMA[t]] }] } });
      for (let i = 0; i < rows.length; i += CHUNK) {
        const values = rows.slice(i, i + CHUNK).map(o => SCHEMA[t].map(c => toRaw(c, o[c])));
        await api('/values:batchUpdate', { method: 'POST', body: { valueInputOption: 'RAW',
          data: [{ range: q(tabs[t].title) + '!A' + (i + 2), values }] } });
      }
    }
    const months = [...byMonth.keys()].sort();
    if (months.length) {
      progress(`Creating ${months.length} monthly tab${months.length !== 1 ? 's' : ''}…`);
      const used = new Set(Object.values(tabs).map(p => p.sheetId)), made = [], create = [];
      months.forEach(m => {
        const n = newMonthTab(m, used, byMonth.get(m).length);
        made.push([m, n.info]);
        create.push(n.reqs[0], ...n.reqs.slice(2)); // the tab and its formats; header and rows go in below
        create.push({ repeatCell: { range: { sheetId: n.info.props.sheetId, startRowIndex: 0, endRowIndex: 1 },
          cell: { userEnteredFormat: { textFormat: { bold: true } } }, fields: 'userEnteredFormat.textFormat.bold' } });
      });
      await api(':batchUpdate', { method: 'POST', body: { requests: create } });
      for (const [m, info] of made) {
        const rows = byMonth.get(m);
        progress(`Writing ${m} (${rows.length})…`);
        await api('/values:batchUpdate', { method: 'POST', body: { valueInputOption: 'RAW',
          data: [{ range: q(m) + '!A1', values: [SCHEMA.transactions] }] } });
        for (let i = 0; i < rows.length; i += CHUNK) {
          const values = rows.slice(i, i + CHUNK).map(o => SCHEMA.transactions.map(c => toRaw(c, o[c])));
          await api('/values:batchUpdate', { method: 'POST', body: { valueInputOption: 'RAW',
            data: [{ range: q(m) + '!A' + (i + 2), values }] } });
        }
      }
    }
    progress('Reloading…');
    await load();
  }

  /* A fresh ledger: one person, a Cash account and the standard categories. */
  function defaultData(email) {
    const now = L.nowStamp();
    const categories = [];
    let id = 0;
    ['expense', 'income'].forEach(type => L.DEFAULT_CATEGORIES[type].forEach(([name, color]) =>
      categories.push({ id: ++id, name, type, parent_id: null, color })));
    return {
      people: [{ id: 1, name: 'Me', relation: 'Self', color: '#1f5f4a', created_at: now }],
      accounts: [{ id: 1, person_id: 1, name: 'Cash', type: 'cash', opening_balance: 0, institution: null, last4: null,
        color: '#16a34a', notes: null, include_in_total: 1, is_archived: 0, created_by: email || null, created_at: now }],
      categories, transactions: [], budgets: [], cash_counts: [], cash_count_items: [],
    };
  }

  root.Store = Object.assign(store, {
    SCHEMA, TABLES, auth, loadToken, signIn, readRedirectToken, signOut, fetchEmail, hasToken,
    friendly, load, commit, ensureTabs, replaceAll, defaultData, migrateLegacy, legacyTxns,
    sheetUrl: () => 'https://docs.google.com/spreadsheets/d/' + CFG.SHEET_ID + '/edit',
  });
})(window);
