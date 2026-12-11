'use strict';
/**
 * MANUAL CONFIRMATION provider.
 * This is NOT an online payment gateway and talks to no external service. It lets WOD take a payment outside the
 * website (e.g. the customer sends Mobile Money to a number WOD publishes), and a signed-in administrator then marks
 * the payment as received. Every confirmation is recorded in the audit log.
 * The payment instructions and account details shown to customers are written by an administrator in Payment settings.
 * For registrations the participant then enters their transaction reference, and an authorised Secretariat member or
 * administrator checks it against the church's actual account and marks it verified or rejected (see registrations/verification.js).
 */
module.exports = {
  id: 'manual',
  label: 'Manual confirmation (customer pays outside the site; an administrator confirms)',
  requiredEnv: [],
  capabilities: { mobile_money: false, card: false, automatic_verification: false },
  // usable once there are written instructions, or at least an account name AND number to pay into
  isConfigured: (s) => String(s.manual_instructions || '').trim().length >= 10 || (!!String(s.manual_account_name || '').trim() && !!String(s.manual_account_number || '').trim()),
  reservationMinutes: (s) => Math.min(Math.max(parseInt(s.manual_hold_hours, 10) || 48, 1), 720) * 60,
  async initiate({ settings }) {
    const { paymentDetails } = require('../settings');
    const d = paymentDetails(settings);
    return { action: 'instructions', text: d.text, account: { account_name: d.account_name, account_number: d.account_number, bank_name: d.bank_name } };
  },
  async verify() { return { status: 'pending' }; }, // cannot be verified automatically
  parseWebhook() { const { HttpError } = require('../../../lib'); throw new HttpError(404, 'This provider has no webhook.'); },
};
