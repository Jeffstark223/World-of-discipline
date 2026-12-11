/* Public registration page. Everything shown comes from the programme the Secretariat/administrator configured. */
(function () {
  'use strict';
  var app = document.getElementById('app'); var esc = WODRegForm.esc;
  var slug = decodeURIComponent(location.pathname.replace(/\/+$/, '').split('/').pop());
  var token = (window.crypto && crypto.randomUUID ? crypto.randomUUID() : String(Date.now()) + Math.random().toString(36).slice(2)).slice(0, 60);
  var money = function (m) { return 'GHS ' + (m / 100).toLocaleString('en-GB', { minimumFractionDigits: 2, maximumFractionDigits: 2 }); };
  var dfmt = function (d) { if (!d) return ''; var x = new Date(d + 'T00:00:00Z'); return isNaN(x) ? d : x.toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' }); };
  var safeUrl = function (u) { try { var x = new URL(u, location.origin); return /^https?:$/.test(x.protocol) ? x.href : null; } catch (e) { return null; } };

  function msg(cls, html) { return '<div class="wx-notice ' + cls + '" role="status">' + html + '</div>'; }
  function fail(text) { app.innerHTML = '<div class="wx-card wx-center"><h1 style="font-family:\'Playfair Display\',Georgia,serif;font-size:1.7rem;margin:0 0 .6rem">Registration unavailable</h1><p style="color:#555">' + esc(text) + '</p><p style="margin-top:1.4rem"><a class="wx-btn ghost" href="/">Back to the website</a></p></div>'; }

  fetch('/api/public/registrations/' + encodeURIComponent(slug), { headers: { Accept: 'application/json' } })
    .then(function (r) { return r.json().then(function (j) { return { ok: r.ok, j: j }; }); })
    .then(function (x) { if (!x.ok) return fail(x.j.error || 'This registration page is not available.'); draw(x.j); })
    .catch(function () { fail('We could not load this page. Please check your connection and try again.'); });

  function draw(p) {
    document.title = p.name + ' | Registration | World of Discipline';
    var meta = [];
    if (p.programme_date) meta.push('<li><strong>When:</strong> ' + esc(dfmt(p.programme_date)) + (p.programme_end_date ? ' – ' + esc(dfmt(p.programme_end_date)) : '') + '</li>');
    if (p.venue) meta.push('<li><strong>Where:</strong> ' + esc(p.venue) + '</li>');
    if (p.closes_on && p.accepting) meta.push('<li><strong>Registration closes:</strong> ' + esc(dfmt(p.closes_on)) + '</li>');
    var head = (p.cover_image_url && safeUrl(p.cover_image_url) ? '<img class="wx-hero-img" src="' + esc(safeUrl(p.cover_image_url)) + '" alt="' + esc(p.name) + ' poster">' : '') +
      (p.category ? '<p class="section-label" style="margin-bottom:.4rem">' + esc(p.category) + '</p>' : '') +
      '<h1 style="font-family:\'Playfair Display\',Georgia,serif;font-size:clamp(1.9rem,5vw,2.8rem);line-height:1.15;margin:0 0 .8rem">' + esc(p.name) + '</h1>' +
      (p.description ? '<p style="white-space:pre-line;color:#444;line-height:1.7;margin:0">' + esc(p.description) + '</p>' : '') +
      '<ul class="wx-meta">' + meta.join('') + '</ul>' +
      '<p style="margin:1.1rem 0 0"><span class="wx-fee ' + (p.payment_mode === 'free' ? 'free' : '') + '">' + (p.payment_mode === 'free' ? 'Free registration' : 'Registration fee: ' + money(p.fee_minor)) + '</span></p>';

    var body;
    if (!p.accepting) {
      body = msg('warn', p.state === 'not_open_yet' ? 'Registration for this programme has not opened yet' + (p.opens_on ? ' and opens on <strong>' + esc(dfmt(p.opens_on)) + '</strong>' : '') + '.' : '<strong>Registration is closed.</strong> This programme is no longer accepting registrations.');
    } else if (!p.payment_available) {
      body = msg('warn', '<strong>Online payment is not available yet.</strong> This programme has a registration fee, but online payment has not been switched on. Please check back soon or contact the church office.');
    } else {
      body = '<h2 style="font-size:1.25rem;margin:0 0 1rem">Your details</h2><div id="formBox"></div><div id="topErr" class="wx-notice bad" role="alert" hidden style="margin-top:1rem"></div>' +
        '<div style="margin-top:1.6rem"><button type="button" class="wx-btn block" id="submitBtn">' + (p.payment_mode === 'paid' ? 'Continue to payment (' + money(p.fee_minor) + ')' : 'Submit registration') + '</button></div>' +
        (p.payment_mode === 'paid' ? '<p style="color:#666;font-size:.88rem;margin:.8rem 0 0">Your registration is confirmed only after your payment has been verified.</p>' : '');
    }
    app.innerHTML = '<div class="wx-card">' + head + '<hr style="border:0;border-top:1px solid #eee;margin:1.6rem 0">' + body + '</div>';
    if (!p.accepting || !p.payment_available) return;

    var rf = WODRegForm.render(document.getElementById('formBox'), p);
    var btn = document.getElementById('submitBtn'), top = document.getElementById('topErr');
    var busy = false;
    function submit() {
      if (busy) return; top.hidden = true;
      var local = rf.validateLocal();
      if (Object.keys(local).length) { rf.showErrors(local); return; }
      busy = true; btn.disabled = true; var label = btn.textContent; btn.textContent = 'Please wait…';
      fetch('/api/public/registrations/' + encodeURIComponent(slug) + '/submit', { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json' }, body: JSON.stringify({ answers: rf.collect(), submit_token: token }) })
        .then(function (r) { return r.json().then(function (j) { return { status: r.status, j: j }; }); })
        .then(function (x) {
          if (x.status === 400 && x.j.fields) { rf.showErrors(x.j.fields); top.textContent = x.j.error || 'Please check your answers.'; top.hidden = false; return reset(); }
          if (x.status >= 400) { top.textContent = x.j.error || 'Something went wrong. Please try again.'; top.hidden = false; return reset(); }
          done(x.j, p);
        })
        .catch(function () { top.textContent = 'We could not reach the server. Please check your connection and try again. (Your answers are still here.)'; top.hidden = false; reset(); });
      function reset() { busy = false; btn.disabled = false; btn.textContent = label; }
    }
    btn.addEventListener('click', submit);
    rf.form.addEventListener('submit', function (e) { e.preventDefault(); submit(); });
  }

  function payStep(r) {
    var W = window.WODReceipt; var tok = '';
    try { tok = new URL(r.receipt_url, location.origin).searchParams.get('t') || ''; } catch (e) { tok = ''; }
    app.innerHTML = '<div class="wx-card"><h1 style="font-family:\'Playfair Display\',Georgia,serif;font-size:1.7rem;margin:0 0 .5rem">Your registration is saved. Now pay.</h1>' +
      '<p style="margin:0 0 .3rem">Registration reference: <span class="wx-ref">' + esc(r.reference) + '</span></p>' +
      '<p style="color:#555;margin:0 0 1.2rem;font-size:.95rem">Please keep this reference. <strong>You are not registered successfully until your payment has been checked and confirmed by the Secretariat.</strong></p>' +
      '<h2 style="font-size:1.1rem;margin:0 0 .6rem">Step 1: Make your payment</h2>' + W.payBox({ text: r.payment.text, account_name: r.payment.account && r.payment.account.account_name, account_number: r.payment.account && r.payment.account.account_number, bank_name: r.payment.account && r.payment.account.bank_name }, r.amount_minor, r.reference) +
      '<h2 style="font-size:1.1rem;margin:1.5rem 0 .6rem">Step 2: Enter your transaction reference</h2>' + W.refForm('P', '') +
      '<p style="margin:1.3rem 0 0;color:#555;font-size:.92rem">Not ready yet? <a href="' + esc(r.receipt_url) + '">View my receipt</a> and add the reference later. Your receipt link is private; you can also use <a href="/check-registration">Check My Registration</a> with your reference and phone number.</p></div>';
    window.scrollTo({ top: 0, behavior: 'smooth' });
    W.wireRefForm(app, 'P', r.reference, tok, function () { location.href = r.receipt_url + '&saved=1'; });
  }

  function done(r, p) {
    window.scrollTo({ top: 0, behavior: 'smooth' });
    if (r.status === 'confirmed') {
      app.innerHTML = '<div class="wx-card wx-center"><div style="font-size:2.6rem;color:#2d7d7d;line-height:1" aria-hidden="true">✓</div><h1 style="font-family:\'Playfair Display\',Georgia,serif;font-size:1.9rem;margin:.6rem 0">Registration received</h1>' +
        '<p style="white-space:pre-line;color:#333;line-height:1.7">' + esc(r.message) + '</p><p>Your reference: <span class="wx-ref">' + esc(r.reference) + '</span></p><p style="color:#666;font-size:.9rem">Please keep this reference.</p>' +
        (r.receipt_url ? '<p style="margin-top:1.4rem"><a class="wx-btn" href="' + esc(r.receipt_url) + '">View / print my receipt</a></p><p style="color:#666;font-size:.88rem;margin:.6rem 0 0">Your receipt confirms that no payment is required. You can find it again any time with <a href="/check-registration">Check My Registration</a>.</p>' : '') +
        '<p style="margin-top:1.4rem"><a class="wx-btn ghost" href="/">Back to the website</a></p></div>';
      return;
    }
    // paid, manual payment (migration 003): show the church\'s payment details, then ask for the transaction reference. Nothing is confirmed yet.
    if (r.needs_transaction_reference && r.receipt_url && window.WODReceipt && r.payment && r.payment.action === 'instructions') return payStep(r);
    if (r.receipt_url && !r.payment) { location.href = r.receipt_url; return; } // e.g. the form was submitted twice: the receipt page shows how to pay
    // paid: the registration is NOT confirmed yet. It is confirmed only after the server verifies the payment.
    var pay = r.payment, redirect = pay && pay.action === 'redirect' ? safeUrl(pay.url) : null;
    if (redirect) { app.innerHTML = '<div class="wx-card wx-center"><div class="wx-spin"></div><p>Taking you to the secure payment page…</p><p><a href="' + esc(redirect) + '">Continue</a></p></div>'; location.href = redirect; return; }
    var inner = '<h1 style="font-family:\'Playfair Display\',Georgia,serif;font-size:1.7rem;margin:0 0 .6rem">One more step: payment</h1><p>Reference: <span class="wx-ref">' + esc(r.reference) + '</span></p>';
    if (pay && pay.action === 'instructions') inner += msg('info', '<strong>How to pay</strong><div style="white-space:pre-line;margin-top:.4rem">' + esc(pay.text) + '</div>') + '<p style="margin-top:1rem;color:#555">Your registration will be confirmed once your payment has been received and checked. Quote your reference when you pay.</p>';
    else inner += msg('warn', 'Your registration has been saved, but we could not start the payment just now. Use the button below to try again.');
    if (r.status_url) inner += '<p style="margin-top:1.2rem"><a class="wx-btn" href="' + esc(r.status_url) + '">Check my payment status</a></p>';
    app.innerHTML = '<div class="wx-card">' + inner + '</div>';
  }
})();
