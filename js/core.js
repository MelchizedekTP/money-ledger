/* Money Ledger core: business rules, money/date helpers, reports and CSV import/export.
   Pure functions over an in-memory dataset D = {people, accounts, categories, transactions,
   budgets, cash_counts, cash_count_items}. Money is always integer paise inside the app. */
(function (root) {
  'use strict';

  class ValidationError extends Error {
    constructor(message) { super(message); this.name = 'ValidationError'; }
  }
  const VE = m => new ValidationError(m);

  const ACCOUNT_TYPES = {
    bank: 'Bank Account', cash: 'Cash', credit_card: 'Credit Card', wallet: 'Wallet / UPI',
    investment: 'Investment', loan: 'Loan', other: 'Other',
  };
  const ACCOUNT_TYPE_ORDER = Object.keys(ACCOUNT_TYPES);
  const TXN_TYPES = ['expense', 'income', 'transfer'];
  const PAYMENT_METHODS = ['UPI', 'Cash', 'Debit Card', 'Credit Card', 'Net Banking',
    'NEFT/IMPS/RTGS', 'Cheque', 'Auto-debit', 'Other'];
  const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August',
    'September', 'October', 'November', 'December'];
  const MON = MONTHS.map(m => m.slice(0, 3));

  // (kind, face value in paise, label, still issued?)
  const DENOMINATIONS = [
    ['note', 50000, '₹500', true], ['note', 20000, '₹200', true], ['note', 10000, '₹100', true],
    ['note', 5000, '₹50', true], ['note', 2000, '₹20', true], ['note', 1000, '₹10', true],
    ['note', 200000, '₹2000', false],
    ['coin', 2000, '₹20', true], ['coin', 1000, '₹10', true], ['coin', 500, '₹5', true],
    ['coin', 200, '₹2', true], ['coin', 100, '₹1', true], ['coin', 50, '50 paise', true],
  ];
  const MAX_PIECES = 100000;

  const DEFAULT_CATEGORIES = {
    expense: [['Food & Dining', '#ea580c'], ['Groceries', '#16a34a'], ['Rent', '#7c3aed'],
      ['Utilities', '#0891b2'], ['Transport', '#2563eb'], ['Fuel', '#475569'], ['Shopping', '#db2777'],
      ['Health', '#dc2626'], ['Education', '#4f46e5'], ['Entertainment', '#c026d3'], ['Travel', '#0d9488'],
      ['Mobile & Internet', '#0284c7'], ['Insurance', '#65a30d'], ['EMI & Loans', '#b45309'],
      ['Personal Care', '#e11d48'], ['Gifts & Donations', '#9333ea'], ['Taxes', '#57534e'],
      ['Miscellaneous', '#64748b']],
    income: [['Salary', '#16a34a'], ['Business', '#2563eb'], ['Interest', '#0891b2'],
      ['Dividends', '#7c3aed'], ['Rental Income', '#ca8a04'], ['Refunds', '#0d9488'],
      ['Gifts Received', '#db2777'], ['Other Income', '#64748b']],
  };

  /* Python's round(): halves go to the even neighbour. */
  function pyRound(x) {
    const f = Math.floor(x), diff = x - f;
    if (Math.abs(diff - 0.5) < 1e-9) return f % 2 === 0 ? f : f + 1;
    return Math.round(x);
  }
  const round1 = x => pyRound(x * 10) / 10;
  const pad = (n, w = 2) => String(n).padStart(w, '0');
  const lower = s => String(s == null ? '' : s).toLowerCase();
  const byNoCase = (a, b) => lower(a).localeCompare(lower(b));

  // ------------------------------------------------------------------ money
  function toPaise(value, opts) {
    const o = opts || {};
    if (value == null) throw VE('Amount is required.');
    let text = String(value).trim().replace(/₹/g, '').replace(/,/g, '').replace(/\s/g, '');
    if (text.toUpperCase().startsWith('RS.')) text = text.slice(3);
    if (text === '') throw VE('Amount is required.');
    let paise;
    const m = text.match(/^([+-])?(\d*)(?:\.(\d*))?$/);
    if (m && (m[2] || m[3])) {
      const intPart = m[2] || '0', frac = (m[3] || '') + '000';
      if (intPart.replace(/^0+/, '').length > 14) throw VE('Amount is too large.');
      let p = Number(intPart) * 100 + Number(frac.slice(0, 2));
      if (Number(frac[2]) >= 5) p += 1;
      paise = m[1] === '-' ? -p : p;
    } else if (/^[+-]?(\d+\.?\d*|\.\d+)[eE][+-]?\d+$/.test(text)) {
      const n = Number(text);
      if (!isFinite(n)) throw VE(`'${value}' is not a valid amount.`);
      paise = Math.sign(n) * Math.round(Math.abs(n) * 100);
    } else {
      throw VE(`'${value}' is not a valid amount.`);
    }
    if (paise === 0) paise = 0; // no -0
    if (paise < 0 && !o.allowNegative) throw VE('Amount cannot be negative.');
    if (paise === 0 && !o.allowZero) throw VE('Amount must be greater than zero.');
    if (Math.abs(paise) > 1e15) throw VE('Amount is too large.');
    return paise;
  }

  function indianGroup(n) {
    const s = String(n);
    if (s.length <= 3) return s;
    let head = s.slice(0, -3);
    const tail = s.slice(-3), parts = [];
    while (head.length > 2) { parts.unshift(head.slice(-2)); head = head.slice(0, -2); }
    if (head) parts.unshift(head);
    return parts.join(',') + ',' + tail;
  }

  /* 12345678 -> '₹1,23,456.78' (Indian digit grouping). */
  function formatInr(paise, opts) {
    const o = opts || {};
    const symbol = o.symbol !== false, decimals = o.decimals !== false;
    let p = Math.trunc(Number(paise) || 0);
    const sign = p < 0 ? '-' : '';
    p = Math.abs(p);
    const rupees = Math.floor(p / 100), rem = p % 100;
    let text = indianGroup(rupees);
    if (decimals) text += '.' + pad(rem);
    return sign + (symbol ? '₹' : '') + text;
  }
  const inr = p => formatInr(p);
  const inr0 = p => formatInr(p, { decimals: false });

  /* Value for an <input>: 12345 -> '123.45'. */
  function paiseToInput(paise) {
    const p = Math.trunc(Number(paise) || 0);
    const sign = p < 0 ? '-' : '';
    const a = Math.abs(p), r = Math.floor(a / 100), f = a % 100;
    return sign + r + (f ? '.' + pad(f) : '');
  }

  // ------------------------------------------------------------------ dates
  const MONTH_NAMES = {};
  MONTHS.forEach((m, i) => { MONTH_NAMES[m.toLowerCase()] = i + 1; MONTH_NAMES[m.slice(0, 3).toLowerCase()] = i + 1; });

  function isoFromParts(y, m, d) {
    if (!(m >= 1 && m <= 12 && d >= 1 && d <= 31 && y >= 1 && y <= 9999)) return null;
    const dt = new Date(Date.UTC(y, m - 1, d));
    if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) return null;
    return pad(y, 4) + '-' + pad(m) + '-' + pad(d);
  }
  const twoDigitYear = s => { const n = Number(s); return n < 69 ? 2000 + n : 1900 + n; };

  function parseDate(value) {
    const text = String(value == null ? '' : value).trim();
    if (!text) throw VE('Date is required.');
    let m, iso = null;
    if ((m = text.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})$/))) iso = isoFromParts(+m[1], +m[2], +m[3]);
    else if ((m = text.match(/^(\d{1,2})([-/.])(\d{1,2})\2(\d{4}|\d{2})$/)))
      iso = isoFromParts(m[4].length === 2 ? twoDigitYear(m[4]) : +m[4], +m[3], +m[1]);
    else if ((m = text.match(/^(\d{1,2})[- ]([A-Za-z]+)[- ](\d{4}|\d{2})$/)) && MONTH_NAMES[m[2].toLowerCase()])
      iso = isoFromParts(m[3].length === 2 ? twoDigitYear(m[3]) : +m[3], MONTH_NAMES[m[2].toLowerCase()], +m[1]);
    else if ((m = text.match(/^([A-Za-z]+) (\d{1,2}), (\d{4})$/)) && MONTH_NAMES[m[1].toLowerCase()])
      iso = isoFromParts(+m[3], MONTH_NAMES[m[1].toLowerCase()], +m[2]);
    if (!iso) throw VE(`'${value}' is not a recognised date (use YYYY-MM-DD or DD/MM/YYYY).`);
    return iso;
  }

  /* '14:35', '2:35 pm', '14:35:09' -> '14:35'. Blank -> null (time is optional). */
  function parseTime(value) {
    const text = String(value == null ? '' : value).trim().toUpperCase();
    if (!text) return null;
    let m = text.match(/^(\d{1,2})[:.](\d{2})(?::(\d{2}))?\s*([AP])\.?\s*M\.?$/);
    const bad = () => VE(`'${value}' is not a valid time (use e.g. 14:35 or 2:35 PM).`);
    if (m) {
      const h = +m[1], mi = +m[2], s = m[3] ? +m[3] : 0;
      if (h < 1 || h > 12 || mi > 59 || s > 59) throw bad();
      return pad((h % 12) + (m[4] === 'P' ? 12 : 0)) + ':' + pad(mi);
    }
    m = text.match(/^(\d{1,2})[:.](\d{2})(?::(\d{2}))?$/);
    if (m) {
      const h = +m[1], mi = +m[2], s = m[3] ? +m[3] : 0;
      if (h > 23 || mi > 59 || s > 59) throw bad();
      return pad(h) + ':' + pad(mi);
    }
    throw bad();
  }

  /* Bank exports often put date and time in one cell: '01/11/2026 14:35:10'. */
  function splitDatetime(value) {
    const text = String(value == null ? '' : value).trim();
    const m = text.match(/^(.*?\d)[ T]+(\d{1,2}[:.]\d{2}(?::\d{2})?(?:\s*[AaPp]\.?[Mm]\.?)?)$/);
    return m ? [m[1], m[2]] : [text, ''];
  }

  const localIso = d => pad(d.getFullYear(), 4) + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
  const todayIso = () => localIso(new Date());
  const nowHHMM = () => { const d = new Date(); return pad(d.getHours()) + ':' + pad(d.getMinutes()); };
  const nowStamp = () => { const d = new Date(); return localIso(d) + ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes()) + ':' + pad(d.getSeconds()); };
  const currentMonth = () => todayIso().slice(0, 7);
  function addDays(iso, n) {
    const [y, m, d] = iso.split('-').map(Number);
    const dt = new Date(Date.UTC(y, m - 1, d + n));
    return pad(dt.getUTCFullYear(), 4) + '-' + pad(dt.getUTCMonth() + 1) + '-' + pad(dt.getUTCDate());
  }
  function daysBetween(a, b) { // b - a in days
    const t = s => { const [y, m, d] = s.split('-').map(Number); return Date.UTC(y, m - 1, d); };
    return Math.round((t(b) - t(a)) / 86400000);
  }
  function monthBounds(month) {
    const [y, m] = month.split('-').map(Number);
    const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
    return [pad(y, 4) + '-' + pad(m) + '-01', pad(y, 4) + '-' + pad(m) + '-' + pad(last)];
  }
  const validMonth = m => !!(m && /^\d{4}-(0[1-9]|1[0-2])$/.test(m));
  function shiftMonth(month, delta) {
    const [y, m] = month.split('-').map(Number);
    const idx = y * 12 + (m - 1) + delta;
    return pad(Math.floor(idx / 12), 4) + '-' + pad((idx % 12) + 1);
  }
  const monthLabel = month => { const [y, m] = month.split('-').map(Number); return MONTHS[m - 1] + ' ' + y; };
  const shortMonthLabel = month => { const [y, m] = month.split('-').map(Number); return MON[m - 1] + ' ' + pad(y % 100); };
  function niceDate(iso) {
    const m = String(iso || '').match(/^(\d{4})-(\d{2})-(\d{2})/);
    return m ? m[3] + ' ' + MON[+m[2] - 1] + ' ' + m[1] : (iso || '');
  }
  function niceTime(hhmm) {
    const m = String(hhmm || '').match(/^(\d{2}):(\d{2})$/);
    if (!m) return hhmm || '';
    const h = +m[1];
    return ((h % 12) || 12) + ':' + m[2] + ' ' + (h < 12 ? 'am' : 'pm');
  }
  function fyStart(today) { const [y, m] = today.split('-').map(Number); return m >= 4 ? y : y - 1; }

  // ------------------------------------------------------------------ dataset index
  /* Builds lookup maps and the derived numbers every page needs. Call after any change. */
  function buildIndex(D) {
    const map = arr => { const m = new Map(); arr.forEach(r => m.set(r.id, r)); return m; };
    const X = {
      people: map(D.people), accounts: map(D.accounts), categories: map(D.categories),
      transactions: map(D.transactions), budgets: map(D.budgets), cash_counts: map(D.cash_counts),
      personAccounts: new Map(), childCats: new Map(), balance: new Map(), txnCount: new Map(),
      catTxnCount: new Map(), countItems: new Map(), lastCount: new Map(),
    };
    D.accounts.forEach(a => {
      if (!X.personAccounts.has(a.person_id)) X.personAccounts.set(a.person_id, new Set());
      X.personAccounts.get(a.person_id).add(a.id);
      X.balance.set(a.id, a.opening_balance || 0);
      X.txnCount.set(a.id, 0);
    });
    D.categories.forEach(c => {
      if (c.parent_id) {
        if (!X.childCats.has(c.parent_id)) X.childCats.set(c.parent_id, new Set());
        X.childCats.get(c.parent_id).add(c.id);
      }
    });
    const bump = (m, k, v) => m.set(k, (m.get(k) || 0) + v);
    D.transactions.forEach(t => {
      if (X.balance.has(t.account_id)) {
        bump(X.balance, t.account_id, t.type === 'income' ? t.amount : -t.amount);
        bump(X.txnCount, t.account_id, 1);
      }
      if (t.type === 'transfer' && t.to_account_id && X.balance.has(t.to_account_id)) {
        bump(X.balance, t.to_account_id, t.amount);
        bump(X.txnCount, t.to_account_id, 1);
      }
      if (t.category_id) bump(X.catTxnCount, t.category_id, 1);
    });
    D.cash_count_items.forEach(i => {
      if (!X.countItems.has(i.count_id)) X.countItems.set(i.count_id, []);
      X.countItems.get(i.count_id).push(i);
    });
    D.cash_counts.forEach(c => {
      const cur = X.lastCount.get(c.account_id);
      if (!cur || c.counted_on > cur.counted_on || (c.counted_on === cur.counted_on && c.id > cur.id))
        X.lastCount.set(c.account_id, c);
    });
    D.X = X;
    return D;
  }
  const accountsOf = (D, personId) => D.X.personAccounts.get(Number(personId)) || new Set();

  // ------------------------------------------------------------------ people
  function getPerson(D, id) { return id == null ? null : D.X.people.get(Number(id)) || null; }

  function listPeople(D) {
    const [start, end] = monthBounds(currentMonth());
    return [...D.people].sort((a, b) => a.id - b.id).map(p => {
      const ids = accountsOf(D, p.id);
      let inc = 0, exp = 0;
      D.transactions.forEach(t => {
        if (!ids.has(t.account_id) || t.date < start || t.date > end) return;
        if (t.type === 'expense') exp += t.amount; else if (t.type === 'income') inc += t.amount;
      });
      const accts = D.accounts.filter(a => a.person_id === p.id);
      return Object.assign({}, p, {
        account_count: accts.filter(a => !a.is_archived).length,
        all_account_count: accts.length,
        month_expense: exp, month_income: inc, net_worth: netWorth(D, p.id).net,
      });
    });
  }

  function cleanPerson(D, form, excludeId) {
    const name = String(form.name || '').trim();
    if (!name) throw VE('Name is required.');
    if (name.length > 40) throw VE('Name is too long (max 40 characters).');
    if (D.people.some(p => lower(p.name) === lower(name) && p.id !== excludeId)) throw VE(`'${name}' is already in the list.`);
    let color = form.color || '#1f5f4a';
    if (!/^#[0-9a-fA-F]{6}$/.test(color)) color = '#1f5f4a';
    return { name, relation: String(form.relation || '').trim().slice(0, 30) || null, color };
  }

  function checkDeletePerson(D, personId) {
    const p = getPerson(D, personId);
    if (!p) throw VE('Person not found.');
    const n = D.accounts.filter(a => a.person_id === p.id).length;
    if (n) throw VE(`${p.name} still has ${n} account(s). Move them to someone else (edit each account) or delete them first.`);
    if (D.people.length <= 1) throw VE('You need at least one person.');
    return p;
  }

  // ------------------------------------------------------------------ accounts
  function enrichAccount(D, a) {
    const p = getPerson(D, a.person_id) || { name: '?', color: '#94a3b8' };
    const last = D.X.lastCount.get(a.id);
    return Object.assign({}, a, {
      person_name: p.name, person_color: p.color,
      balance: D.X.balance.get(a.id) || 0, txn_count: D.X.txnCount.get(a.id) || 0,
      last_counted_on: last ? last.counted_on : null, last_count_total: last ? last.total : null,
    });
  }
  function getAccount(D, id) { const a = D.X.accounts.get(Number(id)); return a ? enrichAccount(D, a) : null; }

  function listAccounts(D, opts) {
    const o = opts || {};
    return D.accounts
      .filter(a => (o.includeArchived || !a.is_archived) && (!o.personId || a.person_id === Number(o.personId)))
      .map(a => enrichAccount(D, a))
      .sort((a, b) => (a.is_archived - b.is_archived) || (a.person_id - b.person_id) || byNoCase(a.name, b.name));
  }

  /* [[person_name, [accounts...]], ...] in person order, for <optgroup> menus. */
  function accountsByPerson(accounts) {
    const groups = new Map();
    accounts.forEach(a => {
      const k = a.person_id;
      if (!groups.has(k)) groups.set(k, [a.person_name, []]);
      groups.get(k)[1].push(a);
    });
    return [...groups.values()];
  }

  function cleanAccount(D, form, excludeId) {
    const name = String(form.name || '').trim();
    if (!name) throw VE('Account name is required.');
    if (name.length > 60) throw VE('Account name is too long (max 60 characters).');
    const type = form.type || 'bank';
    if (!ACCOUNT_TYPES[type]) throw VE('Choose a valid account type.');
    const opening = toPaise(String(form.opening_balance == null ? '0' : form.opening_balance).trim() || '0', { allowNegative: true, allowZero: true });
    const last4 = String(form.last4 || '').trim();
    if (last4 && !/^\d{2,6}$/.test(last4)) throw VE('Last digits should be 2–6 numbers.');
    let color = form.color || '#2563eb';
    if (!/^#[0-9a-fA-F]{6}$/.test(color)) color = '#2563eb';
    const personId = Number(form.person_id) || 0;
    if (!personId || !getPerson(D, personId)) throw VE('Choose whose account this is.');
    const clash = D.accounts.find(a => lower(a.name) === lower(name) && a.person_id === personId && a.id !== excludeId);
    if (clash) throw VE(`${getPerson(D, personId).name} already has an account named '${name}'.`);
    return {
      person_id: personId, name, type, opening_balance: opening,
      institution: String(form.institution || '').trim() || null, last4: last4 || null, color,
      notes: String(form.notes || '').trim() || null,
      include_in_total: form.include_in_total && String(form.include_in_total) !== '0' ? 1 : 0,
    };
  }

  function checkDeleteAccount(D, id) {
    const a = getAccount(D, id);
    if (!a) throw VE('Account not found.');
    if (a.txn_count) throw VE(`'${a.name}' has ${a.txn_count} transaction(s). Archive it instead, or delete those transactions first.`);
    return a;
  }

  /* Every transaction touching this account with a running balance. Returns [rows newest-first, balance before start]. */
  function accountLedger(D, accountId, start, end) {
    const acct = getAccount(D, accountId);
    const rows = D.transactions.filter(t => t.account_id === acct.id || t.to_account_id === acct.id)
      .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0) ||
        ((a.time || '') < (b.time || '') ? -1 : (a.time || '') > (b.time || '') ? 1 : 0) || a.id - b.id);
    let running = acct.opening_balance, opening = running;
    const out = [];
    rows.forEach(t => {
      let effect;
      if (t.type === 'income') effect = t.amount;
      else if (t.type === 'expense') effect = -t.amount;
      else effect = t.account_id === acct.id ? -t.amount : t.amount;
      running += effect;
      if (start && t.date < start) { opening = running; return; }
      if (end && t.date > end) return;
      out.push(Object.assign(enrichTxn(D, t), { effect, running_balance: running }));
    });
    out.reverse();
    return [out, opening];
  }

  function netWorth(D, personId) {
    const accts = listAccounts(D, { personId });
    let assets = 0, liabilities = 0;
    accts.forEach(a => {
      if (!a.include_in_total) return;
      if (a.balance > 0) assets += a.balance; else liabilities += a.balance;
    });
    return { assets, liabilities, net: assets + liabilities };
  }

  // ------------------------------------------------------------------ categories
  function listCategories(D, ctype) {
    const cats = D.categories.filter(c => !ctype || c.type === ctype).map(c => {
      const parent = c.parent_id ? D.X.categories.get(c.parent_id) : null;
      return Object.assign({}, c, {
        parent_name: parent ? parent.name : null,
        full_name: parent ? parent.name + ' › ' + c.name : c.name,
        txn_count: D.X.catTxnCount.get(c.id) || 0,
        child_count: (D.X.childCats.get(c.id) || new Set()).size,
      });
    });
    cats.sort((a, b) => (a.type < b.type ? -1 : a.type > b.type ? 1 : 0) || byNoCase(a.full_name, b.full_name));
    return cats;
  }
  const getCategory = (D, id) => (id == null || id === '' ? null : D.X.categories.get(Number(id)) || null);

  function cleanCategory(D, form, excludeId) {
    const name = String(form.name || '').trim();
    if (!name) throw VE('Category name is required.');
    if (name.length > 50) throw VE('Category name is too long.');
    const type = form.type;
    if (type !== 'expense' && type !== 'income') throw VE('Category type must be expense or income.');
    let parentId = form.parent_id ? Number(form.parent_id) : null;
    if (parentId) {
      const parent = getCategory(D, parentId);
      if (!parent || parent.type !== type) throw VE('Parent category must be of the same type.');
      if (parent.parent_id) throw VE('Only one level of sub-categories is supported.');
      if (excludeId && parentId === excludeId) throw VE('A category cannot be its own parent.');
      if (excludeId && D.categories.some(c => c.parent_id === excludeId))
        throw VE('This category has sub-categories, so it cannot become a sub-category itself.');
    }
    if (D.categories.some(c => lower(c.name) === lower(name) && c.type === type && (c.parent_id || null) === parentId && c.id !== excludeId))
      throw VE(`Category '${name}' already exists.`);
    let color = form.color || '#64748b';
    if (!/^#[0-9a-fA-F]{6}$/.test(color)) color = '#64748b';
    if (excludeId) {
      const existing = getCategory(D, excludeId);
      if (existing && existing.type !== type && (D.X.catTxnCount.get(excludeId) || 0))
        throw VE("Can't change the type of a category that already has transactions.");
    }
    return { name, type, parent_id: parentId, color };
  }

  // ------------------------------------------------------------------ transactions
  function cleanTransaction(D, form) {
    const type = form.type;
    if (!TXN_TYPES.includes(type)) throw VE('Choose expense, income or transfer.');
    const data = {
      type, date: parseDate(form.date), time: parseTime(form.time), amount: toPaise(form.amount),
      description: String(form.description || '').trim().slice(0, 200) || null,
      notes: String(form.notes || '').replace(/\r\n?/g, '\n').trim().slice(0, 1000) || null,
      payment_method: String(form.payment_method || '').trim().slice(0, 40) || null,
      tags: null,
      account_id: Number(form.account_id) || 0, to_account_id: null, category_id: null,
    };
    // tags: free tags + (for expenses/income) one refund:<label> tag that ties a refundable expense to its refund
    const parts = splitTags(form.tags);
    const refund = type === 'transfer' ? '' : (refundSlug(form.refund_tag) || parts.refund);
    const closed = parts.closed.concat(tagList(form.refund_closed).map(refundSlug));
    data.tags = joinTags(parts.free, refund, closed) || null;
    const acct = D.X.accounts.get(data.account_id);
    if (!acct) throw VE('Choose an account.');
    if (type === 'transfer') {
      data.to_account_id = Number(form.to_account_id) || 0;
      if (!D.X.accounts.get(data.to_account_id)) throw VE('Choose the account the money goes to.');
      if (data.to_account_id === data.account_id) throw VE('Transfer accounts must be different.');
    } else if (form.category_id) {
      const cat = getCategory(D, form.category_id);
      if (!cat) throw VE('Category not found.');
      if (cat.type !== type) throw VE(`'${cat.name}' is an ${cat.type} category.`);
      data.category_id = cat.id;
    }
    return data;
  }

  // ------------------------------------------------------------------ tags & refunds
  /* A refundable expense carries the tag refund:<label>. A later income with the SAME tag is the refund.
     When the refunds cover the expenses (or the refund is closed by hand with refund-closed:<label>) it is closed. */
  const REFUND_PREFIX = 'refund:', CLOSED_PREFIX = 'refund-closed:';
  const tagList = s => String(s || '').split(',').map(x => x.trim()).filter(Boolean);
  const refundSlug = s => String(s || '').trim().toLowerCase().replace(/[\s,:]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);
  function splitTags(tags) {
    const out = { free: [], refund: '', closed: [] };
    tagList(tags).forEach(t => {
      const l = t.toLowerCase();
      if (l.startsWith(CLOSED_PREFIX)) out.closed.push(refundSlug(t.slice(CLOSED_PREFIX.length)));
      else if (l.startsWith(REFUND_PREFIX)) { const x = refundSlug(t.slice(REFUND_PREFIX.length)); if (x && !out.refund) out.refund = x; }
      else out.free.push(t);
    });
    out.free = out.free.join(', ');
    return out;
  }
  function joinTags(free, refund, closed) {
    const parts = tagList(free);
    if (refund) {
      parts.push(REFUND_PREFIX + refund);
      if ((closed || []).includes(refund)) parts.push(CLOSED_PREFIX + refund);
    }
    return parts.join(', ');
  }
  function refundGroups(D, personId) {
    const accts = personId ? accountsOf(D, personId) : null;
    const groups = new Map();
    D.transactions.forEach(t => {
      if (t.type === 'transfer' || !t.tags || (accts && !accts.has(t.account_id))) return;
      const sp = splitTags(t.tags);
      if (!sp.refund) return;
      let g = groups.get(sp.refund);
      if (!g) { g = { label: sp.refund, expenses: [], refunds: [], expense_total: 0, refunded_total: 0, manual_closed: false, last_date: '' }; groups.set(sp.refund, g); }
      if (t.type === 'expense') { g.expenses.push(t); g.expense_total += t.amount; if (sp.closed.includes(sp.refund)) g.manual_closed = true; }
      else { g.refunds.push(t); g.refunded_total += t.amount; }
      if (t.date > g.last_date) g.last_date = t.date;
    });
    const rank = { open: 0, partial: 0, orphan: 1, closed: 2 };
    return [...groups.values()].map(g => {
      g.outstanding = Math.max(g.expense_total - g.refunded_total, 0);
      g.written_off = g.manual_closed && g.outstanding > 0;
      g.status = !g.expenses.length ? 'orphan' : g.outstanding === 0 || g.manual_closed ? 'closed' : g.refunded_total > 0 ? 'partial' : 'open';
      g.expenses.sort(txnOrderDesc); g.refunds.sort(txnOrderDesc);
      return g;
    }).sort((a, b) => rank[a.status] - rank[b.status] || (a.last_date < b.last_date ? 1 : a.last_date > b.last_date ? -1 : 0));
  }

  function enrichTxn(D, t) {
    const c = t.category_id ? D.X.categories.get(t.category_id) : null;
    const pc = c && c.parent_id ? D.X.categories.get(c.parent_id) : null;
    const fa = D.X.accounts.get(t.account_id) || { name: '?', color: '#94a3b8' };
    const ta = t.to_account_id ? D.X.accounts.get(t.to_account_id) || { name: '?', color: '#94a3b8' } : null;
    const fp = getPerson(D, fa.person_id) || { name: '?', color: '#94a3b8' };
    const tp = ta ? getPerson(D, ta.person_id) || { name: '?' } : null;
    return Object.assign({}, t, {
      category_name: c ? c.name : null, category_color: c ? c.color : null,
      parent_category_name: pc ? pc.name : null,
      category_full: c ? (pc ? pc.name + ' › ' + c.name : c.name) : null,
      account_name: fa.name, account_color: fa.color,
      to_account_name: ta ? ta.name : null, to_account_color: ta ? ta.color : null,
      person_id: fa.person_id, person_name: fp.name, person_color: fp.color,
      to_person_id: ta ? ta.person_id : null, to_person_name: tp ? tp.name : null,
    });
  }

  function txnMatcher(D, f) {
    f = f || {};
    const accId = f.account_id ? Number(f.account_id) : null;
    const pAccts = f.person_id ? accountsOf(D, f.person_id) : null;
    let catSet = null;
    if (f.category_id && f.category_id !== 'none') {
      catSet = new Set();
      String(f.category_id).split(',').map(Number).filter(Boolean).forEach(cid => {
        catSet.add(cid); (D.X.childCats.get(cid) || new Set()).forEach(x => catSet.add(x));
      });
    }
    const q = f.q ? lower(String(f.q).trim()) : '';
    const type = TXN_TYPES.includes(f.type) ? f.type : null;
    return t => {
      if (f.start && t.date < f.start) return false;
      if (f.end && t.date > f.end) return false;
      if (accId && t.account_id !== accId && t.to_account_id !== accId) return false;
      if (pAccts && !pAccts.has(t.account_id) && !pAccts.has(t.to_account_id)) return false;
      if (f.category_id === 'none' && (t.category_id || t.type === 'transfer')) return false;
      if (catSet && !catSet.has(t.category_id)) return false;
      if (type && t.type !== type) return false;
      if (q && !(lower(t.description).includes(q) || lower(t.notes).includes(q) || lower(t.tags).includes(q) || lower(t.payment_method).includes(q))) return false;
      return true;
    };
  }
  const txnOrderDesc = (a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0) ||
    ((a.time || '') < (b.time || '') ? 1 : (a.time || '') > (b.time || '') ? -1 : 0) || b.id - a.id;

  function listTransactions(D, filters, limit, offset) {
    const rows = D.transactions.filter(txnMatcher(D, filters)).sort(txnOrderDesc);
    const slice = limit ? rows.slice(offset || 0, (offset || 0) + limit) : rows;
    return slice.map(t => enrichTxn(D, t));
  }

  function summarize(D, filters) {
    const s = { n: 0, income: 0, expense: 0, transfers: 0 };
    const match = txnMatcher(D, filters);
    D.transactions.forEach(t => {
      if (!match(t)) return;
      s.n++;
      if (t.type === 'income') s.income += t.amount;
      else if (t.type === 'expense') s.expense += t.amount;
      else s.transfers += t.amount;
    });
    return s;
  }

  function recentDescriptions(D, personId, limit) {
    const ids = personId ? accountsOf(D, personId) : null;
    const latest = new Map();
    D.transactions.forEach(t => {
      if (!t.description || (ids && !ids.has(t.account_id))) return;
      if (!latest.has(t.description) || latest.get(t.description) < t.id) latest.set(t.description, t.id);
    });
    return [...latest.entries()].sort((a, b) => b[1] - a[1]).slice(0, limit || 200).map(e => e[0]);
  }

  /* One line, e.g. '05 Nov 2026 · Expense ₹120.00 · Priya's Cash · Auto to office'. */
  function describeTransaction(D, t) {
    const a = getAccount(D, t.account_id);
    const parts = [niceDate(t.date) + (t.time ? ' ' + t.time : ''),
      t.type[0].toUpperCase() + t.type.slice(1) + ' ' + formatInr(t.amount),
      a ? `${a.person_name}'s ${a.name}` : '?'];
    if (t.to_account_id) {
      const to = getAccount(D, t.to_account_id);
      if (to) parts[2] += ` → ${to.person_name}'s ${to.name}`;
    }
    if (t.description) parts.push(t.description);
    return parts.join(' · ');
  }

  // ------------------------------------------------------------------ budgets
  /* A budget covers one or more categories: category_id is the first, category_ids the full comma list. */
  function budgetCatIds(b) {
    const ids = String(b.category_ids || '').split(',').map(Number).filter(Boolean);
    return ids.length ? ids : [Number(b.category_id)];
  }
  function budgetsForMonth(D, month, personId) {
    const [start, end] = monthBounds(month);
    const pid = personId ? Number(personId) : null;
    return D.budgets.filter(b => b.month === month && (b.person_id || null) === pid).map(b => {
      const ids = budgetCatIds(b).filter(id => D.X.categories.has(id));
      const c = D.X.categories.get(ids[0]) || { name: '?', color: '#94a3b8' };
      const cats = new Set();
      ids.forEach(id => { cats.add(id); (D.X.childCats.get(id) || new Set()).forEach(x => cats.add(x)); });
      const accts = b.person_id ? accountsOf(D, b.person_id) : null;
      let spent = 0;
      D.transactions.forEach(t => {
        if (t.type === 'expense' && t.date >= start && t.date <= end && cats.has(t.category_id) &&
          (!accts || accts.has(t.account_id))) spent += t.amount;
      });
      const pct = b.amount_limit ? pyRound(spent * 100 / b.amount_limit) : 0;
      return Object.assign({}, b, {
        cat_ids: ids, category_name: ids.map(id => D.X.categories.get(id).name).join(' + ') || c.name, category_color: c.color, spent, remaining: b.amount_limit - spent, pct,
        status: pct > 100 ? 'over' : pct >= 80 ? 'warn' : 'ok',
      });
    }).filter(b => b.cat_ids.length).sort((a, b) => byNoCase(a.category_name, b.category_name));
  }

  function cleanBudget(D, categoryIds, month, amount, personId) {
    if (!validMonth(month)) throw VE('Invalid month.');
    const ids = [...new Set([].concat(categoryIds || []).map(Number).filter(Boolean))].sort((a, b) => a - b);
    if (!ids.length) throw VE('Choose at least one expense category.');
    ids.forEach(id => { const cat = getCategory(D, id); if (!cat || cat.type !== 'expense') throw VE('Choose expense categories only.'); });
    if (personId && !getPerson(D, personId)) throw VE('Person not found.');
    return { category_id: ids[0], category_ids: ids.length > 1 ? ids.join(',') : '', month, person_id: personId ? Number(personId) : null, amount_limit: toPaise(amount) };
  }
  const budgetKey = b => budgetCatIds(b).slice().sort((x, y) => x - y).join(',');
  const findBudget = (D, categoryIds, month, personId) => {
    const key = [].concat(categoryIds).map(Number).filter(Boolean).sort((x, y) => x - y).join(',');
    return D.budgets.find(b => b.month === month && (b.person_id || null) === (personId ? Number(personId) : null) && budgetKey(b) === key);
  };

  // ------------------------------------------------------------------ reports
  function scopeMatch(D, accountId, personId) {
    if (accountId) { const id = Number(accountId); return t => t.account_id === id; }
    if (personId) { const ids = accountsOf(D, personId); return t => ids.has(t.account_id); }
    return () => true;
  }

  /* Totals per category. With rollup, sub-categories are added to their parent. */
  function categoryBreakdown(D, start, end, ctype, opts) {
    const o = opts || {};
    const rollup = o.rollup !== false;
    const inScope = scopeMatch(D, o.accountId, o.personId);
    const groups = new Map();
    D.transactions.forEach(t => {
      if (t.type !== (ctype || 'expense') || t.date < start || t.date > end || !inScope(t)) return;
      const c = t.category_id ? D.X.categories.get(t.category_id) : null;
      const key = c ? (rollup ? (c.parent_id || c.id) : c.id) : null;
      const g = groups.get(key) || { total: 0, n: 0 };
      g.total += t.amount; g.n++;
      groups.set(key, g);
    });
    const cats = new Map(listCategories(D).map(c => [c.id, c]));
    const out = [...groups.entries()].map(([cid, g]) => {
      const c = cid != null ? cats.get(cid) : null;
      return {
        category_id: cid, name: c ? (rollup ? c.name : c.full_name) : 'Uncategorised',
        color: c ? c.color : '#94a3b8', total: g.total, count: g.n,
      };
    }).sort((a, b) => b.total - a.total);
    const grand = out.reduce((s, x) => s + x.total, 0) || 1;
    out.forEach(x => { x.pct = round1(x.total * 100 / grand); });
    return out;
  }

  function monthlyTrend(D, months, endMonth, opts) {
    const o = opts || {};
    endMonth = endMonth || currentMonth();
    const first = shiftMonth(endMonth, -(months - 1));
    const start = monthBounds(first)[0], end = monthBounds(endMonth)[1];
    const inScope = scopeMatch(D, o.accountId, o.personId);
    const by = new Map();
    D.transactions.forEach(t => {
      if ((t.type !== 'income' && t.type !== 'expense') || t.date < start || t.date > end || !inScope(t)) return;
      const k = t.date.slice(0, 7), r = by.get(k) || { income: 0, expense: 0 };
      r[t.type] += t.amount; by.set(k, r);
    });
    const out = [];
    for (let i = 0; i < months; i++) {
      const m = shiftMonth(first, i), r = by.get(m) || { income: 0, expense: 0 };
      out.push({ month: m, label: shortMonthLabel(m), income: r.income, expense: r.expense, net: r.income - r.expense });
    }
    return out;
  }

  function accountBreakdown(D, start, end, personId) {
    const ids = personId ? accountsOf(D, personId) : null;
    const by = new Map();
    D.transactions.forEach(t => {
      if ((t.type !== 'income' && t.type !== 'expense') || t.date < start || t.date > end) return;
      if (ids && !ids.has(t.account_id)) return;
      const a = D.X.accounts.get(t.account_id);
      if (!a) return;
      const r = by.get(a.id) || { id: a.id, name: a.name, color: a.color, person_name: (getPerson(D, a.person_id) || {}).name, income: 0, expense: 0 };
      r[t.type] += t.amount; by.set(a.id, r);
    });
    return [...by.values()].sort((a, b) => b.expense - a.expense);
  }

  /* Income and expense per person in a date range (transfers excluded). */
  function personBreakdown(D, start, end) {
    const out = [...D.people].sort((a, b) => a.id - b.id).map(p => {
      const ids = accountsOf(D, p.id);
      let income = 0, expense = 0;
      D.transactions.forEach(t => {
        if (!ids.has(t.account_id) || t.date < start || t.date > end) return;
        if (t.type === 'income') income += t.amount; else if (t.type === 'expense') expense += t.amount;
      });
      return { id: p.id, name: p.name, color: p.color, income, expense };
    });
    const totalExp = out.reduce((s, r) => s + r.expense, 0) || 1;
    out.forEach(r => { r.net = r.income - r.expense; r.pct = round1(r.expense * 100 / totalExp); });
    return out;
  }

  function dashboardData(D, month, personId) {
    const [start, end] = monthBounds(month);
    const scope = personId ? { person_id: personId } : {};
    const summary = summarize(D, Object.assign({ start, end }, scope));
    const [ps, pe] = monthBounds(shiftMonth(month, -1));
    const prev = summarize(D, Object.assign({ start: ps, end: pe }, scope));
    return {
      month, month_label: monthLabel(month), summary, prev,
      savings_rate: summary.income ? pyRound((summary.income - summary.expense) * 100 / summary.income) : null,
      accounts: listAccounts(D, { personId }), net_worth: netWorth(D, personId),
      recent: listTransactions(D, scope, 8),
      budgets: budgetsForMonth(D, month, personId),
      top_categories: categoryBreakdown(D, start, end, 'expense', { personId }).slice(0, 6),
      trend: monthlyTrend(D, 6, month, { personId }),
      people_summary: personId ? null : personBreakdown(D, start, end),
    };
  }

  // ------------------------------------------------------------------ cash counts
  const DENOM_LABEL = new Map(DENOMINATIONS.map(([k, v, l]) => [k + v, l]));
  const DENOM_ORDER = new Map(DENOMINATIONS.map(([k, v], i) => [k + v, i]));
  const denominationLabel = (kind, value) =>
    (DENOM_LABEL.get(kind + value) || formatInr(value, { decimals: value % 100 !== 0 })) + ' ' + kind;

  /* Recorded balance at the end of `onDate`. */
  function balanceAsOf(D, accountId, onDate) {
    const a = D.X.accounts.get(Number(accountId));
    if (!a) return 0;
    let b = a.opening_balance || 0;
    D.transactions.forEach(t => {
      if (t.date > onDate) return;
      if (t.account_id === a.id) b += t.type === 'income' ? t.amount : -t.amount;
      if (t.type === 'transfer' && t.to_account_id === a.id) b += t.amount;
    });
    return b;
  }

  function cashCount(D, id) {
    const c = D.X.cash_counts.get(Number(id));
    if (!c) return null;
    const items = (D.X.countItems.get(c.id) || []).map(i => Object.assign({}, i, {
      label: denominationLabel(i.kind, i.denomination), value: i.denomination * i.quantity,
    })).sort((a, b) => ((DENOM_ORDER.has(a.kind + a.denomination) ? DENOM_ORDER.get(a.kind + a.denomination) : 99) -
      (DENOM_ORDER.has(b.kind + b.denomination) ? DENOM_ORDER.get(b.kind + b.denomination) : 99)) || b.denomination - a.denomination);
    return Object.assign({}, c, {
      items, difference: c.total - c.book_balance,
      notes_total: items.filter(i => i.kind === 'note').reduce((s, i) => s + i.value, 0),
      coins_total: items.filter(i => i.kind === 'coin').reduce((s, i) => s + i.value, 0),
      pieces: items.reduce((s, i) => s + i.quantity, 0),
    });
  }
  function latestCashCount(D, accountId) {
    const c = D.X.lastCount.get(Number(accountId));
    return c ? cashCount(D, c.id) : null;
  }
  function listCashCounts(D, accountId) {
    return D.cash_counts.filter(c => c.account_id === Number(accountId))
      .sort((a, b) => (a.counted_on < b.counted_on ? 1 : a.counted_on > b.counted_on ? -1 : 0) || b.id - a.id)
      .map(c => Object.assign({}, c, {
        difference: c.total - c.book_balance,
        pieces: (D.X.countItems.get(c.id) || []).reduce((s, i) => s + i.quantity, 0),
      }));
  }

  /* Read qty_note_50000-style fields into [{kind, denomination, quantity}]. */
  function parseCountForm(form) {
    const items = [];
    DENOMINATIONS.forEach(([kind, value, label]) => {
      const raw = String(form['qty_' + kind + '_' + value] || '').trim();
      if (!raw) return;
      if (!/^\d+$/.test(raw)) throw VE(`Enter a whole number for ${label} ${kind}s.`);
      const qty = Number(raw);
      if (qty > MAX_PIECES) throw VE(`${qty} × ${label} ${kind} looks too large.`);
      if (qty) items.push({ kind, denomination: value, quantity: qty });
    });
    return items;
  }

  /* Validates a count. Returns {count, items, adjustment} where adjustment is a transaction or null. */
  function planCashCount(D, accountId, form, adjust) {
    const acct = getAccount(D, accountId);
    if (!acct) throw VE('Account not found.');
    if (acct.type !== 'cash') throw VE('Notes and coins can only be counted for cash accounts.');
    const today = todayIso();
    const countedOn = parseDate(form.counted_on || today);
    if (countedOn > today) throw VE("The count date can't be in the future.");
    const items = parseCountForm(form);
    const total = items.reduce((s, i) => s + i.denomination * i.quantity, 0);
    const book = balanceAsOf(D, acct.id, countedOn);
    const diff = total - book;
    let adjustment = null;
    if (adjust && diff) {
      const [catName, type] = diff > 0 ? ['Other Income', 'income'] : ['Miscellaneous', 'expense'];
      const cat = D.categories.find(c => c.name === catName && c.type === type && !c.parent_id);
      adjustment = cleanTransaction(D, {
        type, date: countedOn, amount: paiseToInput(Math.abs(diff)), account_id: acct.id,
        time: countedOn === today ? nowHHMM() : null, category_id: cat ? cat.id : null, payment_method: 'Cash',
        description: 'Cash count adjustment (' + (diff > 0 ? 'extra cash found' : 'cash missing') + ')', tags: 'cash-count',
      });
    }
    return {
      count: { account_id: acct.id, counted_on: countedOn, total, book_balance: book,
        note: String(form.note || '').trim().slice(0, 200) || null },
      items, adjustment, difference: diff,
    };
  }

  // ------------------------------------------------------------------ CSV
  function countOutsideQuotes(line, d) {
    let n = 0, q = false;
    for (const ch of line) { if (ch === '"') q = !q; else if (ch === d && !q) n++; }
    return n;
  }
  function sniffDelimiter(sample) {
    const lines = sample.split(/\r?\n/).filter(l => l.trim()).slice(0, 30);
    let best = ',', bestScore = 0;
    [',', ';', '\t', '|'].forEach(d => {
      const counts = lines.map(l => countOutsideQuotes(l, d)).filter(c => c > 0);
      if (!counts.length) return;
      const freq = new Map();
      counts.forEach(c => freq.set(c, (freq.get(c) || 0) + 1));
      const score = Math.max(...freq.values());
      if (score > bestScore) { best = d; bestScore = score; }
    });
    return best;
  }
  function parseCsv(text, delim) {
    const rows = [];
    let row = [], field = '', q = false, i = 0;
    const n = text.length;
    while (i < n) {
      const ch = text[i];
      if (q) {
        if (ch === '"') { if (text[i + 1] === '"') { field += '"'; i++; } else q = false; }
        else field += ch;
      } else if (ch === '"') q = true;
      else if (ch === delim) { row.push(field); field = ''; }
      else if (ch === '\n' || ch === '\r') {
        if (ch === '\r' && text[i + 1] === '\n') i++;
        row.push(field); rows.push(row); row = []; field = '';
      } else field += ch;
      i++;
    }
    if (field !== '' || row.length) { row.push(field); rows.push(row); }
    return rows;
  }
  function csvCell(v) {
    const s = v == null ? '' : String(v);
    return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  }

  const EXPORT_FIELDS = ['date', 'time', 'type', 'amount', 'person', 'account', 'to_person', 'to_account',
    'category', 'description', 'payment_method', 'tags', 'notes'];

  function exportCsv(D, filters) {
    const lines = [EXPORT_FIELDS.join(',')];
    listTransactions(D, filters).reverse().forEach(t => {
      lines.push([t.date, t.time || '', t.type, paiseToInput(t.amount), t.person_name, t.account_name,
        t.to_person_name || '', t.to_account_name || '', t.category_full || '', t.description || '',
        t.payment_method || '', t.tags || '', t.notes || ''].map(csvCell).join(','));
    });
    return '﻿' + lines.join('\r\n') + '\r\n';
  }

  const HEADER_ALIASES = {
    date: ['date', 'txn date', 'transaction date', 'value date', 'posting date', 'value dt', 'tran date',
      'date & time', 'date/time', 'datetime', 'transaction date & time'],
    time: ['time', 'txn time', 'transaction time'],
    description: ['description', 'narration', 'particulars', 'remarks', 'details', 'transaction details',
      'transaction remarks', 'memo'],
    amount: ['amount', 'amount (inr)', 'amt', 'transaction amount', 'amount(inr)'],
    debit: ['debit', 'withdrawal', 'withdrawal amt.', 'withdrawal amt', 'withdrawal amount', 'debit amount', 'dr',
      'withdrawal (dr)', 'debit(inr)'],
    credit: ['credit', 'deposit', 'deposit amt.', 'deposit amt', 'deposit amount', 'credit amount', 'cr',
      'deposit (cr)', 'credit(inr)'],
    type: ['type', 'transaction type', 'dr/cr', 'cr/dr'],
    category: ['category'],
    person: ['person', 'owner', 'member'],
    account: ['account', 'account name'],
    to_person: ['to_person', 'to person'],
    to_account: ['to_account', 'to account'],
    payment_method: ['payment_method', 'payment method', 'mode'],
    tags: ['tags', 'tag'],
    notes: ['notes', 'note'],
  };
  function mapHeaders(headers) {
    const mapping = {}, norm = headers.map(h => lower(String(h || '').trim()));
    Object.keys(HEADER_ALIASES).forEach(key => {
      const i = norm.findIndex(h => HEADER_ALIASES[key].includes(h));
      if (i >= 0) mapping[key] = i;
    });
    return mapping;
  }

  /* Parses a bank statement or this app's own export. Returns {result, toInsert}; nothing is saved here. */
  function planCsvImport(D, fileText, defaultAccountId, skipDuplicates) {
    if (fileText.charCodeAt(0) === 0xfeff) fileText = fileText.slice(1);
    const rows = parseCsv(fileText, sniffDelimiter(fileText.slice(0, 4096)));
    let headerIdx = -1;
    for (let i = 0; i < Math.min(rows.length, 30); i++) {
      const m = mapHeaders(rows[i]);
      if ('date' in m && ('amount' in m || 'debit' in m || 'credit' in m)) { headerIdx = i; break; }
    }
    if (headerIdx < 0) throw VE("Couldn't find a header row with a Date column and an Amount (or Debit/Credit) column.");
    const mapping = mapHeaders(rows[headerIdx]);

    const byPair = new Map(), byName = new Map();
    listAccounts(D, { includeArchived: true }).forEach(a => {
      byPair.set(lower(a.person_name) + '\u0000' + lower(a.name), a.id);
      if (!byName.has(lower(a.name))) byName.set(lower(a.name), []);
      byName.get(lower(a.name)).push(a.id);
    });
    const resolve = (person, name) => {
      if (person) {
        const id = byPair.get(lower(person) + '\u0000' + lower(name));
        if (!id) throw VE(`${person} has no account named '${name}'.`);
        return id;
      }
      const ids = byName.get(lower(name)) || [];
      if (!ids.length) throw VE(`Unknown account '${name}'.`);
      if (ids.length > 1) throw VE(`More than one person has an account named '${name}' — add a Person column to the file.`);
      return ids[0];
    };
    const catsByName = new Map();
    listCategories(D).forEach(c => {
      catsByName.set(lower(c.full_name) + '|' + c.type, c.id);
      const k = lower(c.name) + '|' + c.type;
      if (!catsByName.has(k)) catsByName.set(k, c.id);
    });
    const cell = (row, key) => { const i = mapping[key]; return i != null && i < row.length ? String(row[i] || '').trim() : ''; };

    const result = { imported: 0, duplicates: 0, errors: [], skipped_blank: 0 };
    const toInsert = [];
    const existing = D.transactions.slice();
    for (let r = headerIdx + 1; r < rows.length; r++) {
      const row = rows[r], lineNo = r + 1;
      if (!row.some(c => String(c || '').trim())) { result.skipped_blank++; continue; }
      try {
        let rawDate = cell(row, 'date');
        if (!rawDate) { result.skipped_blank++; continue; }
        let rawTime;
        [rawDate, rawTime] = splitDatetime(rawDate);
        const form = { date: rawDate, time: cell(row, 'time') || rawTime, description: cell(row, 'description'),
          payment_method: cell(row, 'payment_method'), tags: cell(row, 'tags'), notes: cell(row, 'notes') };
        const acctName = cell(row, 'account');
        form.account_id = acctName ? resolve(cell(row, 'person'), acctName) : defaultAccountId;
        let type = lower(cell(row, 'type'));
        if (['dr', 'debit', 'd'].includes(type)) type = 'expense';
        else if (['cr', 'credit', 'c'].includes(type)) type = 'income';
        if ('amount' in mapping && cell(row, 'amount')) {
          let raw = cell(row, 'amount');
          let neg = raw.startsWith('-') || raw.startsWith('(');
          raw = raw.replace(/^[()]+|[()]+$/g, '');
          if (lower(raw).endsWith('dr')) { neg = true; raw = raw.slice(0, -2); }
          else if (lower(raw).endsWith('cr')) raw = raw.slice(0, -2);
          const paise = toPaise(raw, { allowNegative: true });
          if (!TXN_TYPES.includes(type)) type = neg || paise < 0 ? 'expense' : 'income';
          form.amount = paiseToInput(Math.abs(paise));
        } else {
          const debit = cell(row, 'debit'), credit = cell(row, 'credit');
          const d = debit ? toPaise(debit, { allowZero: true }) : 0;
          const c = credit ? toPaise(credit, { allowZero: true }) : 0;
          let amt;
          if (d && !c) { type = 'expense'; amt = d; } else if (c && !d) { type = 'income'; amt = c; }
          else throw VE('Row needs exactly one of Debit or Credit.');
          form.amount = paiseToInput(amt);
        }
        form.type = type;
        if (type === 'transfer') {
          const toName = cell(row, 'to_account');
          if (!toName) throw VE('Transfer row has no to_account.');
          form.to_account_id = resolve(cell(row, 'to_person'), toName);
        } else {
          const cname = lower(cell(row, 'category'));
          if (cname) form.category_id = catsByName.get(cname + '|' + type) || null;
        }
        if (skipDuplicates) {
          const dIso = parseDate(form.date), amt = toPaise(form.amount), tNorm = parseTime(form.time);
          const desc = (form.description || '').slice(0, 200), acc = Number(form.account_id);
          const dup = existing.some(t => t.date === dIso && t.amount === amt && t.type === type && t.account_id === acc &&
            (t.description || '') === desc && (tNorm == null || t.time == null || t.time === tNorm));
          if (dup) { result.duplicates++; continue; }
        }
        const clean = cleanTransaction(D, form);
        toInsert.push(clean);
        existing.push(clean);
        result.imported++;
      } catch (e) {
        if (!(e instanceof ValidationError)) throw e;
        if (result.errors.length < 50) result.errors.push(`Line ${lineNo}: ${e.message}`);
      }
    }
    return { result, toInsert };
  }

  root.Ledger = {
    splitTags, joinTags, refundSlug, refundGroups, REFUND_PREFIX,
    ValidationError, ACCOUNT_TYPES, ACCOUNT_TYPE_ORDER, TXN_TYPES, PAYMENT_METHODS, DENOMINATIONS, DEFAULT_CATEGORIES,
    MONTHS, pyRound, toPaise, formatInr, inr, inr0, paiseToInput, parseDate, parseTime, splitDatetime,
    todayIso, nowHHMM, nowStamp, currentMonth, addDays, daysBetween, monthBounds, validMonth, shiftMonth, monthLabel,
    shortMonthLabel, niceDate, niceTime, fyStart,
    buildIndex, getPerson, listPeople, cleanPerson, checkDeletePerson,
    getAccount, listAccounts, accountsByPerson, cleanAccount, checkDeleteAccount, accountLedger, netWorth,
    listCategories, getCategory, cleanCategory,
    cleanTransaction, enrichTxn, listTransactions, summarize, recentDescriptions, describeTransaction,
    budgetsForMonth, cleanBudget, findBudget, budgetCatIds,
    categoryBreakdown, monthlyTrend, accountBreakdown, personBreakdown, dashboardData,
    denominationLabel, balanceAsOf, cashCount, latestCashCount, listCashCounts, parseCountForm, planCashCount,
    sniffDelimiter, parseCsv, exportCsv, planCsvImport,
  };
})(typeof window !== 'undefined' ? window : globalThis);
