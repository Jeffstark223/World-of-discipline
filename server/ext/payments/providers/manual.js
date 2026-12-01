'use strict';
/**
 * MANUAL CONFIRMATION provider.
 * This is NOT an online payment gateway and talks to no external service. It lets WOD take a payment outside the
 * website (e.g. the customer sends Mobile Money to a number WOD publishes), and a signed-in administrator then marks
 * the payment as received. Every confirmation is recorded in the audit log.
 * The payment instructions shown to customers are written by an administrator in Payment settings.
 */
module.exports = {
  id: 'manual',
  label: 'Manual confirmation (customer pays outside the site; an administrator confirms)',
  requiredEnv: [],
  capabilities: { mobile_money: false, card: false, automatic_verification: false },
  isConfigured: (s) => String(s.manual_instructions || '').trim().length >= 10,
  reservationMinutes: (s) => Math.min(Math.max(parseInt(s.manual_hold_hours, 10) || 48, 1), 720) * 60,
  async initiate({ settings }) {
    return { action: 'instructions', text: String(settings.manual_instructions || '') };
  },
  async verify() { return { status: 'pending' }; }, // cannot be verified automatically
  parseWebhook() { const { HttpError } = require('../../../lib'); throw new HttpError(404, 'This provider has no webhook.'); },
};
