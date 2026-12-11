'use strict';
/** Small helpers shared by the Secretariat, Registrations, Bookshop and Payments modules. */
const crypto = require('crypto');
const { config } = require('../config');
const { HttpError } = require('../lib');

/* ---------- money: stored as whole pesewas (GHS 25.50 = 2550) ---------- */
function toMinor(input, { allowZero = false, max = 10000000 } = {}) {
  const s = String(input ?? '').trim().replace(/^GHS\s*/i, '');
  if (!/^\d{1,8}(\.\d{1,2})?$/.test(s)) return null;
  const minor = Math.round(parseFloat(s) * 100);
  if (!Number.isFinite(minor) || minor > max * 100 || (!allowZero && minor <= 0)) return null;
  return minor;
}
const fmtMoney = (minor) => 'GHS ' + (Number(minor || 0) / 100).toLocaleString('en-GB', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/* ---------- random identifiers (no look-alike characters) ---------- */
const ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
function randomCode(len) {
  const b = crypto.randomBytes(len); let out = '';
  for (let i = 0; i < len; i++) out += ALPHABET[b[i] % ALPHABET.length];
  return out;
}
const token = () => crypto.randomBytes(24).toString('base64url');
const sameToken = (a, b) => { const x = Buffer.from(String(a || '')); const y = Buffer.from(String(b || '')); return x.length === y.length && x.length > 0 && crypto.timingSafeEqual(x, y); };

/* ---------- slugs ---------- */
function slugify(s) {
  const t = String(s || '').toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60);
  return t || 'programme';
}

/* ---------- misc ---------- */
const todayUtc = () => new Date().toISOString().slice(0, 10);
const pageParams = (q, def = 20) => {
  const limit = Math.min(Math.max(parseInt(q.limit, 10) || def, 1), 200);
  return { limit, page: Math.max(parseInt(q.page, 10) || 1, 1) };
};
const intIn = (v, min, max) => { const n = Number(v); return Number.isInteger(n) && n >= min && n <= max ? n : null; };
const need = (cond, status, msg, fields) => { if (!cond) throw new HttpError(status, msg, fields); };
const isTrue = (v) => v === true || v === 1 || v === '1' || v === 'true' || v === 'on';
/** The site's own address, for payment return/webhook links. */
const baseUrl = (req) => config.publicBaseUrl || `${req.protocol}://${req.get('host')}`;
const PHONE_RE = /^\+?[0-9][0-9 ()\-]{5,18}[0-9]$/;

/**
 * A phone number reduced to a comparable key, so 0244 123 456, +233 244 123 456 and 233244123456 are the same person.
 * Returns '' when there are too few digits to mean anything (an empty/garbage number must NEVER match another).
 */
function phoneKey(input) {
  let d = String(input || '').replace(/\D/g, '');
  if (d.startsWith('00')) d = d.slice(2);
  if (d.startsWith('233') && d.length >= 11) d = d.slice(3);
  if (d.startsWith('0')) d = d.slice(1);
  return d.length >= 7 ? d : '';
}
const samePhone = (a, b) => { const x = phoneKey(a); const y = phoneKey(b); return !!x && x === y; };

module.exports = { phoneKey, samePhone, PHONE_RE, baseUrl, toMinor, fmtMoney, randomCode, token, sameToken, slugify, todayUtc, pageParams, intIn, need, isTrue };
