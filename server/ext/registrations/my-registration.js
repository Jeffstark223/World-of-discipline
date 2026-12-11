'use strict';
/** Public, no-login endpoints behind the receipt page and "Check My Registration". All of them need migration 003. */
const express = require('express');
const rateLimit = require('express-rate-limit');
const { lookupLimiter, submitLimiter } = require('../limits');
const receipts = require('./receipts');

// Outer wall in front of the database-backed failed-attempt counters (receipts.lookup): at most 30 lookups / 15 min / connection.
const lookupGuess = rateLimit({
  windowMs: 15 * 60 * 1000, limit: Math.max(1, parseInt(process.env.PUBLIC_CHECK_LIMIT, 10) || 30), standardHeaders: true, legacyHeaders: false,
  handler: (req, res) => res.status(429).json({ error: 'Too many attempts. For your security, please wait about 15 minutes before trying again.' }),
});

const pub = express.Router();

/** Check My Registration: registration reference + the phone number used when registering. */
pub.post('/lookup', lookupGuess, async (req, res) => {
  const b = req.body || {};
  res.json(await receipts.lookup(b.reference, b.phone, req));
});

/** The receipt, from its private link (reference + secret). */
pub.get('/receipt', lookupLimiter, async (req, res) => {
  res.json(await receipts.byToken(String(req.query.ref || ''), String(req.query.t || '')));
});

/** The participant tells us the transaction reference of their payment. This never confirms the payment: the Secretariat does. */
pub.post('/reference', submitLimiter, async (req, res) => {
  const b = req.body || {};
  res.json(await receipts.submitReference(String(b.ref || ''), String(b.t || ''), b.transaction_reference, req));
});

module.exports = { pub };
