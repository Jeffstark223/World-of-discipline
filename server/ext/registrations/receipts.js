'use strict';
/**
 * REGISTRATION RECEIPTS and "CHECK MY REGISTRATION"  (needs migration 003)
 * ------------------------------------------------------------------------
 * There is exactly ONE receipt per registration. It is tied to the registration (and its permanent WOD-XXXXXXXX reference),
 * NOT to a payment provider. Its status is always computed from the live registration/payment records, so it changes by itself
 * when the Secretariat verifies or rejects a payment, and it will keep working unchanged when an automatic payment provider is
 * connected later (only the code that decides a payment is confirmed changes, see payments/registry.js).
 *
 * Two ways in, neither needs an account or password:
 *   1. the receipt link  (registration reference + a long random secret, returned right after registering)
 *   2. Check My Registration  (registration reference + the phone number used when registering), throttled against guessing.
 */
const db = require('../../db');
const { HttpError } = require('../../lib');
const { token, sameToken, samePhone, phoneKey } = require('../util');
const { getSettings, paymentDetails } = require('../payments/settings');
const pay = require('../payments/service');
const { auditTx, publicActor } = require('../audit');
const { clientIp } = require('../../middleware');
const crypto = require('crypto');

const REF_RE = /^WOD-[A-Z0-9]{8}$/;
const normRef = (v) => String(v || '').toUpperCase().replace(/\s+/g, '').slice(0, 40);
const NOT_FOUND = 'We could not find a registration with those details. Please check your registration reference and the phone number you used when you registered.';

/* ---------------- the status shown on every receipt (one place, one wording) ---------------- */
const STATES = {
  free: { label: 'REGISTRATION CONFIRMED – NO PAYMENT REQUIRED', tone: 'ok' },
  awaiting: { label: 'AWAITING PAYMENT VERIFICATION', tone: 'wait' },
  confirmed: { label: 'PAYMENT CONFIRMED – REGISTRATION SUCCESSFUL', tone: 'ok' },
  waived: { label: 'PAYMENT WAIVED – REGISTRATION SUCCESSFUL', tone: 'ok' },
  needs_attention: { label: 'PAYMENT NEEDS ATTENTION', tone: 'bad' },
  cancelled: { label: 'REGISTRATION CANCELLED', tone: 'bad' },
  refunded: { label: 'PAYMENT REFUNDED', tone: 'bad' },
};

/** The single rule that turns the stored records into the status a participant sees. */
function stateOf(reg) {
  if (reg.status === 'cancelled') return 'cancelled';
  switch (reg.payment_status) {
    case 'not_required': return 'free';
    case 'paid': return 'confirmed';
    case 'waived': return 'waived';
    case 'refunded': return 'refunded';
    case 'failed': case 'cancelled': return 'needs_attention';
    default: return 'awaiting'; // 'pending'
  }
}

/* ---------------- creating / finding the receipt ---------------- */
/** Gives the registration its receipt number, issue date and secret link, if it does not have them yet. Idempotent. Run inside a transaction. */
async function ensureReceiptTx(t, regId) {
  const r = await t.get('SELECT * FROM reg_registrations WHERE id = $1 FOR UPDATE', [regId]);
  if (!r) throw new HttpError(404, 'Registration not found.');
  if (r.receipt_number && r.access_token) return r;
  let number = r.receipt_number;
  if (!number) {
    // a registration that was already paid (before this update) keeps the receipt number its payment already carries
    const paid = await t.get(`SELECT receipt_number FROM registration_payments WHERE registration_id = $1 AND status = 'successful' AND receipt_number IS NOT NULL ORDER BY id LIMIT 1`, [regId]);
    number = paid ? paid.receipt_number : `WOD-R-${String((await t.get(`SELECT nextval('registration_receipt_seq') AS n`)).n).padStart(6, '0')}`;
  }
  return t.get(`UPDATE reg_registrations SET receipt_number = $1, receipt_issued_at = COALESCE(receipt_issued_at, now()), access_token = COALESCE(access_token, $2), updated_at = now() WHERE id = $3 RETURNING *`, [number, token(), regId]);
}
const ensureReceipt = (regId) => db.tx((t) => ensureReceiptTx(t, regId));

const receiptPath = (reg) => `/registration-receipt.html?ref=${encodeURIComponent(reg.reference)}&t=${encodeURIComponent(reg.access_token)}`;

const loadReg = (where, params) => db.get(`SELECT r.*, g.name AS programme_name, g.slug AS programme_slug, g.programme_date, g.programme_end_date, g.venue, g.payment_mode, g.confirmation_message
  FROM reg_registrations r JOIN reg_programmes g ON g.id = r.programme_id WHERE ${where}`, params);

/** What the participant may see. Never includes the secret token (callers add it only after the person has proved who they are). */
async function present(reg, { withToken = false } = {}) {
  const pays = await db.all('SELECT * FROM registration_payments WHERE registration_id = $1 ORDER BY id DESC', [reg.id]);
  const latest = pays[0] || null;
  const code = stateOf(reg);
  const paymentRequired = Number(reg.fee_minor) > 0;
  const rejected = !!latest && latest.status === 'failed' && latest.failure_reason === 'rejected';
  const settled = pays.find((p) => p.status === 'successful') || null;

  let canSubmit = false;
  if (paymentRequired && latest && latest.provider === 'manual' && reg.status === 'pending_payment' && ['awaiting', 'needs_attention'].includes(code)) {
    if (latest.status === 'pending') canSubmit = true;
    else { const { provider } = await pay.activeProvider(); canSubmit = !!provider && provider.id === 'manual'; } // a new attempt needs manual payment to still be switched on
  }
  const out = {
    receipt_number: reg.receipt_number,
    receipt_date: reg.receipt_issued_at,
    registration_date: reg.registered_at,
    reference: reg.reference,
    participant_name: reg.participant_name,
    programme_name: reg.programme_name,
    programme_date: reg.programme_date, programme_end_date: reg.programme_end_date, venue: reg.venue,
    payment_required: paymentRequired,
    amount_minor: Number(reg.fee_minor) || 0, currency: reg.currency || 'GHS',
    transaction_reference: paymentRequired && latest ? (latest.transaction_reference || (settled ? settled.provider_reference : '') || '') : '',
    reference_submitted_at: latest ? latest.reference_submitted_at : null,
    state: code, status_label: STATES[code].label, status_tone: STATES[code].tone,
    registration_status: reg.status,
    verified_at: settled ? (settled.reviewed_at || settled.verified_at) : null,
    attention_reason: code === 'needs_attention' ? (rejected && latest.review_note ? latest.review_note : 'Your payment could not be confirmed. Please contact the Secretariat.') : '',
    can_submit_reference: canSubmit,
    confirmation_message: code === 'confirmed' || code === 'free' || code === 'waived' ? (reg.confirmation_message || '') : '',
    receipt_path: reg.access_token ? receiptPath(reg) : null,
  };
  if (canSubmit) out.payment_details = paymentDetails(await getSettings());
  if (withToken) out.access_token = reg.access_token;
  return out;
}

/** Receipt by its link (reference + secret). */
async function byToken(reference, tok) {
  const ref = normRef(reference);
  const reg = REF_RE.test(ref) ? await loadReg('r.reference = $1', [ref]) : null;
  if (!reg || !reg.access_token || !sameToken(reg.access_token, tok)) throw new HttpError(404, 'This receipt could not be found. Please check the link, or use Check My Registration.');
  return present(reg);
}

/* ---------------- Check My Registration (reference + phone), with brute-force protection ---------------- */
const WINDOW = "interval '15 minutes'";
const MAX_FAILS_PER_IP = 10;      // wrong guesses from one connection in 15 minutes
const MAX_FAILS_PER_REFERENCE = 6; // wrong guesses against one reference in 15 minutes, whoever is asking
const refKey = (ref) => crypto.createHash('sha256').update(ref).digest('hex').slice(0, 16);

async function lookup(reference, phone, req) {
  const ref = normRef(reference); const ph = String(phone ?? '').trim().slice(0, 30);
  const fields = {};
  if (!ref) fields.reference = 'Enter your registration reference';
  if (!ph) fields.phone = 'Enter the phone number you registered with';
  if (Object.keys(fields).length) throw new HttpError(400, 'Please enter both your registration reference and your phone number.', fields);

  const ip = clientIp(req); const key = refKey(ref);
  const [a, b] = await Promise.all([
    db.get(`SELECT COUNT(*)::int AS c FROM reg_lookup_attempts WHERE ip = $1 AND created_at > now() - ${WINDOW}`, [ip]),
    db.get(`SELECT COUNT(*)::int AS c FROM reg_lookup_attempts WHERE reference_key = $1 AND created_at > now() - ${WINDOW}`, [key]),
  ]);
  if (a.c >= MAX_FAILS_PER_IP || b.c >= MAX_FAILS_PER_REFERENCE) throw new HttpError(429, 'Too many unsuccessful attempts. For your security, please wait about 15 minutes before trying again.');

  let reg = REF_RE.test(ref) ? await loadReg('r.reference = $1', [ref]) : null;
  // the SAME answer for "no such reference" and "wrong phone", so nobody can discover which references exist
  const ok = !!reg && samePhone(ph, reg.participant_phone);
  if (!ok) {
    await db.run('INSERT INTO reg_lookup_attempts (reference_key, ip) VALUES ($1,$2)', [key, ip]);
    throw new HttpError(404, NOT_FOUND);
  }
  if (!reg.receipt_number || !reg.access_token) { await ensureReceipt(reg.id); reg = await loadReg('r.id = $1', [reg.id]); } // registrations made before this feature
  return present(reg, { withToken: true });
}

async function purgeLookupAttempts() { await db.run("DELETE FROM reg_lookup_attempts WHERE created_at < now() - interval '1 day'"); }

/* ---------------- the participant records what they paid with ---------------- */
function cleanTransactionReference(v) {
  const s = String(v ?? '').replace(/\s+/g, ' ').trim();
  if (!s) throw new HttpError(400, 'Enter the transaction reference from your payment confirmation (receipt or SMS).', { transaction_reference: 'Required' });
  if (!/^[A-Za-z0-9][A-Za-z0-9 \-_/.#]{3,59}$/.test(s)) throw new HttpError(400, 'That does not look like a transaction reference. Copy the letters and numbers from your payment confirmation (4 to 60 characters).', { transaction_reference: 'Check the reference' });
  return s;
}

/**
 * Saves the transaction reference. This NEVER confirms anything: it only puts the payment in front of the Secretariat.
 *  - payment still awaiting verification  -> the reference is updated in place
 *  - payment was rejected                 -> a NEW attempt is recorded (the rejected one stays in the history)
 */
async function submitReference(reference, tok, txnRaw, req) {
  const txn = cleanTransactionReference(txnRaw);
  const ref = normRef(reference);
  const found = REF_RE.test(ref) ? await loadReg('r.reference = $1', [ref]) : null;
  if (!found || !found.access_token || !sameToken(found.access_token, tok)) throw new HttpError(404, 'This registration could not be found.');

  await db.tx(async (t) => {
    const reg = await t.get('SELECT * FROM reg_registrations WHERE id = $1 FOR UPDATE', [found.id]);
    if (reg.status === 'cancelled') throw new HttpError(409, 'This registration has been cancelled. Please contact the Secretariat.');
    if (reg.status === 'confirmed' || reg.payment_status === 'paid') throw new HttpError(409, 'Your payment has already been confirmed. Nothing more is needed.');
    if (!(Number(reg.fee_minor) > 0)) throw new HttpError(409, 'This registration does not need a payment.');
    const latest = await t.get('SELECT * FROM registration_payments WHERE registration_id = $1 ORDER BY id DESC LIMIT 1 FOR UPDATE', [reg.id]);
    if (!latest || latest.provider !== 'manual') throw new HttpError(409, 'A transaction reference is not needed for this payment.');

    if (latest.status === 'pending') {
      await t.run('UPDATE registration_payments SET transaction_reference = $1, reference_submitted_at = now(), updated_at = now() WHERE id = $2', [txn, latest.id]);
      await auditTx(t, req, publicActor(reg.participant_name), latest.transaction_reference ? 'Participant changed payment transaction reference' : 'Participant submitted payment transaction reference',
        'registration_payments', latest.reference, `${reg.reference}; ${latest.transaction_reference ? latest.transaction_reference + ' -> ' : ''}${txn}`);
    } else if (['failed', 'cancelled'].includes(latest.status)) {
      const { provider } = await pay.activeProvider();
      if (!provider || provider.id !== 'manual') throw new HttpError(503, 'Payments cannot be resubmitted right now. Please contact the Secretariat.');
      const fresh = await pay.createPayment('registration', t, { subjectId: reg.id, amountMinor: reg.fee_minor, providerId: 'manual' });
      await t.run('UPDATE registration_payments SET transaction_reference = $1, reference_submitted_at = now(), updated_at = now() WHERE id = $2', [txn, fresh.id]);
      await t.run(`UPDATE reg_registrations SET payment_status = 'pending', updated_at = now() WHERE id = $1`, [reg.id]);
      await auditTx(t, req, publicActor(reg.participant_name), 'Participant resubmitted payment after it needed attention', 'registration_payments', fresh.reference, `${reg.reference}; ${txn}`);
    } else throw new HttpError(409, 'This payment cannot be changed.');
  });
  return present(await loadReg('r.id = $1', [found.id]));
}

module.exports = { STATES, stateOf, ensureReceiptTx, ensureReceipt, receiptPath, present, byToken, lookup, submitReference, purgeLookupAttempts, cleanTransactionReference, loadReg, normRef, REF_RE, phoneKey };
