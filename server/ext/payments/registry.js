'use strict';
/**
 * PAYMENT PROVIDER REGISTRY
 * -------------------------
 * A provider ("adapter") is a plain object with this shape. Nothing else in the application knows about any
 * specific provider, so connecting WOD's real bank / Mobile Money / card gateway later means adding ONE file in
 * ./providers and registering it here: no change to the Bookshop or Registration modules.
 *
 *   id                 short unique name stored on every transaction (e.g. 'acmepay')
 *   label              shown to administrators
 *   requiredEnv        names of environment variables holding its credentials (values are never stored in the DB)
 *   capabilities       { mobile_money, card, automatic_verification }  (informational)
 *   isConfigured(s)    true only when every credential is present (s = payment settings)
 *   reservationMinutes(s)   how long stock/seat is held while waiting for payment
 *   initiate(ctx)      -> { action:'redirect', url, providerReference? } | { action:'instructions', text, providerReference? }
 *   verify(ctx)        -> { status:'pending'|'successful'|'failed'|'cancelled', amountMinor, currency, providerReference, method, raw? }
 *                       MUST ask the provider (server to server). Never trust anything sent by the browser.
 *   parseWebhook(ctx)  -> { eventId, reference }  MUST verify the provider's signature and throw HttpError(400/401) if invalid.
 *
 * See ./providers/_template.js
 */
const { config } = require('../../config');

const providers = new Map();
function register(p) { providers.set(p.id, p); }

register(require('./providers/manual'));
if (config.paymentTestMode) register(require('./providers/test')); // NEVER registered on a live server
// ---- connect a real provider here when WOD supplies its merchant details, e.g.: register(require('./providers/yourprovider'));

const get = (id) => providers.get(id) || null;
const list = () => Array.from(providers.values());
module.exports = { register, get, list };
