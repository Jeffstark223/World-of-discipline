/* Cart + checkout (review before paying). Prices, totals and stock come from the SERVER every time. */
(function () {
  'use strict';
  var S = WODShop, esc = S.esc, app = document.getElementById('app');
  var state = { lines: [], problems: [], subtotal: 0, settings: null, step: 'cart', form: { fulfilment: '', customer_name: '', phone: '', email: '', delivery_address: '', customer_note: '' } };

  function fee() { return state.form.fulfilment === 'delivery' && state.settings ? state.settings.delivery_fee_minor : 0; }
  function load() {
    var items = S.items();
    var pS = S.api('GET', '/api/bookshop/settings').then(function (s) { state.settings = s; if (!state.form.fulfilment) state.form.fulfilment = s.collection_enabled ? 'collection' : s.delivery_enabled ? 'delivery' : ''; });
    var pC = items.length ? S.api('POST', '/api/bookshop/cart/validate', { items: items }).then(function (c) {
      state.lines = c.lines; state.problems = c.problems; state.subtotal = c.subtotal_minor;
      // reflect reality in the stored cart: drop unavailable books, cap quantities
      var ids = c.lines.map(function (l) { return l.book_id; });
      items.forEach(function (i) { if (ids.indexOf(i.book_id) < 0) S.remove(i.book_id); });
      c.lines.forEach(function (l) { if (l.quantity > l.available) S.set(l.book_id, l.available); });
    }) : Promise.resolve();
    Promise.all([pS, pC]).then(draw).catch(function (e) { app.innerHTML = '<div class="wx-card"><p>The cart could not be loaded. ' + esc(e.message) + '</p></div>'; });
  }

  function lineHTML(l) {
    var u = l.cover_url && S.safeUrl(l.cover_url);
    return '<div class="ct-line" data-id="' + l.book_id + '">' + (u ? '<img src="' + esc(u) + '" alt="" loading="lazy">' : '<div class="ct-nocover" aria-hidden="true">' + esc(l.title.slice(0, 1)) + '</div>') +
      '<div class="ct-info"><strong>' + esc(l.title) + '</strong><span>' + S.money(l.unit_price_minor) + ' each</span><button type="button" class="ct-rm" data-rm>Remove</button></div>' +
      '<div class="ct-qty" role="group" aria-label="Quantity of ' + esc(l.title) + '"><button type="button" data-dec aria-label="Decrease quantity">−</button><output aria-live="polite">' + l.quantity + '</output><button type="button" data-inc aria-label="Increase quantity" ' + (l.quantity >= l.available ? 'disabled' : '') + '>+</button></div>' +
      '<div class="ct-total">' + S.money(l.line_minor) + '</div></div>';
  }

  function draw() {
    if (!state.lines.length) { state.step = 'cart'; return app.innerHTML = '<div class="wx-card wx-center"><h2 style="margin:0 0 .6rem">Your cart is empty</h2><p style="color:#555">Browse the Bookshop and add a book to get started.</p><p><a class="wx-btn" href="bookshop.html">Go to the Bookshop</a></p></div>'; }
    var s = state.settings, ok = s.ordering_available;
    var probs = state.problems.map(function (p) { return '<div class="wx-notice warn" role="alert" style="margin-bottom:.6rem">' + esc(p.message) + '</div>'; }).join('');
    var f = state.form, total = state.subtotal + fee();
    var opts = '';
    if (s.collection_enabled) opts += '<label class="rf-opt"><input type="radio" name="fulfilment" value="collection" ' + (f.fulfilment === 'collection' ? 'checked' : '') + '><span><strong>Collection</strong>' + (s.collection_note ? '<br><small>' + esc(s.collection_note) + '</small>' : '') + '</span></label>';
    if (s.delivery_enabled) opts += '<label class="rf-opt"><input type="radio" name="fulfilment" value="delivery" ' + (f.fulfilment === 'delivery' ? 'checked' : '') + '><span><strong>Delivery' + (s.delivery_fee_minor ? ' (' + S.money(s.delivery_fee_minor) + ')' : '') + '</strong>' + (s.delivery_note ? '<br><small>' + esc(s.delivery_note) + '</small>' : '') + '</span></label>';

    if (state.step === 'review') return review(total);
    app.innerHTML = '<div class="ct-grid"><section class="wx-card" aria-label="Your cart"><h2 class="ct-h">Your cart</h2>' + probs + state.lines.map(lineHTML).join('') +
      '<div class="ct-sum"><span>Subtotal</span><strong>' + S.money(state.subtotal) + '</strong></div></section>' +
      '<section class="wx-card" aria-label="Checkout"><h2 class="ct-h">Your details</h2>' +
      (ok ? '' : '<div class="wx-notice warn" style="margin-bottom:1rem"><strong>Online ordering is not open yet.</strong> ' + (s.payments_available ? 'Delivery and collection have not been set up.' : 'Online payment has not been set up.') + ' You can keep your cart and come back soon.</div>') +
      '<form id="co" novalidate class="rf-form">' +
      field('customer_name', 'Full name', 'text', true, 'name') + field('phone', 'Phone number', 'tel', true, 'tel') + field('email', 'Email (optional)', 'email', false, 'email') +
      '<div class="rf-field" data-key="fulfilment"><fieldset class="rf-group"><legend class="rf-label">How would you like to get your books? <span class="rf-req">*</span></legend><div class="rf-opts">' + (opts || '<em>No options available yet.</em>') + '</div></fieldset><span class="rf-err" role="alert" hidden></span></div>' +
      '<div id="addrBox" ' + (f.fulfilment === 'delivery' ? '' : 'hidden') + '>' + field('delivery_address', 'Delivery address', 'textarea', true, 'street-address') + '</div>' +
      field('customer_note', 'Note for the church (optional)', 'textarea', false, 'off') +
      '<div class="ct-sum"><span>Subtotal</span><strong>' + S.money(state.subtotal) + '</strong></div><div class="ct-sum" id="feeRow" ' + (fee() ? '' : 'hidden') + '><span>Delivery</span><strong>' + S.money(fee()) + '</strong></div><div class="ct-sum big"><span>Total</span><strong id="grand">' + S.money(total) + '</strong></div>' +
      '<div id="topErr" class="wx-notice bad" role="alert" hidden></div><button type="submit" class="wx-btn block" ' + (ok && !state.problems.length ? '' : 'disabled') + '>Review order</button></form></section></div>';
  }
  function field(name, label, type, req, ac) {
    var v = esc(state.form[name] || ''), id = 'c_' + name;
    var inp = type === 'textarea' ? '<textarea class="rf-input" id="' + id + '" name="' + name + '" rows="3" maxlength="500" autocomplete="' + ac + '">' + v + '</textarea>' : '<input class="rf-input" id="' + id + '" name="' + name + '" type="' + type + '" value="' + v + '" autocomplete="' + ac + '" maxlength="254">';
    return '<div class="rf-field" data-key="' + name + '"><label class="rf-label" for="' + id + '">' + label + (req ? ' <span class="rf-req">*</span>' : '') + '</label>' + inp + '<span class="rf-err" role="alert" hidden></span></div>';
  }
  function showErrors(map) {
    var first = null;
    Array.prototype.forEach.call(app.querySelectorAll('.rf-field'), function (n) { n.classList.remove('rf-invalid'); var e = n.querySelector('.rf-err'); e.hidden = true; });
    Object.keys(map || {}).forEach(function (k) { var n = app.querySelector('.rf-field[data-key="' + k + '"]'); if (!n) return; n.classList.add('rf-invalid'); var e = n.querySelector('.rf-err'); e.textContent = map[k]; e.hidden = false; first = first || n; });
    if (first) { var i = first.querySelector('input,textarea'); if (i) i.focus(); }
  }
  function readForm(form) { ['customer_name', 'phone', 'email', 'delivery_address', 'customer_note'].forEach(function (k) { if (form.elements[k]) state.form[k] = form.elements[k].value.trim(); }); var r = form.querySelector('input[name=fulfilment]:checked'); state.form.fulfilment = r ? r.value : ''; }

  function review(total) {
    var f = state.form;
    app.innerHTML = '<div class="wx-wrap"><section class="wx-card"><h2 class="ct-h">Review your order</h2><table class="wx-table"><thead><tr><th>Book</th><th class="num">Qty</th><th class="num">Price</th></tr></thead><tbody>' +
      state.lines.map(function (l) { return '<tr><td>' + esc(l.title) + '</td><td class="num">' + l.quantity + '</td><td class="num">' + S.money(l.line_minor) + '</td></tr>'; }).join('') +
      '</tbody><tfoot><tr><td colspan="2" style="font-weight:400">Subtotal</td><td class="num" style="font-weight:600">' + S.money(state.subtotal) + '</td></tr>' + (fee() ? '<tr><td colspan="2" style="font-weight:400">Delivery</td><td class="num" style="font-weight:600">' + S.money(fee()) + '</td></tr>' : '') +
      '<tr><td colspan="2">Total to pay</td><td class="num">' + S.money(total) + '</td></tr></tfoot></table>' +
      '<dl class="rcpt-dl"><dt>Name</dt><dd>' + esc(f.customer_name) + '</dd><dt>Phone</dt><dd>' + esc(f.phone) + '</dd>' + (f.email ? '<dt>Email</dt><dd>' + esc(f.email) + '</dd>' : '') +
      '<dt>Get your books by</dt><dd>' + (f.fulfilment === 'delivery' ? 'Delivery to:<br>' + esc(f.delivery_address).replace(/\n/g, '<br>') : 'Collection') + '</dd>' + (f.customer_note ? '<dt>Your note</dt><dd>' + esc(f.customer_note) + '</dd>' : '') + '</dl>' +
      '<div class="wx-notice info">Your books are held for you while you pay. Your order is confirmed only after your payment has been verified.</div><div id="topErr" class="wx-notice bad" role="alert" hidden style="margin-top:1rem"></div>' +
      '<p style="margin-top:1.4rem;display:flex;gap:.8rem;flex-wrap:wrap"><button class="wx-btn" id="place">Place order &amp; pay ' + S.money(total) + '</button><button class="wx-btn ghost" id="edit">Back to edit</button></p></section></div>';
    window.scrollTo({ top: 0 });
  }

  var placing = false;
  app.addEventListener('click', function (e) {
    var line = e.target.closest('.ct-line'); var id = line && Number(line.dataset.id);
    if (e.target.matches('[data-inc]')) { S.set(id, S.qty(id) + 1); return load(); }
    if (e.target.matches('[data-dec]')) { S.set(id, S.qty(id) - 1); return load(); }
    if (e.target.matches('[data-rm]')) { S.remove(id); return load(); }
    if (e.target.id === 'edit') { state.step = 'cart'; return draw(); }
    if (e.target.id === 'place' && !placing) {
      placing = true; var b = e.target; b.disabled = true; b.textContent = 'Please wait…'; var top = document.getElementById('topErr'); top.hidden = true;
      var f = state.form;
      S.api('POST', '/api/bookshop/checkout', { customer_name: f.customer_name, phone: f.phone, email: f.email, fulfilment: f.fulfilment, delivery_address: f.delivery_address, customer_note: f.customer_note, items: S.items() })
        .then(function (r) {
          S.clear();
          var p = r.payment, u = p && p.action === 'redirect' ? S.safeUrl(p.url) : null;
          if (u) { app.innerHTML = '<div class="wx-card wx-center"><div class="wx-spin"></div><p>Taking you to the secure payment page…</p></div>'; location.href = u; }
          else location.href = r.status_url;
        })
        .catch(function (err) {
          placing = false;
          if (err.status === 400 && err.body && err.body.fields) { state.step = 'cart'; draw(); showErrors(err.body.fields); return; }
          if (err.status === 409) { state.step = 'cart'; load(); return; }
          top.textContent = err.message; top.hidden = false; b.disabled = false; b.textContent = 'Place order & pay';
        });
    }
  });
  app.addEventListener('change', function (e) {
    if (e.target.name === 'fulfilment') { var form = e.target.form; readForm(form); document.getElementById('addrBox').hidden = state.form.fulfilment !== 'delivery'; var fr = document.getElementById('feeRow'); fr.hidden = !fee(); fr.querySelector('strong').textContent = S.money(fee()); document.getElementById('grand').textContent = S.money(state.subtotal + fee()); }
  });
  app.addEventListener('submit', function (e) {
    if (e.target.id !== 'co') return; e.preventDefault();
    readForm(e.target); var errs = {}, f = state.form;
    if (f.customer_name.length < 2) errs.customer_name = 'Enter your full name.';
    if (!/^\+?[0-9][0-9 ()\-]{5,18}[0-9]$/.test(f.phone)) errs.phone = 'Enter a valid phone number.';
    if (f.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(f.email)) errs.email = 'Enter a valid email address.';
    if (!f.fulfilment) errs.fulfilment = 'Choose collection or delivery.';
    if (f.fulfilment === 'delivery' && !f.delivery_address) errs.delivery_address = 'Enter the delivery address.';
    if (Object.keys(errs).length) return showErrors(errs);
    state.step = 'review'; draw();
  });
  S.onChange(function () {});
  load();
})();
