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
module.exports = { check, isReady, requireReady };
