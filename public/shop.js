/* Bookshop: shared cart (kept in this browser only). The server re-prices and re-checks stock at checkout, so this is never trusted. */
(function () {
  'use strict';
  var KEY = 'wod_cart_v1', listeners = [];
  function read() { try { var a = JSON.parse(localStorage.getItem(KEY) || '[]'); return Array.isArray(a) ? a.filter(function (x) { return x && Number.isInteger(x.book_id) && Number.isInteger(x.quantity) && x.quantity > 0; }).map(function (x) { return { book_id: x.book_id, quantity: 1 }; }) : []; } catch (e) { return []; } }
  function write(a) { try { localStorage.setItem(KEY, JSON.stringify(a)); } catch (e) { /* storage blocked: cart lasts for this page only */ memory = a; } fire(); }
  var memory = null;
  function get() { return memory || read(); }
  function fire() { listeners.forEach(function (f) { f(); }); paintFab(); }
  var Shop = {
    money: function (m) { return 'GHS ' + (m / 100).toLocaleString('en-GB', { minimumFractionDigits: 2, maximumFractionDigits: 2 }); },
    esc: function (s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); },
    items: get, count: function () { return get().reduce(function (n, x) { return n + x.quantity; }, 0); },
    qty: function (id) { var x = get().filter(function (i) { return i.book_id === id; })[0]; return x ? x.quantity : 0; },
    set: function (id, q) { var a = get().filter(function (i) { return i.book_id !== id; }); if (q > 0) a.push({ book_id: id, quantity: 1 }); write(a); },
    add: function (id, n) { Shop.set(id, Shop.qty(id) + (n || 1)); },
    remove: function (id) { Shop.set(id, 0); }, clear: function () { write([]); },
    onChange: function (f) { listeners.push(f); },
    safeUrl: function (u) { try { var x = new URL(u, location.origin); return /^https?:$/.test(x.protocol) ? x.href : null; } catch (e) { return null; } },
    api: function (method, url, body) {
      return fetch(url, { method: method, headers: { 'Content-Type': 'application/json', Accept: 'application/json' }, body: body ? JSON.stringify(body) : undefined })
        .then(function (r) { return r.json().catch(function () { return {}; }).then(function (j) { if (!r.ok) { var e = new Error(j.error || 'Request failed'); e.status = r.status; e.body = j; throw e; } return j; }); });
    },
  };
  var fab;
  function paintFab() {
    if (!fab || /cart\.html$/.test(location.pathname)) return;
    var n = Shop.count(); fab.querySelector('b').textContent = n; fab.hidden = n === 0; fab.setAttribute('aria-label', 'View cart, ' + n + (n === 1 ? ' item' : ' items'));
  }
  document.addEventListener('DOMContentLoaded', function () {
    fab = document.createElement('a'); fab.href = 'cart.html'; fab.className = 'shop-fab'; fab.innerHTML = '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="9" cy="21" r="1"/><circle cx="20" cy="21" r="1"/><path d="M1 1h4l2.7 13.4a2 2 0 002 1.6h9.7a2 2 0 002-1.6L23 6H6"/></svg> Cart <b>0</b>';
    document.body.appendChild(fab); paintFab();
  });
  window.addEventListener('storage', function () { memory = null; fire(); });
  window.WODShop = Shop;
})();
