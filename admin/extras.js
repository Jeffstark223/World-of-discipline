/*
 * The two NEW tabs of the existing administrator dashboard: "Registrations" and "Bookshop".
 * Loaded before pages.js; it only adds pages to the existing page registry. Same admin login, same session.
 */
(function () {
  'use strict';
  const W = window.WOD, P = W.pages;
  const { $, $$, esc, dt, dateOnly, icon, api, toast, modal, formModal, formHTML, readForm, showErrors, skeleton, empty, errorState, badge, pager } = W;
  const money = (m) => 'GHS ' + (m / 100).toLocaleString('en-GB', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const B = '/api/manage/bookshop';

  /* ================================ REGISTRATIONS ================================ */
  P.registrations = { title: 'Registrations', render: W.regManager({ base: '/api/manage/registrations', isAdmin: true, verifyBase: '/api/manage/payment-verification' }) };

  /* ================================ BOOKSHOP ================================ */
  const ORDER = { pending_payment: ['Awaiting payment', 'warn'], paid: ['Paid', 'ok'], processing: ['Processing', 'info'], ready: ['Ready', 'info'], completed: ['Completed', 'ok'], cancelled: ['Cancelled', 'bad'], refunded: ['Refunded', 'bad'], expired: ['Expired', ''], attention: ['Needs attention', 'bad'] };
  const opill = (s) => badge(...(ORDER[s] || [s, '']));

  P.bookshop = { title: 'Bookshop', async render(box, params) {
    const tab = (params && params.get('tab')) || 'books';
    box.innerHTML = `<div class="tabs" role="tablist" style="display:flex;gap:.4rem;margin-bottom:1.2rem;flex-wrap:wrap">${[['books', 'Books'], ['orders', 'Orders'], ['sales', 'Sales & stock'], ['settings', 'Delivery & payments']].map(([k, l]) => `<button class="btn ${k === tab ? 'btn-primary' : 'btn-ghost'}" data-tab="${k}" role="tab" aria-selected="${k === tab}">${l}</button>`).join('')}</div><div id="bsBody">${skeleton()}</div>`;
    $$('[data-tab]', box).forEach((b) => b.onclick = () => { location.hash = '#/bookshop?tab=' + b.dataset.tab; });
    const body = $('#bsBody', box);
    try { await ({ books, orders, sales, settings }[tab] || books)(body, params); } catch (e) { body.innerHTML = errorState(e); }
  } };

  /* ---------- books ---------- */
  function books(body) {
    W.resource({
      endpoint: `${B}/books`, singular: 'book', plural: 'books', addLabel: 'Add book', modalSize: 'lg', emptyIcon: 'book',
      emptyText: 'Add your first book. It appears in the public Bookshop once it is published.', searchPlaceholder: 'Search title, author or ISBN',
      fields: [
        { name: 'title', label: 'Title', required: true, max: 200 }, { name: 'author', label: 'Author', half: true, max: 120 }, { name: 'category', label: 'Category', half: true, max: 60, placeholder: 'e.g. Discipleship' },
        { name: 'description', label: 'Description', type: 'textarea', rows: 5, max: 5000 }, { name: 'cover_url', label: 'Cover image', type: 'image' },
        { name: 'price', label: 'Price (GHS)', required: true, half: true, max: 12, placeholder: 'e.g. 45 or 45.50' }, { name: 'stock_quantity', label: 'Copies in stock (opening stock)', type: 'number', half: true, help: 'After saving, change stock with the "Stock" button so every change is recorded.' },
        { name: 'isbn', label: 'ISBN (optional)', max: 30 }, { name: 'is_published', label: 'Published (visible in the public Bookshop)', type: 'checkbox' },
      ],
      toForm: (r) => ({ ...r, price: (r.price_minor / 100).toFixed(2) }),
      fromForm: (v, row) => { const o = { ...v }; if (row) delete o.stock_quantity; return o; },
      defaults: () => ({ is_published: false, stock_quantity: 0 }),
      filters: [{ name: 'status', label: 'All books', options: [['', 'All books'], ['published', 'Published'], ['unpublished', 'Not published']] }, { name: 'stock', label: 'Stock level', options: [['', 'Any stock level'], ['low', 'Low stock (3 or fewer)']] }],
      columns: [
        { label: 'Book', render: (r) => `<div style="display:flex;gap:.7rem;align-items:center">${r.cover_url ? `<img src="${esc(r.cover_url)}" alt="" style="width:38px;height:50px;object-fit:cover;border-radius:5px">` : `<div style="width:38px;height:50px;border-radius:5px;background:var(--teal);color:#fff;display:grid;place-items:center">${esc(r.title.slice(0, 1))}</div>`}<div><b>${esc(r.title)}</b><br><small style="color:var(--muted)">${esc(r.author || '')}</small></div></div>` },
        { label: 'Price', render: (r) => money(r.price_minor) },
        { label: 'Stock', render: (r) => `<b>${r.available}</b> available<br><small style="color:var(--muted)">${r.stock_quantity} in stock · ${r.reserved_quantity} held · ${r.sold} sold</small>` },
        { label: 'Status', render: (r) => r.is_published ? badge('Published', 'ok') : badge('Hidden', '') },
      ],
      rowActions: [{ name: 'stock', label: 'Stock', icon: 'list', run: (row, reload) => stockModal(row, reload) }],
      view: (row, reload) => stockModal(row, reload),
    })(body, new URLSearchParams());
  }
  async function stockModal(row, reload) {
    const b = await api('GET', `${B}/books/${row.id}`);
    const m = modal({ title: b.title, size: 'lg', body: `<div class="stats">${[['In stock', b.stock_quantity], ['Held for unpaid orders', b.reserved_quantity], ['Available', b.available], ['Sold', b.sold]].map(([l, n]) => `<div class="card stat"><div class="n">${n}</div><div class="l">${l}</div></div>`).join('')}</div>
      <form id="stk" novalidate><div class="grid3"><div class="field"><label for="sd">Add or remove copies</label><input class="input" id="sd" name="delta" type="number" step="1" placeholder="e.g. 20 or -2"></div>
      <div class="field"><label for="sr">Reason</label><select class="input" id="sr" name="reason"><option value="restock">New stock received</option><option value="adjustment">Correction / damaged / lost</option></select></div>
      <div class="field"><label for="sn">Note</label><input class="input" id="sn" name="note" maxlength="200"></div></div><div class="inline-error" data-top hidden></div><button class="btn btn-primary" type="submit">Record stock change</button></form>
      <h3 style="margin:1.4rem 0 .6rem">Stock history</h3>${b.movements.length ? `<table class="tbl"><thead><tr><th>When</th><th>Change</th><th>Reason</th><th>Note</th></tr></thead><tbody>${b.movements.map((x) => `<tr><td>${dt(x.created_at)}</td><td><b style="color:${x.delta > 0 ? 'var(--ok)' : 'var(--danger)'}">${x.delta > 0 ? '+' : ''}${x.delta}</b></td><td>${esc(x.reason.replace('_', ' '))}</td><td>${esc(x.note || '')}${x.actor_name ? ` <small>(${esc(x.actor_name)})</small>` : ''}</td></tr>`).join('')}</tbody></table>` : '<p style="color:var(--muted)">No stock changes recorded yet.</p>'}` });
    $('#stk', m.el).onsubmit = async (e) => {
      e.preventDefault(); const f = e.target, top = $('[data-top]', f); top.hidden = true;
      try { await api('POST', `${B}/books/${row.id}/stock`, { delta: Number(f.delta.value), reason: f.reason.value, note: f.note.value }); toast('Stock updated'); m.close(); reload && reload(); stockModal(row, reload); }
      catch (err) { top.textContent = err.message; top.hidden = false; }
    };
  }

  /* ---------- orders ---------- */
  async function orders(body) {
    const st = { q: '', status: '', payment_status: '', fulfilment: '', from: '', to: '', page: 1 };
    body.innerHTML = `<div class="toolbar"><input class="input" id="oq" type="search" placeholder="Order, name, phone or email" style="max-width:260px" aria-label="Search orders">
      <select class="input" id="os" style="max-width:180px" aria-label="Order status"><option value="">Any order status</option>${Object.entries(ORDER).map(([k, v]) => `<option value="${k}">${v[0]}</option>`).join('')}</select>
      <select class="input" id="of" style="max-width:160px" aria-label="Fulfilment"><option value="">Delivery / collection</option><option value="collection">Collection</option><option value="delivery">Delivery</option></select>
      <label style="display:flex;gap:.3rem;align-items:center;font-size:.85rem">From <input class="input" id="od1" type="date" style="max-width:150px"></label><label style="display:flex;gap:.3rem;align-items:center;font-size:.85rem">To <input class="input" id="od2" type="date" style="max-width:150px"></label>
      <span class="grow"></span><a class="btn btn-ghost" id="oexp" href="#" download>${icon('download')} Export orders</a></div><div id="olist"></div>`;
    const list = $('#olist', body);
    const qs = () => { const q = new URLSearchParams(); for (const k of ['q', 'status', 'payment_status', 'fulfilment', 'from', 'to']) if (st[k]) q.set(k, st[k]); return q; };
    async function load() {
      $('#oexp', body).href = `${B}/export/orders.csv?${qs()}`; const q = qs(); q.set('page', st.page);
      const d = await api('GET', `${B}/orders?${q}`);
      if (!d.items.length) { list.innerHTML = empty('mail', 'No orders', 'Customer orders appear here as soon as someone checks out.'); return; }
      list.innerHTML = `<div class="tablewrap"><table class="tbl"><thead><tr><th>Order</th><th>Customer</th><th>Items</th><th>Total</th><th>Status</th><th>Date</th></tr></thead><tbody>${d.items.map((o) => `<tr data-id="${o.id}" style="cursor:pointer" tabindex="0"><td class="first" data-label="Order"><b>${esc(o.reference)}</b><br><small style="color:var(--muted)">${o.fulfilment}</small></td><td data-label="Customer">${esc(o.customer_name)}<br><small style="color:var(--muted)">${esc(o.phone)}</small></td><td data-label="Items">${o.quantity}</td><td data-label="Total">${money(o.total_minor)}</td><td data-label="Status">${opill(o.status)}</td><td data-label="Date">${dt(o.created_at)}</td></tr>`).join('')}</tbody></table></div>${pager(d, 'order')}`;
      $$('[data-pg]', list).forEach((b) => b.onclick = () => { st.page = Number(b.dataset.pg); load(); });
    }
    list.addEventListener('click', (e) => { const tr = e.target.closest('tr[data-id]'); if (tr) orderDetail(Number(tr.dataset.id), load); });
    list.addEventListener('keydown', (e) => { if (e.key === 'Enter') { const tr = e.target.closest('tr[data-id]'); if (tr) orderDetail(Number(tr.dataset.id), load); } });
    let t; $('#oq', body).oninput = (e) => { clearTimeout(t); t = setTimeout(() => { st.q = e.target.value.trim(); st.page = 1; load(); }, 250); };
    for (const [id, k] of [['os', 'status'], ['of', 'fulfilment'], ['od1', 'from'], ['od2', 'to']]) $('#' + id, body).onchange = (e) => { st[k] = e.target.value; st.page = 1; load(); };
    await load();
  }
  async function orderDetail(id, reload) {
    const o = await api('GET', `${B}/orders/${id}`);
    const paidFlow = ['paid', 'processing', 'ready', 'completed'].includes(o.status) && o.stock_state === 'deducted';
    const m = modal({ title: `Order ${o.reference}`, size: 'lg', body: `<p style="margin:0 0 1rem">${opill(o.status)} ${badge('Payment: ' + o.payment_status, o.payment_status === 'paid' ? 'ok' : o.payment_status === 'pending' ? 'warn' : 'bad')} ${badge(o.fulfilment === 'delivery' ? 'Delivery' : 'Collection', 'info')}</p>
      ${o.status === 'attention' ? `<div class="banner danger" style="margin-bottom:1rem"><div>${icon('x')}</div><div><b>Payment received but the books could not be supplied</b>The reservation had expired and the copies are no longer available. Contact the customer and refund, or restock and fulfil manually.</div></div>` : ''}
      <dl class="dl"><dt>Customer</dt><dd>${esc(o.customer_name)}</dd><dt>Phone</dt><dd>${esc(o.phone)}</dd>${o.email ? `<dt>Email</dt><dd>${esc(o.email)}</dd>` : ''}${o.delivery_address ? `<dt>Delivery address</dt><dd style="white-space:pre-wrap">${esc(o.delivery_address)}</dd>` : ''}${o.customer_note ? `<dt>Customer note</dt><dd style="white-space:pre-wrap">${esc(o.customer_note)}</dd>` : ''}<dt>Placed</dt><dd>${dt(o.created_at)}</dd>${o.paid_at ? `<dt>Paid</dt><dd>${dt(o.paid_at)}</dd>` : ''}</dl>
      <table class="tbl" style="margin:1rem 0"><thead><tr><th>Book</th><th>Qty</th><th>Price</th></tr></thead><tbody>${o.items.map((i) => `<tr><td>${esc(i.title)}</td><td>${i.quantity}</td><td>${money(i.unit_price_minor * i.quantity)}</td></tr>`).join('')}${o.delivery_fee_minor ? `<tr><td>Delivery fee</td><td></td><td>${money(o.delivery_fee_minor)}</td></tr>` : ''}<tr><td colspan="2"><b>Total</b></td><td><b>${money(o.total_minor)}</b></td></tr></tbody></table>
      <h3 style="margin:1rem 0 .6rem">Payments</h3>${o.payments.length ? `<table class="tbl"><tbody>${o.payments.map((p) => `<tr><td>${esc(p.reference)}<br><small style="color:var(--muted)">${esc(p.provider)} · ${dt(p.created_at)}</small></td><td>${money(p.amount_minor)}</td><td>${badge(p.status, p.status === 'successful' ? 'ok' : p.status === 'pending' ? 'warn' : 'bad')}${p.failure_reason ? `<br><small style="color:var(--danger)">${esc(p.failure_reason)}</small>` : ''}</td><td class="actions">${p.receipt_path ? `<a class="btn btn-ghost btn-sm" href="${esc(p.receipt_path)}" target="_blank" rel="noopener">Receipt ${esc(p.receipt_number || '')}</a>` : ''}${p.can_confirm_manually ? `<button class="btn btn-primary btn-sm" data-confirm="${esc(p.reference)}">Mark as received</button>` : ''}</td></tr>`).join('')}</tbody></table>` : '<p style="color:var(--muted)">No payment recorded.</p>'}
      <h3 style="margin:1rem 0 .6rem">Internal note</h3><textarea class="input" id="onote" rows="2" maxlength="500">${esc(o.internal_notes)}</textarea>`,
      footer: `${paidFlow ? ['processing', 'ready', 'completed'].filter((s) => s !== o.status).map((s) => `<button class="btn btn-ghost" data-status="${s}">Mark ${s}</button>`).join('') : ''}${['pending_payment', 'expired'].includes(o.status) ? '<button class="btn btn-ghost" data-act="cancel">Cancel order</button>' : ''}${o.payment_status === 'paid' ? '<button class="btn btn-ghost" data-act="refund">Refund…</button>' : ''}<span class="grow"></span><button class="btn btn-primary" data-act="note">Save note</button><button class="btn btn-ghost" data-close>Close</button>` });
    m.el.addEventListener('click', async (e) => {
      try {
        const c = e.target.closest('[data-confirm]');
        if (c) { const ref = prompt('Optional: the Mobile Money / bank reference you saw for this payment:'); if (ref === null) return; await api('POST', `/api/manage/payments/bookshop/${c.dataset.confirm}/confirm`, { provider_reference: ref }); toast('Payment recorded'); m.close(); return reload(); }
        const s = e.target.closest('[data-status]'); if (s) { await api('POST', `${B}/orders/${id}/action`, { action: 'status', status: s.dataset.status }); toast('Order updated'); m.close(); return reload(); }
        const b = e.target.closest('[data-act]'); if (!b) return; const a = b.dataset.act;
        if (a === 'cancel' && !(await W.confirm({ title: 'Cancel order', message: 'Cancel this unpaid order and release its books back to stock?', confirmText: 'Cancel order', danger: true }))) return;
        if (a === 'refund' && !(await W.confirm({ title: 'Refund order', message: 'Mark this order as refunded and put its books back in stock? IMPORTANT: the website does not send the money back. You must return the customer\'s money yourself (Mobile Money / bank).', confirmText: 'Mark refunded', danger: true }))) return;
        await api('POST', `${B}/orders/${id}/action`, { action: a, note: a === 'note' ? $('#onote', m.el).value : '' }); toast('Saved'); if (a !== 'note') { m.close(); reload(); }
      } catch (err) { toast(err.message, 'err'); }
    });
  }

  /* ---------- sales ---------- */
  async function sales(body) {
    const st = { from: '', to: '' };
    body.innerHTML = `<div class="toolbar"><label style="display:flex;gap:.3rem;align-items:center;font-size:.85rem">From <input class="input" id="sd1" type="date" style="max-width:150px"></label><label style="display:flex;gap:.3rem;align-items:center;font-size:.85rem">To <input class="input" id="sd2" type="date" style="max-width:150px"></label><span class="grow"></span><a class="btn btn-ghost" id="sexp" href="#" download>${icon('download')} Export sales</a></div><div id="sbody"></div>`;
    const out = $('#sbody', body);
    async function load() {
      const q = new URLSearchParams(); if (st.from) q.set('from', st.from); if (st.to) q.set('to', st.to);
      $('#sexp', body).href = `${B}/export/sales.csv?${q}`;
      const s = await api('GET', `${B}/sales?${q}`);
      const card = (n, l, c = '') => `<div class="card stat"><div class="n">${n}</div><div class="l">${l}</div></div>`;
      out.innerHTML = `<div class="stats">${card(money(s.revenue_minor), 'Revenue (verified payments)')}${card(s.paid_orders, 'Paid orders')}${card(s.units_sold, 'Books sold')}${card(s.awaiting_payment, 'Orders awaiting payment')}${card(s.needs_attention, 'Need attention')}${card(money(s.refunded_minor), 'Refunded')}</div>
        ${s.books.length ? `<div class="tablewrap"><table class="tbl"><thead><tr><th>Book</th><th>Price</th><th>Sold</th><th>Revenue</th><th>In stock</th><th>Held</th></tr></thead><tbody>${s.books.map((b) => `<tr><td class="first">${esc(b.title)}</td><td>${money(b.price_minor)}</td><td><b>${b.sold}</b></td><td>${money(b.revenue_minor)}</td><td>${b.stock_quantity}</td><td>${b.reserved_quantity}</td></tr>`).join('')}</tbody></table></div>` : empty('book', 'No books yet', 'Sales figures appear once books have been added and sold.')}`;
    }
    $('#sd1', body).onchange = (e) => { st.from = e.target.value; load(); }; $('#sd2', body).onchange = (e) => { st.to = e.target.value; load(); };
    await load();
  }

  /* ---------- delivery / collection + payments ---------- */
  async function settings(body) {
    const [shop, pay] = await Promise.all([api('GET', `${B}/settings`), api('GET', '/api/manage/payments/settings')]);
    const s = pay.settings; const live = pay.live;
    body.innerHTML = `<div class="grid2" style="align-items:start;gap:1.4rem">
      <div class="card card-pad"><h2>Delivery &amp; collection</h2><p class="desc">Nothing is assumed: customers can only order once at least one option is switched on. Set these to match what WOD really offers.</p><form id="shopForm" novalidate>
        ${formHTML([
          { name: 'collection_enabled', label: 'Offer collection (customer collects)', type: 'checkbox' }, { name: 'collection_note', label: 'Collection instructions', type: 'textarea', rows: 2, max: 500, placeholder: 'Where and when to collect' },
          { name: 'delivery_enabled', label: 'Offer delivery', type: 'checkbox' }, { name: 'delivery_fee', label: 'Delivery fee (GHS)', max: 12, help: 'Charged once per order when delivery is chosen. 0 for free delivery.' }, { name: 'delivery_note', label: 'Delivery information', type: 'textarea', rows: 2, max: 500, placeholder: 'Areas covered, timing…' },
          { name: 'reservation_minutes', label: 'Hold books for unpaid orders (minutes)', type: 'number', help: 'After this time an unpaid order expires and its copies go back on sale. (Manual payments use the hold time set under Payments.)' },
        ], { ...shop, delivery_fee: (shop.delivery_fee_minor / 100).toFixed(2) })}
        <div class="inline-error" data-top hidden></div><button class="btn btn-primary" type="submit">Save</button></form></div>
      <div class="card card-pad"><h2>Payments</h2>
        <div class="banner ${live ? 'ok' : 'warn'}" style="margin-bottom:1rem"><div>${icon(live ? 'check' : 'coins')}</div><div><b>${live ? 'Payments are switched ON' : 'Online payments are OFF'}</b>${live ? `Provider: ${esc((pay.providers.find((p) => p.id === s.provider) || {}).label || s.provider)}.` : 'Paid registrations and Bookshop orders cannot be taken until a payment provider is connected and switched on. No real provider (bank, Mobile Money or card gateway) has been connected yet: that needs WOD\'s merchant details.'}</div></div>
        <form id="payForm" novalidate>${formHTML([
          { name: 'provider', label: 'Payment provider', type: 'select', options: [['none', 'None (payments off)'], ...pay.providers.map((p) => [p.id, p.label])], help: 'Real gateways are added by a developer as an adapter (see server/ext/payments/providers/_template.js) once WOD has chosen one.' },
          { name: 'enabled', label: 'Switch payments ON', type: 'checkbox' }, { name: 'manual_instructions', label: 'Payment instructions (for “Manual confirmation”)', type: 'textarea', rows: 4, max: 1000, placeholder: 'e.g. Send the amount by Mobile Money to … and keep your reference.', help: 'Shown to customers. An administrator then marks each payment as received.' },
          { name: 'manual_bank_name', label: 'Bank or Mobile Money network (shown to participants)', max: 120, placeholder: 'e.g. MTN Mobile Money, or the bank name' }, { name: 'manual_account_name', label: 'Account name (shown to participants)', max: 120 }, { name: 'manual_account_number', label: 'Account / Mobile Money number (shown to participants)', max: 40, help: 'Shown after someone registers for a paid programme, together with the instructions above. Check it carefully: participants will pay into exactly this account.' },
          { name: 'manual_hold_hours', label: 'Hold a registration / books while waiting for manual payment (hours)', type: 'number' },
          { name: 'method_mobile_money', label: 'Note: Mobile Money is supported by this setup', type: 'checkbox' }, { name: 'method_card', label: 'Note: Cards are supported by this setup', type: 'checkbox' },
          { name: 'settlement_notes', label: 'Settlement notes (where the money goes)', type: 'textarea', rows: 2, max: 1000, placeholder: 'e.g. Account name / bank / MoMo wallet the provider settles into (no passwords or keys).' },
        ], { ...s, enabled: s.enabled === '1', method_mobile_money: s.method_mobile_money === '1', method_card: s.method_card === '1', manual_hold_hours: Number(s.manual_hold_hours) || 48 })}
        <div class="inline-error" data-top hidden></div><button class="btn btn-primary" type="submit">Save payment settings</button></form>
        <h3 style="margin:1.4rem 0 .5rem;font-size:1rem">Provider credentials</h3><p class="desc">API keys and secrets are <b>never</b> typed here or stored in the database: they are server environment variables (Render → Environment). This page only shows whether each one is set.</p>
        ${pay.providers.filter((p) => p.required_env.length).map((p) => `<p style="margin:.3rem 0"><b>${esc(p.label)}</b>: ${p.required_env.map((e) => `<code>${esc(e.name)}</code> ${e.present ? badge('set', 'ok') : badge('missing', 'bad')}`).join(' ')}</p>`).join('') || '<p style="color:var(--muted)">No provider that needs credentials is installed yet.</p>'}
        <p style="color:var(--muted);font-size:.85rem;margin-top:.8rem">Webhook address for providers: <code>${esc(pay.webhook_base)}&lt;provider-id&gt;</code></p></div></div>`;
    const wire = (id, url, shape) => { const f = $('#' + id, body); f.onsubmit = async (e) => { e.preventDefault(); const top = $('[data-top]', f); top.hidden = true; try { await api('PUT', url, shape(readForm(f, [...f.elements].filter((x) => x.name).map((x) => ({ name: x.name, type: x.type === 'checkbox' ? 'checkbox' : x.type === 'number' ? 'number' : 'text' }))))); toast('Saved'); P.bookshop.render(body.parentNode, new URLSearchParams('tab=settings')); } catch (err) { if (!showErrors(f, err) || !err.fields) { top.textContent = err.message; top.hidden = false; } } }; };
    wire('shopForm', `${B}/settings`, (v) => v); wire('payForm', '/api/manage/payments/settings', (v) => v);
  }
})();
