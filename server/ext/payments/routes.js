'use strict';
const express = require('express');
const db = require('../../db');
const { config } = require('../../config');
const { HttpError, cleanStr } = require('../../lib');
const { requireAuth } = require('../../middleware');
const { baseUrl, intIn, isTrue } = require('../util');
const { lookupLimiter, webhookLimiter } = require('../limits');
const { audit, adminActor } = require('../audit');
const registry = require('./registry');
const svc = require('./service');
const { getSettings, saveSettings } = require('./settings');

/* ================= PUBLIC (customer links + provider callbacks) ================= */
const pub = express.Router();

pub.get('/status', lookupLimiter, async (req, res) => {
  res.json(await svc.publicStatus(String(req.query.kind || ''), String(req.query.ref || ''), String(req.query.t || '')));
});

pub.get('/receipt', lookupLimiter, async (req, res) => {
  res.json(await svc.receipt(String(req.query.kind || ''), String(req.query.ref || ''), String(req.query.t || '')));
});

pub.post('/retry', lookupLimiter, async (req, res) => {
  const b = req.body || {};
  const { init } = await svc.retry(String(b.kind || ''), String(b.ref || ''), String(b.t || ''), baseUrl(req));
  res.json({ payment: publicInit(init) });
});

/** Provider callback. The body is verified with the provider's signature, then the payment is RE-VERIFIED with the provider. */
pub.post('/webhook/:provider', webhookLimiter, async (req, res) => {
  const provider = registry.get(req.params.provider);
  if (!provider) throw new HttpError(404, 'Unknown provider.');
  const ev = provider.parseWebhook({ headers: req.headers, rawBody: req.rawBody || Buffer.alloc(0), settings: await getSettings() }); // throws if the signature is wrong
  const kind = svc.kindFromReference(ev.reference);
  if (!kind) throw new HttpError(400, 'Unknown payment reference.');
  // exactly-once: the same provider event id is only ever processed once
  const ins = await db.run(`INSERT INTO payment_webhook_events (scope, provider, event_id, reference) VALUES ($1,$2,$3,$4) ON CONFLICT (provider, event_id) DO NOTHING`, [kind, provider.id, ev.eventId, ev.reference]);
  if (ins.rowCount === 0) return res.json({ ok: true, duplicate: true });
  try {
    const out = await svc.verifyAndSettle(kind, ev.reference, { source: 'webhook' });
    await db.run('UPDATE payment_webhook_events SET outcome = $1 WHERE provider = $2 AND event_id = $3', [out.payment.status, provider.id, ev.eventId]);
  } catch (e) {
    await db.run('DELETE FROM payment_webhook_events WHERE provider = $1 AND event_id = $2', [provider.id, ev.eventId]); // let the provider's retry be processed
    throw e;
  }
  res.json({ ok: true });
});

/** What the browser needs after starting a payment (never any secret). */
function publicInit(init) {
  return init.action === 'redirect' ? { action: 'redirect', url: init.url } : { action: 'instructions', text: init.text, account: init.account || null, status_url: init.returnUrl };
}

// ---- test simulator (exists ONLY when PAYMENT_TEST_MODE=true on a non-live server) ----
if (config.paymentTestMode) {
  pub.post('/test/simulate', async (req, res) => {
    const { reference, outcome } = req.body || {};
    const kind = svc.kindFromReference(String(reference || ''));
    if (!kind) throw new HttpError(400, 'Unknown reference.');
    const p = await db.get(`SELECT * FROM ${svc.TABLES[kind]} WHERE reference = $1`, [reference]);
    if (!p || p.provider !== 'test') throw new HttpError(404, 'No such test payment.');
    registry.get('test')._simulate(reference, outcome, p);
    res.json({ ok: true });
  });
}

/* ================= ADMIN: payment configuration (secrets are never returned or stored) ================= */
const admin = express.Router();
admin.use(requireAuth);

admin.get('/settings', async (req, res) => {
  const s = await getSettings();
  const providers = registry.list().map((p) => ({
    id: p.id, label: p.label, capabilities: p.capabilities, configured: p.isConfigured(s),
    required_env: p.requiredEnv.map((name) => ({ name, present: !!process.env[name] })), // only whether it is SET, never its value
  }));
  res.json({ settings: s, providers, test_mode: config.paymentTestMode, live: s.provider !== 'none' && s.enabled === '1' && providers.some((p) => p.id === s.provider && p.configured), webhook_base: `${baseUrl(req)}/api/payments/webhook/` });
});

admin.put('/settings', async (req, res) => {
  const b = req.body || {};
  const cur = await getSettings();
  const v = {};
  if ('provider' in b) {
    const id = cleanStr(b.provider, 40);
    if (id !== 'none' && !registry.get(id)) throw new HttpError(400, 'That payment provider is not available on this server.', { provider: 'Unknown provider' });
    v.provider = id;
  }
  if ('enabled' in b) v.enabled = isTrue(b.enabled) ? '1' : '0';
  if ('display_name' in b) v.display_name = cleanStr(b.display_name, 80);
  if ('manual_instructions' in b) v.manual_instructions = String(b.manual_instructions || '').slice(0, 1000).trim();
  if ('manual_hold_hours' in b) {
    const n = intIn(b.manual_hold_hours, 1, 720);
    if (n === null) throw new HttpError(400, 'Hold time must be between 1 and 720 hours.', { manual_hold_hours: 'Enter 1 to 720' });
    v.manual_hold_hours = String(n);
  }
  if ('method_mobile_money' in b) v.method_mobile_money = isTrue(b.method_mobile_money) ? '1' : '0';
  if ('method_card' in b) v.method_card = isTrue(b.method_card) ? '1' : '0';
  if ('manual_account_name' in b) v.manual_account_name = cleanStr(b.manual_account_name, 120);
  if ('manual_account_number' in b) {
    const n = cleanStr(b.manual_account_number, 40);
    if (n && !/^[0-9A-Za-z][0-9A-Za-z \-\/]{3,39}$/.test(n)) throw new HttpError(400, 'The account / Mobile Money number can only contain letters, digits, spaces and dashes.', { manual_account_number: 'Letters, digits, spaces and dashes only' });
    v.manual_account_number = n;
  }
  if ('manual_bank_name' in b) v.manual_bank_name = cleanStr(b.manual_bank_name, 120);
  if ('settlement_notes' in b) v.settlement_notes = String(b.settlement_notes || '').slice(0, 1000).trim();

  const next = { ...cur, ...v };
  if (next.enabled === '1') {
    const p = registry.get(next.provider);
    if (next.provider === 'none' || !p) throw new HttpError(400, 'Choose a payment provider before turning payments on.', { provider: 'Choose a provider' });
    if (!p.isConfigured(next)) {
      throw new HttpError(400, p.id === 'manual' ? 'Write the payment instructions customers should follow (at least 10 characters), or fill in the account name and number, before turning on manual payments.'
        : `${p.label} is not fully configured: its credentials (${p.requiredEnv.join(', ')}) are missing from the server settings.`, p.id === 'manual' ? { manual_instructions: 'Required' } : undefined);
    }
  }
  await saveSettings(v, req.admin.name);
  await audit(req, adminActor(req), 'Updated payment settings', 'payments', '', Object.keys(v).join(', '));
  res.json({ ok: true });
});

/** Record that a MANUAL payment has been received. Administrators only (financial control). */
admin.post('/:kind(registration|bookshop)/:reference/confirm', async (req, res) => {
  const b = req.body || {};
  if (req.params.kind === 'registration' && await require('../guard').isReady003()) {
    // with migration 003 applied this is the same verification as the Secretariat's (records who confirmed it and when, atomically)
    const out = await require('../registrations/verification').verify(req.params.reference, adminActor(req), req, { note: cleanStr(b.note, 300), transactionReference: cleanStr(b.provider_reference, 80), allowNoReference: true });
    return res.json({ status: out.payment.status, receipt_number: out.payment.receipt_number });
  }
  const out = await svc.confirmManually(req.params.kind, req.params.reference, { providerReference: cleanStr(b.provider_reference, 80), note: cleanStr(b.note, 300) }, adminActor(req), req);
  res.json({ status: out.payment.status, receipt_number: out.payment.receipt_number });
});

module.exports = { pub, admin };
