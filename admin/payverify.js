/*
 * Payment verification screen: ONE implementation, used by
 *   - the Secretariat workspace (W.payVerifier({ base: '/api/sec/payment-verification' }))
 *   - the admin dashboard        (W.payVerifier({ base: '/api/manage/payment-verification' }))
 * The server decides who may verify; this screen only shows what the server returns and sends the staff member's decision.
 */
(function () {
  'use strict';
  const W = window.WOD;
  const { $, $$, esc, icon, api, toast, modal, skeleton, empty, badge, pager } = W;
  const money = (m) => 'GHS ' + (m / 100).toLocaleString('en-GB', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const TABS = [['awaiting', 'Awaiting verification'], ['rejected', 'Rejected'], ['verified', 'Verified'], ['all', 'All']];
  const STATE = (p) => (p.payment_status === 'successful' ? badge('Verified', 'ok') : p.payment_status === 'pending' ? badge('Awaiting verification', 'warn') : p.failure_reason === 'rejected' ? badge('Rejected', 'bad') : badge(p.payment_status, 'bad'));

  W.payVerifier = function (opts) {
    const base = opts.base;
    async function render(box) {
      const st = { status: 'awaiting', q: '', page: 1 };
      box.innerHTML = `<p class="desc" style="margin:0 0 1rem">Participants pay the church outside the website and enter their transaction reference. Check each payment against the church's real account, then mark it <b>Verified</b> (the participant's receipt becomes <i>Payment Confirmed – Registration Successful</i>) or <b>Rejected</b>. Every action is recorded with your name and the time.</p>
        <div class="tabs" id="pvTabs" role="tablist" style="display:flex;gap:.4rem;margin-bottom:1rem;flex-wrap:wrap"></div>
        <div class="toolbar"><input class="input" id="pvq" type="search" placeholder="Search name, phone, registration or transaction reference" style="max-width:380px" aria-label="Search payments"></div><div id="pvList">${skeleton()}</div>`;
      const list = $('#pvList', box); let counts = null;
      const drawTabs = () => {
        $('#pvTabs', box).innerHTML = TABS.map(([k, l]) => { const n = counts && k !== 'all' ? ` (${counts[k]})` : ''; return `<button class="btn ${k === st.status ? 'btn-primary' : 'btn-ghost'}" data-tab="${k}" role="tab" aria-selected="${k === st.status}">${l}${n}</button>`; }).join('');
        $$('[data-tab]', box).forEach((b) => b.onclick = () => { st.status = b.dataset.tab; st.page = 1; load(); });
      };
      async function load() {
        const q = new URLSearchParams({ status: st.status, page: st.page }); if (st.q) q.set('q', st.q);
        const d = await api('GET', `${base}/queue?${q}`); counts = d.counts; drawTabs();
        if (!d.items.length) { list.innerHTML = empty('check', st.status === 'awaiting' ? 'Nothing waiting' : 'Nothing here', st.status === 'awaiting' ? 'No payments are waiting to be verified.' : 'No payments match this view.'); return; }
        list.innerHTML = `<div class="tablewrap"><table class="tbl"><thead><tr><th>Participant</th><th>Programme</th><th>Amount</th><th>Transaction reference</th><th>Status</th><th>${st.status === 'awaiting' ? 'Submitted' : 'Reviewed'}</th></tr></thead><tbody>${d.items.map((p) => `<tr data-ref="${esc(p.payment_reference)}" style="cursor:pointer" tabindex="0">
          <td class="first" data-label="Participant"><b>${esc(p.participant_name || '(no name)')}</b><br><small style="color:var(--muted)">${esc(p.participant_phone || '')} · ${esc(p.registration_reference)}</small></td>
          <td data-label="Programme">${esc(p.programme_name)}</td><td data-label="Amount">${money(p.amount_minor)}</td>
          <td data-label="Transaction reference">${p.transaction_reference ? `<code>${esc(p.transaction_reference)}</code>` : '<small style="color:var(--muted)">not entered yet</small>'}${p.duplicate_reference_count ? `<br>${badge('Also used for ' + p.duplicate_reference_count + ' other', 'bad')}` : ''}</td>
          <td data-label="Status">${STATE(p)}</td><td data-label="When">${W.dt(st.status === 'awaiting' ? (p.reference_submitted_at || p.payment_created_at) : (p.reviewed_at || p.payment_created_at))}${p.reviewed_by_name ? `<br><small style="color:var(--muted)">${esc(p.reviewed_by_name)}</small>` : ''}</td></tr>`).join('')}</tbody></table></div>${pager(d, 'payment')}`;
        $$('[data-pg]', list).forEach((b) => b.onclick = () => { st.page = Number(b.dataset.pg); load(); });
      }
      const open = (ref) => review(ref, load);
      list.addEventListener('click', (e) => { const tr = e.target.closest('tr[data-ref]'); if (tr) open(tr.dataset.ref); });
      list.addEventListener('keydown', (e) => { if (e.key === 'Enter') { const tr = e.target.closest('tr[data-ref]'); if (tr) open(tr.dataset.ref); } });
      let t; $('#pvq', box).oninput = (e) => { clearTimeout(t); t = setTimeout(() => { st.q = e.target.value.trim(); st.page = 1; load().catch((x) => toast(x.message, 'err')); }, 250); };
      await load();
    }
    render.open = (ref, reload) => review(ref, reload); // lets the registration detail open the same review screen

    /* ---- one payment: what the participant said, what to check, and the decision ---- */
    async function review(ref, reload) {
      const p = await api('GET', `${base}/${ref}`);
      const val = (a) => (a.value === null || a.value === '' ? '<em style="color:var(--muted)">No answer</em>' : Array.isArray(a.value) ? esc(a.value.join(', ')) : esc(String(a.value)));
      const pending = p.payment_status === 'pending' && p.registration_status !== 'cancelled';
      const m = modal({
        title: `Payment: ${p.participant_name || p.registration_reference}`, size: 'lg',
        body: `<p style="margin:0 0 1rem">${esc(p.programme_name)} · <code>${esc(p.registration_reference)}</code> · ${STATE(p)}${p.registration_status === 'cancelled' ? ' ' + badge('Registration cancelled', 'bad') : ''}</p>
          <div class="banner ${pending ? 'warn' : 'info'}" style="margin-bottom:1rem"><div>${icon('coins')}</div><div><b>Check the church account for: ${money(p.amount_minor)}</b>Transaction reference: ${p.transaction_reference ? `<code>${esc(p.transaction_reference)}</code>` : '<i>the participant has not entered one</i>'}${p.reference_submitted_at ? ` (entered ${W.dt(p.reference_submitted_at)})` : ''}</div></div>
          ${p.same_reference.length ? `<div class="banner danger" style="margin-bottom:1rem"><div>${icon('x')}</div><div><b>This transaction reference was also entered for:</b>${p.same_reference.map((o) => `${esc(o.participant_name)} (${esc(o.registration_reference)}, ${esc(o.programme_name)}, ${esc(o.status)})`).join('; ')}<br>One payment can only pay for one registration.</div></div>` : ''}
          <h3 style="margin:.2rem 0 .6rem">Participant</h3><dl class="dl"><dt>Name</dt><dd>${esc(p.participant_name)}</dd><dt>Phone</dt><dd>${esc(p.participant_phone)}</dd>${p.participant_email ? `<dt>Email</dt><dd>${esc(p.participant_email)}</dd>` : ''}<dt>Registered</dt><dd>${W.dt(p.registered_at)}</dd></dl>
          ${p.reviewed_at ? `<h3 style="margin:1.2rem 0 .6rem">Decision</h3><dl class="dl"><dt>${p.payment_status === 'successful' ? 'Verified' : 'Rejected'} by</dt><dd>${esc(p.reviewed_by_name)}${p.reviewed_by_type === 'admin' ? ' (administrator)' : ''}</dd><dt>On</dt><dd>${W.dt(p.reviewed_at)}</dd>${p.review_note ? `<dt>Note</dt><dd>${esc(p.review_note)}</dd>` : ''}</dl>` : ''}
          ${p.attempts.length > 1 ? `<h3 style="margin:1.2rem 0 .6rem">Earlier attempts</h3><table class="tbl"><tbody>${p.attempts.map((a) => `<tr><td><code>${esc(a.transaction_reference || '-')}</code></td><td>${esc(a.status)}${a.failure_reason ? ' · ' + esc(a.failure_reason) : ''}</td><td><small>${esc(a.review_note || '')}</small></td></tr>`).join('')}</tbody></table>` : ''}
          <h3 style="margin:1.2rem 0 .6rem">Registration answers</h3><dl class="dl">${p.answers.map((a) => `<dt>${esc(a.field_label)}</dt><dd style="white-space:pre-wrap">${val(a)}</dd>`).join('') || '<dd>None</dd>'}</dl>
          <h3 style="margin:1.2rem 0 .6rem">Audit trail</h3>${p.history.length ? `<table class="tbl"><tbody>${p.history.map((h) => `<tr><td>${W.dt(h.created_at)}</td><td>${esc(h.actor_name || h.actor_type)}<br><small style="color:var(--muted)">${esc(h.actor_type)}</small></td><td>${esc(h.action)}<br><small style="color:var(--muted)">${esc(h.details)}</small></td></tr>`).join('')}</tbody></table>` : '<p style="color:var(--muted)">No actions recorded yet.</p>'}
          ${pending ? `<h3 style="margin:1.2rem 0 .6rem">Your decision</h3>${p.transaction_reference ? '' : '<label class="label" for="pvTxn">Transaction reference you found on the statement</label><input class="input" id="pvTxn" maxlength="60" style="margin-bottom:.8rem">'}
            <label class="label" for="pvNote">Note (internal) for a verification, or the reason for a rejection (the participant WILL see a rejection reason)</label><textarea class="input" id="pvNote" rows="2" maxlength="300"></textarea><div class="inline-error" id="pvErr" hidden></div>` : ''}`,
        footer: `${pending ? '<button class="btn btn-primary" data-act="verify">Verify payment</button><button class="btn btn-ghost" data-act="reject">Reject payment</button>' : ''}<span class="grow"></span><button class="btn btn-ghost" data-close>Close</button>`,
      });
      m.el.addEventListener('click', async (e) => {
        const b = e.target.closest('[data-act]'); if (!b) return; const act = b.dataset.act; const err = $('#pvErr', m.el); err.hidden = true;
        const note = $('#pvNote', m.el).value.trim(); const txnEl = $('#pvTxn', m.el);
        try {
          if (act === 'verify') {
            if (!(await W.confirm({ title: 'Verify payment', message: `Confirm that you have checked the church account and received ${money(p.amount_minor)} for this registration? The participant's receipt will show Payment Confirmed – Registration Successful.`, confirmText: 'Yes, verify' }))) return;
            await api('POST', `${base}/${ref}/verify`, { note, transaction_reference: txnEl ? txnEl.value.trim() : '' });
            toast('Payment verified. The registration is confirmed.');
          } else {
            if (note.length < 3) { err.textContent = 'Write the reason for rejecting this payment. The participant will see it.'; err.hidden = false; return; }
            if (!(await W.confirm({ title: 'Reject payment', message: 'Reject this payment? The participant will see that their payment needs attention, with your reason, and can submit it again.', confirmText: 'Reject payment', danger: true }))) return;
            await api('POST', `${base}/${ref}/reject`, { reason: note });
            toast('Payment rejected. The participant can see it needs attention.');
          }
          m.close(); reload();
        } catch (x) { err.textContent = x.message; err.hidden = false; }
      });
    }
    return render;
  };
})();
