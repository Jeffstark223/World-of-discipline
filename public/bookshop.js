/* Public Bookshop: browse, search, filter, add to cart. */
(function () {
  'use strict';
  var S = WODShop, esc = S.esc;
  var grid = document.getElementById('grid'), more = document.getElementById('more'), note = document.getElementById('shopNote'), live = document.getElementById('live');
  var st = { q: '', category: '', sort: 'newest', page: 1, pages: 1, total: 0 };
  var books = {};

  function stockLabel() { return '<span class="bk-stock">Digital book · Online reading</span>'; }
  function cover(b, cls) { var u = b.cover_url && S.safeUrl(b.cover_url); return u ? '<img class="' + cls + '" src="' + esc(u) + '" alt="Cover of ' + esc(b.title) + '" loading="lazy">' : '<div class="' + cls + ' bk-nocover" aria-hidden="true"><span>' + esc((b.title || '?').slice(0, 1)) + '</span></div>'; }
  function card(b) {
    books[b.id] = b; var inCart = S.qty(b.id);
    return '<article class="bk-card" data-id="' + b.id + '"><button type="button" class="bk-cover-btn" data-open="' + b.id + '" aria-label="View details of ' + esc(b.title) + '">' + cover(b, 'bk-cover') + '</button>' +
      '<div class="bk-body">' + (b.category ? '<span class="bk-cat">' + esc(b.category) + '</span>' : '') + '<h3 class="bk-title"><button type="button" data-open="' + b.id + '">' + esc(b.title) + '</button></h3>' +
      (b.author ? '<p class="bk-author">' + esc(b.author) + '</p>' : '') + '<p class="bk-price">' + S.money(b.price_minor) + '</p>' + stockLabel(b) +
      '<button type="button" class="wx-btn block bk-add" data-add="' + b.id + '" ' + (inCart ? 'disabled' : '') + '>' + (inCart ? 'Added to cart' : 'Add to cart') + '</button></div></article>';
  }
  function announce(t) { live.textContent = ''; setTimeout(function () { live.textContent = t; }, 30); }

  function load(reset) {
    if (reset) { st.page = 1; grid.innerHTML = '<p class="bk-empty">Loading…</p>'; }
    var qs = new URLSearchParams({ page: st.page, limit: 12, sort: st.sort });
    if (st.q) qs.set('q', st.q); if (st.category) qs.set('category', st.category);
    S.api('GET', '/api/bookshop/books?' + qs).then(function (d) {
      st.pages = d.pages; st.total = d.total;
      var html = d.items.map(card).join('');
      if (reset) grid.innerHTML = html || '<p class="bk-empty">' + (st.q || st.category ? 'No books match your search. Try different words or clear the filters.' : 'There are no books available yet. Please check back soon.') + '</p>';
      else grid.insertAdjacentHTML('beforeend', html);
      more.hidden = st.page >= st.pages; document.getElementById('count').textContent = d.total + (d.total === 1 ? ' book' : ' books');
    }).catch(function (e) { grid.innerHTML = '<p class="bk-empty">The Bookshop could not be loaded. ' + esc(e.message) + '</p>'; });
  }

  S.api('GET', '/api/bookshop/settings').then(function (s) {
    if (!s.ordering_available) { note.hidden = false; note.className = 'wx-notice warn'; note.textContent = 'Digital purchases are temporarily unavailable because the church payment setup is not complete. You can still browse the books.'; }
  }).catch(function () {});
  S.api('GET', '/api/bookshop/categories').then(function (d) {
    var sel = document.getElementById('cat'); d.items.forEach(function (c) { var o = document.createElement('option'); o.value = c; o.textContent = c; sel.appendChild(o); });
    sel.parentNode.hidden = !d.items.length;
  }).catch(function () {});

  var t; document.getElementById('q').addEventListener('input', function (e) { clearTimeout(t); t = setTimeout(function () { st.q = e.target.value.trim(); load(true); }, 300); });
  document.getElementById('cat').addEventListener('change', function (e) { st.category = e.target.value; load(true); });
  document.getElementById('sort').addEventListener('change', function (e) { st.sort = e.target.value; load(true); });
  more.addEventListener('click', function () { st.page++; load(false); });

  function refreshCards() { Array.prototype.forEach.call(grid.querySelectorAll('.bk-card'), function (el) { var b = books[el.dataset.id]; if (b) el.outerHTML = card(b); }); }
  S.onChange(refreshCards);

  document.addEventListener('click', function (e) {
    var add = e.target.closest('[data-add]');
    if (add && !add.disabled) { var b = books[add.dataset.add]; if (b && !S.qty(b.id)) { S.add(b.id, 1); announce(b.title + ' added to your cart.'); } return; }
    var op = e.target.closest('[data-open]'); if (op) detail(books[op.dataset.open], op);
  });

  function detail(b, opener) {
    if (!b) return;
    var back = document.createElement('div'); back.className = 'bk-modal-back';
    back.innerHTML = '<div class="bk-modal" role="dialog" aria-modal="true" aria-label="' + esc(b.title) + '"><button class="bk-x" aria-label="Close" data-x>&times;</button><div class="bk-modal-grid">' + cover(b, 'bk-cover big') +
      '<div>' + (b.category ? '<span class="bk-cat">' + esc(b.category) + '</span>' : '') + '<h2>' + esc(b.title) + '</h2>' + (b.author ? '<p class="bk-author">by ' + esc(b.author) + '</p>' : '') + '<p class="bk-price">' + S.money(b.price_minor) + '</p>' + stockLabel(b) +
      '<p class="bk-desc">' + (esc(b.description) || '<em>No description yet.</em>') + '</p>' + (b.isbn ? '<p class="bk-isbn">ISBN: ' + esc(b.isbn) + '</p>' : '') +
      '<button class="wx-btn" data-add2 ' + (S.qty(b.id) ? 'disabled' : '') + '>' + (S.qty(b.id) ? 'Added to cart' : 'Add to cart') + '</button></div></div></div>';
    document.body.appendChild(back); document.body.style.overflow = 'hidden';
    var close = function () { document.removeEventListener('keydown', key); back.remove(); document.body.style.overflow = ''; if (opener && opener.focus) opener.focus(); };
    var key = function (ev) { if (ev.key === 'Escape') close(); };
    document.addEventListener('keydown', key);
    back.addEventListener('click', function (ev) { if (ev.target === back || ev.target.hasAttribute('data-x')) close(); });
    var a2 = back.querySelector('[data-add2]'); if (a2) a2.addEventListener('click', function () { if (!S.qty(b.id)) { S.add(b.id, 1); announce(b.title + ' added to your cart.'); a2.textContent = 'Added ✓'; setTimeout(close, 700); } });
    back.querySelector('[data-x]').focus();
  }
  load(true);
})();
