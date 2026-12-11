/* Check My Registration: registration reference + the phone number used when registering. No account, username or password. */
(function () {
  'use strict';
  var app = document.getElementById('app'); var R = window.WODReceipt; var esc = R.esc;
  var h = function (t) { return '<h1 style="font-family:\'Playfair Display\',Georgia,serif;font-size:clamp(1.7rem,4.5vw,2.3rem);margin:0 0 .6rem">' + esc(t) + '</h1>'; };
  var busy = false;

  function form(err, values) {
    values = values || {};
    app.innerHTML = '<div class="wx-card">' + h('Check My Registration') +
      '<p style="color:#444;line-height:1.7;margin:0 0 1.4rem">Enter the registration reference you were given when you registered, and the phone number you used. You will see your registration details and your latest receipt, including the current payment status.</p>' +
      '<form id="ck" class="rf-form" novalidate>' +
      '<div class="rf-field"><label class="rf-label" for="ckRef">Registration reference <span class="rf-req">*</span></label>' +
      '<input class="rf-input" id="ckRef" name="reference" type="text" inputmode="text" autocomplete="off" autocapitalize="characters" spellcheck="false" maxlength="20" placeholder="WOD-XXXXXXXX" value="' + esc(values.reference || '') + '"><div class="rf-err" data-f="reference" hidden></div></div>' +
      '<div class="rf-field"><label class="rf-label" for="ckPhone">Phone number used to register <span class="rf-req">*</span></label>' +
      '<input class="rf-input" id="ckPhone" name="phone" type="tel" inputmode="tel" autocomplete="tel" maxlength="25" placeholder="e.g. 024 123 4567" value="' + esc(values.phone || '') + '"><div class="rf-err" data-f="phone" hidden></div></div>' +
      '<div id="ckErr" class="wx-notice bad" role="alert"' + (err ? '' : ' hidden') + '>' + esc(err || '') + '</div>' +
      '<div><button class="wx-btn block" type="submit" id="ckBtn">Find my registration</button></div></form>' +
      '<p style="color:#666;font-size:.88rem;margin:1.2rem 0 0">For your security we never show a registration unless both details match, and repeated wrong attempts are temporarily blocked.</p></div>';
    var f = document.getElementById('ck'); var btn = document.getElementById('ckBtn'); var top = document.getElementById('ckErr');
    f.addEventListener('submit', function (e) {
      e.preventDefault(); if (busy) return; top.hidden = true;
      [].forEach.call(f.querySelectorAll('[data-f]'), function (n) { n.hidden = true; });
      var v = { reference: f.reference.value.trim().toUpperCase(), phone: f.phone.value.trim() };
      var bad = false;
      if (!v.reference) { var a = f.querySelector('[data-f=reference]'); a.textContent = 'Enter your registration reference'; a.hidden = false; bad = true; }
      if (!v.phone) { var b = f.querySelector('[data-f=phone]'); b.textContent = 'Enter the phone number you registered with'; b.hidden = false; bad = true; }
      if (bad) return;
      busy = true; btn.disabled = true; btn.textContent = 'Checking…';
      fetch('/api/my-registration/lookup', { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json' }, body: JSON.stringify(v) })
        .then(function (r) { return r.json().then(function (j) { return { ok: r.ok, j: j }; }); })
        .then(function (x) {
          busy = false; btn.disabled = false; btn.textContent = 'Find my registration';
          if (!x.ok) { top.textContent = x.j.error || 'Something went wrong. Please try again.'; top.hidden = false; return; }
          show(x.j);
        })
        .catch(function () { busy = false; btn.disabled = false; btn.textContent = 'Find my registration'; top.textContent = 'We could not reach the server. Please check your connection and try again.'; top.hidden = false; });
    });
  }

  function show(r) {
    document.title = 'Registration ' + r.reference + ' | World of Discipline';
    var again = function () { form(''); window.scrollTo({ top: 0 }); };
    R.render(app, r, { ref: r.reference, t: r.access_token, onRefresh: null });
    var wrap = document.createElement('p'); wrap.className = 'no-print wx-center'; wrap.style.marginTop = '.4rem';
    wrap.innerHTML = '<button type="button" class="wx-btn ghost" id="ckAgain">Check another registration</button>' + (r.receipt_path ? ' <a class="wx-btn ghost" href="' + esc(r.receipt_path) + '">Open my receipt page</a>' : '');
    app.appendChild(wrap); document.getElementById('ckAgain').addEventListener('click', again);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }
  form('');
})();
