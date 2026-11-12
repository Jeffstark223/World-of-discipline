'use strict';
const express = require('express');
const bcrypt = require('bcryptjs');
const db = require('../db');
const { config } = require('../config');
const { HttpError, validate, strongPassword, like, toId } = require('../lib');
const { requireAuth, logActivity } = require('../middleware');

const router = express.Router();
router.use(requireAuth);

const COLS = 'id, name, email, role, is_active, last_login_at, created_at, updated_at';   // never includes password_hash
const spec = {
  name: { type: 'text', max: 120, required: true },
  email: { type: 'email', required: true },
};

const get = (id) => db.get(`SELECT ${COLS} FROM admins WHERE id = $1`, [id]);
const otherActiveAdmins = async (id) => (await db.get('SELECT COUNT(*)::int AS c FROM admins WHERE is_active = 1 AND id != $1', [id])).c;
const emailTaken = async (email, exceptId = 0) => !!(await db.get('SELECT 1 AS x FROM admins WHERE lower(email) = $1 AND id != $2', [email, exceptId]));
const notFound = () => new HttpError(404, 'Administrator not found.');

router.get('/', async (req, res) => {
  const q = String(req.query.q || '').trim();
  const rows = q
    ? await db.all(`SELECT ${COLS} FROM admins WHERE name ILIKE $1 ESCAPE '\\' OR email ILIKE $1 ESCAPE '\\' ORDER BY created_at, id`, [like(q)])
    : await db.all(`SELECT ${COLS} FROM admins ORDER BY created_at, id`);
  res.json({ items: rows, total: rows.length });
});

router.get('/:id', async (req, res) => {
  const id = toId(req.params.id);
  const row = id && await get(id);
  if (!row) throw notFound();
  res.json(row);
});

router.post('/', async (req, res) => {
  const v = validate(spec, req.body);
  const password = req.body && req.body.password;
  const problem = strongPassword(password, v.email);
  if (problem) throw new HttpError(400, problem, { password: problem });
  if (await emailTaken(v.email)) throw new HttpError(409, 'An administrator with this email already exists.', { email: 'Already in use' });
  const hash = await bcrypt.hash(password, config.bcryptRounds);
  const row = await db.get(`INSERT INTO admins (name, email, password_hash) VALUES ($1,$2,$3) RETURNING ${COLS}`, [v.name, v.email, hash]);
  await logActivity(req, 'Created administrator', 'admins', row.id, `${v.name} <${v.email}>`);
  res.status(201).json(row);
});

router.put('/:id', async (req, res) => {
  const id = toId(req.params.id);
  const existing = id && await get(id);
  if (!existing) throw notFound();
  const body = req.body || {};
  const v = validate(spec, body, { partial: true });

  if ('email' in v && v.email !== existing.email && await emailTaken(v.email, id)) {
    throw new HttpError(409, 'An administrator with this email already exists.', { email: 'Already in use' });
  }

  let newActive = existing.is_active;
  if ('is_active' in body) newActive = body.is_active === true || body.is_active === 1 || body.is_active === '1' ? 1 : 0;
  if (existing.is_active && !newActive && (await otherActiveAdmins(id)) === 0) {
    throw new HttpError(400, 'You cannot disable the only active administrator.');
  }

  let hash = null;
  if (body.password) {
    const problem = strongPassword(body.password, v.email || existing.email);
    if (problem) throw new HttpError(400, problem, { password: problem });
    hash = await bcrypt.hash(body.password, config.bcryptRounds);
  }

  await db.run(`UPDATE admins SET name = $1, email = $2, is_active = $3, password_hash = COALESCE($4, password_hash),
                updated_at = now() WHERE id = $5`,
  [v.name ?? existing.name, v.email ?? existing.email, newActive, hash, id]);

  // Disabling or resetting a password signs that administrator out everywhere (except the caller's own current session).
  if (!newActive || hash) {
    if (id === req.admin.id) await db.run('DELETE FROM sessions WHERE admin_id = $1 AND id != $2', [id, req.admin.sid]);
    else await db.run('DELETE FROM sessions WHERE admin_id = $1', [id]);
  }

  const label = `${existing.name} <${existing.email}>`;
  if (existing.is_active && !newActive) await logActivity(req, 'Disabled administrator', 'admins', id, label);
  else if (!existing.is_active && newActive) await logActivity(req, 'Enabled administrator', 'admins', id, label);
  if (hash) await logActivity(req, 'Reset administrator password', 'admins', id, label);
  if (('name' in v && v.name !== existing.name) || ('email' in v && v.email !== existing.email)) {
    await logActivity(req, 'Edited administrator', 'admins', id, label);
  }
  res.json(await get(id));
});

router.delete('/:id', async (req, res) => {
  const id = toId(req.params.id);
  const existing = id && await get(id);
  if (!existing) throw notFound();
  if (existing.is_active && (await otherActiveAdmins(id)) === 0) {
    throw new HttpError(400, 'You cannot delete the only active administrator.');
  }
  await db.run('DELETE FROM admins WHERE id = $1', [id]);
  await logActivity(req, 'Deleted administrator', 'admins', id, `${existing.name} <${existing.email}>`);
  res.json({ ok: true });
});

module.exports = router;
