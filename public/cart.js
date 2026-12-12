/* Digital Bookshop cart + checkout. No delivery, collection or physical stock. */
(function () {
  'use strict';
  var S = WODShop, esc = S.esc, app = document.getElementById('app');
  var state = { lines: [], problems: [], subtotal: 0, settings: null, step: 'cart', form: { customer_name: '', phone: '', email: '' } };
  function load() {
    var items = S.items();
    Promise.all([
      S.api('GET', '/api/bookshop/settings').then(function (s) { state.settings = s; }),
      items.length ? S.api('POST', '/api/bookshop/cart/validate', { items: items }).then(function (c) { state.lines = c.lines; state.problems = c.problems; state.subtotal = c.subtotal_minor; }) : Promise.resolve()
    ]).then(draw).catch(function (e) { app.innerHTML = '<div class="wx-card"><p>The cart could not be loaded. ' + esc(e.message) + '</p></div>'; });
  }
  function lineHTML(l) {
    var u = l.cover_url && S.safeUrl(l.cover_url);
    return '<div class="ct-line" data-id="' + l.book_id + '">' + (u ? '<img src="' + esc(u) + '" alt="" loading="lazy">' : '<div class="ct-nocover" aria-hidden="true">' + esc(l.title.slice(0, 1)) + '</div>') +
      '<div class="ct-info"><strong>' + esc(l.title) + '</strong><span>' + S.money(l.unit_price_minor) + '</span><button type="button" class="ct-rm" data-rm>Remove</button></div><div class="ct-total">' + S.money(l.line_minor) + '</div></div>';
  }
  function field(name, label, type, req, ac) {
    var v = esc(state.form[name] || ''), id = 'c_' + name;
    return '<div class="rf-field" data-key="' + name + '"><label class="rf-label" for="' + id + '">' + label + (req ? ' <span class="rf-req">*</span>' : '') + '</label><input class="rf-input" id="' + id + '" name="' + name + '" type="' + type + '" value="' + v + '" autocomplete="' + ac + '" maxlength="254"><span class="rf-err" role="alert" hidden></span></div>';
  }
  function draw() {
    if (!state.lines.length) return app.innerHTML = '<div class="wx-card wx-center">' + state.problems.map(function (p) { return '<div class="wx-notice warn">' + esc(p.message) + '</div>'; }).join('') + '<h2>Your cart is empty</h2><p style="color:#555">Browse the Bookshop and add a digital book to get started.</p><p><a class="wx-btn" href="bookshop.html">Go to the Bookshop</a></p></div>';
    var s = state.settings || {}, ok = !!s.ordering_available;
    var probs = state.problems.map(function (p) { return '<div class="wx-notice warn" role="alert">' + esc(p.message) + '</div>'; }).join('');
    if (state.step === 'review') return review();
    app.innerHTML = '<div class="ct-grid"><section class="wx-card" aria-label="Your cart"><h2 class="ct-h">Your digital books</h2>' + probs + state.lines.map(lineHTML).join('') + '<div class="ct-sum"><span>Total</span><strong>' + S.money(state.subtotal) + '</strong></div></section>' +
      '<section class="wx-card" aria-label="Checkout"><h2 class="ct-h">Your details</h2>' + (ok ? '<div class="wx-notice info">After payment is verified, your receipt will contain a unique access code for online reading and recovery on another device.</div>' : '<div class="wx-notice warn"><strong>Digital purchases are temporarily unavailable.</strong> The church payment setup is not complete yet.</div>') +
      '<form id="co" novalidate class="rf-form">' + field('customer_name', 'Full name', 'text', true, 'name') + field('phone', 'Phone number', 'tel', true, 'tel') + field('email', 'Email (optional)', 'email', false, 'email') +
      '<div class="ct-sum big"><span>Total to pay</span><strong>' + S.money(state.subtotal) + '</strong></div><div id="topErr" class="wx-notice bad" role="alert" hidden></div><button type="submit" class="wx-btn block" ' + (ok && !state.problems.length ? '' : 'disabled') + '>Review purchase</button></form></section></div>';
  }
  function showErrors(map) {
    var first = null;
    Object.keys(map || {}).forEach(function (k) { var n = app.querySelector('.rf-field[data-key="' + k + '"]'); if (!n) return; n.classList.add('rf-invalid'); var e = n.querySelector('.rf-err'); e.textContent = map[k]; e.hidden = false; first = first || n; });
    if (first) { var i = first.querySelector('input'); if (i) i.focus(); }
  }
  function readForm(form) { ['customer_name', 'phone', 'email'].forEach(function (k) { state.form[k] = form.elements[k].value.trim(); }); }
  function review() {
    var f = state.form;
    app.innerHTML = '<div class="wx-wrap"><section class="wx-card"><h2 class="ct-h">Review your purchase</h2><table class="wx-table"><thead><tr><th>Digital book</th><th class="num">Amount</th></tr></thead><tbody>' + state.lines.map(function (l) { return '<tr><td>' + esc(l.title) + '</td><td class="num">' + S.money(l.line_minor) + '</td></tr>'; }).join('') + '</tbody><tfoot><tr><td>Total to pay</td><td class="num">' + S.money(state.subtotal) + '</td></tr></tfoot></table><dl class="rcpt-dl"><dt>Name</dt><dd>' + esc(f.customer_name) + '</dd><dt>Phone</dt><dd>' + esc(f.phone) + '</dd>' + (f.email ? '<dt>Email</dt><dd>' + esc(f.email) + '</dd>' : '') + '</dl><div class="wx-notice info">You will receive a receipt after payment. Once the church verifies your payment, your unique book access code will appear on the receipt. Use it to read online or recover access on another device.</div><div id="topErr" class="wx-notice bad" role="alert" hidden></div><p style="margin-top:1.4rem;display:flex;gap:.8rem;flex-wrap:wrap"><button class="wx-btn" id="place">Place order &amp; pay ' + S.money(state.subtotal) + '</button><button class="wx-btn ghost" id="edit">Back</button></p></section></div>';
    window.scrollTo({ top: 0 });
  }
  var placing = false;
  app.addEventListener('click', function (e) {
    var line = e.target.closest('.ct-line'); var id = line && Number(line.dataset.id);
    if (e.target.matches('[data-rm]')) { S.remove(id); return load(); }
    if (e.target.id === 'edit') { state.step = 'cart'; return draw(); }
    if (e.target.id === 'place' && !placing) {
      placing = true; var b = e.target; b.disabled = true; b.textContent = 'Please wait…'; var top = document.getElementById('topErr'); top.hidden = true;
      S.api('POST', '/api/bookshop/checkout', { customer_name: state.form.customer_name, phone: state.form.phone, email: state.form.email, items: S.items() })
        .then(function (r) { S.clear(); var p = r.payment, u = p && p.action === 'redirect' ? S.safeUrl(p.url) : null; if (u) location.href = u; else location.href = r.status_url; })
        .catch(function (err) { placing = false; if (err.status === 400 && err.body && err.body.fields) { state.step = 'cart'; draw(); showErrors(err.body.fields); return; } if (err.status === 409) { state.step = 'cart'; load(); return; } top.textContent = err.message; top.hidden = false; b.disabled = false; b.textContent = 'Place order & pay'; });
    }
  });
  app.addEventListener('submit', function (e) {
    if (e.target.id !== 'co') return; e.preventDefault(); readForm(e.target); var errs = {}, f = state.form;
    if (f.customer_name.length < 2) errs.customer_name = 'Enter your full name.';
    if (!/^\+?[0-9][0-9 ()\-]{5,18}[0-9]$/.test(f.phone)) errs.phone = 'Enter a valid phone number.';
    if (f.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(f.email)) errs.email = 'Enter a valid email address.';
    if (Object.keys(errs).length) return showErrors(errs); state.step = 'review'; draw();
  });
  load();
})();
