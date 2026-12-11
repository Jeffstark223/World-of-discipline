/*
 * Registration receipt view, shared by the receipt page, "Check My Registration" and the registration page.
 * The receipt is drawn from what the SERVER says (status, amounts, dates); nothing here decides whether a payment is confirmed.
 * Plain ES5, no libraries.
 */
(function () {
  'use strict';
  var MAP = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return MAP[c]; }); }
  function money(m) { return 'GHS ' + (Number(m || 0) / 100).toLocaleString('en-GB', { minimumFractionDigits: 2, maximumFractionDigits: 2 }); }
  function when(v) {
    if (!v) return '';
    var d = new Date(String(v).replace(' ', 'T') + 'Z');
    return isNaN(d.getTime()) ? String(v) : d.toLocaleString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'UTC' });
  }
  function day(v) {
    if (!v) return '';
    var d = new Date(String(v).slice(0, 10) + 'T00:00:00Z');
    return isNaN(d.getTime()) ? String(v) : d.toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
  }

  /* ---------- how to pay (shown right after registering, and on the receipt while payment is outstanding) ---------- */
  function payBox(details, amountMinor, reference) {
    details = details || {};
    var rows = '<dt>Amount to pay</dt><dd><strong>' + esc(money(amountMinor)) + '</strong></dd>';
    if (details.bank_name) rows += '<dt>Bank / Mobile Money</dt><dd>' + esc(details.bank_name) + '</dd>';
    if (details.account_name) rows += '<dt>Account name</dt><dd>' + esc(details.account_name) + '</dd>';
    if (details.account_number) rows += '<dt>Account / number</dt><dd><span class="wx-ref">' + esc(details.account_number) + '</span></dd>';
    rows += '<dt>Your reference</dt><dd><span class="wx-ref">' + esc(reference) + '</span></dd>';
    return '<div class="wx-notice info rc-pay"><strong>How to pay</strong><dl>' + rows + '</dl>' +
      (details.text ? '<div style="white-space:pre-line;margin-top:.6rem">' + esc(details.text) + '</div>' : '') +
      '<p style="margin:.7rem 0 0;font-size:.92rem">Keep the confirmation (SMS or receipt) from your bank or Mobile Money provider: you will need its transaction reference.</p></div>';
  }

  /* ---------- the form where the participant enters their transaction reference ---------- */
  function refForm(idSuffix, current) {
    return '<form class="rc-refform" id="refForm' + idSuffix + '" novalidate>' +
      '<label class="rf-label" for="txn' + idSuffix + '">Payment transaction reference <span class="rf-req">*</span></label>' +
      '<input class="rf-input" id="txn' + idSuffix + '" name="transaction_reference" type="text" maxlength="60" autocomplete="off" autocapitalize="characters" spellcheck="false" value="' + esc(current || '') + '" aria-describedby="txnHelp' + idSuffix + '">' +
      '<div class="rf-help" id="txnHelp' + idSuffix + '">Copy it from the confirmation SMS or receipt your bank or Mobile Money provider sent you. Entering it does not confirm your registration: the Secretariat checks it against the church account first.</div>' +
      '<div class="rf-err" data-err role="alert" hidden></div>' +
      '<div><button class="wx-btn" type="submit">Submit payment reference</button></div></form>';
  }

  /** Wires a refForm. onSaved(receipt) is called with the refreshed receipt. */
  function wireRefForm(root, idSuffix, ref, t, onSaved) {
    var form = root.querySelector('#refForm' + idSuffix); if (!form) return;
    var err = form.querySelector('[data-err]'); var btn = form.querySelector('button'); var busy = false;
    form.addEventListener('submit', function (e) {
      e.preventDefault(); if (busy) return; err.hidden = true;
      var v = form.querySelector('input').value;
      if (!v.trim()) { err.textContent = 'Enter the transaction reference from your payment confirmation.'; err.hidden = false; return; }
      busy = true; btn.disabled = true; var label = btn.textContent; btn.textContent = 'Saving…';
      fetch('/api/my-registration/reference', { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json' }, body: JSON.stringify({ ref: ref, t: t, transaction_reference: v }) })
        .then(function (r) { return r.json().then(function (j) { return { ok: r.ok, j: j }; }); })
        .then(function (x) {
          busy = false; btn.disabled = false; btn.textContent = label;
          if (!x.ok) { err.textContent = (x.j.fields && x.j.fields.transaction_reference ? x.j.error : '') || x.j.error || 'We could not save your reference. Please try again.'; err.hidden = false; return; }
          onSaved(x.j);
        })
        .catch(function () { busy = false; btn.disabled = false; btn.textContent = label; err.textContent = 'We could not reach the server. Please check your connection and try again.'; err.hidden = false; });
    });
  }

  /* ---------- the receipt itself ---------- */
  function steps(r) {
    var l = [
      'Save or download your receipt.',
      'Keep your registration reference safe.'
    ];
    if (r.payment_required) {
      l.push('Your payment will be checked by the Secretariat.');
      l.push('Once payment is confirmed, your receipt will show Payment Confirmed – Registration Successful.');
    } else {
      l.push('No payment is needed: your registration is already confirmed.');
    }
    l.push('To check your registration later, visit the WOD website, select Check My Registration, and enter your registration reference and phone number.');
    return '<div class="rc-steps"><h2>What to do after registration</h2><ol>' + l.map(function (x) { return '<li>' + esc(x) + '</li>'; }).join('') + '</ol></div>';
  }

  function card(r) {
    var when2 = r.programme_date ? day(r.programme_date) + (r.programme_end_date ? ' – ' + day(r.programme_end_date) : '') : '';
    var amount = r.payment_required ? esc(money(r.amount_minor)) : 'No payment required';
    var dl = '<dt>Receipt number</dt><dd>' + esc(r.receipt_number || '') + '</dd>' +
      '<dt>Receipt date</dt><dd>' + esc(when(r.receipt_date)) + '</dd>' +
      '<dt>Registration reference</dt><dd><span class="wx-ref">' + esc(r.reference) + '</span></dd>' +
      '<dt>Participant</dt><dd>' + esc(r.participant_name || '') + '</dd>' +
      '<dt>Event / programme</dt><dd>' + esc(r.programme_name) + (when2 ? '<br><span class="rc-sub">' + esc(when2) + '</span>' : '') + (r.venue ? '<br><span class="rc-sub">' + esc(r.venue) + '</span>' : '') + '</dd>' +
      '<dt>Registration date</dt><dd>' + esc(when(r.registration_date)) + '</dd>' +
      '<dt>Amount payable</dt><dd>' + amount + '</dd>';
    if (r.payment_required) {
      dl += '<dt>Transaction reference</dt><dd>' + (r.transaction_reference ? '<span class="wx-ref">' + esc(r.transaction_reference) + '</span>' : '<span class="rc-sub">Not yet provided</span>') + '</dd>';
    }
    dl += '<dt>Payment status</dt><dd>' + esc(r.status_label) + '</dd>';
    if (r.verified_at) dl += '<dt>Payment verified</dt><dd>' + esc(when(r.verified_at)) + ' <span class="rc-sub">by the Secretariat</span></dd>';
    return '<div class="rcpt" id="rcpt">' +
      '<div class="rcpt-head"><img src="/logo.jpg" alt=""><div><h1>World of Discipline</h1><div class="rc-kind">Registration receipt</div></div></div>' +
      '<div class="rc-status rc-' + esc(r.status_tone) + '" role="status">' + esc(r.status_label) + '</div>' +
      (r.state === 'needs_attention' ? '<div class="wx-notice bad" style="margin:0 0 1rem"><strong>Your payment needs attention.</strong> ' + esc(r.attention_reason) + (r.can_submit_reference ? ' You can enter a corrected transaction reference below.' : ' Please contact the Secretariat.') + '</div>' : '') +
      (r.confirmation_message ? '<p style="white-space:pre-line;margin:0 0 1rem;color:#333">' + esc(r.confirmation_message) + '</p>' : '') +
      '<dl>' + dl + '</dl>' + (r.state === 'cancelled' ? '' : steps(r)) +
      '<p class="rc-foot">Issued by the World of Discipline website. This receipt shows the status of your registration at the time you open it.</p></div>';
  }

  /* ---------- save a copy: a self-contained file the participant can keep (works offline, no website needed) ---------- */
  var COPY_CSS = 'body{font-family:Lato,Arial,sans-serif;background:#f4f4f4;margin:0;padding:24px;color:#111}.rcpt{max-width:640px;margin:0 auto;background:#fff;padding:2rem;border:1px solid #e5e5e5;border-radius:12px}' +
    '.rcpt h1{font-family:Georgia,serif;font-size:1.6rem;margin:0 0 .2rem}.rcpt-head{display:flex;align-items:center;gap:1rem;border-bottom:3px solid #2d7d7d;padding-bottom:1rem;margin-bottom:1.2rem}.rcpt-head img{width:56px;height:56px;border-radius:50%;object-fit:cover}' +
    '.rc-kind{color:#2d7d7d;font-weight:700;letter-spacing:.08em;text-transform:uppercase;font-size:.8rem}.rc-status{font-weight:800;text-align:center;padding:.8rem 1rem;border-radius:10px;margin-bottom:1.2rem;letter-spacing:.03em}' +
    '.rc-ok{background:#e9f6f1;color:#14563d}.rc-wait{background:#fff6e0;color:#6b4a00}.rc-bad{background:#fdecea;color:#7a1d16}.rcpt dl{display:grid;grid-template-columns:150px 1fr;gap:.45rem 1rem;margin:0 0 1.2rem;font-size:.95rem}' +
    '.rcpt dt{color:#666}.rcpt dd{margin:0;font-weight:600}.rc-sub{font-weight:400;color:#555}.wx-ref{font-family:Consolas,monospace;background:#f3f3f3;padding:.15rem .5rem;border-radius:6px;font-weight:700}' +
    '.rc-steps h2{font-size:1.05rem;margin:0 0 .4rem}.rc-steps ol{margin:0;padding-left:1.2rem;line-height:1.6}.wx-notice{padding:.8rem 1rem;border-radius:10px;background:#fdecea;color:#7a1d16;margin-bottom:1rem}.rc-foot{color:#777;font-size:.8rem;margin:1.2rem 0 0}.rc-saved{max-width:640px;margin:0 auto 12px;color:#555;font-size:.85rem}';
  function toDataUrl(blob) { return new Promise(function (res, rej) { var f = new FileReader(); f.onload = function () { res(f.result); }; f.onerror = rej; f.readAsDataURL(blob); }); }
  function saveCopy(r) {
    var el = document.getElementById('rcpt'); if (!el) return;
    var build = function (logo) {
      var html = el.outerHTML; if (logo) html = html.replace('src="/logo.jpg"', 'src="' + logo + '"');
      var page = '<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Receipt ' + esc(r.reference) + ' | World of Discipline</title><style>' + COPY_CSS + '</style></head><body>' +
        '<p class="rc-saved">Copy saved on ' + esc(new Date().toLocaleString('en-GB')) + '. The status below is as it was at that time. For the latest status, visit the World of Discipline website, choose Check My Registration, and enter your registration reference and phone number.</p>' + html + '</body></html>';
      var blob = new Blob([page], { type: 'text/html;charset=utf-8' }); var url = URL.createObjectURL(blob);
      var a = document.createElement('a'); a.href = url; a.download = 'WOD-Receipt-' + r.reference + '.html'; document.body.appendChild(a); a.click(); a.remove();
      setTimeout(function () { URL.revokeObjectURL(url); }, 4000);
    };
    fetch('/logo.jpg').then(function (x) { return x.blob(); }).then(toDataUrl).then(build, function () { build(null); }).catch(function () { build(null); });
  }

  function copyText(text, done) {
    if (navigator.clipboard && navigator.clipboard.writeText) { navigator.clipboard.writeText(text).then(function () { done(true); }, function () { done(false); }); return; }
    done(false);
  }

  /**
   * Draws the whole page content into `box`.
   * ctx = { ref, t, notice, onRefresh }   t = the private receipt secret (so the participant can add/correct their transaction reference)
   */
  function render(box, r, ctx) {
    ctx = ctx || {};
    var html = (ctx.notice ? '<div class="wx-notice ok no-print" role="status" style="margin-bottom:1rem">' + esc(ctx.notice) + '</div>' : '') +
      card(r) +
      '<div class="no-print rc-actions">' +
      '<button type="button" class="wx-btn" data-a="print">Print receipt</button>' +
      '<button type="button" class="wx-btn ghost" data-a="save">Download a copy</button>' +
      (ctx.onRefresh ? '<button type="button" class="wx-btn ghost" data-a="refresh">Refresh status</button>' : '') +
      (r.receipt_path ? '<button type="button" class="wx-btn ghost" data-a="link">Copy my receipt link</button>' : '') +
      '</div><div class="no-print" id="rcMsg" role="status" style="text-align:center;color:#2d7d7d;min-height:1.3rem;margin-top:.5rem"></div>';
    if (r.can_submit_reference && ctx.t) {
      html += '<div class="wx-card no-print" style="margin-top:1.4rem"><h2 style="font-size:1.25rem;margin:0 0 .8rem">' + (r.state === 'needs_attention' ? 'Send your payment again' : (r.transaction_reference ? 'Change your transaction reference' : 'Add your transaction reference')) + '</h2>' +
        payBox(r.payment_details, r.amount_minor, r.reference) + '<div style="margin-top:1.1rem">' + refForm('R', r.transaction_reference) + '</div></div>';
    }
    html += '<p class="no-print wx-center" style="margin-top:1.4rem"><a class="wx-btn ghost" href="/check-registration">Check My Registration</a> <a class="wx-btn ghost" href="/">Back to the website</a></p>';
    box.innerHTML = html;

    var msg = function (t2) { var m = box.querySelector('#rcMsg'); if (m) m.textContent = t2; };
    // ONE click handler per box, replaced on every re-render (otherwise each refresh would stack another listener and buttons would fire repeatedly)
    if (box._wodReceiptClick) box.removeEventListener('click', box._wodReceiptClick);
    box._wodReceiptClick = function (e) {
      var b = e.target.closest ? e.target.closest('[data-a]') : null; if (!b) return; var a = b.getAttribute('data-a');
      if (a === 'print') window.print();
      else if (a === 'save') { saveCopy(r); msg('Your copy is downloading. Keep it with your registration reference.'); }
      else if (a === 'refresh') ctx.onRefresh();
      else if (a === 'link') copyText(location.origin + r.receipt_path, function (ok) { if (ok) msg('Link copied. Anyone with this link can see this receipt, so keep it private.'); else window.prompt('Copy your private receipt link:', location.origin + r.receipt_path); });
    };
    box.addEventListener('click', box._wodReceiptClick);
    if (ctx.t) wireRefForm(box, 'R', r.reference, ctx.t, function (nr) { render(box, nr, { ref: ctx.ref, t: ctx.t, onRefresh: ctx.onRefresh, notice: 'Thank you. We have received your payment reference. The Secretariat will now check it against the church account.' }); window.scrollTo({ top: 0, behavior: 'smooth' }); });
  }

  window.WODReceipt = { esc: esc, money: money, when: when, day: day, payBox: payBox, refForm: refForm, wireRefForm: wireRefForm, render: render, card: card };
})();
