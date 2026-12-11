/* Registration receipt page: opened from the private receipt link (registration reference + secret). No account, no login. */
(function () {
  'use strict';
  var app = document.getElementById('app'); var R = window.WODReceipt; var esc = R.esc;
  var q = new URLSearchParams(location.search); var ref = q.get('ref') || '', t = q.get('t') || '';
  var saved = q.get('saved') === '1';

  function fail(title, text) {
    app.innerHTML = '<div class="wx-card wx-center"><h1 style="font-family:\'Playfair Display\',Georgia,serif;font-size:1.6rem;margin:0 0 .6rem">' + esc(title) + '</h1><p style="color:#555">' + esc(text) + '</p>' +
      '<p style="margin-top:1.4rem"><a class="wx-btn" href="/check-registration">Check My Registration</a> <a class="wx-btn ghost" href="/">Back to the website</a></p></div>';
  }
  function load(notice) {
    if (!ref || !t) return fail('Receipt link not complete', 'This link is incomplete. If you have your registration reference and the phone number you registered with, you can find your receipt using Check My Registration.');
    fetch('/api/my-registration/receipt?ref=' + encodeURIComponent(ref) + '&t=' + encodeURIComponent(t), { headers: { Accept: 'application/json' } })
      .then(function (r) { return r.json().then(function (j) { return { ok: r.ok, j: j }; }); })
      .then(function (x) {
        if (!x.ok) return fail('Receipt not available', x.j.error || 'This receipt could not be found.');
        document.title = 'Receipt ' + x.j.reference + ' | World of Discipline';
        var note = notice || (saved && x.j.state === 'awaiting' && x.j.transaction_reference ? 'Thank you. We have received your payment reference. The Secretariat will now check it against the church account.' : '');
        R.render(app, x.j, { ref: ref, t: t, notice: note, onRefresh: function () { saved = false; load('Status refreshed.'); } });
      })
      .catch(function () { fail('Connection problem', 'We could not load your receipt. Please check your connection and try again.'); });
  }
  load();
})();
