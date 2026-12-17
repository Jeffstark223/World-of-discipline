'use strict';
/**
 * Safety net for the live site: if this code is deployed BEFORE migration 002 has been run, the existing
 * website and admin dashboard keep working, and only the new features answer with a clear "not set up yet".
 */
const db = require('../db');
let ready = false; let lastCheck = 0;

async function check() {
  const r = await db.get(`SELECT to_regclass('sec_users') a, to_regclass('reg_programmes') b, to_regclass('books') c,
                                 to_regclass('payment_settings') d, to_regclass('ext_audit_log') e`);
  ready = !!(r && r.a && r.b && r.c && r.d && r.e);
  lastCheck = Date.now();
  return ready;
}
async function isReady() {
  if (ready) return true;
  if (Date.now() - lastCheck < 10000) return false; // re-check (at most) every 10 s, so no restart is needed after running the SQL
  try { return await check(); } catch { return false; }
}
async function requireReady(req, res, next) {
  if (await isReady()) return next();
  res.status(503).json({ error: 'This feature is not set up yet: the database migration 002 has not been applied. See docs/SECRETARIAT_BOOKSHOP_GUIDE.md.' });
}

/**
 * Migration 003 (manual payment verification, registration receipts, Check My Registration) is a separate, later step.
 * Until it is applied, registration and payment behave exactly as before 003 existed and only the new 003 features answer
 * with a clear "not set up yet" message. This is what makes it safe to deploy the code before running the SQL.
 */
let ready3 = false; let last3 = 0;
async function isReady003() {
  if (ready3) return true;
  if (Date.now() - last3 < 10000) return false;
  last3 = Date.now();
  try {
    const r = await db.get(`SELECT to_regclass('reg_lookup_attempts') a, to_regclass('reg_registrations') b`);
    const c = r && r.a && r.b ? await db.get(`SELECT 1 AS x FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = 'registration_payments' AND column_name = 'transaction_reference'`) : null;
    ready3 = !!c;
  } catch { ready3 = false; }
  return ready3;
}
async function requireReady003(req, res, next) {
  if (await isReady003()) return next();
  res.status(503).json({ error: 'This feature is not set up yet: database migration 003 has not been applied. See docs/PAYMENT_VERIFICATION_GUIDE.md.' });
}


/* Migration 004 enables the digital-only Bookshop. Existing registrations and other extensions remain available if it is pending. */
let ready4 = false; let last4 = 0;
async function isReady004() {
  if (ready4) return true;
  if (Date.now() - last4 < 10000) return false;
  last4 = Date.now();
  try {
    const r = await db.get(`SELECT to_regclass('book_access_codes') AS a`);
    const c = await db.get(`SELECT 1 AS x FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = 'books' AND column_name = 'pdf_storage_key'`);
    const o = await db.get(`SELECT 1 AS x FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = 'book_orders' AND column_name = 'fulfilment'`);
    ready4 = !!(r && r.a && c && o);
  } catch { ready4 = false; }
  return ready4;
}
async function requireReady004(req, res, next) {
  if (await isReady004()) return next();
  res.status(503).json({ error: 'The digital Bookshop is not set up yet: database migration 004 has not been applied. See docs/DIGITAL_BOOKSHOP_GUIDE.md.' });
}

/* Migration 005 adds persistent failed-attempt protection to the digital book reader. */
let ready5 = false; let last5 = 0;
async function isReady005() {
  if (ready5) return true;
  if (Date.now() - last5 < 10000) return false;
  last5 = Date.now();
  try {
    const r = await db.get(`SELECT to_regclass('book_lookup_attempts') AS a`);
    ready5 = !!(r && r.a);
  } catch { ready5 = false; }
  return ready5;
}
async function requireReady005(req, res, next) {
  if (await isReady005()) return next();
  res.status(503).json({ error: 'The secure book reader is not set up yet: database migration 005 has not been applied.' });
}

module.exports = { check, isReady, requireReady, isReady003, requireReady003, isReady004, requireReady004, isReady005, requireReady005 };
