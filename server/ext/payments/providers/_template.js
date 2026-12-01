'use strict';
/**
 * TEMPLATE for connecting WOD's real payment provider (bank / Mobile Money aggregator / card gateway).
 * It is NOT registered and is NOT functional: it contains no real provider endpoints on purpose.
 *
 * To connect a provider once WOD has chosen one and holds merchant credentials:
 *   1. Copy this file to  providers/<providername>.js  and fill in the four functions using the provider's OFFICIAL API documentation.
 *   2. Put the credentials in environment variables (Render -> Environment). NEVER in code, GitHub or the database.
 *   3. Add  register(require('./providers/<providername>'));  to registry.js.
 *   4. Test with the provider's SANDBOX first. Only then enable it in Admin -> Bookshop -> Payments.
 * The registration and bookshop modules need no changes.
 */
const { HttpError } = require('../../../lib');

module.exports = {
  id: 'CHANGE_ME',
  label: 'CHANGE ME',
  requiredEnv: ['PROVIDER_SECRET_KEY'],            // list the env var names you use
  capabilities: { mobile_money: false, card: false, automatic_verification: true },
  isConfigured: () => requiredEnvPresent(),
  reservationMinutes: () => 30,

  /** Start a payment at the provider. Return where to send the customer. */
  async initiate({ reference, amountMinor, currency, description, payer, returnUrl, webhookUrl }) {
    // call the provider's "initialise transaction" API here, using the secret from process.env
    // return { action: 'redirect', url: <provider checkout url>, providerReference: <provider's id> };
    throw new Error('Not implemented');
  },

  /** Ask the provider (server to server) what really happened. Return amount + currency as the PROVIDER reports them. */
  async verify({ reference, providerReference }) {
    // call the provider's "verify transaction" API here
    // return { status: 'successful'|'failed'|'cancelled'|'pending', amountMinor, currency, providerReference, method };
    throw new Error('Not implemented');
  },

  /** Check the webhook signature using the provider's documented method, then return the event id + our reference. */
  parseWebhook({ headers, rawBody }) {
    // verify signature over rawBody (a Buffer) with the secret from process.env; throw new HttpError(401, ...) if wrong
    throw new HttpError(501, 'Not implemented');
  },
};

function requiredEnvPresent() { return module.exports.requiredEnv.every((k) => !!process.env[k]); }
