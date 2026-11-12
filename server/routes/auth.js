'use strict';
const express = require('express');
const bcrypt = require('bcryptjs');
const db = require('../db');
const { config } = require('../config');
const crypto = require('crypto');
const { HttpError, strongPassword, cleanStr, validate } = require('../lib');
const { createSession, destroySession, requireAuth, loginLimiter, logActivity } = require('../middleware');

const router = express.Router();
// Compared against when the email is unknown so response time doesn't reveal which emails exist.
const DUMMY_HASH = bcrypt.hashSync('not-a-real-password', config.bcryptRounds);

router.post('/login', loginLimiter, async (req, res) => {
  const email = cleanStr(req.body && req.body.email, 254).toLowerCase();
  const password = typeof (req.body && req.body.password) === 'string' ? req.body.password : '';
  if (!email || !password) throw new HttpError(400, 'Enter your email and password.');

  const admin = await db.get('SELECT * FROM admins WHERE lower(email) = $1', [email]);
  const ok = await bcrypt.compare(password.slice(0, 200), admin ? admin.password_hash : DUMMY_HASH);
  if (!admin || !ok) {
    req.loggedEmail = email;
    await logActivity(req, 'Failed sign-in attempt', 'auth', '', 'Wrong email or password');
    throw new HttpError(401, 'Incorrect email or password.');
  }
  if (!admin.is_active) {
    req.loggedEmail = email;
    await logActivity(req, 'Sign-in blocked (disabled account)', 'auth', admin.id);
    throw new HttpError(403, 'This account is disabled. Ask another administrator to enable it.');
  }

  await createSession(admin.id, req, res);
  await db.run('UPDATE admins SET last_login_at = now() WHERE id = $1', [admin.id]);
  req.admin = { id: admin.id, name: admin.name, email: admin.email };
  await logActivity(req, 'Signed in', 'auth', admin.id);
  res.json({ admin: { id: admin.id, name: admin.name, email: admin.email, role: admin.role } });
});

/* ---------- first-run setup (only works while there are ZERO administrators) ---------- */
const needsSetup = async (q = db) => (await q.get('SELECT COUNT(*)::int AS c FROM admins')).c === 0;
// On a live site a secret SETUP_TOKEN is required; without one, browser setup is disabled (use `npm run create-admin`).
const tokenRequired = () => config.prodLike;
const setupEnabled = () => !tokenRequired() || !!(process.env.SETUP_TOKEN || '').trim();

router.get('/setup-status', async (req, res) => {
  const needed = await needsSetup();
  res.json({ needed, enabled: needed && setupEnabled(), tokenRequired: tokenRequired() });
});

router.post('/setup', loginLimiter, async (req, res) => {
  if (!(await needsSetup())) throw new HttpError(403, 'Setup is already complete. Please sign in.');
  if (!setupEnabled()) throw new HttpError(403, 'Browser setup is disabled on this server. Set a SETUP_TOKEN environment variable (Render -> Environment), then try again.');
  if (tokenRequired()) {
    const given = Buffer.from(String((req.body && req.body.token) || ''));
    const want = Buffer.from(process.env.SETUP_TOKEN.trim());
    if (given.length !== want.length || !crypto.timingSafeEqual(given, want)) throw new HttpError(403, 'The setup code is not correct.', { token: 'Incorrect setup code' });
  }
  const v = validate({ name: { type: 'text', max: 120, required: true }, email: { type: 'email', required: true } }, req.body);
  const problem = strongPassword(req.body && req.body.password, v.email);
  if (problem) throw new HttpError(400, problem, { password: problem });
  const hash = await bcrypt.hash(req.body.password, config.bcryptRounds);
  // A lock + re-check inside one transaction so two simultaneous requests can't both create a "first" admin.
  const id = await db.tx(async (t) => {
    await t.run('SELECT pg_advisory_xact_lock(7311001)');
    if (!(await needsSetup(t))) throw new HttpError(403, 'Setup is already complete. Please sign in.');
    return (await t.get('INSERT INTO admins (name, email, password_hash) VALUES ($1,$2,$3) RETURNING id', [v.name, v.email, hash])).id;
  });
  await createSession(id, req, res);
  await db.run('UPDATE admins SET last_login_at = now() WHERE id = $1', [id]);
  req.admin = { id, name: v.name, email: v.email };
  await logActivity(req, 'Created first administrator', 'admins', id, `${v.name} <${v.email}>`);
  res.status(201).json({ admin: { id, name: v.name, email: v.email, role: 'admin' } });
});

router.post('/logout', async (req, res) => {
  if (req.admin) await logActivity(req, 'Signed out', 'auth', req.admin.id);
  await destroySession(req, res);
  res.json({ ok: true });
});

router.get('/me', (req, res) => {
  if (!req.admin) throw new HttpError(401, 'Not signed in.');
  const { id, name, email, role } = req.admin;
  res.json({ admin: { id, name, email, role } });
});

router.post('/change-password', requireAuth, async (req, res) => {
  const { current_password: cur, new_password: next } = req.body || {};
  if (typeof cur !== 'string' || typeof next !== 'string') throw new HttpError(400, 'Enter your current and new password.');
  const admin = await db.get('SELECT * FROM admins WHERE id = $1', [req.admin.id]);
  if (!(await bcrypt.compare(cur.slice(0, 200), admin.password_hash))) {
    throw new HttpError(400, 'Your current password is incorrect.', { current_password: 'Incorrect password' });
  }
  const problem = strongPassword(next, admin.email);
  if (problem) throw new HttpError(400, problem, { new_password: problem });
  if (next === cur) throw new HttpError(400, 'Choose a new password that is different from the current one.', { new_password: 'Must be different' });

  const hash = await bcrypt.hash(next, config.bcryptRounds);
  await db.run('UPDATE admins SET password_hash = $1, updated_at = now() WHERE id = $2', [hash, admin.id]);
  // sign out every OTHER device/session
  await db.run('DELETE FROM sessions WHERE admin_id = $1 AND id != $2', [admin.id, req.admin.sid]);
  await logActivity(req, 'Changed own password', 'admins', admin.id);
  res.json({ ok: true });
});

module.exports = router;
