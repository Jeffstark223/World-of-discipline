/*
 * Registration form renderer. ONE implementation used by:
 *   - the public registration page (/register/<slug>)
 *   - the live PREVIEW inside the Secretariat workspace and the admin dashboard
 * The form is generated from the programme's question list: no programme-specific HTML exists anywhere.
 */
(function () {
  'use strict';
  var esc = function (s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); };

  function fieldHTML(f) {
    var id = 'rf_' + f.id, name = 'f_' + f.id, req = f.is_required ? ' <span class="rf-req" title="Required" aria-hidden="true">*</span><span class="rf-sr"> (required)</span>' : '';
    var help = f.help_text ? '<span class="rf-help" id="' + id + '_h">' + esc(f.help_text) + '</span>' : '';
    var desc = f.help_text ? ' aria-describedby="' + id + '_h ' + id + '_e"' : ' aria-describedby="' + id + '_e"';
    var err = '<span class="rf-err" id="' + id + '_e" role="alert" hidden></span>';
    var r = f.is_required ? ' required aria-required="true"' : '';
    var inner;
    switch (f.field_type) {
      case 'long_answer':
        inner = '<label class="rf-label" for="' + id + '">' + esc(f.label) + req + '</label>' + help + '<textarea class="rf-input" id="' + id + '" name="' + name + '" rows="4" maxlength="5000"' + r + desc + '></textarea>'; break;
      case 'dropdown':
        inner = '<label class="rf-label" for="' + id + '">' + esc(f.label) + req + '</label>' + help + '<select class="rf-input" id="' + id + '" name="' + name + '"' + r + desc + '><option value="">Choose…</option>' +
          (f.options || []).map(function (o) { return '<option value="' + esc(o) + '">' + esc(o) + '</option>'; }).join('') + '</select>'; break;
      case 'multiple_choice':
        inner = '<fieldset class="rf-group"' + desc + '><legend class="rf-label">' + esc(f.label) + req + '</legend>' + help + '<div class="rf-opts">' +
          (f.options || []).map(function (o, i) { return '<label class="rf-opt"><input type="radio" name="' + name + '" value="' + esc(o) + '"' + (i === 0 && f.is_required ? ' required' : '') + '><span>' + esc(o) + '</span></label>'; }).join('') + '</div></fieldset>'; break;
      case 'checkboxes':
        inner = '<fieldset class="rf-group"' + desc + '><legend class="rf-label">' + esc(f.label) + req + '</legend>' + help + '<div class="rf-opts">' +
          (f.options || []).map(function (o) { return '<label class="rf-opt"><input type="checkbox" name="' + name + '" value="' + esc(o) + '"><span>' + esc(o) + '</span></label>'; }).join('') + '</div></fieldset>'; break;
      default: {
        var type = { email: 'email', phone: 'tel', number: 'number', date: 'date' }[f.field_type] || 'text';
        var extra = f.field_type === 'email' ? ' autocomplete="email" maxlength="254"' : f.field_type === 'phone' ? ' autocomplete="tel" inputmode="tel" maxlength="25"' : f.field_type === 'number' ? ' step="any" inputmode="decimal"' : f.field_type === 'date' ? '' : ' maxlength="300"';
        inner = '<label class="rf-label" for="' + id + '">' + esc(f.label) + req + '</label>' + help + '<input class="rf-input" type="' + type + '" id="' + id + '" name="' + name + '"' + extra + r + desc + '>';
      }
    }
    return '<div class="rf-field" data-key="' + name + '">' + inner + err + '</div>';
  }

  /** Renders the questions into `container` and returns { form, collect(), showErrors(map) }. */
  function render(container, programme, opts) {
    opts = opts || {};
    var form = document.createElement('form');
    form.className = 'rf-form'; form.noValidate = true;
    form.innerHTML = (programme.fields || []).map(fieldHTML).join('') || '<p class="rf-empty">This form has no questions yet.</p>';
    container.innerHTML = ''; container.appendChild(form);

    function collect() {
      var out = {};
      (programme.fields || []).forEach(function (f) {
        var name = 'f_' + f.id, els = form.elements[name];
        if (f.field_type === 'checkboxes') out[name] = Array.prototype.map.call(form.querySelectorAll('input[name="' + name + '"]:checked'), function (e) { return e.value; });
        else if (f.field_type === 'multiple_choice') { var c = form.querySelector('input[name="' + name + '"]:checked'); out[name] = c ? c.value : ''; }
        else out[name] = els ? els.value.trim() : '';
      });
      return out;
    }
    function clearErrors() { Array.prototype.forEach.call(form.querySelectorAll('.rf-field'), function (n) { n.classList.remove('rf-invalid'); var e = n.querySelector('.rf-err'); e.hidden = true; e.textContent = ''; }); }
    function showErrors(map) {
      clearErrors(); var first = null;
      Object.keys(map || {}).forEach(function (k) {
        var n = form.querySelector('.rf-field[data-key="' + k + '"]'); if (!n) return;
        n.classList.add('rf-invalid'); var e = n.querySelector('.rf-err'); e.textContent = map[k]; e.hidden = false; first = first || n;
      });
      if (first) { var i = first.querySelector('input,select,textarea'); if (i) { first.scrollIntoView({ behavior: 'smooth', block: 'center' }); i.focus({ preventScroll: true }); } }
      return !!first;
    }
    /** Quick checks for a better experience; the SERVER repeats every check and is the authority. */
    function validateLocal() {
      var errs = {}, a = collect();
      (programme.fields || []).forEach(function (f) {
        var k = 'f_' + f.id, v = a[k], empty = !v || (Array.isArray(v) && !v.length);
        if (empty) { if (f.is_required) errs[k] = 'This question is required.'; return; }
        if (f.field_type === 'email' && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v)) errs[k] = 'Enter a valid email address.';
        if (f.field_type === 'phone' && !/^\+?[0-9][0-9 ()\-]{5,18}[0-9]$/.test(v)) errs[k] = 'Enter a valid phone number.';
        if (f.field_type === 'number' && !isFinite(Number(v))) errs[k] = 'Enter a number.';
      });
      return errs;
    }
    if (opts.preview) form.addEventListener('submit', function (e) { e.preventDefault(); });
    return { form: form, collect: collect, showErrors: showErrors, validateLocal: validateLocal, clearErrors: clearErrors };
  }

  window.WODRegForm = { render: render, esc: esc };
})();
