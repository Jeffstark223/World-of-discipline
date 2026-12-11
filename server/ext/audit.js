'use strict';
/**
 * Audit trail for the new modules (table ext_audit_log).
 * Admin actions are ALSO written to the existing admin "Activity log", so administrators still see
 * everything in the place they already look.
 */
const db = require('../db');
const { clientIp, logActivity } = require('../middleware');

async function audit(req, actor, action, resource = '', resourceId = '', details = '') {
  try {
    await db.run(`INSERT INTO ext_audit_log (actor_type, actor_id, actor_name, action, resource, resource_id, details, ip)
                  VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
    [actor.type, actor.id || null, String(actor.name || '').slice(0, 200), action, resource, String(resourceId ?? ''), String(details).slice(0, 500), clientIp(req)]);
  } catch (e) { console.error('[audit] could not record "' + action + '":', e.message); }
  if (actor.type === 'admin') await logActivity(req, action, resource, resourceId, details);
}
/**
 * Same record as audit(), but written INSIDE the caller's transaction, so a financial change and its audit entry are saved
 * together or not at all (a verified payment can never exist without its audit record).
 */
async function auditTx(t, req, actor, action, resource = '', resourceId = '', details = '') {
  await t.run(`INSERT INTO ext_audit_log (actor_type, actor_id, actor_name, action, resource, resource_id, details, ip)
              VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
  [actor.type, actor.id || null, String(actor.name || '').slice(0, 200), action, resource, String(resourceId ?? ''), String(details).slice(0, 500), clientIp(req)]);
}
/** After commit: administrators' actions are also shown in the existing admin "Activity log". */
async function mirrorToAdminLog(req, actor, action, resource = '', resourceId = '', details = '') {
  if (actor.type === 'admin') await logActivity(req, action, resource, resourceId, details);
}
const adminActor = (req) => ({ type: 'admin', id: req.admin && req.admin.id, name: req.admin && req.admin.name });
const staffActor = (req) => ({ type: 'secretariat', id: req.staff && req.staff.id, name: req.staff && req.staff.name });
const publicActor = (name = '') => ({ type: 'public', id: null, name });
const systemActor = () => ({ type: 'system', id: null, name: 'system' });

module.exports = { audit, auditTx, mirrorToAdminLog, adminActor, staffActor, publicActor, systemActor };
