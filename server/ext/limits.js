'use strict';
const rateLimit = require('express-rate-limit');
// limits can be tuned with environment variables (defaults are suitable for a church website)
const num = (k, d) => Math.max(1, parseInt(process.env[k], 10) || d);
const mk = (windowMs, limit, msg) => rateLimit({ windowMs, limit, standardHeaders: true, legacyHeaders: false, handler: (req, res) => res.status(429).json({ error: msg }) });
module.exports = {
  // public forms that create records (registrations, orders): generous for real people, tight for bots
  submitLimiter: mk(10 * 60 * 1000, num('PUBLIC_SUBMIT_LIMIT', 20), 'Too many attempts from your connection. Please wait a few minutes and try again.'),
  // customer payment/receipt lookups
  lookupLimiter: mk(60 * 1000, num('PUBLIC_LOOKUP_LIMIT', 90), 'Too many requests. Please slow down.'),
  // payment-provider callbacks
  webhookLimiter: mk(60 * 1000, 300, 'Too many requests.'),
};
