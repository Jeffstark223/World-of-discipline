'use strict';
/**
 * MANUAL PAYMENT VERIFICATION  (needs migration 003)
 * --------------------------------------------------
 * A participant pays outside the website and submits their transaction reference. An authorised Secretariat member (permission
 * "payment_verification", or the Lead) or an administrator checks it against the church's real account and marks it
 * VERIFIED or REJECTED. Nothing else can confirm a manual payment: the participant's submission never does.
 *
 * Every action:
 *   - locks the payment row, so two people (or a double click) cannot both act on it,
 *   - only moves a payment that is genuinely awaiting verification (pending -> successful | failed),
 *   - records WHO did it and WHEN on the payment itself,
 *   - writes its audit entry in the SAME transaction (a verified payment can never exist without its audit record).
 *
 * When an automatic payment provider is connected later, this module is simply not used for those payments; the queue, receipts
 * and lookup page keep working because they only read the same registration/payment records.
 */
const express = require('express');
const db = require('../../db');
const { HttpError, like, cleanStr } = require('../../lib');
const { pageParams } = require('../util');
const pay = require('./../payments/service');
const { auditTx, mirrorToAdminLog } = require('../audit');
const receipts = require('./receipts');

const REG_PAYMENT = 'REG-[A-Z0-9]{12}';
const money = (m) => 'GHS ' + (m / 100).toFixed(2);

const FILTERS = {
  awaiting: `p.status = 'pending' AND r.status <> 'cancelled'`,
  rejected: `p.status = 'failed' AND p.failure_reason = 'rejected'`,
  verified: `p.status = 'successful'`,
  all: 'TRUE',
};

const COLS = `p.id, p.reference AS payment_reference, p.status AS payment_status, p.failure_reason, p.amount_minor, p.currency,
  p.transaction_reference, p.reference_submitted_at, p.created_at AS payment_created_at, p.reviewed_at, p.reviewed_by_type, p.reviewed_by_name, p.review_note, p.verified_at,
  r.id AS registration_id, r.reference AS registration_reference, r.participant_name, r.participant_phone, r.participant_email, r.status AS registration_status,
  r.registered_at, g.name AS programme_name,
  (CASE WHEN p.transaction_reference <> '' THEN (SELECT COUNT(*)::int FROM registration_payments o WHERE o.id <> p.id AND upper(o.transaction_reference) = upper(p.transaction_reference)) ELSE 0 END) AS duplicate_reference_count`;
const FROM = `FROM registration_payments p JOIN reg_registrations r ON r.id = p.registration_id JOIN reg_programmes g ON g.id = r.programme_id`;

async function counts() {
  const r = await db.get(`SELECT
      COUNT(*) FILTER (WHERE ${FILTERS.awaiting})::int AS awaiting,
      COUNT(*) FILTER (WHERE ${FILTERS.awaiting} AND p.transaction_reference = '')::int AS awaiting_no_reference,
      COUNT(*) FILTER (WHERE ${FILTERS.rejected})::int AS rejected,
      COUNT(*) FILTER (WHERE ${FILTERS.verified})::int AS verified
    ${FROM} WHERE p.provider = 'manual'`);
  return r;
}

async function queue(q) {
  const status = FILTERS[q.status] ? String(q.status) : 'awaiting';
  const where = [`p.provider = 'manual'`, FILTERS[status]]; const params = []; const add = (v) => { params.push(v); return '$' + params.length; };
  const programmeId = parseInt(q.programme_id, 10); if (programmeId > 0) where.push(`r.programme_id = ${add(programmeId)}`);
  const s = String(q.q || '').trim().slice(0, 100);
  if (s) { const k = add(like(s)); where.push(`(r.participant_name ILIKE ${k} ESCAPE '\\' OR r.participant_phone ILIKE ${k} ESCAPE '\\' OR r.reference ILIKE ${k} ESCAPE '\\' OR p.transaction_reference ILIKE ${k} ESCAPE '\\' OR p.reference ILIKE ${k} ESCAPE '\\')`); }
  const W = 'WHERE ' + where.join(' AND ');
  const { limit, page } = pageParams(q, 25);
  const total = (await db.get(`SELECT COUNT(*)::int AS c ${FROM} ${W}`, params)).c;
  // awaiting: oldest first (first come, first served); everything else: most recent first
  const order = status === 'awaiting' ? 'COALESCE(p.reference_submitted_at, p.created_at) ASC, p.id ASC' : 'COALESCE(p.reviewed_at, p.created_at) DESC, p.id DESC';
  const items = await db.all(`SELECT ${COLS} ${FROM} ${W} ORDER BY ${order} LIMIT ${add(limit)} OFFSET ${add((page - 1) * limit)}`, params);
  return { items, total, page, pages: Math.max(1, Math.ceil(total / limit)), limit, status };
}

async function detail(paymentReference) {
  const p = await db.get(`SELECT ${COLS} ${FROM} WHERE p.reference = $1 AND p.provider = 'manual'`, [paymentReference]);
  if (!p) throw new HttpError(404, 'Payment not found.');
  const [answers, attempts, same, history] = await Promise.all([
    db.all('SELECT field_label, field_type, value FROM reg_answers WHERE registration_id = $1 ORDER BY id', [p.registration_id]),
    db.all(`SELECT reference, status, failure_reason, amount_minor, transaction_reference, reference_submitted_at, reviewed_at, reviewed_by_name, review_note, created_at
            FROM registration_payments WHERE registration_id = $1 ORDER BY id`, [p.registration_id]),
    p.transaction_reference ? db.all(`SELECT o.reference AS payment_reference, o.status, r.reference AS registration_reference, r.participant_name, g.name AS programme_name
            FROM registration_payments o JOIN reg_registrations r ON r.id = o.registration_id JOIN reg_programmes g ON g.id = r.programme_id
            WHERE o.id <> $1 AND upper(o.transaction_reference) = upper($2) ORDER BY o.id LIMIT 10`, [p.id, p.transaction_reference]) : [],
    db.all(`SELECT actor_type, actor_name, action, details, created_at FROM ext_audit_log WHERE resource = 'registration_payments' AND resource_id = $1 ORDER BY id`, [paymentReference]),
  ]);
  return { ...p, answers, attempts, same_reference: same, history };
}

/** Marks a manual payment as received and checked: the registration and its receipt become "PAYMENT CONFIRMED – REGISTRATION SUCCESSFUL". */
async function verify(paymentReference, actor, req, { note = '', transactionReference = '', allowNoReference = false } = {}) {
  note = cleanStr(note, 300);
  const def = pay.kindOf('registration');
  const out = await db.tx(async (t) => {
    const p = await t.get('SELECT * FROM registration_payments WHERE reference = $1 FOR UPDATE', [paymentReference]);
    if (!p) throw new HttpError(404, 'Payment not found.');
    if (p.provider !== 'manual') throw new HttpError(400, 'Only manual payments are verified by hand. Other payments are confirmed automatically by their provider.');
    if (p.status === 'successful') return { payment: p, changed: false };
    if (p.status !== 'pending') throw new HttpError(409, 'This payment is not awaiting verification (it was rejected or cancelled). The participant must submit their payment again first.');
    const reg = await t.get('SELECT * FROM reg_registrations WHERE id = $1 FOR UPDATE', [p.registration_id]);
    if (reg.status === 'cancelled') throw new HttpError(409, 'This registration has been cancelled. Reinstate it before verifying the payment.');

    let txn = p.transaction_reference;
    if (!txn && transactionReference) txn = receipts.cleanTransactionReference(transactionReference); // the verifier may record the reference they saw on the account statement
    if (!txn && !allowNoReference) throw new HttpError(409, 'The participant has not submitted a transaction reference yet. Ask them to add it, or enter the reference you found on the account statement.');
    if (txn && txn !== p.transaction_reference) await t.run('UPDATE registration_payments SET transaction_reference = $1, reference_submitted_at = COALESCE(reference_submitted_at, now()) WHERE id = $2', [txn, p.id]);

    const result = await pay.settleTx(t, def, paymentReference, {
      status: 'successful', amountMinor: p.amount_minor, currency: p.currency, providerReference: String(txn || '').slice(0, 80), method: 'manual',
      raw: { verified_by: actor.name, verified_by_type: actor.type, note },
    }, {
      after: (tx, row) => tx.run(`UPDATE registration_payments SET reviewed_by_type = $1, reviewed_by_id = $2, reviewed_by_name = $3, reviewed_at = now(), review_note = $4 WHERE id = $5`,
        [actor.type, actor.id || null, String(actor.name || '').slice(0, 200), note, row.id]),
    });
    if (result.changed) {
      await auditTx(t, req, actor, 'Verified registration payment', 'registration_payments', paymentReference,
        `${reg.reference} ${reg.participant_name}; ${money(p.amount_minor)}; txn ref ${txn || '-'}${note ? '; note: ' + note : ''}`);
    }
    return result;
  });
  if (out.changed) await mirrorToAdminLog(req, actor, 'Verified registration payment', 'registration_payments', paymentReference, `${money(out.payment.amount_minor)}`);
  return { ...out, receipt_number: out.payment.receipt_number };
}

/** Marks a manual payment as NOT found / not matching. The registration stays unconfirmed and the participant is told it needs attention. */
async function reject(paymentReference, actor, req, { reason = '' } = {}) {
  reason = cleanStr(reason, 300);
  if (reason.length < 3) throw new HttpError(400, 'Write a short reason. The participant will see it, so they know what to fix.', { reason: 'Required' });
  const def = pay.kindOf('registration');
  const out = await db.tx(async (t) => {
    const p = await t.get('SELECT * FROM registration_payments WHERE reference = $1 FOR UPDATE', [paymentReference]);
    if (!p) throw new HttpError(404, 'Payment not found.');
    if (p.provider !== 'manual') throw new HttpError(400, 'Only manual payments are rejected by hand.');
    if (p.status === 'successful') throw new HttpError(409, 'This payment has already been verified, so it cannot be rejected here.');
    if (p.status !== 'pending') throw new HttpError(409, 'This payment is not awaiting verification.');
    const reg = await t.get('SELECT * FROM reg_registrations WHERE id = $1 FOR UPDATE', [p.registration_id]);
    const row = await t.get(`UPDATE registration_payments SET status = 'failed', failure_reason = 'rejected', review_note = $1, reviewed_by_type = $2, reviewed_by_id = $3, reviewed_by_name = $4,
        reviewed_at = now(), updated_at = now() WHERE id = $5 RETURNING *`, [reason, actor.type, actor.id || null, String(actor.name || '').slice(0, 200), p.id]);
    await def.onFailure(t, row, 'failed'); // registration payment status -> "failed" (needs attention); the registration itself stays unconfirmed
    await auditTx(t, req, actor, 'Rejected registration payment', 'registration_payments', paymentReference,
      `${reg.reference} ${reg.participant_name}; ${money(p.amount_minor)}; txn ref ${p.transaction_reference || '-'}; reason: ${reason}`);
    return { payment: row, changed: true };
  });
  await mirrorToAdminLog(req, actor, 'Rejected registration payment', 'registration_payments', paymentReference, reason);
  return out;
}

/**
 * ctx = { guard: [middleware...], actor: (req) => {type,id,name} }
 * Mounted twice: for administrators (their normal login) and for the Secretariat (only staff holding "payment_verification", or the Lead).
 */
function verificationRouter(ctx) {
  const r = express.Router();
  r.use(...ctx.guard);
  r.get('/summary', async (req, res) => res.json(await counts()));
  r.get('/queue', async (req, res) => res.json({ ...(await queue(req.query)), counts: await counts() }));
  r.get(`/:reference(${REG_PAYMENT})`, async (req, res) => res.json(await detail(req.params.reference)));
  r.post(`/:reference(${REG_PAYMENT})/verify`, async (req, res) => {
    const b = req.body || {};
    const out = await verify(req.params.reference, ctx.actor(req), req, { note: b.note, transactionReference: b.transaction_reference });
    res.json({ ok: true, changed: out.changed, status: out.payment.status, receipt_number: out.receipt_number });
  });
  r.post(`/:reference(${REG_PAYMENT})/reject`, async (req, res) => {
    const out = await reject(req.params.reference, ctx.actor(req), req, { reason: (req.body || {}).reason });
    res.json({ ok: true, status: out.payment.status });
  });
  return r;
}

module.exports = { verificationRouter, verify, reject, queue, detail, counts };
