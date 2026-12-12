'use strict';
/**
 * PAYMENT CORE: provider-independent. Registrations and Bookshop each register a "kind" (their own transaction
 * table, success/failure effects and receipt content). The rules below are enforced in ONE place for both:
 *
 *   - A payment is only ever confirmed by settle(), and settle() is only fed by a SERVER-SIDE verification
 *     result from the provider (or an administrator's recorded manual confirmation). Browser messages are ignored.
 *   - The amount AND currency the provider reports must equal what we asked for, else the payment is flagged, not confirmed.
 *   - settle() locks the payment row, so a webhook and a return-page check arriving together cannot both confirm;
 *     a second confirmation is a harmless no-op (idempotent).
 *   - At most one successful payment per registration/order (unique index in the database).
 */
const db = require('../../db');
const registry = require('./registry');
const { getSettings, paymentDetails } = require('./settings');
const { HttpError } = require('../../lib');
const { randomCode, token, sameToken } = require('../util');
const { audit, systemActor } = require('../audit');

const kinds = {};
const registerKind = (name, def) => { kinds[name] = def; };
const kindOf = (name) => { const d = kinds[name]; if (!d) throw new HttpError(400, 'Unknown payment type.'); return d; };
const kindFromReference = (ref) => (/^REG-/.test(ref) ? 'registration' : /^BKS-/.test(ref) ? 'bookshop' : null);
const TABLES = { registration: 'registration_payments', bookshop: 'bookshop_payments' };

/** The provider currently switched on in Payment settings (or null). */
async function activeProvider() {
  const settings = await getSettings();
  if (settings.provider === 'none' || settings.enabled !== '1') return { provider: null, settings };
  const provider = registry.get(settings.provider);
  if (!provider || !provider.isConfigured(settings)) return { provider: null, settings };
  return { provider, settings };
}
const paymentsAvailable = async () => !!(await activeProvider()).provider;

/** Inserts a pending payment. Call INSIDE the transaction that creates the registration/order. */
async function createPayment(kind, t, { subjectId, amountMinor, providerId }) {
  const def = kindOf(kind);
  if (!Number.isInteger(amountMinor) || amountMinor <= 0) throw new HttpError(400, 'Invalid payment amount.');
  return t.get(`INSERT INTO ${def.table} (reference, ${def.fk}, amount_minor, currency, provider, access_token)
                VALUES ($1,$2,$3,'GHS',$4,$5) RETURNING *`,
  [`${def.prefix}-${randomCode(12)}`, subjectId, amountMinor, providerId, token()]);
}

/** Starts the payment with the provider (outside any transaction). */
async function initiate(kind, payment, { payer = {}, description = '', baseUrl }) {
  const { provider, settings } = await activeProvider();
  if (!provider || provider.id !== payment.provider) throw new HttpError(503, 'Online payment is not available right now.');
  const returnUrl = `${baseUrl}/payment-status.html?kind=${kind}&ref=${encodeURIComponent(payment.reference)}&t=${encodeURIComponent(payment.access_token)}`;
  const webhookUrl = `${baseUrl}/api/payments/webhook/${provider.id}`;
  let r;
  try {
    r = await provider.initiate({ reference: payment.reference, amountMinor: payment.amount_minor, currency: payment.currency, description, payer, returnUrl, webhookUrl, baseUrl, settings });
  } catch (e) {
    console.error('[payments] initiate failed:', e.message);
    await db.run(`UPDATE ${TABLES[kind]} SET status = 'failed', failure_reason = 'initiation_failed', updated_at = now() WHERE id = $1 AND status = 'pending'`, [payment.id]);
    throw new HttpError(502, 'We could not start the payment. Please try again in a moment.');
  }
  if (r.providerReference) await db.run(`UPDATE ${TABLES[kind]} SET provider_reference = $1, updated_at = now() WHERE id = $2`, [r.providerReference, payment.id]);
  return { ...r, returnUrl };
}

/** Finds a payment by reference + its secret access token (what the customer's link carries). */
async function findByToken(kind, reference, tok) {
  const def = kindOf(kind);
  const p = await db.get(`SELECT * FROM ${def.table} WHERE reference = $1`, [String(reference || '')]);
  if (!p || !sameToken(p.access_token, tok)) throw new HttpError(404, 'Payment not found.');
  return p;
}

/** Ask the provider what happened, then settle. Safe to call any number of times. */
async function verifyAndSettle(kind, reference, { source = 'check' } = {}) {
  const def = kindOf(kind);
  const p = await db.get(`SELECT * FROM ${def.table} WHERE reference = $1`, [reference]);
  if (!p) throw new HttpError(404, 'Payment not found.');
  if (p.status === 'successful' || p.status === 'refunded') return { payment: p, changed: false };
  const provider = registry.get(p.provider);
  if (!provider) return { payment: p, changed: false };
  let result;
  try { result = await provider.verify({ reference, providerReference: p.provider_reference, settings: await getSettings() }); }
  catch (e) { console.error('[payments] verify failed:', e.message); return { payment: p, changed: false, error: true }; }
  return settle(kind, reference, result, source);
}

/** The ONLY function that can mark a payment successful. */
async function settle(kind, reference, result, source) {
  const def = kindOf(kind);
  const out = await db.tx((t) => settleTx(t, def, reference, result));
  if (out.changed) {
    const act = out.flagged ? `Payment FLAGGED (${out.flagged})` : `Payment ${out.payment.status}`;
    await audit({ ip: '' }, systemActor(), act, def.auditResource, out.payment.reference, `via ${source}; ${(out.payment.amount_minor / 100).toFixed(2)} ${out.payment.currency}`);
  }
  return out;
}


/**
 * The settle logic, run INSIDE a transaction the caller already holds. settle() wraps it for providers/webhooks;
 * the Secretariat's manual verification calls it directly so that "who verified" and the audit entry commit together with the
 * status change. `extra.after(t, row)` runs in the same transaction right after the payment becomes successful.
 */
async function settleTx(t, def, reference, result, extra = {}) {
  const p = await t.get(`SELECT * FROM ${def.table} WHERE reference = $1 FOR UPDATE`, [reference]);
  if (!p) throw new HttpError(404, 'Payment not found.');
  if (p.status === 'successful' || p.status === 'refunded') return { payment: p, changed: false, idempotent: true };

  const raw = result && result.raw ? JSON.stringify(result.raw).slice(0, 4000) : null;
  if (result.status === 'successful') {
    const mismatch =
      result.currency !== p.currency ? 'currency_mismatch'
      : Number(result.amountMinor) !== p.amount_minor ? 'amount_mismatch'
      : (result.providerReference && p.provider_reference && result.providerReference !== p.provider_reference) ? 'reference_mismatch' : '';
    if (mismatch) {
      const row = await t.get(`UPDATE ${def.table} SET status = 'failed', failure_reason = $1, provider_payload = $2::jsonb, updated_at = now() WHERE id = $3 RETURNING *`, [mismatch, raw, p.id]);
      await def.onFailure(t, row, 'failed');
      return { payment: row, changed: true, flagged: mismatch };
    }
    // a kind may keep ONE receipt number for the whole registration/order (registrations do); others number each payment
    const receipt = (def.receiptNumber && await def.receiptNumber(t, p))
      || `${def.receiptPrefix}-${String((await t.get(`SELECT nextval('${def.receiptSeq}') AS n`)).n).padStart(6, '0')}`;
    const row = await t.get(`UPDATE ${def.table} SET status = 'successful', receipt_number = $1, method = $2, provider_reference = COALESCE(NULLIF($3,''), provider_reference),
                             provider_payload = $4::jsonb, failure_reason = '', verified_at = now(), updated_at = now() WHERE id = $5 RETURNING *`,
    [receipt, result.method || '', result.providerReference || '', raw, p.id]);
    await def.onSuccess(t, row);
    if (extra.after) await extra.after(t, row);
    return { payment: row, changed: true };
  }
  if (result.status === 'failed' || result.status === 'cancelled') {
    const row = await t.get(`UPDATE ${def.table} SET status = $1, provider_payload = $2::jsonb, failure_reason = CASE WHEN failure_reason = '' THEN $1 ELSE failure_reason END, updated_at = now() WHERE id = $3 RETURNING *`, [result.status, raw, p.id]);
    await def.onFailure(t, row, result.status);
    return { payment: row, changed: true };
  }
  return { payment: p, changed: false }; // still pending
}

/** An administrator records that a MANUAL-provider payment has been received. */
async function confirmManually(kind, reference, { providerReference = '', note = '' }, actor, req) {
  const def = kindOf(kind);
  const p = await db.get(`SELECT * FROM ${def.table} WHERE reference = $1`, [reference]);
  if (!p) throw new HttpError(404, 'Payment not found.');
  if (p.provider !== 'manual') throw new HttpError(400, 'Only payments taken with the Manual confirmation provider can be confirmed by hand. Other payments are confirmed automatically by their provider.');
  if (p.status === 'successful') return { payment: p, changed: false };
  const out = await settle(kind, reference, { status: 'successful', amountMinor: p.amount_minor, currency: p.currency, providerReference: String(providerReference).slice(0, 80), method: 'manual', raw: { note: String(note).slice(0, 300), confirmed_by: actor.name } }, 'manual');
  await audit(req, actor, 'Confirmed a manual payment', def.auditResource, reference, `${(p.amount_minor / 100).toFixed(2)} GHS; ref ${providerReference || '-'}`);
  return out;
}

/** The customer opens their link: show current state, asking the provider first if still pending. */
async function publicStatus(kind, reference, tok) {
  const def = kindOf(kind);
  let p = await findByToken(kind, reference, tok);
  if (p.status === 'pending') p = (await verifyAndSettle(kind, reference, { source: 'return-page' })).payment;
  const settings = await getSettings();
  const summary = await def.publicSummary(p);
  return {
    kind, reference: p.reference, status: p.status, amount_minor: p.amount_minor, currency: p.currency,
    receipt_number: p.receipt_number, receipt_available: p.status === 'successful',
    instructions: p.status === 'pending' && p.provider === 'manual' ? (settings.manual_instructions || 'Please make payment using the church account details below.') : '',
    account: p.status === 'pending' && p.provider === 'manual' ? paymentDetails(settings) : null,
    failure_reason: p.status === 'failed' ? p.failure_reason : '',
    can_retry: ['failed', 'cancelled'].includes(p.status) && (await def.canRetry(p)),
    ...summary,
  };
}

/** After a failed/cancelled attempt: a NEW payment for the same registration/order. */
async function retry(kind, reference, tok, baseUrl) {
  const def = kindOf(kind);
  const old = await findByToken(kind, reference, tok);
  if (!['failed', 'cancelled'].includes(old.status)) throw new HttpError(409, 'This payment is not in a state that can be retried.');
  if (!(await def.canRetry(old))) throw new HttpError(409, 'This can no longer be paid for. Please start again.');
  const { provider } = await activeProvider();
  if (!provider) throw new HttpError(503, 'Online payment is not available right now.');
  const fresh = await db.tx(async (t) => {
    if (def.beforeRetry) await def.beforeRetry(t, old, provider);
    return createPayment(kind, t, { subjectId: old[def.fk], amountMinor: old.amount_minor, providerId: provider.id });
  });
  const init = await initiate(kind, fresh, { payer: await def.payer(fresh), description: await def.description(fresh), baseUrl });
  return { payment: fresh, init };
}

async function receipt(kind, reference, tok) {
  const p = await findByToken(kind, reference, tok);
  if (p.status !== 'successful' && p.status !== 'refunded') throw new HttpError(404, 'No receipt is available: this payment has not been completed.');
  return receiptFor(kind, p);
}
async function receiptFor(kind, p) {
  const def = kindOf(kind);
  return { receipt_number: p.receipt_number, reference: p.reference, kind, paid_at: p.verified_at, amount_minor: p.amount_minor, currency: p.currency,
    method: p.method, provider: p.provider, status: p.status, ...(await def.receiptData(p)) };
}

module.exports = { registerKind, kindOf, kindFromReference, activeProvider, paymentsAvailable, createPayment, initiate, verifyAndSettle, settle, settleTx, confirmManually, publicStatus, retry, receipt, receiptFor, findByToken, TABLES };
