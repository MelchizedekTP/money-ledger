/* Reads the old Money Ledger finance.db (SQLite) in the browser, so it can be written into the sheet.
   Works with every earlier version of the file. Nothing is uploaded anywhere except your Google Sheet. */
(function (root) {
  'use strict';
  const L = root.Ledger;
  let sqlPromise = null;

  function loadSqlJs() {
    if (sqlPromise) return sqlPromise;
    sqlPromise = new Promise((resolve, reject) => {
      const done = () => root.initSqlJs({ locateFile: f => 'vendor/' + f }).then(resolve, reject);
      if (root.initSqlJs) return done();
      const s = document.createElement('script');
      s.src = 'vendor/sql-wasm.js';
      s.onload = done;
      s.onerror = () => { sqlPromise = null; reject(new Error('Could not load the database reader (vendor/sql-wasm.js).')); };
      document.head.appendChild(s);
    });
    return sqlPromise;
  }

  async function readFinanceDb(file) {
    const SQL = await loadSqlJs();
    const bytes = new Uint8Array(await file.arrayBuffer());
    if (bytes.length < 100 || new TextDecoder().decode(bytes.slice(0, 15)) !== 'SQLite format 3')
      throw new L.ValidationError(`${file.name} is not a database file. Pick finance.db from the old app's data folder.`);
    // The old app keeps its file in WAL mode; this reader opens it as a normal (rollback-journal) file.
    if (bytes[18] === 2) bytes[18] = 1;
    if (bytes[19] === 2) bytes[19] = 1;
    const db = new SQL.Database(bytes);
    try {
      const tables = new Set(db.exec("SELECT name FROM sqlite_master WHERE type='table'")[0].values.map(r => r[0]));
      if (!tables.has('accounts') || !tables.has('transactions'))
        throw new L.ValidationError(`${file.name} doesn't look like a Money Ledger database (no accounts or transactions table).`);
      const rows = t => {
        if (!tables.has(t)) return [];
        const r = db.exec('SELECT * FROM ' + t);
        if (!r.length) return [];
        return r[0].values.map(v => Object.fromEntries(r[0].columns.map((c, i) => [c, v[i]])));
      };
      const notes = [];
      const users = new Map(rows('users').map(u => [u.id, u.username]));
      const who = id => (id != null && users.has(id) ? users.get(id) : null);
      const nz = v => (v === undefined ? null : v);

      let people = rows('people').map(p => ({ id: p.id, name: p.name, relation: nz(p.relation), color: p.color || '#1f5f4a', created_at: nz(p.created_at) }));
      if (!people.length) people = [{ id: 1, name: 'Me', relation: 'Self', color: '#1f5f4a', created_at: L.nowStamp() }];
      const firstPerson = people[0].id;

      let pending = 0;
      const accounts = rows('accounts').map(a => {
        if (a.status === 'pending') pending++;
        return { id: a.id, person_id: a.person_id != null ? a.person_id : firstPerson, name: a.name, type: a.type,
          opening_balance: a.opening_balance || 0, institution: nz(a.institution), last4: a.last4 != null ? String(a.last4) : null,
          color: a.color || '#2563eb', notes: nz(a.notes), include_in_total: a.include_in_total == null ? 1 : (a.include_in_total ? 1 : 0),
          is_archived: a.is_archived ? 1 : 0, created_by: who(a.created_by), created_at: nz(a.created_at) };
      });
      if (pending) notes.push(`${pending} account(s) that were waiting for approval are now normal accounts.`);

      const categories = rows('categories').map(c => ({ id: c.id, name: c.name, type: c.type, parent_id: nz(c.parent_id), color: c.color || '#64748b' }));
      const transactions = rows('transactions').map(t => ({ id: t.id, date: t.date, time: nz(t.time), amount: t.amount, type: t.type,
        account_id: t.account_id, to_account_id: nz(t.to_account_id), category_id: nz(t.category_id), description: nz(t.description),
        payment_method: nz(t.payment_method), tags: nz(t.tags), created_by: who(t.created_by), created_at: nz(t.created_at), updated_at: nz(t.updated_at) }));
      const budgets = rows('budgets').map(b => ({ id: b.id, category_id: b.category_id, person_id: nz(b.person_id), month: b.month, amount_limit: b.amount_limit }));
      const cash_counts = rows('cash_counts').map(c => ({ id: c.id, account_id: c.account_id, counted_on: c.counted_on, total: c.total,
        book_balance: c.book_balance, note: nz(c.note), adjustment_txn_id: nz(c.adjustment_txn_id), created_at: nz(c.created_at) }));
      const cash_count_items = rows('cash_count_items').map(i => ({ count_id: i.count_id, kind: i.kind, denomination: i.denomination, quantity: i.quantity }));

      if (users.size) notes.push('Old usernames and passwords are not used any more: share the Google Sheet with each person instead.');
      const open = rows('change_requests').filter(r => r.status === 'open').length;
      if (open) notes.push(`${open} open change request(s) were not moved; check them in the old app.`);

      const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
      return {
        tables: { people, accounts, categories, transactions, budgets, cash_counts, cash_count_items },
        counts: [plural(people.length, 'person').replace('persons', 'people'), plural(accounts.length, 'account'),
          plural(transactions.length, 'transaction'), plural(categories.length, 'category').replace('categorys', 'categories'),
          plural(budgets.length, 'budget'), plural(cash_counts.length, 'cash count')].join(', '),
        notes,
      };
    } finally { db.close(); }
  }

  root.LedgerImport = { readFinanceDb };
})(window);
