/* Money Ledger web app: pages, forms and navigation. Data lives in Google Sheets (see sheets.js). */
(function () {
  'use strict';
  const L = window.Ledger, S = window.Store, CFG = window.LEDGER_CONFIG || {};
  const $ = s => document.querySelector(s);
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const inr = L.inr, inr0 = L.inr0, nd = L.niceDate, nt = L.niceTime;
  const sel = (a, b) => (String(a) === String(b) ? 'selected' : '');
  const initial = n => esc(String(n || '?').slice(0, 1).toUpperCase());
  const D = () => S.D;
  const PER_PAGE = 50;

  /* ------------------------------------------------------------ small UI helpers */
  const queued = [];
  function flash(msg, cat) { queued.push([msg, cat || 'success']); }
  function showNow(msg, cat) {
    const stack = $('#flashStack');
    if (!stack) return alert(msg);
    stack.insertAdjacentHTML('beforeend', `<div class="flash ${cat || 'error'}" role="alert"><span>${esc(msg)}</span><button type="button" aria-label="Dismiss" data-dismiss>×</button></div>`);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }
  function busy(on, text) {
    const b = $('#busy');
    b.classList.toggle('show', !!on);
    $('#busyText').textContent = text || 'Saving…';
  }
  function download(name, text, type) {
    const blob = new Blob([text], { type: type || 'text/csv;charset=utf-8' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob); a.download = name;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  }
  function formObj(form) {
    const o = {};
    new FormData(form).forEach((v, k) => { o[k] = typeof v === 'string' ? v : v; });
    return o;
  }
  function viewPersonId() {
    let v = null;
    try { v = Number(localStorage.getItem('ml_view')) || null; } catch (e) { /* ignore */ }
    return v && L.getPerson(D(), v) ? v : null;
  }
  function setView(pid) { try { if (pid) localStorage.setItem('ml_view', pid); else localStorage.removeItem('ml_view'); } catch (e) { /* ignore */ } }
  const ordered = (accts, pid) => (pid ? [...accts].sort((a, b) => (a.person_id === pid ? 0 : 1) - (b.person_id === pid ? 0 : 1)) : accts);

  /* ------------------------------------------------------------ routing */
  function parseHash() {
    const h = (location.hash || '#/').slice(1);
    const i = h.indexOf('?');
    return { path: i >= 0 ? h.slice(0, i) : h || '/', params: new URLSearchParams(i >= 0 ? h.slice(i + 1) : '') };
  }
  const go = path => { if (location.hash === '#' + path) render(); else location.hash = '#' + path; };
  const qs = obj => { const p = new URLSearchParams(); Object.keys(obj).forEach(k => { if (obj[k] !== '' && obj[k] != null) p.set(k, obj[k]); }); const s = p.toString(); return s ? '?' + s : ''; };
  const currentPath = () => (location.hash || '#/').slice(1);

  /* ------------------------------------------------------------ shared fragments */
  function txnAmount(t) {
    if (t.type === 'income') return `<span class="pos">+${inr(t.amount)}</span>`;
    if (t.type === 'expense') return `<span class="neg">−${inr(t.amount)}</span>`;
    return `<span class="muted">${inr(t.amount)}</span>`;
  }
  function txnLabel(t) {
    if (t.type === 'transfer') return '<span class="chip">⇄ Transfer</span>';
    if (t.category_name) return `<span class="chip"><span class="dot" style="background:${esc(t.category_color)}"></span>${esc(t.category_full || t.category_name)}</span>`;
    return '<span class="chip faint">Uncategorised</span>';
  }
  function txnAccount(t, vp) {
    if (t.type === 'transfer') {
      if (t.person_id !== t.to_person_id) return `<span class="small">${esc(t.person_name)}’s ${esc(t.account_name)} → ${esc(t.to_person_name)}’s ${esc(t.to_account_name)}</span>`;
      return `<span class="small">${vp ? '' : esc(t.person_name) + ': '}${esc(t.account_name)} → ${esc(t.to_account_name)}</span>`;
    }
    return `<span class="small"><span class="dot" style="background:${esc(t.account_color)}"></span> ${vp ? '' : esc(t.person_name) + ' · '}${esc(t.account_name)}</span>`;
  }
  const emptyState = (title, text, link, linkText) => `<div class="empty"><div class="big">${esc(title)}</div><div>${text}</div>${link ? `<p><a class="btn btn-primary" href="#${link}">${esc(linkText)}</a></p>` : ''}</div>`;
  const dateCell = t => `${nd(t.date)}${t.time ? `<div class="faint">${nt(t.time)}</div>` : ''}`;
  /* meta line under a transaction title: payment method, #tags and a refund badge; plus the remarks */
  function txnMeta(t, rIdx) {
    const sp = L.splitTags(t.tags), bits = [];
    if (t.payment_method) bits.push(esc(t.payment_method));
    if (sp.free) bits.push('#' + esc(sp.free.replace(/, /g, ' #')));
    let badge = '';
    if (sp.refund && t.type !== 'transfer') {
      const g = rIdx && rIdx.get(sp.refund);
      const st = t.type === 'income' ? 'got' : g ? g.status : 'open';
      const txt = t.type === 'income' ? 'Refund received' : st === 'closed' ? (g && g.written_off ? 'Refund closed' : 'Refunded') : st === 'partial' ? 'Refund part-received' : 'Refund pending';
      badge = `<a class="rf-badge rf-${st}" href="#/refunds?status=all&tag=${encodeURIComponent(sp.refund)}" title="${esc(sp.refund)}">↩ ${txt}: ${esc(sp.refund)}</a>`;
    }
    return (bits.length ? `<div class="meta">${bits.join(' · ')}</div>` : '') + badge
      + (t.notes ? `<div class="notes" title="${esc(t.notes)}">${esc(t.notes)}</div>` : '');
  }
  const avatar = (p, size, extra) => `<span class="avatar" style="background:${esc(p.color)}${size ? `; width:${size}px; height:${size}px; font-size:${size < 26 ? '.7rem' : '.85rem'}` : ''}${extra ? '; ' + extra : ''}">${initial(p.name)}</span>`;
  const legend = '<div class="legend"><span><i style="background:var(--series-1)"></i>Income</span><span><i style="background:var(--series-2)"></i>Expense</span></div>';
  const rupees = p => Math.round(p || 0) / 100;
  const chartLater = [];
  const chart = (id, trend) => chartLater.push(() => window.incomeExpenseChart(id, trend.map(r => r.label), trend.map(r => rupees(r.income)), trend.map(r => rupees(r.expense))));
  function acctOptions(groups, selected, withBalance) {
    return groups.map(([person, accts]) => `<optgroup label="${esc(person)}">${accts.map(a =>
      `<option value="${a.id}" ${sel(selected, a.id)}>${esc(a.name)}${withBalance ? ` (${inr(a.balance)})` : ''}${a.is_archived ? (withBalance ? ' — archived' : ' (archived)') : ''}</option>`).join('')}</optgroup>`).join('');
  }
  const ro = () => (S.readOnly ? '<div class="scope-note ro-note">View-only: your Google account can see the ledger sheet but not change it. Ask the owner to share it with you as <b>Editor</b>.</div>' : '');

  /* ============================================================ PAGES */
  const pages = {};

  // ---------------------------------------------------------------- dashboard
  pages.dashboard = ({ params }) => {
    const month = L.validMonth(params.get('month')) ? params.get('month') : L.currentMonth();
    const vpId = viewPersonId(), vp = L.getPerson(D(), vpId);
    const d = L.dashboardData(D(), month, vpId);
    const saved = d.summary.income - d.summary.expense;
    let ch = null;
    if (d.prev.expense) ch = L.pyRound((d.summary.expense - d.prev.expense) * 100 / d.prev.expense);
    chart('trendChart', d.trend);
    let last = null;
    const acctRows = d.accounts.map(a => {
      let head = '';
      if (!vp && a.person_name !== last) { head = `<div class="small faint" style="padding-top:${last ? '10px' : '0'}; font-weight:600">${esc(a.person_name)}</div>`; last = a.person_name; }
      return head + `<div class="row"><span class="dot" style="background:${esc(a.color)}"></span><a class="nm" href="#/accounts/${a.id}">${esc(a.name)}</a><span class="num ${a.balance < 0 ? 'neg' : ''}" style="font-weight:600">${inr(a.balance)}</span></div>`;
    }).join('') || '<p class="small muted" style="margin:0">No accounts yet.</p>';
    const maxv = d.top_categories.length ? d.top_categories[0].total : 1;
    return `
<div class="page-head">
  <div><h1>${vp ? esc(vp.name) : 'Family dashboard'}</h1>
    <div class="sub">${vp ? esc(vp.name) + "'s money at a glance" : 'Everyone\'s money at a glance. Switch “Everyone” to a person to see just theirs.'}</div></div>
  <div class="month-nav">
    <a class="btn btn-ghost btn-sm" href="#/?month=${L.shiftMonth(month, -1)}" aria-label="Previous month">‹</a>
    <span class="label">${esc(d.month_label)}</span>
    <a class="btn btn-ghost btn-sm" href="#/?month=${L.shiftMonth(month, 1)}" aria-label="Next month">›</a>
  </div>
</div>
<div class="grid grid-4">
  <div class="card stat"><div class="label">${vp ? 'Net worth' : 'Family net worth'}</div>
    <div class="value ${d.net_worth.net < 0 ? 'neg' : ''}">${inr0(d.net_worth.net)}</div>
    <div class="delta">${d.accounts.length} active account${d.accounts.length !== 1 ? 's' : ''}</div></div>
  <div class="card stat"><div class="label">Income · ${esc(d.month_label)}</div><div class="value pos">${inr0(d.summary.income)}</div>
    <div class="delta">Last month ${inr0(d.prev.income)}</div></div>
  <div class="card stat"><div class="label">Expenses · ${esc(d.month_label)}</div><div class="value neg">${inr0(d.summary.expense)}</div>
    <div class="delta">Last month ${inr0(d.prev.expense)}${ch != null ? ` · ${ch > 0 ? '▲' : ch < 0 ? '▼' : ''} ${Math.abs(ch)}%` : ''}</div></div>
  <div class="card stat"><div class="label">Saved this month</div>
    <div class="value ${saved > 0 ? 'pos' : saved < 0 ? 'neg' : ''}">${inr0(saved)}</div>
    <div class="delta">${d.savings_rate != null ? d.savings_rate + '% of income' : 'No income recorded'}</div></div>
</div>
<div class="grid grid-main" style="margin-top:16px">
  <div class="stack">
    <div class="card"><div class="card-head"><h2>Income vs expenses</h2>${legend}</div>
      <div class="chart-box"><canvas id="trendChart" aria-label="Income and expenses for the last 6 months" role="img"></canvas></div></div>
    <div class="card flush">
      <div class="card-head" style="padding-bottom:12px"><h2>Recent transactions</h2><a href="#/transactions">View all →</a></div>
      ${d.recent.length ? `<div class="table-wrap"><table><tbody>${d.recent.map(t => `
        <tr class="clickable" data-href="/transactions/${t.id}?next=${encodeURIComponent('/')}">
          <td style="width:92px" class="small muted">${dateCell(t)}</td>
          <td><div class="desc">${esc(t.description || (t.type === 'transfer' ? 'Transfer' : t.category_name || '—'))}</div><div class="meta">${txnAccount(t, vp)}</div></td>
          <td class="hide-sm">${txnLabel(t)}</td><td class="amount">${txnAmount(t)}</td></tr>`).join('')}</tbody></table></div>`
        : emptyState('No transactions yet', 'Record your first expense or income to get started.', '/transactions/new', '+ Add transaction')}
    </div>
  </div>
  <div class="stack">
    ${d.people_summary && d.people_summary.length > 1 ? `<div class="card"><div class="card-head"><h2>People · ${esc(d.month_label)}</h2><a href="#/people">Manage →</a></div>
      <div class="acct-list">${d.people_summary.map(p => `<div class="row">${avatar(p, 24)}
        <a class="nm" href="#/view?person=${p.id}&next=${encodeURIComponent('/?month=' + month)}">${esc(p.name)}</a>
        <span class="small num" style="text-align:right"><span class="pos">+${inr0(p.income)}</span> <span class="faint">/</span> <span class="neg">−${inr0(p.expense)}</span></span></div>`).join('')}</div></div>` : ''}
    <div class="card"><div class="card-head"><h2>Accounts</h2><a href="#/accounts">Manage →</a></div>
      <div class="acct-list">${acctRows}</div>
      <div style="margin-top:12px; display:flex; gap:8px; flex-wrap:wrap">
        <a class="btn btn-sm needs-edit" href="#/accounts/new">+ Account</a>
        ${d.accounts.length > 1 ? '<a class="btn btn-sm needs-edit" href="#/transactions/new?type=transfer">⇄ Transfer</a>' : ''}</div></div>
    <div class="card"><div class="card-head"><h2>Budgets</h2><a href="#/budgets?month=${month}">Edit →</a></div>
      ${d.budgets.length ? d.budgets.map(b => `<div class="budget-row"><div class="top">
        <span class="nm"><span class="dot" style="background:${esc(b.category_color)}"></span>${esc(b.category_name)}
          ${b.status === 'over' ? '<span class="status-tag over">⚠ Over</span>' : b.status === 'warn' ? `<span class="status-tag warn">● ${b.pct}%</span>` : ''}</span>
        <span class="small num"><b>${inr0(b.spent)}</b> <span class="faint">/ ${inr0(b.amount_limit)}</span></span></div>
        <div class="progress ${b.status}"><span style="width:${Math.min(b.pct, 100)}%"></span></div></div>`).join('')
        : `<p class="muted small" style="margin:0">No budgets set for ${esc(d.month_label)}. <a href="#/budgets?month=${month}">Set one</a></p>`}</div>
    ${(() => {
      const rf = L.refundGroups(D(), viewPersonId()).filter(g => g.status === 'open' || g.status === 'partial');
      if (!rf.length) return '';
      return `<div class="card"><div class="card-head"><h2>Refunds to collect</h2><a href="#/refunds">View all →</a></div>
        <div class="stat" style="margin-bottom:10px"><div class="value">${inr0(rf.reduce((a, g) => a + g.outstanding, 0))}</div><div class="delta">across ${rf.length} open refund${rf.length !== 1 ? 's' : ''}</div></div>
        <div class="acct-list">${rf.slice(0, 4).map(g => `<div class="row"><a class="nm" href="#/refunds?tag=${encodeURIComponent(g.label)}&status=all">↩ ${esc(g.label)}</a><span class="num" style="font-weight:600">${inr0(g.outstanding)}</span></div>`).join('')}</div></div>`;
    })()}
    <div class="card"><div class="card-head"><h2>Top spending</h2><a href="#/reports">Reports →</a></div>
      ${d.top_categories.length ? `<div class="barlist">${d.top_categories.map(c => `<div class="item">
        <span class="nm"><span class="dot" style="background:${esc(c.color)}"></span>${esc(c.name)}</span>
        <div class="track"><div class="fill expense" style="width:${Math.round(c.total * 1000 / maxv) / 10}%"></div></div>
        <span class="val">${inr0(c.total)}</span></div>`).join('')}</div>` : '<p class="muted small" style="margin:0">No expenses this month.</p>'}</div>
  </div>
</div>`;
  };

  // ---------------------------------------------------------------- transactions
  function txnFilters(params) {
    const f = {};
    ['start', 'end', 'account_id', 'category_id', 'type', 'q', 'period'].forEach(k => { f[k] = (params.get(k) || '').trim(); });
    const today = L.todayIso(), y = +today.slice(0, 4);
    if (f.period === 'this_month') [f.start, f.end] = L.monthBounds(L.currentMonth());
    else if (f.period === 'last_month') [f.start, f.end] = L.monthBounds(L.shiftMonth(L.currentMonth(), -1));
    else if (f.period === 'last_30') [f.start, f.end] = [L.addDays(today, -29), today];
    else if (f.period === 'this_year') [f.start, f.end] = [y + '-01-01', y + '-12-31'];
    else if (f.period === 'fy') { const fy = L.fyStart(today); [f.start, f.end] = [fy + '-04-01', (fy + 1) + '-03-31']; }
    ['start', 'end'].forEach(k => { if (f[k]) { try { f[k] = L.parseDate(f[k]); } catch (e) { f[k] = ''; } } });
    if (f.account_id && !/^\d+$/.test(f.account_id)) f.account_id = '';
    if (f.category_id && !(/^\d+$/.test(f.category_id) || f.category_id === 'none')) f.category_id = '';
    f.person_id = viewPersonId();
    return f;
  }

  pages.transactions = ({ params }) => {
    const vp = L.getPerson(D(), viewPersonId());
    const f = txnFilters(params);
    const page = Math.max(Number(params.get('page')) || 1, 1);
    const summary = L.summarize(D(), f);
    const rows = L.listTransactions(D(), f, PER_PAGE, (page - 1) * PER_PAGE);
    const pagesN = Math.max(Math.ceil(summary.n / PER_PAGE), 1);
    const args = {}; params.forEach((v, k) => { if (k !== 'page' && v) args[k] = v; });
    const hasArgs = Object.keys(args).length > 0;
    const p = f.period || (f.start || f.end ? 'custom' : '');
    const cats = L.listCategories(D());
    const groups = L.accountsByPerson(L.listAccounts(D(), { includeArchived: true, personId: f.person_id }));
    const rIdx = new Map(L.refundGroups(D()).map(g => [g.label, g]));
    const here = '/transactions' + qs(Object.assign({}, args, page > 1 ? { page } : {}));
    return `
<div class="page-head">
  <div><h1>${vp ? esc(vp.name) + "'s transactions" : 'Transactions'}</h1>
    <div class="sub">${summary.n} record${summary.n !== 1 ? 's' : ''}${f.start || f.end ? ` · ${f.start ? nd(f.start) : '…'} – ${f.end ? nd(f.end) : '…'}` : ''}</div></div>
  <div class="actions">
    <button class="btn" type="button" data-act="export" data-args="${esc(JSON.stringify(args))}">Export CSV</button>
    <a class="btn needs-edit" href="#/transactions/new?type=transfer">⇄ Transfer</a>
    <a class="btn btn-primary needs-edit" href="#/transactions/new">+ Add transaction</a>
  </div>
</div>
<form class="card filters" data-submit="filterTxns" style="margin-bottom:16px">
  <div class="field grow"><label for="q">Search</label><input type="search" id="q" name="q" value="${esc(f.q)}" placeholder="Description, tag, payment method"></div>
  <div class="field"><label for="period">Period</label>
    <select id="period" name="period" data-toggle-custom="customDates">
      ${[['', 'All time'], ['this_month', 'This month'], ['last_month', 'Last month'], ['last_30', 'Last 30 days'], ['this_year', 'This year'], ['fy', 'This financial year'], ['custom', 'Custom…']]
        .map(([v, l]) => `<option value="${v}" ${sel(p, v)}>${l}</option>`).join('')}
    </select></div>
  <div id="customDates" style="display:${p === 'custom' ? 'contents' : 'none'}">
    <div class="field"><label for="start">From</label><input type="date" id="start" name="start" value="${p === 'custom' ? esc(f.start) : ''}"></div>
    <div class="field"><label for="end">To</label><input type="date" id="end" name="end" value="${p === 'custom' ? esc(f.end) : ''}"></div>
  </div>
  <div class="field"><label for="account_id">Account</label><select id="account_id" name="account_id"><option value="">All accounts</option>${acctOptions(groups, f.account_id, false)}</select></div>
  <div class="field"><label for="category_id">Category</label><select id="category_id" name="category_id">
    <option value="">All categories</option><option value="none" ${sel(f.category_id, 'none')}>Uncategorised</option>
    <optgroup label="Expense">${cats.filter(c => c.type === 'expense').map(c => `<option value="${c.id}" ${sel(f.category_id, c.id)}>${esc(c.full_name)}</option>`).join('')}</optgroup>
    <optgroup label="Income">${cats.filter(c => c.type === 'income').map(c => `<option value="${c.id}" ${sel(f.category_id, c.id)}>${esc(c.full_name)}</option>`).join('')}</optgroup>
  </select></div>
  <div class="field"><label for="type">Type</label><select id="type" name="type"><option value="">All types</option>
    ${L.TXN_TYPES.map(t => `<option value="${t}" ${sel(f.type, t)}>${t[0].toUpperCase() + t.slice(1)}</option>`).join('')}</select></div>
  <div class="field" style="min-width:auto"><button class="btn btn-primary" type="submit">Filter</button>
    ${hasArgs ? '<a class="btn btn-ghost" href="#/transactions">Clear</a>' : ''}</div>
</form>
<div class="card flush">
  <div class="summary-strip">
    <span>Income <b class="pos">${inr(summary.income)}</b></span><span>Expenses <b class="neg">${inr(summary.expense)}</b></span>
    <span>Net <b class="${summary.income - summary.expense >= 0 ? 'pos' : 'neg'}">${inr(summary.income - summary.expense)}</b></span>
    ${summary.transfers ? `<span>Transfers <b>${inr(summary.transfers)}</b></span>` : ''}
  </div>
  ${rows.length ? `<div class="table-wrap"><table>
    <thead><tr><th>Date</th><th>Title</th><th class="hide-sm">Category</th><th class="hide-sm">Account</th><th class="r">Amount</th><th></th></tr></thead>
    <tbody>${rows.map(t => `<tr>
      <td class="small muted" style="white-space:nowrap">${dateCell(t)}</td>
      <td><div class="desc">${esc(t.description || '—')}</div>${txnMeta(t, rIdx)}</td>
      <td class="hide-sm">${txnLabel(t)}</td><td class="hide-sm">${txnAccount(t, vp)}</td>
      <td class="amount">${txnAmount(t)}</td>
      <td class="row-actions needs-edit"><a href="#/transactions/${t.id}?next=${encodeURIComponent(here)}">Edit</a>
        <button class="link-btn danger" type="button" data-act="deleteTxn" data-id="${t.id}" data-confirm="Delete this transaction?">Delete</button></td>
    </tr>`).join('')}</tbody></table></div>
    ${pagesN > 1 ? `<div class="pager">
      ${page > 1 ? `<a class="btn btn-sm" href="#/transactions${qs(Object.assign({}, args, { page: page - 1 }))}">‹ Newer</a>` : ''}
      <span class="small muted">Page ${page} of ${pagesN}</span>
      ${page < pagesN ? `<a class="btn btn-sm" href="#/transactions${qs(Object.assign({}, args, { page: page + 1 }))}">Older ›</a>` : ''}</div>` : ''}`
    : (hasArgs ? emptyState('No matching transactions', 'Try widening the filters.') : emptyState('No transactions yet', 'Add one by hand or import a bank statement CSV.', '/transactions/new', '+ Add transaction'))}
</div>`;
  };

  pages.txnForm = ({ params, id }) => {
    const Dd = D(), vpId = viewPersonId();
    const editing = id != null;
    const txn = editing ? Dd.X.transactions.get(id) : null;
    if (editing && !txn) return notFound();
    const next = params.get('next') || '';
    let form;
    if (editing) {
      const sp = L.splitTags(txn.tags);
      form = Object.assign({}, txn, { amount: L.paiseToInput(txn.amount), tags: sp.free, refund_tag: sp.refund, refund_closed: sp.closed.join(',') });
    } else {
      form = { type: L.TXN_TYPES.includes(params.get('type')) ? params.get('type') : 'expense', account_id: params.get('account_id') || '',
        date: params.get('date') || L.todayIso(), time: L.nowHHMM(), amount: params.get('amount') || '',
        description: params.get('description') || '', refund_tag: L.refundSlug(params.get('refund')) };
      if (!form.account_id) {
        let lastId = null; try { lastId = Number(localStorage.getItem('ml_lastAccount')); } catch (e) { /* ignore */ }
        const last = lastId ? L.getAccount(Dd, lastId) : null;
        if (last && !last.is_archived && (!vpId || last.person_id === vpId)) form.account_id = String(last.id);
      }
      if (!form.account_id && vpId) { const own = L.listAccounts(Dd, { personId: vpId }); if (own.length) form.account_id = String(own[0].id); }
    }
    const openRefunds = L.refundGroups(Dd).filter(g => g.status === 'open' || g.status === 'partial');
    const accounts = ordered(L.listAccounts(Dd, { includeArchived: editing }), vpId);
    if (!accounts.length) { flash('Add an account first.', 'error'); setTimeout(() => go('/accounts/new'), 0); return ''; }
    const groups = L.accountsByPerson(accounts);
    const cats = L.listCategories(Dd);
    return `
<div class="page-head"><div><h1>${editing ? 'Edit transaction' : 'Add transaction'}</h1>
  ${editing ? `<div class="sub small">Created ${esc(txn.created_at || '')}${txn.created_by ? ' by ' + esc(txn.created_by) : ''}${txn.updated_at && txn.updated_at !== txn.created_at ? ' · updated ' + esc(txn.updated_at) : ''}</div>` : ''}</div></div>
<form class="card form-narrow" id="txnForm" data-submit="saveTxn" data-id="${editing ? id : ''}" data-next="${esc(next)}" autocomplete="off">
  <div class="segmented" role="radiogroup" aria-label="Transaction type" style="margin-bottom:20px">
    ${[['expense', 'Expense'], ['income', 'Income'], ['transfer', 'Transfer']].map(([t, l]) =>
      `<input type="radio" name="type" id="type_${t}" value="${t}" ${form.type === t ? 'checked' : ''}><label for="type_${t}">${l}</label>`).join('')}
  </div>
  <div class="form-grid">
    <h3 class="form-section" id="detailsHeading">Expense details</h3>
    <div class="field"><label for="amount">Amount</label><div class="amount-input"><span>₹</span>
      <input type="text" inputmode="decimal" id="amount" name="amount" value="${esc(form.amount || '')}" placeholder="0.00" required autofocus></div></div>
    <div class="field"><label for="date">Date &amp; time</label>
      <div class="datetime"><input type="date" id="date" name="date" value="${esc(form.date || L.todayIso())}" required>
        <input type="time" id="time" name="time" value="${esc(form.time || '')}" aria-label="Time (optional)"></div>
      <div class="hint"><a href="#" data-day="0">Now</a> · <a href="#" data-day="-1">Yesterday</a> · <a href="#" id="clearTime">No time</a></div></div>
    <div class="field"><label for="account_id" id="accountLabel">Account</label>
      <select id="account_id" name="account_id" required>${form.account_id ? '' : '<option value="">Choose…</option>'}${acctOptions(groups, form.account_id, true)}</select></div>
    <div class="field" id="toAccountField"><label for="to_account_id">To account</label>
      <select id="to_account_id" name="to_account_id"><option value="">Choose…</option>${acctOptions(groups, form.to_account_id, true)}</select>
      <div class="hint">Can be another person's account — e.g. sending money to a family member, or paying a credit card bill from your bank.</div></div>
    <div class="field" id="categoryField"><label for="category_id">Category</label>
      <select id="category_id" name="category_id"><option value="">Uncategorised</option>
        ${cats.map(c => `<option value="${c.id}" data-type="${c.type}" ${sel(form.category_id, c.id)}>${esc(c.full_name)}</option>`).join('')}</select>
      <div class="hint"><a href="#/categories" target="_blank">Manage categories</a></div></div>
    <h3 class="form-section">Title &amp; remarks</h3>
    <div class="field full"><label for="description">Title</label>
      <input type="text" id="description" name="description" value="${esc(form.description || '')}" maxlength="200" list="descList" placeholder="Short name, e.g. Swiggy dinner, electricity bill">
      <datalist id="descList">${L.recentDescriptions(Dd, null).map(x => `<option value="${esc(x)}">`).join('')}</datalist></div>
    <div class="field full"><label for="notes">Details / remarks <span class="faint">(optional)</span></label>
      <textarea id="notes" name="notes" rows="3" maxlength="1000" placeholder="Anything worth remembering: who it was for, bill number, why…">${esc(form.notes || '')}</textarea></div>
    <h3 class="form-section">Payment &amp; tags</h3>
    <div class="field"><label for="payment_method">Payment method</label>
      <input type="text" id="payment_method" name="payment_method" value="${esc(form.payment_method || '')}" list="pmList" maxlength="40" placeholder="Optional">
      <datalist id="pmList">${L.PAYMENT_METHODS.map(x => `<option value="${esc(x)}">`).join('')}</datalist></div>
    <div class="field"><label for="tags">Tags</label><input type="text" id="tags" name="tags" value="${esc(form.tags || '')}" placeholder="Optional, comma separated"></div>
    <div class="field full" id="refundField"><label for="refund_tag" id="refundLabel">Refund tag</label>
      <input type="text" id="refund_tag" name="refund_tag" value="${esc(form.refund_tag || '')}" maxlength="40" list="refundList" autocomplete="off">
      <datalist id="refundList">${openRefunds.map(g => `<option value="${esc(g.label)}">${esc(g.label + ' · ' + inr(g.outstanding) + ' pending')}</option>`).join('')}</datalist>
      <input type="hidden" name="refund_closed" value="${esc(form.refund_closed || '')}">
      <div class="hint" id="refundHint"></div>
      <div class="rf-chips" id="refundChips">${openRefunds.map(g => `<button type="button" class="chip rf-chip" data-refund="${esc(g.label)}" data-amt="${L.paiseToInput(g.outstanding)}">↩ ${esc(g.label)} · ${inr(g.outstanding)}</button>`).join('')}</div></div>
  </div>
  <div class="form-actions">
    <button class="btn btn-primary" type="submit">Save</button>
    ${editing ? '' : '<button class="btn" type="submit" name="save_and_new" value="1">Save &amp; add another</button>'}
    <a class="btn btn-ghost" href="#${esc(next || '/transactions')}">Cancel</a>
  </div>
</form>
${editing ? `<div style="margin-top:14px"><button class="btn btn-danger btn-sm" type="button" data-act="deleteTxn" data-id="${id}" data-next="${esc(next || '/transactions')}" data-confirm="Delete this transaction permanently?">Delete transaction</button></div>` : ''}`;
  };
  function mountTxnForm() {
    const form = $('#txnForm');
    if (!form) return;
    const catSel = $('#category_id'), toSel = $('#to_account_id');
    const sync = () => {
      const r = form.querySelector('input[name=type]:checked'), t = r ? r.value : 'expense', isT = t === 'transfer';
      $('#toAccountField').style.display = isT ? '' : 'none';
      $('#detailsHeading').textContent = (t === 'income' ? 'Income' : isT ? 'Transfer' : 'Expense') + ' details';
      const rf = $('#refundField'), isInc = t === 'income';
      rf.style.display = isT ? 'none' : '';
      $('#refundLabel').textContent = isInc ? 'Refund for (tag)' : 'Refund tag (if you expect this money back)';
      $('#refund_tag').placeholder = isInc ? 'Pick or type the tag of the expense this refunds' : 'e.g. delhi-trip. Leave blank if not refundable';
      $('#refundHint').textContent = isInc ? 'Use the same tag as the refundable expense. When the refunds cover it, it closes automatically on the Refunds page.'
        : 'Tag it now; later, record the refund as Income with the same tag to close it.';
      $('#refundChips').style.display = isInc && $('#refundChips').children.length ? '' : 'none';
      $('#categoryField').style.display = isT ? 'none' : '';
      toSel.required = isT;
      $('#accountLabel').textContent = isT ? 'From account' : t === 'income' ? 'Into account' : 'Paid from account';
      [...catSel.options].forEach(o => { if (!o.dataset.type) return; const show = o.dataset.type === t; o.hidden = !show; o.disabled = !show; });
      const so = catSel.options[catSel.selectedIndex];
      if (so && so.dataset.type && so.dataset.type !== t) catSel.value = '';
    };
    form.addEventListener('change', e => { if (e.target.name === 'type') sync(); });
    $('#refundChips').addEventListener('click', e => {
      const b = e.target.closest('[data-refund]');
      if (!b) return;
      $('#refund_tag').value = b.dataset.refund;
      if (!$('#amount').value) $('#amount').value = b.dataset.amt;
    });
    $('#clearTime').addEventListener('click', e => { e.preventDefault(); $('#time').value = ''; });
    form.querySelectorAll('[data-day]').forEach(a => a.addEventListener('click', e => {
      e.preventDefault();
      $('#date').value = L.addDays(L.todayIso(), Number(a.dataset.day));
      if (a.dataset.day === '0') $('#time').value = L.nowHHMM();
    }));
    sync();
  }

  // ---------------------------------------------------------------- accounts
  pages.accounts = () => {
    const Dd = D(), pid = viewPersonId(), vp = L.getPerson(Dd, pid);
    const all = L.listAccounts(Dd, { includeArchived: true, personId: pid });
    const archived = all.filter(a => a.is_archived);
    const people = L.listPeople(Dd).filter(p => !pid || p.id === pid);
    const nw = L.netWorth(Dd, pid);
    return `
<div class="page-head">
  <div><h1>${vp ? esc(vp.name) + "'s accounts" : 'Accounts'}</h1>
    <div class="sub">${vp ? `Showing only ${esc(vp.name)}. Switch to “Everyone” in the sidebar to see the whole family.` : "Everyone's bank accounts, cards, cash and wallets, grouped by person"}</div></div>
  <div class="actions">
    <a class="btn needs-edit" href="#/transactions/new?type=transfer">⇄ Transfer</a>
    ${vp ? '' : '<a class="btn needs-edit" href="#/people">+ Person</a>'}
    <a class="btn btn-primary needs-edit" href="#/accounts/new">+ Add account</a>
  </div>
</div>
<div class="card networth">
  <div class="stat"><div class="label">Assets</div><div class="value pos">${inr(nw.assets)}</div></div>
  <div class="stat"><div class="label">Liabilities</div><div class="value neg">${inr(nw.liabilities)}</div></div>
  <div class="stat"><div class="label">${vp ? 'Net worth' : 'Family net worth'}</div><div class="value">${inr(nw.net)}</div></div>
</div>
${people.map(p => {
    const accts = all.filter(a => a.person_id === p.id && !a.is_archived)
      .sort((a, b) => L.ACCOUNT_TYPE_ORDER.indexOf(a.type) - L.ACCOUNT_TYPE_ORDER.indexOf(b.type) || a.name.toLowerCase().localeCompare(b.name.toLowerCase()));
    return `<div class="person-head">
    <h2>${avatar(p)}${esc(p.name)} ${p.relation ? `<span class="faint small" style="font-weight:500">${esc(p.relation)}</span>` : ''}</h2>
    <div class="actions"><span class="meta">Net worth <b class="${p.net_worth < 0 ? 'neg' : ''}">${inr(p.net_worth)}</b></span>
      <a class="btn btn-sm needs-edit" href="#/accounts/new?person_id=${p.id}">+ Account for ${esc(p.name)}</a></div>
  </div>
  <div class="acct-grid">${accts.length ? accts.map(a => `
    <a class="acct-card" href="#/accounts/${a.id}" style="--acct-color:${esc(a.color)}">
      <div class="name"><span>${esc(a.name)}</span>${a.include_in_total ? '' : '<span class="badge badge-muted" title="Not counted in net worth">excluded</span>'}</div>
      <div class="inst">${L.ACCOUNT_TYPES[a.type] || esc(a.type)}${a.institution ? ' · ' + esc(a.institution) : ''}${a.last4 ? ' · ••' + esc(a.last4) : ''}</div>
      <div class="bal ${a.balance < 0 ? 'neg' : ''}">${inr(a.balance)}</div>
      <div class="bal-label">${a.type === 'credit_card' && a.balance < 0 ? 'Outstanding' : 'Balance'} · ${a.txn_count} txn${a.txn_count !== 1 ? 's' : ''}</div>
      ${a.type === 'cash' ? `<div class="bal-label" style="margin-top:2px">${a.last_counted_on ? `Counted ${nd(a.last_counted_on)}${a.last_count_total !== a.balance ? ' · <span style="color:var(--warn)">count differs</span>' : ''}` : 'Notes &amp; coins not counted yet'}</div>` : ''}
    </a>`).join('') : `<a class="acct-card add" href="#/accounts/new?person_id=${p.id}">No accounts yet — add one</a>`}</div>`;
  }).join('')}
${archived.length ? `<div class="section-title">Archived</div><div class="card flush"><table><tbody>${archived.map(a => `
  <tr><td><span class="dot" style="background:${esc(a.color)}"></span> <a href="#/accounts/${a.id}">${esc(a.name)}</a></td>
    <td class="muted small">${esc(a.person_name)}</td><td class="muted small hide-sm">${L.ACCOUNT_TYPES[a.type] || ''}</td>
    <td class="amount">${inr(a.balance)}</td></tr>`).join('')}</tbody></table></div>` : ''}`;
  };

  pages.accountDetail = ({ id, params }) => {
    const Dd = D(), acct = L.getAccount(Dd, id);
    if (!acct) return notFound();
    const period = params.get('period') || 'all';
    const today = L.todayIso(), y = today.slice(0, 4);
    let start = null, end = null;
    if (period === 'this_month') [start, end] = L.monthBounds(L.currentMonth());
    else if (period === 'last_90') [start, end] = [L.addDays(today, -89), today];
    else if (period === 'this_year') [start, end] = [y + '-01-01', y + '-12-31'];
    const [ledger, opening] = L.accountLedger(Dd, id, start, end);
    const inflow = ledger.filter(r => r.effect > 0).reduce((s, r) => s + r.effect, 0);
    const outflow = -ledger.filter(r => r.effect < 0).reduce((s, r) => s + r.effect, 0);
    chart('acctChart', L.monthlyTrend(Dd, 6, null, { accountId: id }));
    const others = L.listAccounts(Dd).filter(a => a.id !== id);
    const here = '/accounts/' + id;
    let cash = '';
    if (acct.type === 'cash') {
      const lc = L.latestCashCount(Dd, id), hist = L.listCashCounts(Dd, id).slice(0, 8);
      if (lc) {
        const live = lc.total - acct.balance;
        cash = `<div class="denom-strip">${lc.items.length ? lc.items.map(i => `<div class="denom-tile ${i.kind}">
            <span class="denom-chip ${i.kind}">${esc(i.label.slice(0, i.label.lastIndexOf(' ')))}</span><span class="q">× ${i.quantity}</span>
            <span class="v">${i.value % 100 === 0 ? inr0(i.value) : inr(i.value)}</span></div>`).join('') : '<p class="muted small">Counted as empty (₹0).</p>'}</div>
          <div class="cmp cmp-row">
            <div><span class="muted">Notes</span><b class="num">${inr(lc.notes_total)}</b></div><div><span class="muted">Coins</span><b class="num">${inr(lc.coins_total)}</b></div>
            <div><span class="muted">Counted total</span><b class="num">${inr(lc.total)}</b></div><div><span class="muted">Recorded balance now</span><b class="num">${inr(acct.balance)}</b></div></div>
          ${live === 0 ? '<div class="scope-note" style="margin:12px 0 0">✓ Your last count matches the recorded balance.</div>'
            : `<div class="scope-note" style="margin:12px 0 0">The recorded balance has ${live > 0 ? 'gone down' : 'gone up'} by <b>${inr(Math.abs(live))}</b> since this count${lc.difference === 0 ? ' (it matched at the time)' : ''} — the notes and coins shown may be out of date. <a href="#/accounts/${id}/count">Count again</a> to refresh them.</div>`}
          ${hist.length > 1 ? `<details style="margin-top:14px"><summary>Earlier counts (${hist.length - 1})</summary><table style="margin-top:6px"><tbody>${hist.slice(1).map(h => `
            <tr><td><a href="#/cash-counts/${h.id}">${nd(h.counted_on)}</a>${h.note ? ` <span class="faint small">· ${esc(h.note)}</span>` : ''}</td>
              <td class="r small muted">${h.pieces || 0} pieces</td><td class="amount">${inr(h.total)}</td>
              <td class="r small ${h.difference > 0 ? 'pos' : h.difference < 0 ? 'neg' : 'muted'}">${h.difference ? (h.difference > 0 ? '+' : '') + inr(h.difference) : 'matched'}${h.adjustment_txn_id ? ' · adjusted' : ''}</td></tr>`).join('')}</tbody></table></details>` : ''}
          <p class="small" style="margin:10px 0 0"><a href="#/cash-counts/${lc.id}">Details of this count →</a></p>`;
      } else cash = `<p class="muted" style="margin:0">Record how many ₹500, ₹200, ₹100… notes and ₹10, ₹5, ₹1… coins you have. The app adds them up and checks the total against the recorded balance of ${inr(acct.balance)}.</p>`;
      cash = `<div class="card" style="margin-top:16px"><div class="card-head"><h2>Notes &amp; coins</h2><div class="actions">
        ${lc ? `<span class="small muted">Last counted ${nd(lc.counted_on)}</span>` : ''}
        <a class="btn btn-primary btn-sm needs-edit" href="#/accounts/${id}/count">${lc ? 'Count again' : 'Count cash'}</a></div></div>${cash}</div>`;
    }
    return `
<div class="page-head">
  <div><div class="small"><a href="#/accounts">← Accounts</a></div>
    <h1 style="display:flex; align-items:center; gap:10px; margin-top:4px"><span class="dot" style="background:${esc(acct.color)}; width:14px; height:14px"></span>${esc(acct.name)}
      ${acct.is_archived ? '<span class="badge badge-muted">Archived</span>' : ''}</h1>
    <div class="sub"><span class="person-tag"><span class="dot" style="background:${esc(acct.person_color)}"></span>${esc(acct.person_name)}</span> · ${L.ACCOUNT_TYPES[acct.type] || ''}${acct.institution ? ' · ' + esc(acct.institution) : ''}${acct.last4 ? ' · ••' + esc(acct.last4) : ''}</div></div>
  <div class="actions">
    ${acct.is_archived ? '' : `<a class="btn needs-edit" href="#/transactions/new?type=expense&account_id=${id}&next=${encodeURIComponent(here)}">− Expense</a>
      <a class="btn needs-edit" href="#/transactions/new?type=income&account_id=${id}&next=${encodeURIComponent(here)}">+ Income</a>
      ${others.length ? `<a class="btn needs-edit" href="#/transactions/new?type=transfer&account_id=${id}&next=${encodeURIComponent(here)}">⇄ Transfer</a>` : ''}`}
    <a class="btn btn-primary needs-edit" href="#/accounts/${id}/edit">Edit</a>
  </div>
</div>
<div class="grid grid-4">
  <div class="card stat"><div class="label">Current balance</div><div class="value ${acct.balance < 0 ? 'neg' : ''}">${inr(acct.balance)}</div>
    <div class="delta">${acct.type === 'credit_card' && acct.balance < 0 ? 'Outstanding on card' : 'Opening ' + inr(acct.opening_balance)}</div></div>
  <div class="card stat"><div class="label">Money in${period !== 'all' ? ' (period)' : ''}</div><div class="value pos">${inr(inflow)}</div><div class="delta">Income + transfers in</div></div>
  <div class="card stat"><div class="label">Money out${period !== 'all' ? ' (period)' : ''}</div><div class="value neg">${inr(outflow)}</div><div class="delta">Expenses + transfers out</div></div>
  <div class="card stat"><div class="label">Transactions</div><div class="value">${acct.txn_count}</div>
    <div class="delta">${Math.min(ledger.length, 300)} shown${ledger.length > 300 ? ` · <a href="#/transactions?account_id=${id}">see all</a>` : ''}</div></div>
</div>
${cash}
<div class="card" style="margin-top:16px"><div class="card-head"><h2>Last 6 months</h2>${legend}</div>
  <div class="chart-box" style="height:200px"><canvas id="acctChart" role="img" aria-label="Income and expenses in this account for the last 6 months"></canvas></div></div>
<div class="card flush" style="margin-top:16px">
  <div class="card-head" style="padding-bottom:12px"><h2>Ledger</h2>
    <div class="actions"><select aria-label="Period" style="width:auto" data-nav-select="/accounts/${id}?period=">
      ${[['all', 'All time'], ['this_month', 'This month'], ['last_90', 'Last 90 days'], ['this_year', 'This year']].map(([v, l]) => `<option value="${v}" ${sel(period, v)}>${l}</option>`).join('')}
    </select><button class="btn btn-sm" type="button" data-act="export" data-args="${esc(JSON.stringify({ account_id: String(id) }))}">Export</button></div></div>
  ${ledger.length ? `<div class="table-wrap"><table>
    <thead><tr><th>Date</th><th>Title</th><th class="hide-sm">Category</th><th class="r">Amount</th><th class="r">Balance</th></tr></thead>
    <tbody>${ledger.slice(0, 300).map(r => `<tr class="clickable" data-href="/transactions/${r.id}?next=${encodeURIComponent(currentPath())}">
      <td class="small muted" style="white-space:nowrap">${dateCell(r)}</td>
      <td><div class="desc">${esc(r.description || '—')}</div>${r.type === 'transfer' ? `<div class="meta">${r.account_id === id
        ? 'To ' + esc(r.to_account_name) + (r.to_person_name !== acct.person_name ? ` (${esc(r.to_person_name)})` : '')
        : 'From ' + esc(r.account_name) + (r.person_name !== acct.person_name ? ` (${esc(r.person_name)})` : '')}</div>` : ''}</td>
      <td class="hide-sm">${r.type === 'transfer' ? '<span class="chip">⇄ Transfer</span>' : r.category_name ? `<span class="chip"><span class="dot" style="background:${esc(r.category_color)}"></span>${esc(r.category_name)}</span>` : '<span class="chip faint">Uncategorised</span>'}</td>
      <td class="amount ${r.effect > 0 ? 'pos' : 'neg'}">${r.effect > 0 ? '+' : '−'}${inr(Math.abs(r.effect))}</td>
      <td class="amount ${r.running_balance < 0 ? 'neg' : ''}" style="font-weight:500">${inr(r.running_balance)}</td></tr>`).join('')}</tbody>
    <tfoot><tr><td colspan="3" class="hide-sm muted">Balance before this period</td><td class="r"></td><td class="amount">${inr(opening)}</td></tr></tfoot></table></div>`
    : emptyState('No transactions in this period', 'Record an expense, income or transfer for this account.')}
</div>
${acct.notes ? `<div class="card" style="margin-top:16px"><h3>Notes</h3><p class="muted" style="white-space:pre-wrap; margin:8px 0 0">${esc(acct.notes)}</p></div>` : ''}
<div class="card danger-zone needs-edit" style="margin-top:16px"><h3>Archive or delete</h3>
  <p class="muted small">Archiving hides the account from forms and the dashboard but keeps its history. You can only delete an account that has no transactions.</p>
  <div class="actions">
    <button class="btn btn-sm" type="button" data-act="archiveAccount" data-id="${id}" data-archive="${acct.is_archived ? 0 : 1}">${acct.is_archived ? 'Restore account' : 'Archive account'}</button>
    <button class="btn btn-danger btn-sm" type="button" data-act="deleteAccount" data-id="${id}" data-confirm="Delete '${esc(acct.name)}' permanently?" ${acct.txn_count ? 'disabled title="This account has transactions — archive it instead"' : ''}>Delete account</button>
  </div></div>`;
  };

  pages.accountForm = ({ id, params }) => {
    const Dd = D(), editing = id != null;
    const acct = editing ? L.getAccount(Dd, id) : null;
    if (editing && !acct) return notFound();
    const form = editing ? Object.assign({}, acct, { opening_balance: L.paiseToInput(acct.opening_balance) })
      : { type: params.get('type') || 'bank', include_in_total: 1, color: '#2563eb', person_id: params.get('person_id') || viewPersonId() || '' };
    const people = L.listPeople(Dd);
    return `
<div class="page-head"><h1>${editing ? 'Edit account' : 'Add account'}</h1></div>
<form class="card form-narrow" data-submit="saveAccount" data-id="${editing ? id : ''}" autocomplete="off">
  <div class="form-grid">
    <div class="field full"><label for="person_id">Whose account is this?</label>
      <select id="person_id" name="person_id" required>${form.person_id ? '' : '<option value="">Choose a person…</option>'}
        ${people.map(p => `<option value="${p.id}" ${sel(form.person_id, p.id)}>${esc(p.name)}${p.relation ? ' (' + esc(p.relation) + ')' : ''}</option>`).join('')}</select>
      <div class="hint">Someone missing? <a href="#/people">Add a person</a> first.${editing ? ' Changing the owner moves this account and all its history to that person.' : ''}</div></div>
    <div class="field"><label for="name">Account name</label><input type="text" id="name" name="name" value="${esc(form.name || '')}" maxlength="60" required autofocus placeholder="e.g. HDFC Savings, ICICI Amazon Pay card"></div>
    <div class="field"><label for="type">Type</label><select id="type" name="type">${Object.entries(L.ACCOUNT_TYPES).map(([k, v]) => `<option value="${k}" ${sel(form.type, k)}>${v}</option>`).join('')}</select></div>
    <div class="field"><label for="institution">Bank / provider</label><input type="text" id="institution" name="institution" value="${esc(form.institution || '')}" placeholder="Optional, e.g. SBI, Paytm"></div>
    <div class="field"><label for="last4">Last digits</label><input type="text" id="last4" name="last4" value="${esc(form.last4 || '')}" inputmode="numeric" maxlength="6" placeholder="Optional, e.g. 4321">
      <div class="hint">Only the last few digits — never store full account or card numbers.</div></div>
    <div class="field"><label for="opening_balance">Opening balance</label><div class="amount-input"><span>₹</span>
      <input type="text" inputmode="decimal" id="opening_balance" name="opening_balance" value="${esc(form.opening_balance || '0')}"></div>
      <div class="hint">The balance before the first transaction you record here. Use a negative number for money owed (e.g. a credit card's outstanding amount).</div></div>
    <div class="field"><label for="color">Colour</label><div style="display:flex; gap:10px; align-items:center">
      <input type="color" id="color" name="color" value="${esc(form.color || '#2563eb')}"><span class="hint" style="margin:0">Used to tell accounts apart in lists</span></div></div>
    <div class="field full"><label for="notes">Notes</label><textarea id="notes" name="notes" placeholder="Optional — IFSC, branch, card limit, due date…">${esc(form.notes || '')}</textarea></div>
    <div class="field full"><label class="checkbox"><input type="checkbox" name="include_in_total" value="1" ${form.include_in_total ? 'checked' : ''}> Include this account in net worth</label></div>
  </div>
  <div class="form-actions"><button class="btn btn-primary" type="submit">${editing ? 'Save changes' : 'Add account'}</button>
    <a class="btn btn-ghost" href="#${editing ? '/accounts/' + id : '/accounts'}">Cancel</a></div>
</form>`;
  };

  // ---------------------------------------------------------------- cash counts
  pages.cashCount = ({ id, params }) => {
    const Dd = D(), acct = L.getAccount(Dd, id);
    if (!acct) return notFound();
    if (acct.type !== 'cash') { flash('Notes and coins can only be counted for cash accounts.', 'error'); setTimeout(() => go('/accounts/' + id), 0); return ''; }
    const last = L.latestCashCount(Dd, id);
    const form = { counted_on: L.todayIso() };
    if (last && params.get('blank') !== '1') last.items.forEach(i => { form['qty_' + i.kind + '_' + i.denomination] = String(i.quantity); });
    const table = (kind, title) => `<div class="card flush"><div class="card-head" style="padding-bottom:6px"><h2>${title}</h2><span class="small num muted" id="sub_${kind}">₹0</span></div>
      <table class="denoms"><tbody>${L.DENOMINATIONS.filter(d => d[0] === kind).map(([k, value, label, current]) => {
        const f = 'qty_' + k + '_' + value;
        return `<tr><td class="dlabel"><span class="denom-chip ${k}">${label}</span>${current ? '' : '<div class="faint" style="font-size:.72rem">withdrawn</div>'}</td>
          <td><div class="stepper"><button type="button" class="step" data-step="-1" aria-label="One less ${label} ${k}">−</button>
            <input type="text" inputmode="numeric" pattern="[0-9]*" name="${f}" value="${esc(form[f] || '')}" data-value="${value}" data-kind="${k}" placeholder="0" aria-label="Number of ${label} ${k}s">
            <button type="button" class="step" data-step="1" aria-label="One more ${label} ${k}">+</button></div></td>
          <td class="r num small line-val">—</td></tr>`;
      }).join('')}</tbody></table></div>`;
    return `
<div class="page-head">
  <div><div class="small"><a href="#/accounts/${id}">← ${esc(acct.name)}</a></div><h1 style="margin-top:4px">Count notes &amp; coins</h1>
    <div class="sub"><span class="person-tag"><span class="dot" style="background:${esc(acct.person_color)}"></span>${esc(acct.person_name)}</span> · ${esc(acct.name)}${last ? ' · prefilled from your count on ' + nd(last.counted_on) : ''}</div></div>
  <div class="actions">${last ? `<a class="btn btn-sm" href="#/accounts/${id}/count?blank=1">Start from zero</a>` : ''}</div>
</div>
<form id="countForm" data-submit="saveCount" data-id="${id}" autocomplete="off">
  <div class="grid grid-main">
    <div class="grid grid-2" style="align-items:start">${table('note', 'Notes')}${table('coin', 'Coins')}</div>
    <div class="card" style="position:sticky; top:20px">
      <div class="stat"><div class="label">Cash counted</div><div class="value" id="total" style="font-size:2rem">₹0.00</div><div class="delta" id="pieces">0 pieces</div></div>
      <div class="cmp"><div><span class="muted">Recorded balance</span><b class="num" id="book"></b></div><div><span class="muted">Difference</span><b class="num" id="diff">—</b></div></div>
      <div id="status" class="scope-note" style="margin:12px 0 0"></div>
      <div class="field" style="margin-top:16px"><label for="counted_on">Counted on</label><input type="date" id="counted_on" name="counted_on" value="${form.counted_on}" max="${L.todayIso()}" required></div>
      <div class="field" style="margin-top:12px"><label for="note">Note</label><input type="text" id="note" name="note" maxlength="200" placeholder="Optional, e.g. wallet + drawer"></div>
      <label class="checkbox" id="adjustRow" style="margin-top:14px; align-items:flex-start; display:none">
        <input type="checkbox" name="adjust" value="1" style="margin-top:3px"><span>Adjust the recorded balance to match this count<br><span class="small muted" id="adjustHint"></span></span></label>
      <button class="btn btn-primary btn-block" type="submit" style="margin-top:16px">Save count</button>
    </div>
  </div>
</form>`;
  };
  function mountCashCount(id) {
    const form = $('#countForm');
    if (!form) return;
    const inputs = [...form.querySelectorAll('input[data-value]')];
    const qty = el => { const n = parseInt(el.value, 10); return isNaN(n) || n < 0 ? 0 : n; };
    const short = p => (p % 100 ? inr(p) : '₹' + (p / 100).toLocaleString('en-IN'));
    let book = L.balanceAsOf(D(), id, $('#counted_on').value);
    const update = () => {
      let total = 0, pieces = 0; const sub = { note: 0, coin: 0 };
      inputs.forEach(el => {
        const q = qty(el), v = q * Number(el.dataset.value);
        total += v; pieces += q; sub[el.dataset.kind] += v;
        el.closest('tr').querySelector('.line-val').textContent = q ? short(v) : '—';
        el.closest('tr').classList.toggle('has-qty', q > 0);
      });
      $('#total').textContent = inr(total);
      $('#pieces').textContent = pieces + (pieces === 1 ? ' piece' : ' pieces');
      $('#sub_note').textContent = short(sub.note); $('#sub_coin').textContent = short(sub.coin);
      $('#book').textContent = inr(book);
      const d = total - book, diffEl = $('#diff');
      diffEl.textContent = d === 0 ? '₹0.00' : (d > 0 ? '+' : '') + inr(d);
      diffEl.className = 'num ' + (d > 0 ? 'pos' : d < 0 ? 'neg' : '');
      if (d === 0) { $('#status').innerHTML = '✓ Matches the recorded balance.'; $('#adjustRow').style.display = 'none'; }
      else if (d > 0) { $('#status').innerHTML = `You have <b>${inr(d)} more</b> than recorded — maybe some income or a withdrawal wasn't entered.`; $('#adjustRow').style.display = 'flex'; $('#adjustHint').textContent = `Adds an income of ${inr(d)} (Other Income) on the count date.`; }
      else { $('#status').innerHTML = `You have <b>${inr(-d)} less</b> than recorded — maybe some spending wasn't entered.`; $('#adjustRow').style.display = 'flex'; $('#adjustHint').textContent = `Adds an expense of ${inr(-d)} (Miscellaneous) on the count date.`; }
    };
    form.addEventListener('input', e => { if (e.target.dataset.value) e.target.value = e.target.value.replace(/[^0-9]/g, ''); update(); });
    form.addEventListener('click', e => {
      const b = e.target.closest('.step'); if (!b) return;
      const input = b.parentNode.querySelector('input');
      input.value = Math.max(0, qty(input) + Number(b.dataset.step)) || '';
      update();
    });
    form.addEventListener('keydown', e => {
      if (e.key === 'Enter' && e.target.dataset.value) {
        e.preventDefault();
        const i = inputs.indexOf(e.target);
        if (inputs[i + 1]) inputs[i + 1].focus(); else $('#counted_on').focus();
      }
    });
    $('#counted_on').addEventListener('change', function () { try { book = L.balanceAsOf(D(), id, L.parseDate(this.value)); update(); } catch (e) { /* ignore */ } });
    update();
    if (inputs[0] && !inputs[0].value) inputs[0].focus();
  }

  pages.cashCountView = ({ id }) => {
    const Dd = D(), c = L.cashCount(Dd, id);
    if (!c) return notFound();
    const acct = L.getAccount(Dd, c.account_id);
    return `
<div class="page-head">
  <div><div class="small"><a href="#/accounts/${acct.id}">← ${esc(acct.name)}</a></div><h1 style="margin-top:4px">Cash count · ${nd(c.counted_on)}</h1>
    <div class="sub">${esc(acct.person_name)} · ${esc(acct.name)}${c.note ? ' · ' + esc(c.note) : ''}</div></div>
  <div class="actions"><a class="btn btn-primary needs-edit" href="#/accounts/${acct.id}/count">New count</a></div>
</div>
<div class="grid grid-main">
  <div class="card flush">${c.items.length ? `<table><thead><tr><th>Denomination</th><th class="r">Count</th><th class="r">Value</th></tr></thead>
    <tbody>${c.items.map(i => `<tr><td><span class="denom-chip ${i.kind}">${esc(i.label.slice(0, i.label.lastIndexOf(' ')))}</span> <span class="muted small">${i.kind}</span></td>
      <td class="r num">× ${i.quantity}</td><td class="amount">${inr(i.value)}</td></tr>`).join('')}</tbody>
    <tfoot><tr><td>Total · ${c.pieces} pieces</td><td></td><td class="amount">${inr(c.total)}</td></tr></tfoot></table>`
    : '<div class="empty"><div class="big">Empty</div><div>No notes or coins were counted (₹0).</div></div>'}</div>
  <div class="stack">
    <div class="card"><div class="cmp" style="margin-top:0">
      <div><span class="muted">Notes</span><b class="num">${inr(c.notes_total)}</b></div><div><span class="muted">Coins</span><b class="num">${inr(c.coins_total)}</b></div>
      <div><span class="muted">Counted</span><b class="num">${inr(c.total)}</b></div><div><span class="muted">Recorded balance then</span><b class="num">${inr(c.book_balance)}</b></div>
      <div><span class="muted">Difference</span><b class="num ${c.difference > 0 ? 'pos' : c.difference < 0 ? 'neg' : ''}">${c.difference > 0 ? '+' : ''}${inr(c.difference)}</b></div></div>
      ${c.adjustment_txn_id ? `<p class="small" style="margin:12px 0 0">✓ Balance was adjusted — <a href="#/transactions/${c.adjustment_txn_id}">view the adjustment</a>.</p>`
        : c.difference ? '<p class="small muted" style="margin:12px 0 0">The difference was not adjusted.</p>' : ''}</div>
    <div class="needs-edit"><button class="btn btn-danger btn-sm" type="button" data-act="deleteCount" data-id="${c.id}" data-confirm="Delete this count?${c.adjustment_txn_id ? ' Its adjustment transaction will be kept.' : ''}">Delete this count</button></div>
  </div>
</div>`;
  };

  // ---------------------------------------------------------------- people
  pages.people = () => {
    const people = L.listPeople(D()), ml = L.monthLabel(L.currentMonth());
    return `
<div class="page-head"><div><h1>People</h1><div class="sub">Everyone whose money you track. Each person has their own accounts.</div></div></div>
<div class="grid grid-main">
  <div class="people-grid">${people.map(p => `
    <div class="person-card"><div class="top">${avatar(p)}<div><div class="nm">${esc(p.name)}</div><div class="rel">${esc(p.relation || '—')}</div></div></div>
      <dl><dt>Net worth</dt><dd class="${p.net_worth < 0 ? 'neg' : ''}">${inr0(p.net_worth)}</dd><dt>Accounts</dt><dd>${p.account_count}</dd>
        <dt>Income · ${esc(ml)}</dt><dd class="pos">${inr0(p.month_income)}</dd><dt>Spent · ${esc(ml)}</dt><dd class="neg">${inr0(p.month_expense)}</dd></dl>
      <div class="links"><a href="#/view?person=${p.id}&next=%2F">View dashboard</a><a class="needs-edit" href="#/accounts/new?person_id=${p.id}">+ Account</a><a class="needs-edit" href="#/people/${p.id}">Edit</a></div>
    </div>`).join('')}</div>
  <form class="card needs-edit" data-submit="addPerson" style="position:sticky; top:20px">
    <h2 style="margin-bottom:14px">Add a person</h2>
    <div class="stack">
      <div class="field"><label for="name">Name</label><input type="text" id="name" name="name" maxlength="40" required placeholder="e.g. Priya"></div>
      <div class="field"><label for="relation">Relation</label><input type="text" id="relation" name="relation" maxlength="30" list="relList" placeholder="Optional">
        <datalist id="relList">${['Self', 'Spouse', 'Father', 'Mother', 'Son', 'Daughter', 'Brother', 'Sister', 'Grandparent', 'Business'].map(r => `<option value="${r}">`).join('')}</datalist></div>
      <div class="field"><label for="color">Colour</label><input type="color" id="color" name="color" value="#7c3aed"></div>
      <button class="btn btn-primary btn-block" type="submit">Add person</button>
      <p class="small muted" style="margin:0">Money moved between two people's accounts is recorded as a <b>transfer</b>, so it isn't counted as anyone's income or expense.</p>
    </div>
  </form>
</div>`;
  };

  pages.personEdit = ({ id }) => {
    const p = L.getPerson(D(), id);
    if (!p) return notFound();
    return `
<div class="page-head"><div><div class="small"><a href="#/people">← People</a></div><h1 style="margin-top:4px">Edit ${esc(p.name)}</h1></div></div>
<form class="card form-narrow" data-submit="savePerson" data-id="${id}">
  <div class="form-grid">
    <div class="field"><label for="name">Name</label><input type="text" id="name" name="name" value="${esc(p.name)}" maxlength="40" required></div>
    <div class="field"><label for="relation">Relation</label><input type="text" id="relation" name="relation" value="${esc(p.relation || '')}" maxlength="30"></div>
    <div class="field"><label for="color">Colour</label><input type="color" id="color" name="color" value="${esc(p.color)}"></div>
  </div>
  <div class="form-actions"><button class="btn btn-primary" type="submit">Save</button><a class="btn btn-ghost" href="#/people">Cancel</a></div>
</form>
<div class="card danger-zone form-narrow" style="margin-top:16px"><h3>Remove person</h3>
  <p class="small muted">Only possible once they have no accounts. To keep the history, move each account to someone else by editing it.</p>
  <button class="btn btn-danger btn-sm" type="button" data-act="deletePerson" data-id="${id}" data-confirm="Remove ${esc(p.name)}?">Remove ${esc(p.name)}</button></div>`;
  };

  // ---------------------------------------------------------------- categories
  pages.categories = () => {
    const cats = L.listCategories(D());
    const block = (title, items) => `<div class="card flush"><div class="card-head" style="padding-bottom:12px"><h2>${title}</h2><span class="small muted">${items.length}</span></div>
      <table><tbody>${items.map(c => `<tr>
        <td>${c.parent_id ? '<span class="faint" style="margin-left:14px">└</span>' : ''}<span class="dot" style="background:${esc(c.color)}"></span>
          <span style="font-weight:${c.parent_id ? 500 : 560}">${esc(c.name)}</span></td>
        <td class="small muted r">${c.txn_count} txn${c.txn_count !== 1 ? 's' : ''}</td>
        <td class="row-actions needs-edit"><a href="#/categories/${c.id}">Edit</a>
          <button class="link-btn danger" type="button" data-act="deleteCategory" data-id="${c.id}" data-confirm="Delete '${esc(c.name)}'?${c.txn_count ? ` Its ${c.txn_count} transaction(s) will become uncategorised.` : ''}">Delete</button></td></tr>`).join('')}</tbody></table></div>`;
    return `
<div class="page-head"><div><h1>Categories</h1><div class="sub">Group your spending and income. Sub-categories roll up into their parent in reports and budgets.</div></div></div>
<div class="grid grid-main">
  <div class="stack">${block('Expense categories', cats.filter(c => c.type === 'expense'))}${block('Income categories', cats.filter(c => c.type === 'income'))}</div>
  <form class="card needs-edit" data-submit="addCategory" style="position:sticky; top:20px">
    <h2 style="margin-bottom:14px">Add category</h2>
    <div class="stack">
      <div class="field"><label for="name">Name</label><input type="text" id="name" name="name" maxlength="50" required></div>
      <div class="field"><label for="type">Type</label><select id="type" name="type" data-parent-filter="parent_id"><option value="expense">Expense</option><option value="income">Income</option></select></div>
      <div class="field"><label for="parent_id">Parent (optional)</label><select id="parent_id" name="parent_id"><option value="">None — top level</option>
        ${cats.filter(c => !c.parent_id).map(c => `<option value="${c.id}" data-type="${c.type}">${esc(c.name)}</option>`).join('')}</select>
        <div class="hint">e.g. "Swiggy" under "Food &amp; Dining"</div></div>
      <div class="field"><label for="color">Colour</label><input type="color" id="color" name="color" value="#64748b"></div>
      <button class="btn btn-primary btn-block" type="submit">Add category</button>
    </div>
  </form>
</div>`;
  };

  pages.categoryEdit = ({ id }) => {
    const cat = L.getCategory(D(), id);
    if (!cat) return notFound();
    const parents = L.listCategories(D()).filter(c => !c.parent_id && c.id !== id);
    return `
<div class="page-head"><div><div class="small"><a href="#/categories">← Categories</a></div><h1 style="margin-top:4px">Edit category</h1></div></div>
<form class="card form-narrow" data-submit="saveCategory" data-id="${id}">
  <div class="form-grid">
    <div class="field"><label for="name">Name</label><input type="text" id="name" name="name" value="${esc(cat.name)}" maxlength="50" required></div>
    <div class="field"><label for="type">Type</label><select id="type" name="type" data-parent-filter="parent_id"><option value="expense" ${sel(cat.type, 'expense')}>Expense</option><option value="income" ${sel(cat.type, 'income')}>Income</option></select></div>
    <div class="field"><label for="parent_id">Parent</label><select id="parent_id" name="parent_id"><option value="">None — top level</option>
      ${parents.map(p => `<option value="${p.id}" data-type="${p.type}" ${sel(cat.parent_id, p.id)}>${esc(p.name)}</option>`).join('')}</select></div>
    <div class="field"><label for="color">Colour</label><input type="color" id="color" name="color" value="${esc(cat.color)}"></div>
  </div>
  <div class="form-actions"><button class="btn btn-primary" type="submit">Save</button><a class="btn btn-ghost" href="#/categories">Cancel</a></div>
</form>`;
  };

  // ---------------------------------------------------------------- refunds
  pages.refunds = ({ params }) => {
    const Dd = D(), pid = viewPersonId(), vp = L.getPerson(Dd, pid);
    const status = ['open', 'closed', 'all'].includes(params.get('status')) ? params.get('status') : 'open';
    const tag = L.refundSlug(params.get('tag'));
    const all = L.refundGroups(Dd, pid);
    const isOpen = g => g.status === 'open' || g.status === 'partial' || g.status === 'orphan';
    const pending = all.filter(g => g.status === 'open' || g.status === 'partial');
    const shown = all.filter(g => tag ? g.label === tag : status === 'all' || (status === 'open' ? isOpen(g) : g.status === 'closed'));
    const here = currentPath();
    const tabs = [['open', 'Open'], ['closed', 'Closed'], ['all', 'All']].map(([v, l]) =>
      `<a class="btn btn-sm ${!tag && status === v ? 'btn-primary' : ''}" href="#/refunds?status=${v}">${l}</a>`).join('');
    const rows = (list, cls) => list.map(t => `<tr class="clickable" data-href="/transactions/${t.id}?next=${encodeURIComponent(here)}">
      <td class="small muted" style="width:92px">${nd(t.date)}</td><td>${esc(t.description || '—')}</td><td class="amount ${cls}">${cls === 'pos' ? '+' : '−'}${inr(t.amount)}</td></tr>`).join('');
    const stTag = g => g.status === 'closed' ? `<span class="rf-badge rf-closed">${g.written_off ? 'Closed (not fully received)' : 'Refunded'}</span>`
      : g.status === 'partial' ? '<span class="rf-badge rf-partial">Partly received</span>'
      : g.status === 'orphan' ? '<span class="rf-badge rf-open">No expense has this tag</span>' : '<span class="rf-badge rf-open">Waiting for refund</span>';
    return `
<div class="page-head">
  <div><h1>${vp ? esc(vp.name) + "'s refunds" : 'Refunds'}</h1>
    <div class="sub">Tag a refundable expense with a refund tag. When the money comes back, record it as <b>Income</b> with the same tag to close it.</div></div>
  <div class="actions"><a class="btn btn-primary needs-edit" href="#/transactions/new">+ Add expense</a></div>
</div>
<div class="grid grid-3">
  <div class="card stat"><div class="label">Still to get back</div><div class="value ${pending.length ? 'neg' : ''}">${inr0(pending.reduce((a, g) => a + g.outstanding, 0))}</div>
    <div class="delta">${pending.length} open refund${pending.length !== 1 ? 's' : ''}</div></div>
  <div class="card stat"><div class="label">Refunded so far</div><div class="value pos">${inr0(all.reduce((a, g) => a + g.refunded_total, 0))}</div></div>
  <div class="card stat"><div class="label">Closed refunds</div><div class="value">${all.filter(g => g.status === 'closed').length}</div></div>
</div>
<div class="actions" style="margin:16px 0 8px">${tabs}${tag ? `<span class="chip">↩ ${esc(tag)}</span><a class="btn btn-ghost btn-sm" href="#/refunds?status=all">Show all</a>` : ''}</div>
${shown.length ? shown.map(g => `<div class="card refund-card" style="margin-top:12px">
  <div class="card-head"><h2>↩ ${esc(g.label)} ${stTag(g)}</h2>
    <div class="actions needs-edit">
      ${g.status === 'open' || g.status === 'partial' ? `<a class="btn btn-sm btn-primary" href="#/transactions/new${qs({ type: 'income', refund: g.label, amount: L.paiseToInput(g.outstanding), account_id: g.expenses[0].account_id, description: 'Refund: ' + (g.expenses[0].description || g.label), next: here })}">Record refund</a>
        <button class="btn btn-sm" type="button" data-act="closeRefund" data-label="${esc(g.label)}" data-confirm="Close this refund${g.outstanding ? ' even though ' + inr(g.outstanding) + ' has not come back' : ''}?">Close anyway</button>` : ''}
      ${g.manual_closed ? `<button class="btn btn-sm" type="button" data-act="reopenRefund" data-label="${esc(g.label)}">Reopen</button>` : ''}
    </div></div>
  <p class="small num" style="margin:0 0 8px">Spent <b class="neg">${inr(g.expense_total)}</b> · Refunded <b class="pos">${inr(g.refunded_total)}</b> · ${g.outstanding ? `<b>${inr(g.outstanding)} pending</b>` : g.refunded_total > g.expense_total ? `<b>${inr(g.refunded_total - g.expense_total)} extra received</b>` : '<b>Settled</b>'}</p>
  <div class="table-wrap"><table><tbody>${rows(g.expenses, 'neg')}${rows(g.refunds, 'pos')}</tbody></table></div></div>`).join('')
  : `<div class="card empty" style="margin-top:12px"><div class="big">${status === 'closed' ? 'No closed refunds yet' : 'No refunds to collect'}</div>
      <div>When adding an expense you expect to get back, fill in <b>Refund tag</b>, e.g. <code>delhi-trip</code>.</div></div>`}`;
  };

  // ---------------------------------------------------------------- budgets
  pages.budgets = ({ params }) => {
    const Dd = D(), month = L.validMonth(params.get('month')) ? params.get('month') : L.currentMonth();
    const pid = viewPersonId(), vp = L.getPerson(Dd, pid);
    const rows = L.budgetsForMonth(Dd, month, pid);
    const totalLimit = rows.reduce((s, b) => s + b.amount_limit, 0), totalSpent = rows.reduce((s, b) => s + b.spent, 0);
    const [start, end] = L.monthBounds(month);
    const monthExpense = L.summarize(Dd, { start, end, person_id: pid }).expense;
    const budgeted = new Set(rows.flatMap(b => b.cat_ids));
    const prev = L.shiftMonth(month, -1);
    return `
<div class="page-head">
  <div><h1>${vp ? esc(vp.name) + "'s budgets" : 'Family budgets'}</h1><div class="sub">Monthly spending limits per category</div></div>
  <div class="month-nav"><a class="btn btn-ghost btn-sm" href="#/budgets?month=${prev}" aria-label="Previous month">‹</a>
    <span class="label">${L.monthLabel(month)}</span><a class="btn btn-ghost btn-sm" href="#/budgets?month=${L.shiftMonth(month, 1)}" aria-label="Next month">›</a></div>
</div>
<div class="scope-note">${vp ? `These budgets count only spending from <b>${esc(vp.name)}</b>'s accounts. Switch to “Everyone” for shared family budgets.`
      : 'These are <b>shared</b> budgets — they count everyone\'s spending. Choose a person in the sidebar to set budgets just for them.'}</div>
<div class="grid grid-3">
  <div class="card stat"><div class="label">Total budgeted</div><div class="value">${inr0(totalLimit)}</div></div>
  <div class="card stat"><div class="label">Spent in budgeted categories</div><div class="value ${totalSpent > totalLimit && totalLimit ? 'neg' : ''}">${inr0(totalSpent)}</div>
    <div class="delta">${totalLimit ? `${L.pyRound(totalSpent * 100 / totalLimit)}% used · ${totalSpent > totalLimit ? inr0(totalSpent - totalLimit) + ' over' : inr0(totalLimit - totalSpent) + ' left'}` : ''}</div></div>
  <div class="card stat"><div class="label">Spent outside budgets</div><div class="value">${inr0(monthExpense - totalSpent)}</div></div>
</div>
<div class="grid grid-main" style="margin-top:16px">
  <div class="card">${rows.length ? rows.map(b => `<div class="budget-row"><div class="top">
    <span class="nm"><span class="dot" style="background:${esc(b.category_color)}"></span>
      <a href="#/transactions?category_id=${b.cat_ids.join(',')}&period=custom&start=${start}&end=${end}" style="color:inherit">${esc(b.category_name)}</a>
      ${b.status === 'over' ? `<span class="status-tag over">⚠ Over by ${inr0(-b.remaining)}</span>` : b.status === 'warn' ? '<span class="status-tag warn">● Nearly used</span>' : ''}</span>
    <span class="small num"><b>${inr(b.spent)}</b> <span class="faint">of ${inr(b.amount_limit)}</span></span></div>
    <div class="progress ${b.status}"><span style="width:${Math.min(b.pct, 100)}%"></span></div>
    <div style="display:flex; justify-content:space-between; margin-top:6px" class="small">
      <span class="muted">${b.pct}% used${b.remaining > 0 ? ' · ' + inr(b.remaining) + ' left' : ''}</span>
      <span class="needs-edit"><a href="#" data-act="editBudget" data-cat="${b.cat_ids.join(',')}" data-amt="${L.paiseToInput(b.amount_limit)}">Change</a>
        <button type="button" class="link-btn danger" style="margin-left:10px" data-act="deleteBudget" data-id="${b.id}" data-confirm="Remove this budget?">Remove</button></span>
    </div></div>`).join('')
    : `<div class="empty"><div class="big">No budgets for ${L.monthLabel(month)}</div><div>Set a limit for a category using the form, or copy last month's budgets.</div></div>`}</div>
  <div class="stack needs-edit">
    <form class="card" data-submit="setBudget" data-month="${month}">
      <h2 style="margin-bottom:14px">Set a budget</h2>
      <div class="stack">
        <div class="field"><label>Categories</label>
          <div class="cat-checks" id="bcat">${L.listCategories(Dd, 'expense').filter(c => !c.parent_id).map(c => `<label class="check"><input type="checkbox" name="category_id" value="${c.id}"> ${esc(c.name)}${budgeted.has(c.id) ? ' ✓' : ''}</label>`).join('')}</div>
          <div class="hint">Tick one or more — their spending is added together against a single limit. Sub-categories count towards their parent.</div></div>
        <div class="field"><label for="bamt">Monthly limit</label><div class="amount-input"><span>₹</span><input type="text" inputmode="decimal" id="bamt" name="amount" required placeholder="0"></div></div>
        <button class="btn btn-primary btn-block" type="submit">Save budget</button>
      </div>
    </form>
    <div class="card"><h3>Copy from ${L.monthLabel(prev)}</h3><p class="small muted">Adds last month's budgets to categories that don't have one yet.</p>
      <button class="btn btn-block" type="button" data-act="copyBudgets" data-month="${month}">Copy budgets</button></div>
  </div>
</div>`;
  };

  // ---------------------------------------------------------------- reports
  pages.reports = ({ params }) => {
    const Dd = D(), today = L.todayIso(), y = +today.slice(0, 4);
    let period = params.get('period') || 'this_month';
    let start = params.get('start') || '', end = params.get('end') || '';
    if (period === 'custom') { try { start = L.parseDate(start); end = L.parseDate(end); } catch (e) { period = 'this_month'; } }
    if (period === 'this_month') [start, end] = L.monthBounds(L.currentMonth());
    else if (period === 'last_month') [start, end] = L.monthBounds(L.shiftMonth(L.currentMonth(), -1));
    else if (period === 'last_3') { start = L.monthBounds(L.shiftMonth(L.currentMonth(), -2))[0]; end = L.monthBounds(L.currentMonth())[1]; }
    else if (period === 'this_year') [start, end] = [y + '-01-01', y + '-12-31'];
    else if (period === 'fy') { const fy = L.fyStart(today); [start, end] = [fy + '-04-01', (fy + 1) + '-03-31']; }
    else if (period === 'last_fy') { const fy = L.fyStart(today) - 1; [start, end] = [fy + '-04-01', (fy + 1) + '-03-31']; }
    else if (period !== 'custom') { period = 'this_month'; [start, end] = L.monthBounds(L.currentMonth()); }
    if (start > end) [start, end] = [end, start];
    const pid = viewPersonId(), vp = L.getPerson(Dd, pid);
    const summary = L.summarize(Dd, { start, end, person_id: pid });
    const expenseCats = L.categoryBreakdown(Dd, start, end, 'expense', { personId: pid });
    const incomeCats = L.categoryBreakdown(Dd, start, end, 'income', { personId: pid });
    const detailed = L.categoryBreakdown(Dd, start, end, 'expense', { rollup: false, personId: pid });
    const days = L.daysBetween(start, end) + 1;
    const effEnd = end < today ? end : today;
    const elapsed = Math.max(L.daysBetween(start, effEnd) + 1, 1);
    const trend = L.monthlyTrend(Dd, 12, null, { personId: pid });
    const byAccount = L.accountBreakdown(Dd, start, end, pid);
    const byPerson = pid ? null : L.personBreakdown(Dd, start, end);
    const net = summary.income - summary.expense;
    chart('yearChart', trend);
    const bars = (list, cls, withCount) => {
      const maxv = list.length ? list[0].total : 1;
      return `<div class="barlist">${list.map(c => `<div class="item">
        <span class="nm"><span class="dot" style="background:${esc(c.color)}"></span>${withCount && c.category_id ? `<a href="#/transactions?category_id=${c.category_id}&period=custom&start=${start}&end=${end}" style="color:inherit">${esc(c.name)}</a>` : esc(c.name)}</span>
        <div class="track"><div class="fill ${cls}" style="width:${Math.round(c.total * 1000 / maxv) / 10}%"></div></div>
        <span class="val">${inr0(c.total)}<small>${c.pct}%${withCount ? ' · ' + c.count : ''}</small></span></div>`).join('')}</div>`;
    };
    return `
<div class="page-head">
  <div><h1>${vp ? 'Reports · ' + esc(vp.name) : 'Family reports'}</h1><div class="sub">${nd(start)} – ${nd(end)} · ${days} days</div></div>
  <form class="actions" data-submit="reportPeriod">
    <select name="period" style="width:auto" aria-label="Period" data-toggle-custom="rCustom" data-autosubmit>
      ${[['this_month', 'This month'], ['last_month', 'Last month'], ['last_3', 'Last 3 months'], ['this_year', 'This calendar year'], ['fy', 'This financial year (Apr–Mar)'], ['last_fy', 'Last financial year'], ['custom', 'Custom range…']]
        .map(([v, l]) => `<option value="${v}" ${sel(period, v)}>${l}</option>`).join('')}</select>
    <span id="rCustom" style="display:${period === 'custom' ? 'contents' : 'none'}">
      <input type="date" name="start" value="${start}" aria-label="From" style="width:auto"><input type="date" name="end" value="${end}" aria-label="To" style="width:auto">
      <button class="btn btn-primary" type="submit">Apply</button></span>
    <button class="btn" type="button" data-act="export" data-args="${esc(JSON.stringify({ start, end, period: 'custom' }))}">Export CSV</button>
    <button class="btn" type="button" onclick="window.print()">Print</button>
  </form>
</div>
<div class="grid grid-4">
  <div class="card stat"><div class="label">Income</div><div class="value pos">${inr0(summary.income)}</div></div>
  <div class="card stat"><div class="label">Expenses</div><div class="value neg">${inr0(summary.expense)}</div></div>
  <div class="card stat"><div class="label">Net savings</div><div class="value ${net > 0 ? 'pos' : net < 0 ? 'neg' : ''}">${inr0(net)}</div>
    <div class="delta">${summary.income ? L.pyRound(net * 100 / summary.income) + '% savings rate' : ''}</div></div>
  <div class="card stat"><div class="label">Average daily spend</div><div class="value">${inr0(Math.floor(summary.expense / elapsed))}</div><div class="delta">${summary.n} transactions</div></div>
</div>
${byPerson && byPerson.length > 1 ? `<div class="card flush" style="margin-top:16px">
  <div class="card-head" style="padding-bottom:12px"><h2>By person</h2><span class="small muted">Transfers between people are not counted</span></div>
  <div class="table-wrap"><table><thead><tr><th>Person</th><th class="r">Income</th><th class="r">Expense</th><th class="r">Net</th><th class="r hide-sm">Share of spending</th></tr></thead>
  <tbody>${byPerson.map(p => `<tr><td>${avatar(p, 22, 'margin-right:6px')}<a href="#/view?person=${p.id}&next=${encodeURIComponent(currentPath())}">${esc(p.name)}</a></td>
    <td class="amount pos">${inr0(p.income)}</td><td class="amount neg">${inr0(p.expense)}</td>
    <td class="amount ${p.net > 0 ? 'pos' : p.net < 0 ? 'neg' : ''}">${inr0(p.net)}</td><td class="r num hide-sm">${p.pct}%</td></tr>`).join('')}</tbody></table></div></div>` : ''}
<div class="card" style="margin-top:16px"><div class="card-head"><h2>Last 12 months</h2>${legend}</div>
  <div class="chart-box" style="height:280px"><canvas id="yearChart" role="img" aria-label="Monthly income and expenses for the last 12 months"></canvas></div>
  <details style="margin-top:12px"><summary>Show as table</summary><div class="table-wrap" style="margin-top:8px"><table>
    <thead><tr><th>Month</th><th class="r">Income</th><th class="r">Expense</th><th class="r">Net</th></tr></thead>
    <tbody>${[...trend].reverse().map(r => `<tr><td>${L.monthLabel(r.month)}</td><td class="amount">${inr(r.income)}</td><td class="amount">${inr(r.expense)}</td>
      <td class="amount ${r.net > 0 ? 'pos' : r.net < 0 ? 'neg' : ''}">${inr(r.net)}</td></tr>`).join('')}</tbody></table></div></details>
</div>
<div class="grid grid-2" style="margin-top:16px; align-items:start">
  <div class="card"><div class="card-head"><h2>Spending by category</h2></div>${expenseCats.length ? bars(expenseCats, 'expense', true) : '<p class="muted">No expenses in this period.</p>'}</div>
  <div class="stack">
    <div class="card"><div class="card-head"><h2>Income by category</h2></div>${incomeCats.length ? bars(incomeCats, '', false) : '<p class="muted">No income in this period.</p>'}</div>
    <div class="card flush"><div class="card-head" style="padding-bottom:12px"><h2>By account</h2></div>
      ${byAccount.length ? `<table><thead><tr><th>Account</th><th class="r">Income</th><th class="r">Expense</th></tr></thead><tbody>${byAccount.map(a => `
        <tr><td><span class="dot" style="background:${esc(a.color)}"></span> <a href="#/accounts/${a.id}">${esc(a.name)}</a>${vp ? '' : ` <span class="faint small">· ${esc(a.person_name)}</span>`}</td>
          <td class="amount pos">${inr0(a.income)}</td><td class="amount neg">${inr0(a.expense)}</td></tr>`).join('')}</tbody></table>`
        : '<p class="muted" style="padding:0 20px 16px">No activity in this period.</p>'}</div>
  </div>
</div>
${detailed.length && detailed.length !== expenseCats.length ? `<div class="card flush" style="margin-top:16px">
  <div class="card-head" style="padding-bottom:12px"><h2>Detailed expense breakdown (with sub-categories)</h2></div>
  <table><thead><tr><th>Category</th><th class="r">Transactions</th><th class="r">Share</th><th class="r">Total</th></tr></thead>
  <tbody>${detailed.map(c => `<tr><td><span class="dot" style="background:${esc(c.color)}"></span> ${esc(c.name)}</td><td class="r num">${c.count}</td><td class="r num">${c.pct}%</td><td class="amount">${inr(c.total)}</td></tr>`).join('')}</tbody></table></div>` : ''}`;
  };

  // ---------------------------------------------------------------- import CSV
  let lastImport = null;
  pages.importCsv = () => {
    const groups = L.accountsByPerson(ordered(L.listAccounts(D()), viewPersonId()));
    const r = lastImport; lastImport = null;
    return `
<div class="page-head"><div><h1>Import transactions</h1><div class="sub">Bring in a bank or card statement, or a file exported from this app</div></div></div>
<div class="grid grid-main">
  <form class="card needs-edit" data-submit="importCsv">
    <div class="stack">
      <div class="field"><label for="file">CSV file</label><input type="file" id="file" name="file" accept=".csv,text/csv,.txt" required></div>
      <div class="field"><label for="account_id">Account</label><select id="account_id" name="account_id" required><option value="">Choose…</option>${acctOptions(groups, '', false)}</select>
        <div class="hint">Rows are added to this account (unless the file has its own Account column).</div></div>
      <label class="checkbox"><input type="checkbox" name="skip_duplicates" value="1" checked> Skip rows that already exist (same date, amount, account and description)</label>
      <div><button class="btn btn-primary" type="submit">Import</button></div>
    </div>
    ${r ? `<div style="margin-top:22px; border-top:1px solid var(--border); padding-top:16px"><h3>Result</h3>
      <p class="small"><b class="pos">${r.imported}</b> imported · <b>${r.duplicates}</b> duplicates skipped · <b class="${r.errors.length ? 'neg' : ''}">${r.errors.length}</b> rows with problems</p>
      ${r.errors.length ? `<ul class="small neg" style="padding-left:18px">${r.errors.map(e => `<li>${esc(e)}</li>`).join('')}</ul>` : ''}
      ${r.imported ? '<a class="btn btn-sm" href="#/transactions">View transactions →</a>' : ''}</div>` : ''}
  </form>
  <div class="card"><h2>Supported formats</h2>
    <p class="small muted">The header row is found automatically, even if the statement has a few lines above it. Column names are matched case-insensitively.</p>
    <h3 style="margin-top:14px">Bank statement — debit / credit columns</h3><p class="small"><code>Date, Narration, Withdrawal Amt., Deposit Amt.</code><br>Withdrawals become expenses, deposits become income.</p>
    <h3 style="margin-top:14px">Single amount column</h3><p class="small"><code>Date, Description, Amount</code><br>Negative amounts (or "Dr") are expenses, positive amounts are income. An optional <code>Type</code> column (Dr/Cr, expense/income) overrides the sign.</p>
    <h3 style="margin-top:14px">This app's export</h3><p class="small"><code>date, type, amount, person, account, to_person, to_account, category, …</code><br>Restores people's accounts, transfers and categories by name. Without a Person column, account names must be unique across people.</p>
    <h3 style="margin-top:14px">Dates</h3><p class="small muted">2026-11-01, 01/11/2026, 01-11-26, 01-Nov-2026, 1 Nov 2026…<br>Day-first (Indian) order is assumed for numeric dates.</p>
    <p class="small muted">Imported bank rows arrive <b>uncategorised</b> — filter by "Uncategorised" on the Transactions page to tidy them up.</p>
  </div>
</div>`;
  };

  // ---------------------------------------------------------------- data & backup
  pages.data = () => {
    const Dd = D();
    return `
<div class="page-head"><div><h1>Data &amp; backup</h1><div class="sub">Everything is stored in your Google Sheet <b>${esc(S.title)}</b></div></div>
  <div class="actions"><a class="btn btn-primary" href="${S.sheetUrl()}" target="_blank" rel="noopener">Open the sheet</a></div></div>
<div class="grid grid-2" style="align-items:start">
  <div class="stack">
    <div class="card"><h2>Backups</h2>
      <ul class="small tips">
        <li>Google keeps every earlier version automatically: in the sheet, <b>File → Version history → See version history</b>. You can name a version (e.g. “before import”) and restore it later.</li>
        <li>To keep a copy off Google: <b>File → Download → Microsoft Excel (.xlsx)</b>, or <b>File → Make a copy</b>.</li>
        <li>The CSV below has every transaction and can be imported back with <a href="#/import">Import CSV</a>.</li>
      </ul>
      <div class="actions" style="margin-top:14px"><button class="btn" type="button" data-act="export" data-args="{}" data-everyone="1">Export all transactions (CSV)</button></div></div>
    <div class="card"><h2>In the sheet</h2>
      <table style="margin-top:8px"><tbody>${S.TABLES.map(t => `<tr><td><code>${t === 'transactions' ? 'transactions (one tab per month, e.g. 2026-12)' : t}</code></td><td class="r num small muted">${Dd[t].length} row${Dd[t].length !== 1 ? 's' : ''}</td></tr>`).join('')}</tbody></table>
      <p class="small muted" style="margin:12px 0 0">You can read and fix rows directly in the sheet. Keep row 1 (the column names) as it is, and keep each row's <code>id</code>. Amounts are in rupees. Changes made in the sheet appear here after <b>Refresh</b>.</p></div>
  </div>
  <div class="card needs-edit"><h2>Import from the old Money Ledger</h2>
    <p class="small">Moves everything from the old app's <code>finance.db</code> file into this sheet: people, accounts, categories, transactions, budgets and cash counts.</p>
    <ol class="small tips">
      <li>In the old app, click <b>Save &amp; close</b> so everything is written into <code>finance.db</code>.</li>
      <li>Pick the file below. It's in the old app's <code>data</code> folder (<code>finance_app/data/finance.db</code>).</li>
    </ol>
    <div class="flash error" style="margin:12px 0"><span><b>This replaces everything currently in the sheet.</b> Name a version in Version history first if you might want it back.</span></div>
    <form data-submit="importDb" class="stack"><div class="field"><label for="dbfile">finance.db</label><input type="file" id="dbfile" name="file" accept=".db,.sqlite,.sqlite3,application/octet-stream" required></div>
      <div><button class="btn btn-danger" type="submit">Replace the sheet with finance.db</button></div></form>
  </div>
</div>`;
  };

  function notFound() { return '<div class="card empty" style="margin-top:40px"><div class="big">404</div><p>That page doesn\'t exist.</p><a class="btn btn-primary" href="#/">Back to dashboard</a></div>'; }

  /* ============================================================ ROUTES */
  const ROUTES = [
    [/^\/$/, 'dashboard', 'dashboard'],
    [/^\/transactions$/, 'transactions', 'transactions'],
    [/^\/transactions\/new$/, 'txnForm', 'transactions', mountTxnForm],
    [/^\/transactions\/(\d+)$/, 'txnForm', 'transactions', mountTxnForm],
    [/^\/accounts$/, 'accounts', 'accounts'],
    [/^\/accounts\/new$/, 'accountForm', 'accounts'],
    [/^\/accounts\/(\d+)$/, 'accountDetail', 'accounts'],
    [/^\/accounts\/(\d+)\/edit$/, 'accountForm', 'accounts'],
    [/^\/accounts\/(\d+)\/count$/, 'cashCount', 'accounts', mountCashCount],
    [/^\/cash-counts\/(\d+)$/, 'cashCountView', 'accounts'],
    [/^\/people$/, 'people', 'people'],
    [/^\/people\/(\d+)$/, 'personEdit', 'people'],
    [/^\/categories$/, 'categories', 'categories'],
    [/^\/categories\/(\d+)$/, 'categoryEdit', 'categories'],
    [/^\/budgets$/, 'budgets', 'budgets'],
    [/^\/refunds$/, 'refunds', 'refunds'],
    [/^\/reports$/, 'reports', 'reports'],
    [/^\/import$/, 'importCsv', 'import'],
    [/^\/data$/, 'data', 'data'],
  ];
  const FORM_PAGES = new Set(['txnForm', 'accountForm', 'cashCount', 'personEdit', 'categoryEdit']);
  let currentPage = null;

  const NAV = [
    ['dashboard', '/', 'Dashboard', '<rect x="3" y="3" width="7" height="9" rx="1.5"/><rect x="14" y="3" width="7" height="5" rx="1.5"/><rect x="14" y="12" width="7" height="9" rx="1.5"/><rect x="3" y="16" width="7" height="5" rx="1.5"/>'],
    ['transactions', '/transactions', 'Transactions', '<path d="M4 6h16M4 12h16M4 18h10"/>'],
    ['refunds', '/refunds', 'Refunds', '<path d="M9 14L4 9l5-5"/><path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11"/>'],
    ['accounts', '/accounts', 'Accounts', '<path d="M3 10l9-6 9 6"/><path d="M5 10v8M9.5 10v8M14.5 10v8M19 10v8"/><path d="M3 21h18"/>'],
    ['budgets', '/budgets', 'Budgets', '<circle cx="12" cy="12" r="9"/><path d="M12 3v9l6.5 6.2"/>'],
    ['reports', '/reports', 'Reports', '<path d="M4 20V10M10 20V4M16 20v-7M22 20H2"/>'],
    null,
    ['people', '/people', 'People', '<circle cx="9" cy="8" r="3.2"/><path d="M3 20c0-3.3 2.7-6 6-6s6 2.7 6 6"/><circle cx="17" cy="9" r="2.5"/><path d="M15.5 14.3c2.9-.6 5.5 1.6 5.5 4.7"/>'],
    ['categories', '/categories', 'Categories', '<path d="M20.6 13.4l-7.2 7.2a2 2 0 0 1-2.8 0L3 13V3h10l7.6 7.6a2 2 0 0 1 0 2.8z"/><circle cx="7.5" cy="7.5" r="1.3"/>'],
    ['import', '/import', 'Import CSV', '<path d="M12 3v12M7 10l5 5 5-5"/><path d="M4 17v3h16v-3"/>'],
    ['data', '/data', 'Data &amp; backup', '<ellipse cx="12" cy="5.5" rx="8" ry="2.5"/><path d="M4 5.5v6c0 1.4 3.6 2.5 8 2.5s8-1.1 8-2.5v-6"/><path d="M4 11.5v6c0 1.4 3.6 2.5 8 2.5s8-1.1 8-2.5v-6"/>'],
  ];
  const icon = paths => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${paths}</svg>`;

  function renderSidebar(section) {
    const vp = L.getPerson(D(), viewPersonId());
    const people = [...D().people].sort((a, b) => a.id - b.id);
    $('#viewSwitch').innerHTML = `<label for="viewPerson">Viewing</label><div class="view-select">
      <span class="dot" style="background:${vp ? esc(vp.color) : 'var(--text-3)'}"></span>
      <select id="viewPerson"><option value="">Everyone</option>${people.map(p => `<option value="${p.id}" ${vp && vp.id === p.id ? 'selected' : ''}>${esc(p.name)}</option>`).join('')}</select></div>`;
    $('#nav').innerHTML = NAV.map(n => n ? `<a href="#${n[1]}" class="${section === n[0] ? 'active' : ''}">${icon(n[3])}${n[2]}</a>` : '<div class="nav-section">Manage</div>').join('');
    $('#who').innerHTML = `${S.auth.email ? `<div class="small faint" style="overflow:hidden;text-overflow:ellipsis" title="${esc(S.auth.email)}">${esc(S.auth.email)}</div>` : ''}
      ${S.readOnly ? '<div class="small" style="color:var(--warn)">View-only access</div>' : ''}`;
    document.querySelectorAll('.mobile-tabs a[data-tab]').forEach(a => a.classList.toggle('active',
      a.dataset.tab === section || (a.dataset.tab === 'reports' && section === 'budgets')));
    document.body.classList.toggle('ro', S.readOnly);
  }

  function render() {
    if (!S.D) return;
    const { path, params } = parseHash();
    if (path === '/view') {
      const pid = Number(params.get('person')) || null;
      setView(pid && L.getPerson(D(), pid) ? pid : null);
      let next = params.get('next') || '/';
      if (!next.startsWith('/')) next = '/';
      history.replaceState(null, '', location.pathname + location.search + '#' + next);
      return render();
    }
    let route = null, id = null;
    for (const r of ROUTES) { const m = path.match(r[0]); if (m) { route = r; id = m[1] ? Number(m[1]) : null; break; } }
    if (window.destroyCharts) window.destroyCharts();
    chartLater.length = 0;
    // remember where each page was scrolled, so coming back from an edit form lands on the same row
    const key = location.hash || '#/', cameFromForm = /^\/transactions\/(new|\d+)$/.test(lastPath || '');
    if (lastKey && lastKey !== key) scrollMem.set(lastKey, window.scrollY);
    const restoreY = lastKey !== key && cameFromForm && /^\/transactions$/.test(path) ? scrollMem.get(key) : undefined;
    lastKey = key; lastPath = path;
    const main = $('#main');
    let html;
    try { html = route ? pages[route[1]]({ params, id }) : notFound(); }
    catch (e) { console.error(e); html = `<div class="card empty"><div class="big">Something went wrong</div><p>${esc(e.message)}</p></div>`; }
    currentPage = route ? route[1] : null;
    renderSidebar(route ? route[2] : '');
    const fl = queued.splice(0).map(([m, c]) => `<div class="flash ${c}"><span>${esc(m)}</span><button type="button" aria-label="Dismiss" data-dismiss>×</button></div>`).join('');
    main.innerHTML = `<div class="flash-stack" id="flashStack" role="status">${fl}</div>${ro()}${html}`;
    if (!fl) $('#flashStack').style.marginBottom = '0';
    document.querySelector('.sidebar').classList.remove('menu-open');
    if (route && route[3]) route[3](id);
    chartLater.forEach(f => f());
    main.querySelectorAll('[data-parent-filter]').forEach(t => {
      const p = document.getElementById(t.dataset.parentFilter);
      const sync = () => { [...p.options].forEach(o => { if (o.dataset.type) o.hidden = o.disabled = o.dataset.type !== t.value; }); if (p.selectedOptions[0] && p.selectedOptions[0].disabled) p.value = ''; };
      t.addEventListener('change', sync); sync();
    });
    const af = main.querySelector('[autofocus]');
    if (af && window.innerWidth > 760) af.focus();
    if (restoreY != null) window.scrollTo(0, restoreY);
  }
  let lastKey = '', lastPath = '';
  const scrollMem = new Map();

  /* ============================================================ ACTIONS (writes) */
  async function run(fn, okMsg, busyText) {
    busy(true, busyText);
    try {
      const res = await fn();
      if (okMsg) flash(typeof okMsg === 'function' ? okMsg(res) : okMsg, 'success');
      return { ok: true, res };
    } catch (e) {
      if (e.auth) { busy(false); renderSignIn('Your Google sign-in has expired — that change was not saved. Sign in again, then repeat it.'); return { ok: false }; }
      if (!(e instanceof L.ValidationError) && !e.conflict && !e.status) console.error(e);
      showNow(S.friendly(e), 'error');
      if (S.readOnly) renderSidebar('');
      return { ok: false, err: e };
    } finally { busy(false); }
  }
  const T = (...t) => t;

  const submitters = {
    filterTxns(form) {
      const f = formObj(form);
      if (f.period !== 'custom') { delete f.start; delete f.end; }
      go('/transactions' + qs(f));
    },
    reportPeriod(form) {
      const f = formObj(form);
      if (f.period !== 'custom') { delete f.start; delete f.end; }
      go('/reports' + qs(f));
    },
    async saveTxn(form, submitter) {
      const f = formObj(form), id = Number(form.dataset.id) || null, next = form.dataset.next;
      const clean = L.cleanTransaction(D(), f);
      const r = await run(() => S.commit(T('transactions'), ctx => id
        ? ctx.update('transactions', id, Object.assign(clean, { updated_at: L.nowStamp() }))
        : ctx.insert('transactions', clean)), id ? 'Transaction updated.' : 'Transaction saved.');
      if (!r.ok) return;
      if (!id) { try { localStorage.setItem('ml_lastAccount', clean.account_id); } catch (e) { /* ignore */ } }
      if (!id && submitter && submitter.name === 'save_and_new') go('/transactions/new' + qs({ type: clean.type, account_id: clean.account_id, date: clean.date, next }));
      else go(next || '/transactions');
    },
    async saveAccount(form) {
      const id = Number(form.dataset.id) || null;
      const clean = L.cleanAccount(D(), formObj(form), id);
      const r = await run(() => S.commit(T('accounts'), ctx => (id ? (ctx.update('accounts', id, clean), id) : ctx.insert('accounts', Object.assign(clean, { is_archived: 0 })).id)),
        id ? 'Account updated.' : 'Account added.');
      if (r.ok) go('/accounts/' + r.res);
    },
    async saveCount(form) {
      const id = Number(form.dataset.id), f = formObj(form);
      const plan = L.planCashCount(D(), id, f, f.adjust === '1');
      const r = await run(() => S.commit(T('cash_counts', 'cash_count_items', 'transactions'), ctx => {
        const adj = plan.adjustment ? ctx.insert('transactions', plan.adjustment) : null;
        const c = ctx.insert('cash_counts', Object.assign(plan.count, { adjustment_txn_id: adj ? adj.id : null }));
        plan.items.forEach(i => ctx.insert('cash_count_items', Object.assign({ count_id: c.id }, i)));
        return c;
      }), () => plan.difference === 0 ? `Count saved — ${inr(plan.count.total)}, matches the recorded balance.`
        : plan.adjustment ? `Count saved and balance adjusted by ${inr(plan.difference)}.`
          : `Count saved. It differs from the recorded balance by ${inr(plan.difference)}.`);
      if (r.ok) go('/accounts/' + id);
    },
    async addPerson(form) {
      const clean = L.cleanPerson(D(), formObj(form));
      const r = await run(() => S.commit(T('people'), ctx => ctx.insert('people', clean)), 'Person added. Add their accounts next.');
      if (r.ok) go('/people');
    },
    async savePerson(form) {
      const id = Number(form.dataset.id), clean = L.cleanPerson(D(), formObj(form), id);
      const r = await run(() => S.commit(T('people'), ctx => ctx.update('people', id, clean)), 'Saved.');
      if (r.ok) go('/people');
    },
    async addCategory(form) {
      const clean = L.cleanCategory(D(), formObj(form));
      const r = await run(() => S.commit(T('categories'), ctx => ctx.insert('categories', clean)), 'Category added.');
      if (r.ok) go('/categories');
    },
    async saveCategory(form) {
      const id = Number(form.dataset.id), clean = L.cleanCategory(D(), formObj(form), id);
      const r = await run(() => S.commit(T('categories'), ctx => ctx.update('categories', id, clean)), 'Category updated.');
      if (r.ok) go('/categories');
    },
    async setBudget(form) {
      const f = formObj(form), month = form.dataset.month, pid = viewPersonId();
      const ids = new FormData(form).getAll('category_id');
      const clean = L.cleanBudget(D(), ids, month, f.amount, pid);
      const existing = L.findBudget(D(), ids, month, pid);
      const r = await run(() => S.commit(T('budgets'), ctx => existing ? ctx.update('budgets', existing.id, { amount_limit: clean.amount_limit }) : ctx.insert('budgets', clean)), 'Budget saved.');
      if (r.ok) render();
    },
    async importCsv(form) {
      const f = formObj(form), file = form.querySelector('[name=file]').files[0];
      if (!file) throw new L.ValidationError('Choose a CSV file to import.');
      if (!L.getAccount(D(), f.account_id)) throw new L.ValidationError('Choose the account these transactions belong to.');
      const buf = await file.arrayBuffer();
      let text;
      try { text = new TextDecoder('utf-8', { fatal: true }).decode(buf); } catch (e) { text = new TextDecoder('windows-1252').decode(buf); }
      const plan = L.planCsvImport(D(), text, Number(f.account_id), !!f.skip_duplicates);
      if (plan.toInsert.length) {
        const r = await run(() => S.commit(T('transactions'), ctx => plan.toInsert.forEach(t => ctx.insert('transactions', t))), null, `Saving ${plan.toInsert.length} transactions…`);
        if (!r.ok) return;
      }
      lastImport = plan.result;
      flash(`Imported ${plan.result.imported} transaction(s).`, plan.result.imported ? 'success' : 'info');
      render();
    },
    async importDb(form) {
      const file = form.querySelector('[name=file]').files[0];
      if (!file) throw new L.ValidationError('Choose the finance.db file.');
      if (!confirm('Replace everything in the Google Sheet with the contents of ' + file.name + '?')) return;
      busy(true, 'Reading ' + file.name + '…');
      try {
        const data = await window.LedgerImport.readFinanceDb(file);
        await S.replaceAll(data.tables, msg => busy(true, msg));
        flash(`Imported ${data.counts}. ${data.notes.join(' ')}`, 'success');
        go('/');
      } catch (e) {
        if (e.auth) { renderSignIn('Your Google sign-in has expired. Sign in again, then repeat the import.'); return; }
        if (!(e instanceof L.ValidationError)) console.error(e);
        showNow(e instanceof L.ValidationError ? e.message : S.friendly(e), 'error');
      } finally { busy(false); }
    },
  };

  const actions = {
    export(btn) {
      const args = JSON.parse(btn.dataset.args || '{}');
      const p = new URLSearchParams(args);
      const f = txnFilters(p);
      if (btn.dataset.everyone) f.person_id = null;
      download('transactions_' + L.todayIso() + '.csv', L.exportCsv(D(), f));
    },
    async deleteTxn(btn) {
      const id = Number(btn.dataset.id);
      const r = await run(() => S.commit(T('transactions', 'cash_counts'), ctx => {
        ctx.D.cash_counts.filter(c => c.adjustment_txn_id === id).forEach(c => ctx.update('cash_counts', c.id, { adjustment_txn_id: null }));
        ctx.remove('transactions', { id });
      }), 'Transaction deleted.');
      if (r.ok) { if (btn.dataset.next) go(btn.dataset.next); else render(); }
    },
    async archiveAccount(btn) {
      const id = Number(btn.dataset.id), archive = btn.dataset.archive === '1';
      const r = await run(() => S.commit(T('accounts'), ctx => ctx.update('accounts', id, { is_archived: archive ? 1 : 0 })), archive ? 'Account archived.' : 'Account restored.');
      if (r.ok) render();
    },
    async deleteAccount(btn) {
      const id = Number(btn.dataset.id);
      const r = await run(async () => {
        L.checkDeleteAccount(D(), id);
        return S.commit(T('accounts', 'cash_counts', 'cash_count_items'), ctx => {
          ctx.D.cash_counts.filter(c => c.account_id === id).forEach(c => {
            ctx.D.cash_count_items.filter(i => i.count_id === c.id).forEach(i => ctx.remove('cash_count_items', i));
            ctx.remove('cash_counts', c);
          });
          ctx.remove('accounts', { id });
        });
      }, 'Account deleted.');
      if (r.ok) go('/accounts');
    },
    async deleteCount(btn) {
      const id = Number(btn.dataset.id), c = D().X.cash_counts.get(id);
      const r = await run(() => S.commit(T('cash_counts', 'cash_count_items'), ctx => {
        ctx.D.cash_count_items.filter(i => i.count_id === id).forEach(i => ctx.remove('cash_count_items', i));
        ctx.remove('cash_counts', { id });
      }), 'Count deleted.' + (c && c.adjustment_txn_id ? ' Its balance adjustment transaction was kept.' : ''));
      if (r.ok) go('/accounts/' + c.account_id);
    },
    async deletePerson(btn) {
      const id = Number(btn.dataset.id);
      const r = await run(async () => {
        L.checkDeletePerson(D(), id);
        return S.commit(T('people', 'budgets'), ctx => {
          ctx.D.budgets.filter(b => b.person_id === id).forEach(b => ctx.remove('budgets', b));
          ctx.remove('people', { id });
        });
      }, 'Person removed.');
      if (r.ok) { if (viewPersonId() === id) setView(null); go('/people'); }
    },
    async deleteCategory(btn) {
      const id = Number(btn.dataset.id);
      const r = await run(() => S.commit(T('categories', 'transactions', 'budgets'), ctx => {
        ctx.D.transactions.filter(t => t.category_id === id).forEach(t => ctx.update('transactions', t.id, { category_id: null }));
        ctx.D.categories.filter(c => c.parent_id === id).forEach(c => ctx.update('categories', c.id, { parent_id: null }));
        ctx.D.budgets.filter(b => L.budgetCatIds(b).includes(id)).forEach(b => {
          const rest = L.budgetCatIds(b).filter(x => x !== id);
          if (!rest.length) ctx.remove('budgets', b);
          else ctx.update('budgets', b.id, { category_id: rest[0], category_ids: rest.length > 1 ? rest.join(',') : '' });
        });
        ctx.remove('categories', { id });
      }), 'Category deleted. Its transactions are now uncategorised.');
      if (r.ok) render();
    },
    async closeRefund(btn) {
      const label = btn.dataset.label, g = L.refundGroups(D(), null).find(x => x.label === label);
      if (!g || !g.expenses.length) return;
      const r = await run(() => S.commit(T('transactions'), ctx => {
        const cur = ctx.D.X.transactions.get(g.expenses[0].id), sp = L.splitTags(cur.tags);
        ctx.update('transactions', cur.id, { tags: L.joinTags(sp.free, sp.refund, [label]), updated_at: L.nowStamp() });
      }), 'Refund closed.');
      if (r.ok) render();
    },
    async reopenRefund(btn) {
      const label = btn.dataset.label, g = L.refundGroups(D(), null).find(x => x.label === label);
      if (!g) return;
      const r = await run(() => S.commit(T('transactions'), ctx => g.expenses.forEach(e => {
        const cur = ctx.D.X.transactions.get(e.id), sp = L.splitTags(cur.tags);
        if (sp.closed.includes(label)) ctx.update('transactions', cur.id, { tags: L.joinTags(sp.free, sp.refund, []), updated_at: L.nowStamp() });
      })), 'Refund reopened.');
      if (r.ok) render();
    },
    async deleteBudget(btn) {
      const id = Number(btn.dataset.id);
      const r = await run(() => S.commit(T('budgets'), ctx => ctx.remove('budgets', { id })), 'Budget removed.');
      if (r.ok) render();
    },
    async copyBudgets(btn) {
      const month = btn.dataset.month, from = L.shiftMonth(month, -1), pid = viewPersonId();
      const todo = D().budgets.filter(b => b.month === from && (b.person_id || null) === pid && !L.findBudget(D(), L.budgetCatIds(b), month, pid));
      if (!todo.length) { showNow('Nothing new to copy from last month.', 'info'); return; }
      const r = await run(() => S.commit(T('budgets'), ctx => todo.forEach(b => ctx.insert('budgets', { category_id: b.category_id, category_ids: b.category_ids || '', person_id: pid, month, amount_limit: b.amount_limit }))),
        `Copied ${todo.length} budget(s) from last month.`);
      if (r.ok) render();
    },
    editBudget(btn) {
      const ids = btn.dataset.cat.split(',');
      document.querySelectorAll('#bcat input').forEach(i => { i.checked = ids.includes(i.value); });
      $('#bamt').value = btn.dataset.amt; $('#bamt').focus();
    },
  };

  /* ============================================================ global events */
  document.addEventListener('submit', async e => {
    const form = e.target.closest('form[data-submit]');
    if (!form) return;
    e.preventDefault();
    if (form.dataset.confirm && !confirm(form.dataset.confirm)) return;
    if (S.readOnly && !['filterTxns', 'reportPeriod'].includes(form.dataset.submit)) { showNow('You have view-only access to the ledger sheet.', 'error'); return; }
    try { await submitters[form.dataset.submit](form, e.submitter); }
    catch (err) {
      if (err instanceof L.ValidationError) showNow(err.message, 'error');
      else { console.error(err); showNow(S.friendly(err), 'error'); }
    }
  });
  document.addEventListener('click', async e => {
    const dismiss = e.target.closest('[data-dismiss]');
    if (dismiss) { dismiss.parentNode.remove(); return; }
    const act = e.target.closest('[data-act]');
    if (act && act.dataset.act !== 'export' && act.dataset.act !== 'editBudget' && S.readOnly) { showNow('You have view-only access to the ledger sheet.', 'error'); return; }
    if (act) {
      e.preventDefault();
      if (act.dataset.confirm && !confirm(act.dataset.confirm)) return;
      try { await actions[act.dataset.act](act); }
      catch (err) { if (err instanceof L.ValidationError) showNow(err.message, 'error'); else { console.error(err); showNow(S.friendly(err), 'error'); } }
      return;
    }
    const row = e.target.closest('tr[data-href]');
    if (row && !e.target.closest('a,button')) go(row.dataset.href);
  });
  document.addEventListener('change', e => {
    const t = e.target;
    if (t.id === 'viewPerson') { setView(Number(t.value) || null); render(); return; }
    if (t.dataset.navSelect) { go(t.dataset.navSelect + t.value); return; }
    if (t.dataset.toggleCustom) {
      const box = document.getElementById(t.dataset.toggleCustom);
      if (box) box.style.display = t.value === 'custom' ? 'contents' : 'none';
      if (t.dataset.autosubmit != null && t.value !== 'custom') t.form.requestSubmit();
    }
  });
  document.addEventListener('keydown', e => {
    if (e.key === 'n' && !e.ctrlKey && !e.metaKey && !e.altKey && S.D &&
      !/INPUT|TEXTAREA|SELECT/.test(document.activeElement.tagName) && !S.readOnly) go('/transactions/new');
  });
  window.addEventListener('hashchange', () => { if (S.D) render(); });

  // Pick up changes other family members made, when coming back to the tab.
  async function refresh(force) {
    if (!S.D || !S.hasToken()) return;
    if (!force && (Date.now() - S.loadedAt < 60000 || FORM_PAGES.has(currentPage))) return;
    try {
      if (force) busy(true, 'Refreshing…');
      await S.load();
      render();
    } catch (e) {
      if (e.auth) renderSignIn('Your Google sign-in has expired. Sign in again to continue.');
      else if (force) showNow(S.friendly(e), 'error');
    } finally { busy(false); }
  }
  // On the transaction form, pick up categories added in the "Manage categories" tab without losing what was typed.
  async function refreshCategoryOptions() {
    const selEl = $('#category_id');
    if (currentPage !== 'txnForm' || !selEl || !S.hasToken()) return;
    try {
      await S.load();
      const cur = selEl.value, type = (document.querySelector('input[name=type]:checked') || {}).value;
      selEl.innerHTML = '<option value="">Uncategorised</option>' + L.listCategories(D()).map(c =>
        `<option value="${c.id}" data-type="${c.type}" ${sel(cur, c.id)}>${esc(c.full_name)}</option>`).join('');
      [...selEl.options].forEach(o => { if (o.dataset.type && type) o.hidden = o.disabled = o.dataset.type !== type; });
    } catch (e) { /* keep the form as is */ }
  }
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible') return;
    if (currentPage === 'txnForm') refreshCategoryOptions(); else refresh(false);
  });

  /* ============================================================ boot screens */
  function bare(html) {
    document.body.classList.add('bare-mode');
    $('#bare').innerHTML = `<main class="bare-card card"><div class="brand" style="padding:0 0 18px"><span class="brand-mark">₹</span> Money Ledger</div>${html}</main>`;
  }
  function leaveBare() { document.body.classList.remove('bare-mode'); $('#bare').innerHTML = ''; }

  function renderSignIn(msg) {
    S.D = null;
    bare(`<h1 style="font-size:1.3rem">Sign in</h1>
      <p class="muted small" style="margin:6px 0 18px">Sign in with the Google account the ledger sheet is shared with. Editors can add and change entries; viewers can only look.</p>
      ${msg ? `<div class="flash error" style="margin-bottom:14px"><span>${esc(msg)}</span></div>` : ''}
      <button class="btn btn-block gbtn" type="button" id="signin"><svg width="18" height="18" viewBox="0 0 48 48" aria-hidden="true"><path fill="#FFC107" d="M43.6 20.5H42V20H24v8h11.3C33.7 32.7 29.2 36 24 36c-6.6 0-12-5.4-12-12s5.4-12 12-12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 12.9 4 4 12.9 4 24s8.9 20 20 20 20-8.9 20-20c0-1.3-.1-2.4-.4-3.5z"/><path fill="#FF3D00" d="M6.3 14.7l6.6 4.8C14.7 15.1 19 12 24 12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 16.3 4 9.7 8.3 6.3 14.7z"/><path fill="#4CAF50" d="M24 44c5.2 0 9.9-2 13.4-5.2l-6.2-5.2C29.2 35.1 26.7 36 24 36c-5.2 0-9.6-3.3-11.3-8l-6.5 5C9.5 39.6 16.2 44 24 44z"/><path fill="#1976D2" d="M43.6 20.5H42V20H24v8h11.3c-.8 2.2-2.2 4.2-4.1 5.6l6.2 5.2C37 39.2 44 34 44 24c0-1.3-.1-2.4-.4-3.5z"/></svg>Sign in with Google</button>`);
    $('#signin').onclick = () => S.signIn(msg ? '' : 'select_account');
  }

  function renderSetup(info) {
    bare(`<h1 style="font-size:1.3rem">Set up the ledger sheet</h1>
      <p class="muted small" style="margin:6px 0 14px">Signed in as <b>${esc(S.auth.email || 'you')}</b>. The sheet <b>${esc(S.title)}</b> ${info.empty ? "doesn't have the ledger tabs yet." : 'is missing these tabs: ' + info.missing.map(esc).join(', ') + '.'}</p>
      <div class="stack">
        ${info.empty ? `<div class="card" style="padding:16px"><h3>Moving from the old app?</h3>
          <p class="small muted" style="margin:6px 0 12px">Click <b>Save &amp; close</b> in the old Money Ledger first, then pick its <code>data/finance.db</code> file.</p>
          <form id="setupImportForm"><input type="file" name="file" accept=".db,.sqlite,.sqlite3,application/octet-stream" required>
          <button class="btn btn-primary btn-block" style="margin-top:12px" type="submit">Import finance.db</button></form></div>
        <div class="card" style="padding:16px"><h3>Starting fresh?</h3>
          <p class="small muted" style="margin:6px 0 12px">Creates the tabs with one person (“Me”), a Cash account and the usual Indian categories.</p>
          <button class="btn btn-block" type="button" id="setupFresh">Start a new ledger</button></div>`
        : '<button class="btn btn-primary btn-block" type="button" id="setupMissing">Create the missing tabs</button>'}
        <p class="small faint" style="margin:0"><a href="#" id="setupSignOut">Sign out</a> · <a href="${S.sheetUrl()}" target="_blank" rel="noopener">Open the sheet</a></p>
      </div>`);
    const after = () => { leaveBare(); render(); };
    const guard = async fn => {
      busy(true, 'Setting up…');
      try { await fn(); after(); }
      catch (e) { if (e.auth) renderSignIn('Your Google sign-in has expired.'); else { console.error(e); alert(e instanceof L.ValidationError ? e.message : S.friendly(e)); } }
      finally { busy(false); }
    };
    const fresh = $('#setupFresh'), miss = $('#setupMissing');
    if (fresh) fresh.onclick = () => guard(() => S.replaceAll(S.defaultData(S.auth.email), m => busy(true, m)));
    if (miss) miss.onclick = () => guard(async () => { await S.ensureTabs(); await S.load(); });
    $('#setupSignOut').onclick = e => { e.preventDefault(); S.signOut(); renderSignIn(); };
    const f = $('#setupImportForm');
    if (f) f.onsubmit = e => {
      e.preventDefault();
      const file = f.querySelector('input').files[0];
      guard(async () => {
        busy(true, 'Reading ' + file.name + '…');
        const data = await window.LedgerImport.readFinanceDb(file);
        await S.replaceAll(data.tables, m => busy(true, m));
        flash(`Imported ${data.counts}. ${data.notes.join(' ')}`, 'success');
      });
    };
  }

  function renderError(e) {
    bare(`<h1 style="font-size:1.3rem">Couldn't open the ledger</h1><p class="small" style="margin:10px 0 16px">${esc(S.friendly(e))}</p>
      <div class="actions"><button class="btn btn-primary" id="retry">Try again</button><button class="btn btn-ghost" id="errSignOut">Sign out</button></div>`);
    $('#retry').onclick = start;
    $('#errSignOut').onclick = () => { S.signOut(); renderSignIn(); };
  }

  async function start() {
    bare('<div style="display:grid;place-items:center;padding:30px"><div class="spinner"></div><p class="small muted">Loading your ledger…</p></div>');
    try {
      if (!S.auth.email) await S.fetchEmail();
      const res = await S.load();
      if (res.needsSetup) return renderSetup(res);
      if (S.legacyTxns() && !S.readOnly) {
        // one-time: move the old single "transactions" tab into one tab per month (the old tab is kept as a backup)
        try {
          bare('<div style="display:grid;place-items:center;padding:30px"><div class="spinner"></div><p class="small muted" id="migMsg">Moving transactions into monthly tabs…</p></div>');
          const n = await S.migrateLegacy(m => { const el = $('#migMsg'); if (el) el.textContent = m; });
          if (n) flash(`Moved ${n} transactions into one tab per month. The old tab was kept as "transactions (old …)"; you can delete it once you've checked.`, 'success');
        } catch (e) {
          if (e.auth) throw e;
          console.error(e);
          const msg = S.friendly(e); // also detects view-only access
          if (!S.readOnly) flash('Could not move transactions into monthly tabs: ' + msg, 'error');
        }
      }
      leaveBare();
      render();
    } catch (e) {
      if (e.auth) return renderSignIn('Your Google sign-in has expired. Sign in again to continue.');
      console.error(e);
      renderError(e);
    }
  }

  const REDIRECT_ERRORS = {
    access_denied: 'Sign-in was cancelled, or the Google Sheets permission was not allowed. Try again and tick the Google Sheets box.',
    redirect_uri_mismatch: 'This page’s address is not allowed by the OAuth client. Add ' + location.origin + location.pathname + ' under “Authorized redirect URIs” in Google Cloud, wait a minute, then try again.',
    state_mismatch: 'Sign-in could not be verified. Please try again.',
  };

  function boot() {
    // static chrome
    $('#themeToggle').onclick = () => {
      const r = document.documentElement;
      const cur = r.getAttribute('data-theme') || (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
      const next = cur === 'dark' ? 'light' : 'dark';
      r.setAttribute('data-theme', next);
      try { localStorage.setItem('theme', next); } catch (e) { /* ignore */ }
      document.dispatchEvent(new Event('themechange'));
    };
    $('#menuToggle').onclick = () => {
      const open = document.querySelector('.sidebar').classList.toggle('menu-open');
      $('#menuToggle').setAttribute('aria-expanded', open ? 'true' : 'false');
    };
    $('#refreshBtn').onclick = () => refresh(true);
    $('#signOutBtn').onclick = () => { S.signOut(); renderSignIn(); };
    $('#sheetLink').href = S.sheetUrl();

    if (!CFG.CLIENT_ID || /^YOUR_/.test(CFG.CLIENT_ID) || !CFG.SHEET_ID || /^YOUR_/.test(CFG.SHEET_ID)) {
      bare('<h1 style="font-size:1.3rem">Almost there</h1><p class="small" style="margin-top:8px">Open <code>js/config.js</code> and set <code>CLIENT_ID</code> and <code>SHEET_ID</code>. See README.md.</p>');
      return;
    }
    const red = S.readRedirectToken();
    if (red && red.error) return renderSignIn(REDIRECT_ERRORS[red.error] || 'Sign-in failed: ' + red.error);
    if (!red) S.loadToken();
    if (S.hasToken()) start(); else renderSignIn();
  }
  window.LedgerApp = { render, flash, start };
  boot();
})();
