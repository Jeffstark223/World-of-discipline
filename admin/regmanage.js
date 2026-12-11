/*
 * Registrations manager: ONE implementation, used by
 *   - the Secretariat workspace   (W.regManager({ base: '/api/sec/registrations',    isAdmin: false }))
 *   - the admin dashboard tab      (W.regManager({ base: '/api/manage/registrations', isAdmin: true  }))
 * Both talk to the same server code and the same database records.
 */
(function () {
  'use strict';
  const W = window.WOD;
  const { $, $$, esc, dateOnly, icon, api, toast, modal, formModal, formHTML, readForm, showErrors, wireImages, skeleton, empty, errorState, badge, pager } = W;
  const money = (m) => 'GHS ' + (m / 100).toLocaleString('en-GB', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const STATUS = { draft: ['Draft', ''], published: ['Open', 'ok'], closed: ['Closed', 'warn'], unpublished: ['Unpublished', ''] };
  const PAY = { not_required: ['Free', ''], pending: ['Awaiting payment', 'warn'], paid: ['Paid', 'ok'], failed: ['Failed', 'bad'], cancelled: ['Cancelled', 'bad'], waived: ['Waived', 'info'], refunded: ['Refunded', 'bad'] };
  const REG = { confirmed: ['Confirmed', 'ok'], pending_payment: ['Pending payment', 'warn'], cancelled: ['Cancelled', 'bad'] };
  const TYPES = [['short_answer', 'Short answer'], ['long_answer', 'Long answer'], ['email', 'Email'], ['phone', 'Phone number'], ['number', 'Number'], ['multiple_choice', 'Multiple choice (pick one)'], ['checkboxes', 'Checkboxes (pick several)'], ['dropdown', 'Dropdown'], ['date', 'Date']];
  const TYPE_LABEL = Object.fromEntries(TYPES);
  const CHOICE = ['multiple_choice', 'checkboxes', 'dropdown'];
  const pill = (map, k) => badge(...(map[k] || [k, '']));

  W.regManager = function (opts) {
    const base = opts.base, isAdmin = !!opts.isAdmin;
    const verifier = opts.verifyBase ? W.payVerifier({ base: opts.verifyBase }) : null; // payment verification (migration 003)
    let box;

    /* ------------------------------ shell with tabs ------------------------------ */
    async function render(el, params) {
      box = el;
      const tab = (params && params.get('tab')) || 'programmes';
      el.innerHTML = `<div class="tabs" role="tablist" style="display:flex;gap:.4rem;margin-bottom:1.2rem;flex-wrap:wrap">
        ${[['programmes', 'Programmes'], ['participants', 'Participants'], ...(opts.verifyBase ? [['payments', 'Payment verification']] : []), ['overview', 'Overview']].map(([k, l]) => `<button class="btn ${k === tab ? 'btn-primary' : 'btn-ghost'}" data-tab="${k}" role="tab" aria-selected="${k === tab}">${l}</button>`).join('')}</div><div id="regBody">${skeleton()}</div>`;
      $$('[data-tab]', el).forEach((b) => b.onclick = () => { const u = new URL(location.href); location.hash = location.hash.split('?')[0] + '?tab=' + b.dataset.tab; });
      const body = $('#regBody', el);
      try { await ({ programmes, participants, payments: (bd) => (opts.verifyBase ? verifier(bd) : programmes(bd)), overview }[tab] || programmes)(body, params); } catch (e) { body.innerHTML = errorState(e); }
    }

    /* ------------------------------ programmes ------------------------------ */
    async function programmes(body) {
      const st = { q: '', status: '' };
      body.innerHTML = `<div class="toolbar"><input class="input" id="rq" type="search" placeholder="Search programmes" style="max-width:280px" aria-label="Search programmes" />
        <select class="input" id="rs" style="max-width:190px" aria-label="Filter by status"><option value="">All statuses</option>${Object.entries(STATUS).map(([k, v]) => `<option value="${k}">${v[0]}</option>`).join('')}</select>
        <span class="grow"></span><button class="btn btn-primary" id="rnew">${icon('plus')} Create Registration</button></div><div id="plist"></div>`;
      const list = $('#plist', body);
      async function load() {
        const qs = new URLSearchParams(); if (st.q) qs.set('q', st.q); if (st.status) qs.set('status', st.status);
        const d = await api('GET', `${base}/programmes?${qs}`);
        if (!d.items.length) { list.innerHTML = empty('clipboard', st.q || st.status ? 'No programmes match' : 'No registration programmes yet', st.q || st.status ? 'Try clearing the search or filter.' : 'Create the first registration programme (for example the Patria Programme). The public page and form are generated for you.', st.q || st.status ? '' : `<button class="btn btn-primary" data-new>${icon('plus')} Create Registration</button>`); return; }
        list.innerHTML = `<div class="tablewrap"><table class="tbl"><thead><tr><th>Programme</th><th>Status</th><th>Registration</th><th>Registered</th><th></th></tr></thead><tbody>${d.items.map((p) => `<tr data-id="${p.id}">
          <td class="first" data-label="Programme"><b>${esc(p.name)}</b><br><small style="color:var(--muted)">${esc(p.category || 'Programme')} · <a href="${esc(p.public_path)}" target="_blank" rel="noopener">${esc(p.public_path)}</a></small></td>
          <td data-label="Status">${pill(STATUS, p.status)}</td>
          <td data-label="Registration">${p.payment_mode === 'paid' ? badge(money(p.fee_minor), 'info') : badge('Free', 'ok')}<br><small style="color:var(--muted)">${p.opens_on ? 'Opens ' + dateOnly(p.opens_on) : 'No opening date'}${p.closes_on ? ' · closes ' + dateOnly(p.closes_on) : ''}</small></td>
          <td data-label="Registered"><b>${p.registrations}</b> <small style="color:var(--muted)">${p.paid ? `· ${p.paid} paid · ${money(p.revenue_minor)}` : ''}</small></td>
          <td class="actions" data-label="">
            <button class="btn btn-ghost btn-sm" data-a="form">${icon('edit')} Form</button>
            <button class="btn btn-ghost btn-sm" data-a="people">${icon('users')} Participants</button>
            ${p.status === 'draft' || p.status === 'unpublished' || p.status === 'closed' ? `<button class="btn btn-primary btn-sm" data-a="publish">${p.status === 'closed' ? 'Reopen' : 'Publish'}</button>` : ''}
            ${p.status === 'published' ? `<button class="btn btn-ghost btn-sm" data-a="close">Close</button><button class="btn btn-ghost btn-sm" data-a="unpublish">Unpublish</button>` : ''}
            <button class="icon-btn" data-a="copy" title="Copy public link" aria-label="Copy public link">${icon('link')}</button>
            <button class="icon-btn" data-a="edit" title="Edit details" aria-label="Edit details">${icon('settings')}</button>
            ${isAdmin ? `<button class="icon-btn danger" data-a="delete" title="Delete" aria-label="Delete">${icon('trash')}</button>` : ''}</td></tr>`).join('')}</tbody></table></div>`;
        list._items = d.items;
      }
      body.addEventListener('click', async (e) => {
        if (e.target.closest('#rnew') || e.target.closest('[data-new]')) return programmeForm(null, load);
        const b = e.target.closest('[data-a]'); if (!b) return;
        const tr = b.closest('tr'); const p = list._items.find((x) => x.id === Number(tr.dataset.id)); if (!p) return;
        const a = b.dataset.a;
        try {
          if (a === 'form') return builder(p.id);
          if (a === 'people') { location.hash = location.hash.split('?')[0] + '?tab=participants&programme=' + p.id; return; }
          if (a === 'edit') return programmeForm(p, load);
          if (a === 'copy') { const url = location.origin + p.public_path; try { await navigator.clipboard.writeText(url); toast('Link copied'); } catch { window.prompt('Copy this link:', url); } return; }
          if (a === 'delete') { if (!(await W.confirm({ title: 'Delete programme', message: `Delete "${p.name}" and its form? This only works if nobody has registered.`, confirmText: 'Delete', danger: true }))) return; await api('DELETE', `${base}/programmes/${p.id}`); toast('Programme deleted'); return load(); }
          const status = { publish: 'published', close: 'closed', unpublish: 'unpublished' }[a];
          if (status) {
            const msg = { published: `Publish "${p.name}"? Its public page will start accepting registrations${p.opens_on ? ' from the opening date' : ''}.`, closed: `Close registration for "${p.name}"? The page will say registration is closed.`, unpublished: `Unpublish "${p.name}"? Its public page will disappear (existing registrations are kept).` }[status];
            if (!(await W.confirm({ title: 'Please confirm', message: msg, confirmText: { published: 'Publish', closed: 'Close', unpublished: 'Unpublish' }[status] }))) return;
            await api('POST', `${base}/programmes/${p.id}/status`, { status }); toast('Programme ' + STATUS[status][0].toLowerCase()); load();
          }
        } catch (err) { toast(err.message, 'err'); }
      });
      let t; $('#rq', body).oninput = (e) => { clearTimeout(t); t = setTimeout(() => { st.q = e.target.value.trim(); load().catch((x) => toast(x.message, 'err')); }, 250); };
      $('#rs', body).onchange = (e) => { st.status = e.target.value; load(); };
      await load();
    }

    function programmeForm(p, reload) {
      const editing = !!p;
      const fields = [
        { name: 'name', label: 'Programme name', required: true, max: 160, placeholder: 'e.g. Patria Programme' },
        { name: 'category', label: 'Programme type', max: 60, placeholder: 'e.g. Discipleship programme, Camp meeting, Annual conference, Masterclass', help: 'Free text. Patria is a discipleship programme, not an event.' },
        { name: 'description', label: 'Description', type: 'textarea', rows: 5, max: 5000 },
        { name: 'cover_image_url', label: 'Cover image / poster', type: 'image' },
        { name: 'opens_on', label: 'Registration opens', type: 'date', half: true }, { name: 'closes_on', label: 'Registration closes', type: 'date', half: true },
        { name: 'programme_date', label: 'Programme starts', type: 'date', half: true, help: 'Optional' }, { name: 'programme_end_date', label: 'Programme ends', type: 'date', half: true, help: 'Optional' },
        { name: 'venue', label: 'Venue / location', max: 200 },
        { name: 'confirmation_message', label: 'Confirmation message', type: 'textarea', rows: 3, max: 2000, help: 'Shown to people after they register (and on their receipt for paid programmes).' },
        { name: 'payment_mode', label: 'Payment', type: 'select', options: [['free', 'Free registration: no payment needed'], ['paid', 'Paid registration: payment required']] },
        { name: 'fee', label: 'Registration fee (GHS)', max: 12, placeholder: 'e.g. 50 or 50.00', help: 'Only used for paid registration.' },
      ];
      const values = editing ? { ...p, fee: p.payment_mode === 'paid' ? (p.fee_minor / 100).toFixed(2) : '' } : { payment_mode: 'free' };
      formModal({ title: editing ? 'Edit programme' : 'Create Registration', fields, values, size: 'lg', submitText: editing ? 'Save changes' : 'Create programme',
        async onSave(v) {
          const payload = { ...v }; if (payload.payment_mode === 'free') delete payload.fee;
          if (!editing) { const r = await api('POST', `${base}/programmes`, payload); toast('Programme created. Now build its form.'); reload(); builder(r.id); return; }
          try { await api('PUT', `${base}/programmes/${p.id}`, payload); }
          catch (e) {
            if (e.status === 409 && e.data && e.data.needs_confirmation) {
              const ok = await W.confirm({ title: 'Change payment settings?', message: e.data.error, confirmText: 'Yes, apply to new registrations' });
              if (!ok) throw new Error('Nothing was changed.');
              await api('PUT', `${base}/programmes/${p.id}`, { ...payload, confirm_payment_change: true });
            } else throw e;
          }
          toast('Programme saved'); reload();
        } });
    }

    /* ------------------------------ form builder ------------------------------ */
    async function builder(id) {
      const body = $('#regBody', box) || box; body.innerHTML = skeleton();
      let p;
      async function load() { p = await api('GET', `${base}/programmes/${id}`); draw(); }
      function qHTML(f, i, n) {
        return `<div class="qrow" data-fid="${f.id}" style="display:flex;gap:.7rem;align-items:flex-start;padding:.8rem;border:1px solid var(--line);border-radius:12px;margin-bottom:.6rem;background:#fff">
          <div style="display:grid;gap:.2rem"><button class="icon-btn" data-m="up" ${i === 0 ? 'disabled' : ''} aria-label="Move question up">▲</button><button class="icon-btn" data-m="down" ${i === n - 1 ? 'disabled' : ''} aria-label="Move question down">▼</button></div>
          <div style="flex:1;min-width:0"><b>${esc(f.label)}</b>${f.is_required ? ' <span style="color:var(--danger)" title="Required">*</span>' : ''}<br>
            <small style="color:var(--muted)">${esc(TYPE_LABEL[f.field_type])}${f.role ? ` · used as participant ${f.role}` : ''}${CHOICE.includes(f.field_type) ? ` · ${f.options.length} option${f.options.length === 1 ? '' : 's'}` : ''}${f.is_required ? ' · required' : ' · optional'}</small></div>
          <div class="actions-row"><button class="icon-btn" data-m="edit" aria-label="Edit question">${icon('edit')}</button><button class="icon-btn danger" data-m="del" aria-label="Delete question">${icon('trash')}</button></div></div>`;
      }
      function draw() {
        const open = p.status === 'published';
        body.innerHTML = `<div class="toolbar"><button class="btn btn-ghost" data-back>← All programmes</button><h2 style="margin:0;font-size:1.2rem">${esc(p.name)}</h2>${pill(STATUS, p.status)}${p.payment_mode === 'paid' ? badge(money(p.fee_minor), 'info') : badge('Free', 'ok')}
          <span class="grow"></span><button class="btn btn-ghost" data-copy>${icon('link')} Copy link</button>
          ${p.status !== 'published' ? `<button class="btn btn-primary" data-pub>${p.status === 'closed' ? 'Reopen' : 'Publish'}</button>` : `<button class="btn btn-ghost" data-close>Close registration</button>`}</div>
          ${p.impact.total ? `<div class="banner warn" style="margin-bottom:1rem"><div>${icon('clipboard')}</div><div><b>${p.impact.total} people have already registered</b>Questions that already have answers are archived (hidden from the form, but their answers are kept) instead of being deleted, and their answer type cannot be changed.</div></div>` : ''}
          <div class="grid2" style="align-items:start;gap:1.4rem"><div><div class="toolbar" style="margin-bottom:.8rem"><h3 style="margin:0">Questions</h3><span class="grow"></span><button class="btn btn-primary btn-sm" data-add>${icon('plus')} Add question</button></div>
            <div id="qlist">${p.fields.length ? p.fields.map((f, i) => qHTML(f, i, p.fields.length)).join('') : empty('clipboard', 'No questions yet', 'Add the questions people should answer.')}</div></div>
            <div><h3 style="margin:0 0 .8rem">Live preview</h3><div class="card card-pad" id="prev" style="background:#fafafa"></div><p style="color:var(--muted);font-size:.85rem;margin-top:.6rem">This is exactly how the form will look on the public page${open ? '' : ' once published'}.</p></div></div>`;
        const pv = $('#prev', body); if (window.WODRegForm) window.WODRegForm.render(pv, p, { preview: true });
        if (window.WODRegForm && !p.fields.length) pv.innerHTML = '<p style="color:var(--muted)">Add a question to see the preview.</p>';
      }
      function qForm(f) {
        const editing = !!f;
        const fields = [
          { name: 'label', label: 'Question', required: true, max: 200, placeholder: 'e.g. Which cell group do you attend?' },
          { name: 'field_type', label: 'Answer type', type: 'select', options: TYPES },
          { name: 'options', label: 'Answer options (one per line)', type: 'textarea', rows: 5, max: 3000, help: 'Only for multiple choice, checkboxes and dropdown questions.' },
          { name: 'help_text', label: 'Hint shown under the question (optional)', max: 300 },
          { name: 'is_required', label: 'This question is required', type: 'checkbox' },
          { name: 'role', label: 'Use this answer to identify the participant', type: 'select', options: [['', 'No'], ['name', 'Yes: it is their full name'], ['email', 'Yes: it is their email'], ['phone', 'Yes: it is their phone number']], help: 'Lets lists show who registered. Each form can have one of each.' },
        ];
        formModal({ title: editing ? 'Edit question' : 'Add question', fields, values: editing ? { ...f, options: (f.options || []).join('\n'), role: f.role || '' } : { field_type: 'short_answer', is_required: false, role: '' },
          async onSave(v) {
            const payload = { label: v.label, field_type: v.field_type, options: v.options, help_text: v.help_text, is_required: v.is_required, role: v.role || null };
            if (editing) await api('PUT', `${base}/fields/${f.id}`, payload); else await api('POST', `${base}/programmes/${id}/fields`, payload);
            toast(editing ? 'Question saved' : 'Question added'); await load();
          } });
      }
      body.onclick = async (e) => {
        try {
          if (e.target.closest('[data-back]')) return programmes(body);
          if (e.target.closest('[data-add]')) return qForm(null);
          if (e.target.closest('[data-copy]')) { const url = location.origin + p.public_path; try { await navigator.clipboard.writeText(url); toast('Link copied'); } catch { window.prompt('Copy this link:', url); } return; }
          if (e.target.closest('[data-pub]')) { await api('POST', `${base}/programmes/${id}/status`, { status: 'published' }); toast('Published'); return load(); }
          if (e.target.closest('[data-close]')) { if (await W.confirm({ title: 'Close registration', message: 'Close registration for this programme?', confirmText: 'Close' })) { await api('POST', `${base}/programmes/${id}/status`, { status: 'closed' }); toast('Registration closed'); load(); } return; }
          const m = e.target.closest('[data-m]'); if (!m) return;
          const row = m.closest('.qrow'); const fid = Number(row.dataset.fid); const i = p.fields.findIndex((x) => x.id === fid); const f = p.fields[i];
          if (m.dataset.m === 'edit') return qForm(f);
          if (m.dataset.m === 'del') {
            if (!(await W.confirm({ title: 'Delete question', message: `Delete "${f.label}"? If people have already answered it, it is archived (hidden) and their answers are kept.`, confirmText: 'Delete', danger: true }))) return;
            const r = await api('DELETE', `${base}/fields/${fid}`); toast(r.archived ? `Archived (${r.answers} answers kept)` : 'Question deleted'); return load();
          }
          const j = m.dataset.m === 'up' ? i - 1 : i + 1; const ids = p.fields.map((x) => x.id); [ids[i], ids[j]] = [ids[j], ids[i]];
          await api('POST', `${base}/programmes/${id}/fields/reorder`, { ids }); await load();
        } catch (err) { toast(err.message, 'err'); }
      };
      try { await load(); } catch (err) { body.innerHTML = errorState(err); }
    }

    /* ------------------------------ participants ------------------------------ */
    async function participants(body, params) {
      const st = { programme_id: (params && params.get('programme')) || '', q: '', status: '', payment_status: '', page: 1 };
      const progs = (await api('GET', `${base}/programmes?limit=200`)).items;
      body.innerHTML = `<div class="toolbar"><select class="input" id="pp" style="max-width:240px" aria-label="Programme"><option value="">All programmes</option>${progs.map((p) => `<option value="${p.id}" ${String(p.id) === String(st.programme_id) ? 'selected' : ''}>${esc(p.name)}</option>`).join('')}</select>
        <input class="input" id="pq" type="search" placeholder="Search name, phone, email, reference" style="max-width:290px" aria-label="Search participants" />
        <select class="input" id="ps" style="max-width:170px" aria-label="Status"><option value="">Any status</option>${Object.entries(REG).map(([k, v]) => `<option value="${k}">${v[0]}</option>`).join('')}</select>
        <select class="input" id="pm" style="max-width:190px" aria-label="Payment"><option value="">Any payment</option>${Object.entries(PAY).map(([k, v]) => `<option value="${k}">${v[0]}</option>`).join('')}</select>
        <span class="grow"></span><a class="btn btn-ghost" id="pexp" href="#" download>${icon('download')} Export CSV</a></div><div id="plist"></div>`;
      const list = $('#plist', body);
      const qs = () => { const q = new URLSearchParams(); for (const k of ['programme_id', 'q', 'status', 'payment_status']) if (st[k]) q.set(k, st[k]); return q; };
      async function load() {
        $('#pexp', body).href = `${base}/export.csv?${qs()}`;
        const q = qs(); q.set('page', st.page);
        const d = await api('GET', `${base}/registrations?${q}`);
        if (!d.items.length) { list.innerHTML = empty('users', 'No registrations', 'Nobody has registered for this selection yet.'); return; }
        list.innerHTML = `<div class="tablewrap"><table class="tbl"><thead><tr><th>Participant</th><th>Programme</th><th>Status</th><th>Payment</th><th>Registered</th></tr></thead><tbody>${d.items.map((r) => `<tr data-id="${r.id}" style="cursor:pointer" tabindex="0">
          <td class="first" data-label="Participant"><b>${esc(r.participant_name || '(no name)')}</b><br><small style="color:var(--muted)">${esc(r.participant_phone || r.participant_email || '')}</small></td><td data-label="Programme">${esc(r.programme_name)}</td>
          <td data-label="Status">${pill(REG, r.status)}</td><td data-label="Payment">${pill(PAY, r.payment_status)}${r.fee_minor ? `<br><small style="color:var(--muted)">${money(r.fee_minor)}</small>` : ''}</td><td data-label="Registered">${W.dt(r.registered_at)}</td></tr>`).join('')}</tbody></table></div>${pager(d, 'registration')}`;
        $$('[data-pg]', list).forEach((b) => b.onclick = () => { st.page = Number(b.dataset.pg); load(); });
      }
      list.addEventListener('click', (e) => { const tr = e.target.closest('tr[data-id]'); if (tr) detail(Number(tr.dataset.id), load); });
      list.addEventListener('keydown', (e) => { if (e.key === 'Enter') { const tr = e.target.closest('tr[data-id]'); if (tr) detail(Number(tr.dataset.id), load); } });
      let t; $('#pq', body).oninput = (e) => { clearTimeout(t); t = setTimeout(() => { st.q = e.target.value.trim(); st.page = 1; load(); }, 250); };
      $('#pp', body).onchange = (e) => { st.programme_id = e.target.value; st.page = 1; load(); };
      $('#ps', body).onchange = (e) => { st.status = e.target.value; st.page = 1; load(); };
      $('#pm', body).onchange = (e) => { st.payment_status = e.target.value; st.page = 1; load(); };
      await load();
    }

    async function detail(id, reload) {
      const r = await api('GET', `${base}/registrations/${id}`);
      const val = (a) => { const v = a.value; return v === null || v === '' ? '<em style="color:var(--muted)">No answer</em>' : Array.isArray(v) ? esc(v.join(', ')) : esc(String(v)); };
      const m = modal({ title: r.participant_name || 'Registration', size: 'lg', body: `<p style="margin:0 0 1rem">${esc(r.programme_name)} · <code>${esc(r.reference)}</code> · ${pill(REG, r.status)} ${pill(PAY, r.payment_status)}</p>
        <h3 style="margin:.2rem 0 .6rem">Responses</h3><dl class="dl">${r.answers.map((a) => `<dt>${esc(a.field_label)}${a.removed ? ' <small>(question since removed)</small>' : ''}</dt><dd style="white-space:pre-wrap">${val(a)}</dd>`).join('') || '<dd>None</dd>'}</dl>
        <h3 style="margin:1.2rem 0 .6rem">Payments</h3>${r.payments.length ? `<table class="tbl"><thead><tr><th>Reference</th><th>Amount</th><th>Status</th><th></th></tr></thead><tbody>${r.payments.map((p) => `<tr><td>${esc(p.reference)}<br><small style="color:var(--muted)">${esc(p.provider)} · ${W.dt(p.created_at)}</small>${p.transaction_reference ? `<br><small>Transaction ref: <code>${esc(p.transaction_reference)}</code></small>` : ''}${p.reviewed_by_name ? `<br><small style="color:var(--muted)">${p.status === 'successful' ? 'Verified' : 'Reviewed'} by ${esc(p.reviewed_by_name)} · ${W.dt(p.reviewed_at)}</small>` : ''}${p.review_note ? `<br><small style="color:var(--muted)">${esc(p.review_note)}</small>` : ''}</td><td>${money(p.amount_minor)}</td><td>${badge(p.status, p.status === 'successful' ? 'ok' : p.status === 'pending' ? 'warn' : 'bad')}${p.failure_reason ? `<br><small style="color:var(--danger)">${esc(p.failure_reason)}</small>` : ''}</td>
          <td class="actions">${p.receipt_path ? `<a class="btn btn-ghost btn-sm" href="${esc(p.receipt_path)}" target="_blank" rel="noopener">Receipt ${esc(p.receipt_number || '')}</a>` : ''}${p.can_confirm_manually ? `<button class="btn btn-primary btn-sm" data-confirm="${esc(p.reference)}">${verifier ? 'Review &amp; verify' : 'Mark as received'}</button>` : ''}</td></tr>`).join('')}</tbody></table>` : `<p style="color:var(--muted)">${r.fee_minor ? 'No payment attempt recorded.' : 'This registration was free: no payment required.'}</p>`}
        ${r.participant_receipt_path ? `<p style="margin:1.2rem 0 0"><a class="btn btn-ghost btn-sm" href="${esc(r.participant_receipt_path)}" target="_blank" rel="noopener">View participant receipt ${esc(r.receipt_number || '')}</a></p>` : ''}
        <h3 style="margin:1.2rem 0 .6rem">Notes (internal)</h3><textarea class="input" id="rnote" rows="3" maxlength="500">${esc(r.internal_notes)}</textarea>`,
        footer: `${r.status !== 'cancelled' ? '<button class="btn btn-ghost" data-act="cancel">Cancel registration</button>' : '<button class="btn btn-ghost" data-act="reinstate">Reinstate</button>'}${isAdmin && r.status === 'pending_payment' ? '<button class="btn btn-ghost" data-act="waive">Waive payment</button>' : ''}<span class="grow"></span><button class="btn btn-primary" data-act="note">Save note</button><button class="btn btn-ghost" data-close>Close</button>` });
      m.el.addEventListener('click', async (e) => {
        try {
          const c = e.target.closest('[data-confirm]');
          if (c && verifier) { m.close(); return verifier.open(c.dataset.confirm, reload); } // same review screen the Secretariat uses
          if (c) {
            const ref = prompt('Optional: the Mobile Money / bank reference you saw for this payment:'); if (ref === null) return;
            await api('POST', `/api/manage/payments/registration/${c.dataset.confirm}/confirm`, { provider_reference: ref }); toast('Payment recorded. The registration is confirmed.'); m.close(); return reload();
          }
          const b = e.target.closest('[data-act]'); if (!b) return; const a = b.dataset.act;
          if (a === 'cancel' && !(await W.confirm({ title: 'Cancel registration', message: 'Cancel this registration? (Any payment already made is not refunded by the website.)', confirmText: 'Cancel registration', danger: true }))) return;
          if (a === 'waive' && !(await W.confirm({ title: 'Waive payment', message: 'Confirm this registration WITHOUT payment? This is recorded in the audit log.', confirmText: 'Waive payment' }))) return;
          await api('POST', `${base}/registrations/${id}/action`, { action: a, note: a === 'note' ? $('#rnote', m.el).value : '' });
          toast('Saved'); if (a !== 'note') { m.close(); reload(); }
        } catch (err) { toast(err.message, 'err'); }
      });
    }

    /* ------------------------------ overview ------------------------------ */
    async function overview(body) {
      const [s, d] = await Promise.all([api('GET', `${base}/stats`), api('GET', `${base}/programmes?limit=200`)]);
      const card = (n, l) => `<div class="card stat"><div class="n">${n}</div><div class="l">${l}</div></div>`;
      body.innerHTML = `<div class="stats">${card(s.open_programmes, 'Open programmes')}${card(s.registrations, 'Registrations')}${card(s.confirmed, 'Confirmed')}${card(s.awaiting_payment, 'Awaiting payment')}${card(s.paid, 'Paid registrations')}${card(money(s.revenue_minor), 'Verified payments received')}</div>
        ${d.items.length ? `<div class="tablewrap"><table class="tbl"><thead><tr><th>Programme</th><th>Status</th><th>Registrations</th><th>Confirmed</th><th>Paid</th><th>Received</th></tr></thead><tbody>${d.items.map((p) => `<tr><td class="first">${esc(p.name)}</td><td>${pill(STATUS, p.status)}</td><td>${p.registrations}</td><td>${p.confirmed}</td><td>${p.paid}</td><td>${money(p.revenue_minor)}</td></tr>`).join('')}</tbody></table></div>` : empty('clipboard', 'No programmes yet', 'Statistics appear here once a programme has been created.')}`;
    }

    return render;
  };
})();
