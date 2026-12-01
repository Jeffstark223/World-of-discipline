/* DEVELOPMENT ONLY: stands in for a payment provider's checkout page. The server refuses to serve this page on a live server. */
(function () {
  'use strict';
  var q = new URLSearchParams(location.search); var ref = q.get('ref') || ''; var ret = q.get('return') || '';
  document.getElementById('ref').textContent = ref;
  var back; try { var u = new URL(ret, location.origin); back = u.origin === location.origin ? u.pathname + u.search : '/'; } catch (e) { back = '/'; }
  function go(outcome) {
    fetch('/api/payments/test/simulate', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ reference: ref, outcome: outcome }) })
      .then(function (r) { if (!r.ok) throw new Error(); location.href = back; })
      .catch(function () { document.getElementById('err').hidden = false; });
  }
  Array.prototype.forEach.call(document.querySelectorAll('[data-outcome]'), function (b) { b.addEventListener('click', function () { go(b.dataset.outcome); }); });
})();
