/* Payment return / status page. It never trusts the address bar: the server asks the payment provider what really happened. */
(function () {
  'use strict';
  var app = document.getElementById('app'); var esc = WODRegForm.esc;
  var q = new URLSearchParams(location.search); var kind = q.get('kind') || '', ref = q.get('ref') || '', t = q.get('t') || '';
  var money = function (m) { return 'GHS ' + (m / 100).toLocaleString('en-GB', { minimumFractionDigits: 2, maximumFractionDigits: 2 }); };
  var polls = 0, timer = null, busy = false;
  var safeUrl = function (u) { try { var x = new URL(u, location.origin); return /^https?:$/.test(x.protocol) ? x.href : null; } catch (e) { return null; } };
  var REASONS = {
    amount_mismatch: 'We received a payment notification that did not match the amount due, so we could not confirm it automatically.',
    currency_mismatch: 'We received a payment notification in a different currency, so we could not confirm it automatically.',
    reference_mismatch: 'We received a payment notification that did not match this order, so we could not confirm it automatically.',
    initiation_failed: 'The payment could not be started.',
  };
  function card(html) { app.innerHTML = '<div class="wx-card">' + html + '</div>'; }
  function h1(t) { return '<h1 style="font-family:\'Playfair Display\',Georgia,serif;font-size:1.8rem;margin:0 0 .7rem">' + esc(t) + '</h1>'; }

  function load(first) {
    if (!kind || !ref || !t) return card(h1('Payment link not valid') + '<p>This link is incomplete. Please use the link you were given after registering or ordering.</p><p><a class="wx-btn ghost" href="/">Back to the website</a></p>');
    fetch('/api/payments/status?kind=' + encodeURIComponent(kind) + '&ref=' + encodeURIComponent(ref) + '&t=' + encodeURIComponent(t), { headers: { Accept: 'application/json' } })
      .then(function (r) { return r.json().then(function (j) { return { ok: r.ok, j: j }; }); })
      .then(function (x) { if (!x.ok) return card(h1('We could not find this payment') + '<p>' + esc(x.j.error || 'Please check the link.') + '</p>'); draw(x.j); })
      .catch(function () { if (first) card(h1('Connection problem') + '<p>We could not reach the server. Please check your connection and <a href="">try again</a>.</p>'); });
  }

  function items(s) {
    if (!s.items || !s.items.length) return '';
    return '<table class="wx-table" style="margin:1rem 0"><thead><tr><th>Item</th><th class="num">Qty</th><th class="num">Price</th></tr></thead><tbody>' +
      s.items.map(function (i) { return '<tr><td>' + esc(i.title) + '</td><td class="num">' + i.quantity + '</td><td class="num">' + money(i.unit_price_minor * i.quantity) + '</td></tr>'; }).join('') + '</tbody><tfoot><tr><td colspan="2">Total</td><td class="num">' + money(s.total_minor) + '</td></tr></tfoot></table>';
  }

  function draw(s) {
    clearTimeout(timer);
    var what = '<p style="color:#555;margin:0 0 .3rem">' + esc(s.title || '') + '</p><p style="margin:0 0 1rem">Reference: <span class="wx-ref">' + esc(s.subject_reference || s.reference) + '</span> &nbsp; Amount: <strong>' + money(s.amount_minor) + '</strong></p>';
    if (s.status === 'successful') {
      var rcpt = s.receipt_url || ('/receipt.html?kind=' + encodeURIComponent(kind) + '&ref=' + encodeURIComponent(ref) + '&t=' + encodeURIComponent(t)); // registrations: their one receipt
      var access = (s.access_codes || []).map(function (a) { return '<div class="wx-notice info" style="margin:.7rem 0"><strong>' + esc(a.title) + '</strong><p style="font-family:ui-monospace,monospace;font-size:1.2rem;letter-spacing:.12em;margin:.5rem 0">' + esc(a.code) + '</p><small>Keep this code safe. You will need it to read or recover this book.</small></div>'; }).join('');
      return card('<div class="wx-center"><div style="font-size:2.6rem;color:#2d7d7d;line-height:1" aria-hidden="true">✓</div>' + h1('Payment confirmed') + '</div>' + what +
        (s.message ? '<div class="wx-notice ok" style="white-space:pre-line">' + esc(s.message) + '</div>' : '') + items(s) + (access ? '<h2 style="margin-top:1rem">Your book access code(s)</h2>' + access + '<p><a class="wx-btn" href="/read-book.html">Read your book online</a></p>' : '') +
        '<p style="margin-top:1.4rem;display:flex;gap:.8rem;flex-wrap:wrap"><a class="wx-btn" href="' + rcpt + '">View / print receipt</a><a class="wx-btn ghost" href="/">Back to the website</a></p>');
    }
    if (s.status === 'failed' || s.status === 'cancelled') {
      var why = REASONS[s.failure_reason] || (s.status === 'cancelled' ? 'The payment was cancelled.' : 'The payment was not successful.');
      return card(h1(s.status === 'cancelled' ? 'Payment cancelled' : 'Payment not completed') + what + '<div class="wx-notice bad">' + esc(why) + ' <strong>Nothing has been confirmed.</strong>' +
        (s.failure_reason && REASONS[s.failure_reason] && s.failure_reason !== 'initiation_failed' ? ' If money left your account, please contact the church office and quote the reference above.' : '') + '</div>' + items(s) +
        '<p style="margin-top:1.4rem;display:flex;gap:.8rem;flex-wrap:wrap">' + (s.can_retry ? '<button class="wx-btn" id="retry">Try payment again</button>' : '') + '<a class="wx-btn ghost" href="/">Back to the website</a></p><div id="rerr" class="wx-notice bad" hidden style="margin-top:1rem"></div>');
    }
    // pending
    var manual = !!s.instructions;
    card((manual ? '' : '<div class="wx-center"><div class="wx-spin"></div></div>') + h1(manual ? 'Waiting for your payment' : 'Confirming your payment…') + what +
      (manual ? '<div class="wx-notice info"><strong>How to pay</strong><div style="white-space:pre-line;margin-top:.4rem">' + esc(s.instructions) + '</div>' + (s.account && (s.account.account_name || s.account.account_number || s.account.bank_name) ? '<dl style="margin-top:.8rem"><dt>Account name</dt><dd>' + esc(s.account.account_name || '') + '</dd><dt>Bank / Network</dt><dd>' + esc(s.account.bank_name || '') + '</dd><dt>Account / MoMo number</dt><dd><strong>' + esc(s.account.account_number || '') + '</strong></dd></dl>' : '') + '</div><p style="color:#555;margin-top:1rem">After paying, keep your transaction reference. The church will verify the payment before confirming your purchase. You can return to this page using the same link.</p>'
        : '<p style="color:#555">We are checking with the payment provider. This usually takes a few seconds. <strong>Please do not pay twice.</strong></p>') + items(s) +
      '<p style="margin-top:1.2rem"><button class="wx-btn ghost" id="refresh">Check again</button>' + (s.receipt_url ? ' <a class="wx-btn" href="' + s.receipt_url + '">View my receipt</a>' : '') + '</p>');
    if (!manual && polls < 40) { polls++; timer = setTimeout(function () { load(false); }, 4000); }
  }

  document.addEventListener('click', function (e) {
    if (e.target.id === 'refresh') { load(false); }
    if (e.target.id === 'retry' && !busy) {
      busy = true; e.target.disabled = true; e.target.textContent = 'Please wait…';
      fetch('/api/payments/retry', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ kind: kind, ref: ref, t: t }) })
        .then(function (r) { return r.json().then(function (j) { return { ok: r.ok, j: j }; }); })
        .then(function (x) {
          busy = false;
          if (!x.ok) { var b = document.getElementById('rerr'); b.textContent = x.j.error || 'Could not start a new payment.'; b.hidden = false; e.target.disabled = false; e.target.textContent = 'Try payment again'; return; }
          var p = x.j.payment, u = p && p.action === 'redirect' ? safeUrl(p.url) : null; if (u) location.href = u; else if (p && p.status_url) location.href = p.status_url; else location.reload();
        });
    }
  });
  load(true);
})();
