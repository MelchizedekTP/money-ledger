/* Google sign-in (full-page OAuth redirect) and the Google Sheets "database".
   The spreadsheet holds one tab per table. Row 1 is the header; every row below is a record.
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
      'payment_method', 'tags', 'created_by', 'created_at', 'updated_at'],
    budgets: ['id', 'category_id', 'person_id', 'month', 'amount_limit', 'category_ids'],
    cash_counts: ['id', 'account_id', 'counted_on', 'total', 'book_balance', 'note', 'adjustment_txn_id', 'created_at'],
    cash_count_items: ['count_id', 'kind', 'denomination', 'quantity'],
  };
  const TABLES = Object.keys(SCHEMA);
  // columns older sheets may lack; budgets.category_ids is added to the sheet on the next save
  const OPTIONAL_COLS = { accounts: ['created_by'], budgets: ['category_ids'] };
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

  /* ---------------------------------------------------------------- loading */
  async function loadMeta() {
    const m = await api('?fields=properties.title,sheets.properties(sheetId,title,index,gridProperties)');
    const tabs = {};
    m.sheets.forEach(s => { tabs[s.properties.title.toLowerCase()] = s.properties; });
    store.title = m.properties.title;
    return tabs;
  }

  /* Reads every tab in one request. Returns {needsSetup, missing} when tabs are missing. */
  async function load() {
    const tabs = await loadMeta();
    const missing = TABLES.filter(t => !tabs[t]);
    if (missing.length) return { needsSetup: true, missing, empty: missing.length === TABLES.length };
    const ranges = TABLES.map(t => q(tabs[t].title));
    const qs = ranges.map(r => 'ranges=' + encodeURIComponent(r)).join('&');
    const r = await api('/values:batchGet?' + qs + '&valueRenderOption=UNFORMATTED_VALUE&dateTimeRenderOption=SERIAL_NUMBER');
    const D = {}, meta = { tabs: {}, headers: {} };
    TABLES.forEach((t, i) => {
      const values = r.valueRanges[i].values || [];
      const header = (values[0] || []).map(h => String(h).trim().toLowerCase());
      const missingCols = SCHEMA[t].filter(c => !header.includes(c));
      if (missingCols.length && !missingCols.every(c => OPTIONAL_COLS[t] && OPTIONAL_COLS[t].includes(c)))
        throw Object.assign(new Error(`The "${t}" tab is missing column(s): ${missingCols.join(', ')}. Row 1 of each tab must hold the column names.`), { conflict: true });
      meta.tabs[t] = tabs[t];
      meta.headers[t] = header;
      const idx = {};
      SCHEMA[t].forEach(c => { idx[c] = header.indexOf(c); });
      const keyCol = t === 'cash_count_items' ? 'count_id' : 'id';
      D[t] = [];
      for (let k = 1; k < values.length; k++) {
        const row = values[k];
        const key = row[idx[keyCol]];
        if (key === '' || key == null) continue;
        const o = {};
        SCHEMA[t].forEach(c => { o[c] = fromCell(c, idx[c] >= 0 ? row[idx[c]] : ''); });
        D[t].push(o);
      }
    });
    store.D = L.buildIndex(D);
    store.meta = meta;
    store.loadedAt = Date.now();
    return { ok: true };
  }

  /* ---------------------------------------------------------------- writing
     commit(tables, build): reads the current id/key columns of `tables` straight from the sheet
     (so rows other people added or removed since we loaded are respected), lets `build(ctx)` queue
     inserts/updates/deletes, then sends everything as ONE atomic batchUpdate. */
  async function commit(tables, build) {
    if (store.readOnly) throw Object.assign(new Error('You have view-only access to the ledger sheet.'), { conflict: true });
    const D = store.D, meta = store.meta;
    const ranges = [];
    tables.forEach(t => {
      const h = meta.headers[t];
      ranges.push(q(meta.tabs[t].title) + '!1:1');
      (t === 'cash_count_items' ? ['count_id', 'kind', 'denomination'] : ['id']).forEach(c => {
        const L1 = colLetter(h.indexOf(c));
        ranges.push(q(meta.tabs[t].title) + '!' + L1 + '2:' + L1);
      });
    });
    const qs = ranges.map(r => 'ranges=' + encodeURIComponent(r)).join('&');
    const fresh = await api('/values:batchGet?' + qs + '&valueRenderOption=UNFORMATTED_VALUE&majorDimension=COLUMNS');
    const rowsOf = {}, maxId = {};
    let k = 0;
    tables.forEach(t => {
      const header = ((fresh.valueRanges[k++].values || []).map(c => c[0])).map(h => String(h).trim().toLowerCase());
      if (header.join() !== meta.headers[t].join())
        throw Object.assign(new Error(`The columns of the "${t}" tab were changed in the sheet. Tap Refresh, then try again.`), { conflict: true });
      const map = new Map();
      if (t === 'cash_count_items') {
        const cId = (fresh.valueRanges[k++].values || [[]])[0] || [], cKind = (fresh.valueRanges[k++].values || [[]])[0] || [],
          cDen = (fresh.valueRanges[k++].values || [[]])[0] || [];
        cId.forEach((v, i) => {
          if (v === '' || v == null) return;
          const key = fromCell('count_id', v) + '|' + cKind[i] + '|' + fromCell('denomination', cDen[i]);
          map.set(key, i + 1); // 0-based sheet row index (row 0 is the header)
        });
      } else {
        const ids = (fresh.valueRanges[k++].values || [[]])[0] || [];
        let mx = 0;
        ids.forEach((v, i) => {
          const id = fromCell('id', v);
          if (id == null) return;
          if (!map.has(id)) map.set(id, i + 1);
          if (id > mx) mx = id;
        });
        D[t].forEach(r => { if (r.id > mx) mx = r.id; });
        maxId[t] = mx;
      }
      rowsOf[t] = map;
    });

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
        const row = rowsOf[t].get(id);
        if (!cur || row == null) throw gone();
        updates.push([t, id, row, Object.assign({}, cur, patch)]);
      },
      remove(t, rec) {
        const key = keyOf(t, rec);
        const row = rowsOf[t].get(key);
        if (row == null) return; // already gone from the sheet
        deletes.push([t, key, row]);
      },
    };
    // Did someone else add or remove rows since we loaded? Then reload everything after saving.
    let othersChanged = false;
    tables.forEach(t => {
      const local = new Set(D[t].map(r => keyOf(t, r)));
      if (local.size !== rowsOf[t].size || [...rowsOf[t].keys()].some(k => !local.has(k))) othersChanged = true;
    });
    const result = build(ctx);

    const requests = [];
    const addedCols = [];
    if (tables.includes('budgets') && !meta.headers.budgets.includes('category_ids')) {
      const col = meta.headers.budgets.length, sid = meta.tabs.budgets.sheetId;
      if ((meta.tabs.budgets.gridProperties || {}).columnCount <= col)
        requests.push({ appendDimension: { sheetId: sid, dimension: 'COLUMNS', length: 1 } });
      requests.push({ updateCells: { start: { sheetId: sid, rowIndex: 0, columnIndex: col },
        rows: [{ values: [{ userEnteredValue: { stringValue: 'category_ids' }, userEnteredFormat: { textFormat: { bold: true } } }] }], fields: 'userEnteredValue,userEnteredFormat.textFormat' } });
      meta.headers.budgets.push('category_ids'); addedCols.push('budgets');
    }
    updates.forEach(([t, , row, obj]) => {
      const header = meta.headers[t];
      // write each contiguous run of known columns, so extra columns you add in the sheet are kept
      let start = -1;
      for (let c = 0; c <= header.length; c++) {
        const known = c < header.length && SCHEMA[t].includes(header[c]);
        if (known && start < 0) start = c;
        if (!known && start >= 0) {
          requests.push({ updateCells: {
            start: { sheetId: meta.tabs[t].sheetId, rowIndex: row, columnIndex: start },
            rows: [{ values: header.slice(start, c).map(h => toCell(h, obj[h])) }], fields: 'userEnteredValue' } });
          start = -1;
        }
      }
    });
    deletes.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0) || b[2] - a[2]).forEach(([t, , row]) => {
      requests.push({ deleteDimension: { range: { sheetId: meta.tabs[t].sheetId, dimension: 'ROWS', startIndex: row, endIndex: row + 1 } } });
    });
    const byTab = new Map();
    inserts.forEach(([t, obj]) => { if (!byTab.has(t)) byTab.set(t, []); byTab.get(t).push(obj); });
    byTab.forEach((objs, t) => {
      requests.push({ appendCells: { sheetId: meta.tabs[t].sheetId, fields: 'userEnteredValue',
        rows: objs.map(o => ({ values: meta.headers[t].map(h => SCHEMA[t].includes(h) ? toCell(h, o[h]) : {}) })) } });
    });
    try { if (requests.length) await api(':batchUpdate', { method: 'POST', body: { requests } }); }
    catch (e) { if (addedCols.length) meta.headers.budgets.pop(); throw e; }

    // apply locally
    updates.forEach(([t, id, , obj]) => { const i = D[t].findIndex(r => r.id === id); if (i >= 0) D[t][i] = obj; });
    deletes.forEach(([t, key]) => { D[t] = D[t].filter(r => keyOf(t, r) !== key); });
    inserts.forEach(([t, obj]) => D[t].push(obj));
    L.buildIndex(D);
    if (othersChanged) { try { await load(); } catch (e) { /* the save worked; the next refresh will catch up */ } }
    return result;
  }

  /* ---------------------------------------------------------------- setup + bulk import */
  async function ensureTabs() {
    const tabs = await loadMeta();
    const missing = TABLES.filter(t => !tabs[t]);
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

  /* Replace the contents of every ledger tab with `data` ({table: [objects]}). */
  async function replaceAll(data, onProgress) {
    const tabs = await ensureTabs();
    const progress = onProgress || (() => {});
    const reqs = [];
    TABLES.forEach(t => {
      const n = (data[t] || []).length;
      reqs.push({ updateCells: { range: { sheetId: tabs[t].sheetId }, fields: 'userEnteredValue' } });
      reqs.push({ updateSheetProperties: { properties: { sheetId: tabs[t].sheetId, gridProperties: {
        rowCount: Math.max(n + 200, 1000), columnCount: Math.max(SCHEMA[t].length, (tabs[t].gridProperties || {}).columnCount || 0),
        frozenRowCount: 1 } }, fields: 'gridProperties.rowCount,gridProperties.columnCount,gridProperties.frozenRowCount' } });
    });
    progress('Clearing the tabs…');
    await api(':batchUpdate', { method: 'POST', body: { requests: reqs } });
    const CHUNK = 4000;
    for (const t of TABLES) {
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
    friendly, load, commit, ensureTabs, replaceAll, defaultData,
    sheetUrl: () => 'https://docs.google.com/spreadsheets/d/' + CFG.SHEET_ID + '/edit',
  });
})(window);
