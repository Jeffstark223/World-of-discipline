'use strict';
const express = require('express');
const db = require('../../db');
const { HttpError, like, toId, cleanStr } = require('../../lib');
const { baseUrl, pageParams } = require('../util');
const { sendCSV } = require('../csv');
const { submitLimiter, lookupLimiter } = require('../limits');
const svc = require('./service');
const guard = require('../guard');
const receipts = require('./receipts');

const idOr404 = (v, what = 'Item') => { const id = toId(v); if (!id) throw new HttpError(404, `${what} not found.`); return id; };
const cell = (v) => (Array.isArray(v) ? v.join('; ') : v === null || v === undefined ? '' : String(v));

/**
 * ctx = {
 *   guard:   [middleware...]   who may use this router (admin session, or Secretariat staff with the "registrations" permission)
 *   actor:   (req) => { type, id, name }
 *   isAdmin: (req) => boolean   admins may additionally delete programmes and waive payments
 *   audit:   (req, action, resource, id, details) => Promise
 * }
 * The SAME router is mounted for administrators and for the Secretariat, so both always see the same records.
 */
function managerRouter(ctx) {
  const r = express.Router();
  r.use(...ctx.guard);

  const withUrl = (p) => ({ ...p, public_path: `/register/${p.slug}` });

  /* ---------- programmes ---------- */
  r.get('/programmes', async (req, res) => {
    const where = []; const params = []; const add = (v) => { params.push(v); return '$' + params.length; };
    if (req.query.status && svc.STATUSES.includes(String(req.query.status))) where.push(`p.status = ${add(String(req.query.status))}`);
    const q = String(req.query.q || '').trim().slice(0, 100);
    if (q) { const k = add(like(q)); where.push(`(p.name ILIKE ${k} ESCAPE '\\' OR p.category ILIKE ${k} ESCAPE '\\')`); }
    const W = where.length ? 'WHERE ' + where.join(' AND ') : '';
    const { limit, page } = pageParams(req.query, 50);
    const total = (await db.get(`SELECT COUNT(*)::int AS c FROM reg_programmes p ${W}`, params)).c;
    const items = await db.all(`SELECT p.*,
        (SELECT COUNT(*)::int FROM reg_registrations x WHERE x.programme_id = p.id AND x.status <> 'cancelled') AS registrations,
        (SELECT COUNT(*)::int FROM reg_registrations x WHERE x.programme_id = p.id AND x.status = 'confirmed') AS confirmed,
        (SELECT COUNT(*)::int FROM reg_registrations x WHERE x.programme_id = p.id AND x.payment_status = 'paid') AS paid,
        (SELECT COALESCE(SUM(pp.amount_minor),0)::int FROM registration_payments pp JOIN reg_registrations x ON x.id = pp.registration_id WHERE x.programme_id = p.id AND pp.status = 'successful') AS revenue_minor
      FROM reg_programmes p ${W} ORDER BY p.created_at DESC, p.id DESC LIMIT ${add(limit)} OFFSET ${add((page - 1) * limit)}`, params);
    res.json({ items: items.map(withUrl), total, page, pages: Math.max(1, Math.ceil(total / limit)), limit });
  });

  r.post('/programmes', async (req, res) => {
    const row = await svc.createProgramme(req.body, ctx.actor(req));
    await ctx.audit(req, 'Created registration programme', 'reg_programmes', row.id, row.name);
    res.status(201).json(withUrl(row));
  });

  r.get('/programmes/:id', async (req, res) => {
    const id = idOr404(req.params.id, 'Programme');
    const p = await db.get('SELECT * FROM reg_programmes WHERE id = $1', [id]);
    if (!p) throw new HttpError(404, 'Programme not found.');
    res.json({ ...withUrl(p), fields: await svc.activeFields(id), impact: await svc.impactOf(id) });
  });

  r.put('/programmes/:id', async (req, res) => {
    const id = idOr404(req.params.id, 'Programme');
    const out = await svc.updateProgramme(id, req.body, ctx.actor(req));
    if (out.needsConfirmation) return res.status(409).json({ error: out.message, needs_confirmation: true, impact: out.impact });
    await ctx.audit(req, out.payment_changed ? 'Changed registration payment settings' : 'Edited registration programme', 'reg_programmes', id,
      `${out.programme.name}${out.payment_changed ? ` -> ${out.programme.payment_mode}${out.programme.payment_mode === 'paid' ? ' GHS ' + (out.programme.fee_minor / 100).toFixed(2) : ''}` : ''}`);
    res.json(withUrl(out.programme));
  });

  r.post('/programmes/:id/status', async (req, res) => {
    const id = idOr404(req.params.id, 'Programme');
    const row = await svc.setStatus(id, String(req.body && req.body.status || ''));
    await ctx.audit(req, `Set registration programme to ${row.status}`, 'reg_programmes', id, row.name);
    res.json(withUrl(row));
  });

  r.delete('/programmes/:id', async (req, res) => {
    if (!ctx.isAdmin(req)) throw new HttpError(403, 'Only an administrator can delete a programme. You can unpublish or close it instead.');
    const row = await svc.deleteProgramme(idOr404(req.params.id, 'Programme'));
    await ctx.audit(req, 'Deleted registration programme', 'reg_programmes', row.id, row.name);
    res.json({ ok: true });
  });

  /* ---------- form builder ---------- */
  r.post('/programmes/:id/fields', async (req, res) => {
    const id = idOr404(req.params.id, 'Programme');
    const f = await svc.addField(id, req.body);
    await ctx.audit(req, 'Added registration question', 'reg_fields', f.id, f.label);
    res.status(201).json(f);
  });
  r.post('/programmes/:id/fields/reorder', async (req, res) => {
    const id = idOr404(req.params.id, 'Programme');
    const ids = Array.isArray(req.body && req.body.ids) ? req.body.ids.map(toId) : [];
    if (!ids.length || ids.some((n) => n === null)) throw new HttpError(400, 'Nothing to reorder.');
    await svc.reorderFields(id, ids);
    await ctx.audit(req, 'Reordered registration questions', 'reg_programmes', id, `${ids.length} questions`);
    res.json({ ok: true });
  });
  r.put('/fields/:fid', async (req, res) => {
    const f = await svc.updateField(idOr404(req.params.fid, 'Question'), req.body);
    await ctx.audit(req, 'Edited registration question', 'reg_fields', f.id, f.label);
    res.json(f);
  });
  r.delete('/fields/:fid', async (req, res) => {
    const out = await svc.deleteField(idOr404(req.params.fid, 'Question'));
    await ctx.audit(req, out.archived ? 'Archived registration question (it has answers)' : 'Deleted registration question', 'reg_fields', out.field.id, out.field.label);
    res.json({ ok: true, archived: out.archived, answers: out.answers });
  });

  /* ---------- participants ---------- */
  function regFilter(q) {
    const where = []; const params = []; const add = (v) => { params.push(v); return '$' + params.length; };
    const pid = toId(q.programme_id); if (q.programme_id && !pid) where.push('FALSE'); else if (pid) where.push(`r.programme_id = ${add(pid)}`);
    if (q.status && ['pending_payment', 'confirmed', 'cancelled'].includes(String(q.status))) where.push(`r.status = ${add(String(q.status))}`);
    if (q.payment_status && ['not_required', 'pending', 'paid', 'failed', 'cancelled', 'waived', 'refunded'].includes(String(q.payment_status))) where.push(`r.payment_status = ${add(String(q.payment_status))}`);
    const s = String(q.q || '').trim().slice(0, 100);
    if (s) { const k = add(like(s)); where.push(`(r.participant_name ILIKE ${k} ESCAPE '\\' OR r.participant_email ILIKE ${k} ESCAPE '\\' OR r.participant_phone ILIKE ${k} ESCAPE '\\' OR r.reference ILIKE ${k} ESCAPE '\\')`); }
    return { W: where.length ? 'WHERE ' + where.join(' AND ') : '', params, add };
  }

  r.get('/registrations', async (req, res) => {
    const { W, params, add } = regFilter(req.query);
    const { limit, page } = pageParams(req.query, 20);
    const total = (await db.get(`SELECT COUNT(*)::int AS c FROM reg_registrations r ${W}`, params)).c;
    const items = await db.all(`SELECT r.id, r.programme_id, p.name AS programme_name, r.reference, r.status, r.payment_status, r.fee_minor, r.participant_name, r.participant_email, r.participant_phone, r.registered_at
      FROM reg_registrations r JOIN reg_programmes p ON p.id = r.programme_id ${W} ORDER BY r.registered_at DESC, r.id DESC LIMIT ${add(limit)} OFFSET ${add((page - 1) * limit)}`, params);
    res.json({ items, total, page, pages: Math.max(1, Math.ceil(total / limit)), limit });
  });

  r.get('/registrations/:id', async (req, res) => {
    const id = idOr404(req.params.id, 'Registration');
    const reg = await db.get(`SELECT r.*, p.name AS programme_name, p.slug FROM reg_registrations r JOIN reg_programmes p ON p.id = r.programme_id WHERE r.id = $1`, [id]);
    if (!reg) throw new HttpError(404, 'Registration not found.');
    const answers = await db.all(`SELECT a.id, a.field_label, a.field_type, a.value, (f.archived_at IS NOT NULL OR f.id IS NULL) AS removed
      FROM reg_answers a LEFT JOIN reg_fields f ON f.id = a.field_id WHERE a.registration_id = $1 ORDER BY COALESCE(f.display_order, 9999), a.id`, [id]);
    const v3 = await guard.isReady003(); // migration 003: transaction references, who verified, the participant's receipt
    const receipt = v3 ? await receipts.ensureReceipt(id) : null;
    const payments = (await db.all('SELECT * FROM registration_payments WHERE registration_id = $1 ORDER BY id', [id])).map((p) => ({
      reference: p.reference, amount_minor: p.amount_minor, currency: p.currency, status: p.status, provider: p.provider, method: p.method, failure_reason: p.failure_reason,
      receipt_number: p.receipt_number, verified_at: p.verified_at, created_at: p.created_at,
      ...(v3 ? { transaction_reference: p.transaction_reference, reference_submitted_at: p.reference_submitted_at, reviewed_by_name: p.reviewed_by_name, reviewed_at: p.reviewed_at, review_note: p.review_note } : {}),
      receipt_path: p.status === 'successful' ? `/receipt.html?kind=registration&ref=${encodeURIComponent(p.reference)}&t=${encodeURIComponent(p.access_token)}` : null,
      can_confirm_manually: ctx.isAdmin(req) && p.provider === 'manual' && p.status === 'pending',
    }));
    res.json({ ...reg, access_token: undefined, answers, payments, ...(receipt ? { receipt_number: receipt.receipt_number, participant_receipt_path: receipts.receiptPath(receipt) } : {}) });
  });

  r.post('/registrations/:id/action', async (req, res) => {
    const id = idOr404(req.params.id, 'Registration');
    const b = req.body || {}; const action = String(b.action || '');
    const reg = await db.get('SELECT * FROM reg_registrations WHERE id = $1', [id]);
    if (!reg) throw new HttpError(404, 'Registration not found.');
    const note = cleanStr(b.note, 500);
    let row; let label;
    if (action === 'cancel') {
      if (reg.status === 'cancelled') throw new HttpError(409, 'This registration is already cancelled.');
      row = await db.get(`UPDATE reg_registrations SET status = 'cancelled', cancelled_at = now(),
          payment_status = CASE WHEN payment_status IN ('pending','failed') THEN 'cancelled' ELSE payment_status END, updated_at = now() WHERE id = $1 RETURNING *`, [id]);
      label = 'Cancelled registration';
    } else if (action === 'reinstate') {
      if (reg.status !== 'cancelled') throw new HttpError(409, 'Only a cancelled registration can be reinstated.');
      const done = ['not_required', 'paid', 'waived'].includes(reg.payment_status);
      row = await db.get(`UPDATE reg_registrations SET status = $1, cancelled_at = NULL, payment_status = CASE WHEN $1 = 'pending_payment' THEN 'pending' ELSE payment_status END, updated_at = now() WHERE id = $2 RETURNING *`, [done ? 'confirmed' : 'pending_payment', id]);
      label = 'Reinstated registration';
    } else if (action === 'waive') {
      if (!ctx.isAdmin(req)) throw new HttpError(403, 'Only an administrator can waive a payment.');
      if (!['pending_payment'].includes(reg.status)) throw new HttpError(409, 'Only a registration that is awaiting payment can have its payment waived.');
      row = await db.get(`UPDATE reg_registrations SET status = 'confirmed', payment_status = 'waived', confirmed_at = COALESCE(confirmed_at, now()), updated_at = now() WHERE id = $1 RETURNING *`, [id]);
      label = 'Waived registration payment';
    } else if (action === 'note') {
      row = await db.get('UPDATE reg_registrations SET internal_notes = $1, updated_at = now() WHERE id = $2 RETURNING *', [note, id]);
      label = 'Edited registration note';
    } else throw new HttpError(400, 'Unknown action.');
    await ctx.audit(req, label, 'reg_registrations', id, `${reg.reference} ${reg.participant_name}${note && action !== 'note' ? ' - ' + note : ''}`);
    res.json(row);
  });

  /* ---------- export + statistics ---------- */
  r.get('/export.csv', async (req, res) => {
    const { W, params } = regFilter(req.query);
    const rows = await db.all(`SELECT r.*, p.name AS programme_name FROM reg_registrations r JOIN reg_programmes p ON p.id = r.programme_id ${W} ORDER BY r.registered_at, r.id LIMIT 20000`, params);
    const columns = [
      { label: 'Reference', get: (x) => x.reference }, { label: 'Programme', get: (x) => x.programme_name }, { label: 'Registered at (UTC)', get: (x) => x.registered_at },
      { label: 'Status', get: (x) => x.status }, { label: 'Payment status', get: (x) => x.payment_status }, { label: 'Fee (GHS)', get: (x) => (x.fee_minor / 100).toFixed(2) },
      { label: 'Name', get: (x) => x.participant_name }, { label: 'Email', get: (x) => x.participant_email }, { label: 'Phone', get: (x) => x.participant_phone },
    ];
    const pid = toId(req.query.programme_id);
    if (pid && rows.length) { // one column per question when a single programme is exported
      const fields = await db.all('SELECT id, label FROM reg_fields WHERE programme_id = $1 ORDER BY archived_at NULLS FIRST, display_order, id', [pid]);
      const answers = await db.all(`SELECT a.registration_id, a.field_id, a.value FROM reg_answers a JOIN reg_registrations r ON r.id = a.registration_id WHERE r.programme_id = $1`, [pid]);
      const map = new Map(answers.map((a) => [`${a.registration_id}:${a.field_id}`, a.value]));
      for (const f of fields) columns.push({ label: f.label, get: (x) => cell(map.get(`${x.id}:${f.id}`)) });
    }
    await ctx.audit(req, 'Exported registrations', 'reg_registrations', pid || '', `${rows.length} rows`);
    sendCSV(res, `registrations-${new Date().toISOString().slice(0, 10)}.csv`, columns, rows);
  });

  r.get('/stats', async (req, res) => {
    const t = await db.get(`SELECT
        (SELECT COUNT(*)::int FROM reg_programmes) AS programmes,
        (SELECT COUNT(*)::int FROM reg_programmes WHERE status = 'published') AS open_programmes,
        (SELECT COUNT(*)::int FROM reg_registrations WHERE status <> 'cancelled') AS registrations,
        (SELECT COUNT(*)::int FROM reg_registrations WHERE status = 'confirmed') AS confirmed,
        (SELECT COUNT(*)::int FROM reg_registrations WHERE status = 'pending_payment') AS awaiting_payment,
        (SELECT COUNT(*)::int FROM reg_registrations WHERE payment_status = 'paid') AS paid,
        (SELECT COALESCE(SUM(amount_minor),0)::int FROM registration_payments WHERE status = 'successful') AS revenue_minor`);
    res.json(t);
  });

  return r;
}

/* ================= PUBLIC: generated registration pages ================= */
const pub = express.Router();
pub.get('/', async (req, res) => res.json(await svc.publicProgrammes()));
pub.get('/:slug', lookupLimiter, async (req, res) => res.json(await svc.publicProgramme(req.params.slug)));
pub.post('/:slug/submit', submitLimiter, async (req, res) => {
  const out = await svc.submit(req.params.slug, req.body, { baseUrl: baseUrl(req) });
  res.status(out.duplicate ? 200 : 201).json(out);
});

module.exports = { managerRouter, pub };
