'use strict';
/**
 * TEST SIMULATOR: only registered when PAYMENT_TEST_MODE=true AND the server is not a live server.
 * It stands in for a real gateway so the whole flow (initiate -> return page -> server-side verify -> webhook ->
 * receipt) can be exercised. It is the ONLY place a "payment" is ever faked, and it cannot exist in production.
 */
const crypto = require('crypto');
const { HttpError } = require('../../../lib');

const outcomes = new Map(); // reference -> { status, amountMinor, currency, providerReference }
const SECRET = process.env.PAYMENT_TEST_WEBHOOK_SECRET || 'test-webhook-secret';

module.exports = {
  id: 'test',
  label: 'Test simulator (development only)',
  requiredEnv: [],
  capabilities: { mobile_money: true, card: true, automatic_verification: true },
  isConfigured: () => true,
  reservationMinutes: () => 30,
  async initiate({ reference, baseUrl, returnUrl }) {
    return { action: 'redirect', url: `${baseUrl}/pay-test.html?ref=${encodeURIComponent(reference)}&return=${encodeURIComponent(returnUrl)}`, providerReference: 'TEST-' + reference };
  },
  async verify({ reference }) {
    return outcomes.get(reference) || { status: 'pending' };
  },
  parseWebhook({ headers, rawBody }) {
    const sig = String(headers['x-test-signature'] || '');
    const want = crypto.createHmac('sha256', SECRET).update(rawBody).digest('hex');
    const a = Buffer.from(sig); const b = Buffer.from(want);
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) throw new HttpError(401, 'Invalid webhook signature.');
    let body; try { body = JSON.parse(rawBody.toString('utf8')); } catch { throw new HttpError(400, 'Unreadable webhook body.'); }
    if (!body.event_id || !body.reference) throw new HttpError(400, 'Webhook is missing event_id or reference.');
    return { eventId: String(body.event_id), reference: String(body.reference) };
  },
  // test-only controls used by the simulator page and the automated tests
  _simulate(reference, outcome, payment) {
    const base = { currency: payment.currency, providerReference: 'TEST-' + reference, method: 'test' };
    if (outcome === 'success') outcomes.set(reference, { ...base, status: 'successful', amountMinor: payment.amount_minor });
    else if (outcome === 'success_wrong_amount') outcomes.set(reference, { ...base, status: 'successful', amountMinor: payment.amount_minor - 1 });
    else if (outcome === 'success_wrong_currency') outcomes.set(reference, { ...base, status: 'successful', amountMinor: payment.amount_minor, currency: 'USD' });
    else if (outcome === 'fail') outcomes.set(reference, { ...base, status: 'failed' });
    else if (outcome === 'cancel') outcomes.set(reference, { ...base, status: 'cancelled' });
    else throw new HttpError(400, 'Unknown outcome.');
  },
  _SECRET: SECRET,
};
