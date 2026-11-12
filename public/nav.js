/*
 * WOD navigation behaviour - shared by every public page.
 *  - Opens / closes the full-screen menu with smooth transitions
 *  - Hamburger <-> X, aria-expanded / aria-label kept in sync
 *  - Closes on: Escape, any link click, tapping the empty background, resize to desktop, browser "back"
 *  - Keyboard: focus moves into the menu on open, Tab/Shift+Tab stay inside it, focus returns to the button on close
 *  - Locks page scrolling while open; marks the current page with aria-current
 * Plain JavaScript, no libraries.
 */
(function () {
  'use strict';
  var nav = document.getElementById('navbar');
  var btn = document.getElementById('hamburger');
  var menu = document.getElementById('mobileMenu');
  if (!nav || !btn || !menu) return;
  var root = document.documentElement;
  var isOpen = false;

  /* ---- accessibility attributes (set here so every page gets identical, correct markup) ---- */
  btn.setAttribute('type', 'button');
  btn.setAttribute('aria-controls', 'mobileMenu');
  btn.setAttribute('aria-haspopup', 'dialog');
  menu.setAttribute('role', 'dialog');
  menu.setAttribute('aria-modal', 'true');
  menu.setAttribute('aria-label', 'Site navigation');

  function links() { return Array.prototype.slice.call(menu.querySelectorAll('a[href]')); }
  function setHidden(hidden) {
    // visibility:hidden (CSS) already removes the links from tab order; these are for assistive tech
    if (hidden) { menu.setAttribute('aria-hidden', 'true'); menu.setAttribute('inert', ''); }
    else { menu.removeAttribute('aria-hidden'); menu.removeAttribute('inert'); }
  }
  setHidden(true);

  function open() {
    if (isOpen) return;
    isOpen = true;
    setHidden(false);
    menu.classList.add('open');
    btn.classList.add('open');
    nav.classList.add('menu-open');
    root.classList.add('menu-lock');
    btn.setAttribute('aria-expanded', 'true');
    btn.setAttribute('aria-label', 'Close menu');
    // move focus into the menu once it starts appearing
    var first = links()[0];
    if (first) window.setTimeout(function () { first.focus({ preventScroll: true }); }, 60);
  }

  function close(returnFocus) {
    if (!isOpen) return;
    isOpen = false;
    menu.classList.remove('open');
    btn.classList.remove('open');
    nav.classList.remove('menu-open');
    root.classList.remove('menu-lock');
    btn.setAttribute('aria-expanded', 'false');
    btn.setAttribute('aria-label', 'Open menu');
    setHidden(true);
    if (returnFocus) btn.focus({ preventScroll: true });
  }

  btn.addEventListener('click', function () { isOpen ? close(true) : open(); });

  // any link inside the menu (including ones the CMS adds later, e.g. "Gallery")
  menu.addEventListener('click', function (e) {
    var a = e.target.closest ? e.target.closest('a[href]') : null;
    if (a) { close(false); return; }
    if (e.target === menu) close(true); // tapped the empty background
  });

  document.addEventListener('keydown', function (e) {
    if (!isOpen) return;
    if (e.key === 'Escape' || e.key === 'Esc') { e.preventDefault(); close(true); return; }
    if (e.key !== 'Tab') return;
    // keep Tab / Shift+Tab inside: [menu links..., hamburger button]
    var ring = links().concat([btn]);
    var i = ring.indexOf(document.activeElement);
    if (e.shiftKey && i <= 0) { e.preventDefault(); ring[ring.length - 1].focus(); }
    else if (!e.shiftKey && (i === -1 || i === ring.length - 1)) { e.preventDefault(); ring[0].focus(); }
  });

  // growing the window to desktop width, or coming back via the browser's back button
  window.addEventListener('resize', function () { if (isOpen && window.innerWidth > 860 && !nav.classList.contains('scrolled')) close(false); });
  window.addEventListener('pageshow', function (e) { if (e.persisted) close(false); });

  /* ---- scrolled (compact pill) state: also correct on page load / reload part-way down ---- */
  function onScroll() { nav.classList.toggle('scrolled', window.scrollY > 60); }
  window.addEventListener('scroll', onScroll, { passive: true });
  onScroll();

  /* ---- mark the current page ---- */
  var here = (location.pathname.split('/').pop() || 'index.html').replace(/\.html$/, '') || 'index';
  Array.prototype.forEach.call(document.querySelectorAll('#navbar .nav-links a, .mobile-menu a'), function (a) {
    var target = (a.getAttribute('href') || '').split('#')[0].replace(/\.html$/, '') || 'index';
    if (target === here && !a.getAttribute('href').includes('#')) a.setAttribute('aria-current', 'page');
  });

  // keep old inline onclick="closeMobile()" / openMobile() calls working if any remain
  window.closeMobile = function () { close(false); };
  window.openMobile = open;
})();
