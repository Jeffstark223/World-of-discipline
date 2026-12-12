'use strict';
/**
 * Mounts the Secretariat / Registrations / Bookshop / Payments modules onto the existing app.
 * Everything here is additive: it adds routes, and does nothing to the existing ones.
 */
const express = require('express');
const path = require('path');
const { config } = require('../config');
const { requireAuth } = require('../middleware');
const guard = require('./guard');
const { audit, adminActor, staffActor } = require('./audit');

function mountApi(api) {
  const regs = require('./registrations/routes');
  const shop = require('./bookshop/routes');
  const pays = require('./payments/routes');
  const sec = require('./secretariat/auth');
  const myreg = require('./registrations/my-registration');
  const verification = require('./registrations/verification');

  // ----- public (no login): generated registration pages, bookshop, payment status/receipts, provider webhooks
  api.use('/public/registrations', guard.requireReady, regs.pub);
  api.use('/bookshop', guard.requireReady, guard.requireReady004, shop.pub);
  api.use('/payments', guard.requireReady, pays.pub);
  // Check My Registration + receipt page + transaction reference (migration 003)
  api.use('/my-registration', guard.requireReady, guard.requireReady003, myreg.pub);

  // ----- existing administrator dashboard: the two new tabs (same admin login + session as before)
  api.use('/manage/registrations', guard.requireReady, regs.managerRouter({
    guard: [requireAuth], actor: adminActor, isAdmin: () => true,
    audit: (req, action, resource, id, details) => audit(req, adminActor(req), action, resource, id, details),
  }));
  api.use('/manage/bookshop', guard.requireReady, guard.requireReady004, shop.admin);
  api.use('/manage/payments', guard.requireReady, pays.admin);
  // payment verification for administrators (they keep full oversight; same logic and audit trail as the Secretariat's)
  api.use('/manage/payment-verification', guard.requireReady, guard.requireReady003, verification.verificationRouter({ guard: [requireAuth], actor: adminActor }));

  // ----- Secretariat workspace: separate login, separate cookie
  const s = express.Router();
  s.use(guard.requireReady);
  s.use(sec.loadStaff);
  s.use(sec.router);
  s.use(require('./secretariat/resources').router);
  s.use(require('./secretariat/files').router);
  s.use('/dashboard', require('./secretariat/dashboard').router);
  s.use('/registrations', regs.managerRouter({
    guard: [sec.requireStaff('registrations')], actor: staffActor, isAdmin: () => false,
    audit: (req, action, resource, id, details) => audit(req, staffActor(req), action, resource, id, details),
  }));
  // only staff the Lead has given the "Verify registration payments" permission (the Lead always has it)
  s.use('/payment-verification', guard.requireReady003, verification.verificationRouter({ guard: [sec.requireStaff('payment_verification')], actor: staffActor }));
  api.use('/sec', s);
}

/** Page routes that are not plain files. Must be registered BEFORE express.static. */
function mountPages(app) {
  const file = (name) => (req, res) => res.sendFile(path.join(config.ROOT, 'public', name));
  // a registration page lives at /register/<slug> (generated from the programme the Secretariat/admin created)
  app.get('/register/:slug', (req, res, next) => (/^[a-z0-9-]{1,80}$/.test(req.params.slug) ? file('register.html')(req, res) : next()));
  // the payment simulator page exists only in test mode
  if (!config.paymentTestMode) {
    app.get('/pay-test', (req, res) => res.status(404).type('text').send('Not found'));
    app.get('/pay-test.html', (req, res) => res.status(404).type('text').send('Not found'));
  }
}

let timers = [];
function startJobs() {
  const shop = require('./bookshop/service');
  const sec = require('./secretariat/auth');
  const tick = async () => { if (await guard.isReady()) { try { await shop.releaseExpired(); await sec.purgeSessions(); if (await guard.isReady003()) await require('./registrations/receipts').purgeLookupAttempts(); } catch (e) { console.error('[jobs]', e.message); } } };
  timers.push(setInterval(tick, 60 * 1000).unref());
}

module.exports = { mountApi, mountPages, startJobs, guard };
