'use strict';
/**
 * SECRETARIAT AUTHENTICATION: completely separate from the administrator login.
 *   - its own users (sec_users), sessions (sec_sessions) and cookie (wod_sec)
 *   - a Secretariat session can never open the admin dashboard, and an admin session is not a Secretariat session
 *   - roles: "lead" (full access + manages the team) and "staff" (only the modules they are granted)
 *   - the first Lead is created through a one-time setup (browser with a secret code, or `npm run create-secretariat`);
 *     no default password exists anywhere.
 */
const express = require('express');
const bcrypt = require('bcryptjs');
const crypto = require('crypto');
const db = require('../../db');
const { config } = require('../../config');
const { HttpError, validate, cleanStr, strongPassword, toId } = require('../../lib');
const { loginLimiter, clientIp } = require('../../middleware');
const { sameToken } = require('../util');
const { audit, staffActor, publicActor } = require('../audit');

const COOKIE = 'wod_sec';
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');

/** Permission keys. The Lead implicitly has all of them. */
const MODULES = {
  documents: 'Documents & Reports', minutes: 'Meeting Minutes', meetings: 'Meetings & Calendar', members: 'Membership Records',
  members_sensitive: 'Members: see contact details & private notes', attendance: 'Attendance', communications: 'Communications',
  registrations: 'Registrations', payment_verification: 'Verify registration payments (check the church account, mark paid or rejected)', decisions: 'Decisions & Action Points', archives: 'Archives', platforms: 'Platform Management',
  confidential: 'Read & write CONFIDENTIAL records',
};
const MODULE_KEYS = Object.keys(MODULES);

const flags = () => ({ httpOnly: true, sameSite: 'strict', secure: config.prodLike, path: '/' });
const DUMMY_HASH = bcrypt.hashSync('not-a-real-password', config.bcryptRounds);

function present(u) {
  const perms = Array.isArray(u.permissions) ? u.permissions.filter((p) => MODULE_KEYS.includes(p)) : [];
  return { id: u.id, name: u.name, email: u.email, role: u.role, permissions: u.role === 'lead' ? MODULE_KEYS : perms, is_active: u.is_active };
}

async function createSession(userId, req, res) {
  const tok = crypto.randomBytes(32).toString('base64url');
  const expires = new Date(Date.now() + config.sessionHours * 3600 * 1000);
  await db.run('INSERT INTO sec_sessions (id, user_id, expires_at, ip, user_agent) VALUES ($1,$2,$3,$4,$5)', [sha(tok), userId, expires, clientIp(req), String(req.get('user-agent') || '').slice(0, 300)]);
  res.cookie(COOKIE, tok, { ...flags(), expires });
}

/** Loads req.staff (or null) from the cookie. */
async function loadStaff(req, res, next) {
  req.staff = null;
  const tok = req.cookies && req.cookies[COOKIE];
  if (tok && typeof tok === 'string' && tok.length < 100) {
    const row = await db.get(`SELECT s.id AS sid, s.expires_at, u.* FROM sec_sessions s JOIN sec_users u ON u.id = s.user_id WHERE s.id = $1 AND s.expires_at > now()`, [sha(tok)]);
    if (row && row.is_active) {
      const p = present(row);
      req.staff = { ...p, sid: row.sid, can: (perm) => p.role === 'lead' || p.permissions.includes(perm) };
      const remaining = Date.parse(row.expires_at.replace(' ', 'T') + 'Z') - Date.now();
      if (remaining < (config.sessionHours * 3600 * 1000) / 2) {
        const expires = new Date(Date.now() + config.sessionHours * 3600 * 1000);
        await db.run('UPDATE sec_sessions SET expires_at = $1 WHERE id = $2', [expires, row.sid]);
        res.cookie(COOKIE, tok, { ...flags(), expires });
      }
    }
  }
  next();
}

/** Guard: must be signed-in Secretariat staff; optionally holding permission `perm` (any one of an array). */
const requireStaff = (perm) => (req, res, next) => {
  if (!req.staff) return next(new HttpError(401, 'Please sign in to the Secretariat workspace.'));
  if (perm) {
    const ok = Array.isArray(perm) ? perm.some((p) => req.staff.can(p)) : req.staff.can(perm);
    if (!ok) return next(new HttpError(403, 'You do not have permission to use this part of the workspace. Ask the Secretariat Lead.'));
  }
  next();
};
const requireLead = (req, res, next) => (req.staff && req.staff.role === 'lead' ? next() : next(new HttpError(req.staff ? 403 : 401, req.staff ? 'Only the Secretariat Lead can do this.' : 'Please sign in to the Secretariat workspace.')));

async function purgeSessions() { try { await db.run('DELETE FROM sec_sessions WHERE expires_at <= now()'); } catch { /* migration not applied yet */ } }

/* ================================ routes ================================ */
const router = express.Router();

const needsSetup = async (q = db) => (await q.get('SELECT COUNT(*)::int AS c FROM sec_users')).c === 0;
const setupToken = () => config.secretariatSetupToken;
const tokenRequired = () => config.prodLike;
const setupEnabled = () => !tokenRequired() || !!setupToken();

router.get('/auth/setup-status', async (req, res) => {
  const needed = await needsSetup();
  res.json({ needed, enabled: needed && setupEnabled(), tokenRequired: tokenRequired() });
});

router.post('/auth/setup', loginLimiter, async (req, res) => {
  if (!(await needsSetup())) throw new HttpError(403, 'Setup is already complete. Please sign in.');
  if (!setupEnabled()) throw new HttpError(403, 'Browser setup is disabled on this server. Set SECRETARIAT_SETUP_TOKEN (or SETUP_TOKEN) in Render -> Environment, or run "npm run create-secretariat" on your computer.');
  if (tokenRequired() && !sameToken(req.body && req.body.token, setupToken())) throw new HttpError(403, 'The setup code is not correct.', { token: 'Incorrect setup code' });
  const v = validate({ name: { type: 'text', max: 120, required: true }, email: { type: 'email', required: true } }, req.body);
  const problem = strongPassword(req.body && req.body.password, v.email);
  if (problem) throw new HttpError(400, problem, { password: problem });
  const hash = await bcrypt.hash(req.body.password, config.bcryptRounds);
  const id = await db.tx(async (t) => {
    await t.run('SELECT pg_advisory_xact_lock(7311003)');
    if (!(await needsSetup(t))) throw new HttpError(403, 'Setup is already complete. Please sign in.');
    return (await t.get(`INSERT INTO sec_users (name, email, password_hash, role) VALUES ($1,$2,$3,'lead') RETURNING id`, [v.name, v.email, hash])).id;
  });
  await createSession(id, req, res);
  await db.run('UPDATE sec_users SET last_login_at = now() WHERE id = $1', [id]);
  await audit(req, publicActor(v.name), 'Created the first Secretariat Lead', 'sec_users', id, v.email);
  res.status(201).json({ ok: true });
});

router.post('/auth/login', loginLimiter, async (req, res) => {
  const email = cleanStr(req.body && req.body.email, 254).toLowerCase();
  const password = typeof (req.body && req.body.password) === 'string' ? req.body.password : '';
  if (!email || !password) throw new HttpError(400, 'Enter your email and password.');
  const u = await db.get('SELECT * FROM sec_users WHERE lower(email) = $1', [email]);
  const ok = await bcrypt.compare(password.slice(0, 200), u ? u.password_hash : DUMMY_HASH);
  if (!u || !ok) { await audit(req, publicActor(email), 'Failed Secretariat sign-in', 'sec_users', '', 'Wrong email or password'); throw new HttpError(401, 'Incorrect email or password.'); }
  if (!u.is_active) throw new HttpError(403, 'This account is disabled. Ask the Secretariat Lead.');
  await createSession(u.id, req, res);
  await db.run('UPDATE sec_users SET last_login_at = now() WHERE id = $1', [u.id]);
  await audit(req, { type: 'secretariat', id: u.id, name: u.name }, 'Signed in', 'sec_users', u.id);
  res.json({ user: present(u) });
});

router.post('/auth/logout', async (req, res) => {
  const tok = req.cookies && req.cookies[COOKIE];
  if (tok && typeof tok === 'string' && tok.length < 100) await db.run('DELETE FROM sec_sessions WHERE id = $1', [sha(tok)]);
  res.clearCookie(COOKIE, flags());
  res.json({ ok: true });
});

router.get('/auth/me', (req, res) => {
  if (!req.staff) throw new HttpError(401, 'Not signed in.');
  const { id, name, email, role, permissions } = req.staff;
  res.json({ user: { id, name, email, role, permissions }, modules: MODULES });
});

router.post('/auth/change-password', requireStaff(), async (req, res) => {
  const { current_password: cur, new_password: next } = req.body || {};
  if (typeof cur !== 'string' || typeof next !== 'string') throw new HttpError(400, 'Enter your current and new password.');
  const u = await db.get('SELECT * FROM sec_users WHERE id = $1', [req.staff.id]);
  if (!(await bcrypt.compare(cur.slice(0, 200), u.password_hash))) throw new HttpError(400, 'Your current password is incorrect.', { current_password: 'Incorrect password' });
  const problem = strongPassword(next, u.email);
  if (problem) throw new HttpError(400, problem, { new_password: problem });
  if (next === cur) throw new HttpError(400, 'Choose a password that is different from the current one.', { new_password: 'Must be different' });
  await db.run('UPDATE sec_users SET password_hash = $1, updated_at = now() WHERE id = $2', [await bcrypt.hash(next, config.bcryptRounds), u.id]);
  await db.run('DELETE FROM sec_sessions WHERE user_id = $1 AND id <> $2', [u.id, req.staff.sid]);
  await audit(req, staffActor(req), 'Changed own password', 'sec_users', u.id);
  res.json({ ok: true });
});

/* ---------- team management (Lead only) ---------- */
const team = express.Router();
team.use(requireLead);
const cleanPerms = (p) => {
  if (!Array.isArray(p)) return [];
  const bad = p.filter((x) => !MODULE_KEYS.includes(x));
  if (bad.length) throw new HttpError(400, 'Unknown permission: ' + bad.join(', '), { permissions: 'Unknown permission' });
  return [...new Set(p)];
};
const COLS = 'id, name, email, role, permissions, is_active, last_login_at, created_at';

team.get('/', async (req, res) => res.json({ items: (await db.all(`SELECT ${COLS} FROM sec_users ORDER BY role DESC, created_at, id`)), modules: MODULES }));

team.post('/', async (req, res) => {
  const v = validate({ name: { type: 'text', max: 120, required: true }, email: { type: 'email', required: true } }, req.body);
  const problem = strongPassword(req.body && req.body.password, v.email);
  if (problem) throw new HttpError(400, problem, { password: problem });
  if (await db.get('SELECT 1 AS x FROM sec_users WHERE lower(email) = $1', [v.email])) throw new HttpError(409, 'A Secretariat user with this email already exists.', { email: 'Already in use' });
  const perms = cleanPerms(req.body.permissions);
  const row = await db.get(`INSERT INTO sec_users (name, email, password_hash, role, permissions, created_by) VALUES ($1,$2,$3,'staff',$4::jsonb,$5) RETURNING ${COLS}`,
    [v.name, v.email, await bcrypt.hash(req.body.password, config.bcryptRounds), JSON.stringify(perms), req.staff.id]);
  await audit(req, staffActor(req), 'Added Secretariat staff member', 'sec_users', row.id, `${v.name} <${v.email}> [${perms.join(', ')}]`);
  res.status(201).json(row);
});

team.put('/:id', async (req, res) => {
  const id = toId(req.params.id); const cur = id && await db.get('SELECT * FROM sec_users WHERE id = $1', [id]);
  if (!cur) throw new HttpError(404, 'User not found.');
  const b = req.body || {};
  const v = validate({ name: { type: 'text', max: 120 }, email: { type: 'email' } }, b, { partial: true });
  if (v.email && v.email !== cur.email && await db.get('SELECT 1 AS x FROM sec_users WHERE lower(email) = $1 AND id <> $2', [v.email, id])) throw new HttpError(409, 'A Secretariat user with this email already exists.', { email: 'Already in use' });
  const perms = 'permissions' in b ? cleanPerms(b.permissions) : cur.permissions;
  const active = 'is_active' in b ? ((b.is_active === true || b.is_active === 1 || b.is_active === '1') ? 1 : 0) : cur.is_active;
  if (cur.role === 'lead' && !active) throw new HttpError(400, 'The Secretariat Lead account cannot be disabled here.');
  let hash = null;
  if (b.password) { const pr = strongPassword(b.password, v.email || cur.email); if (pr) throw new HttpError(400, pr, { password: pr }); hash = await bcrypt.hash(b.password, config.bcryptRounds); }
  const row = await db.get(`UPDATE sec_users SET name = $1, email = $2, permissions = $3::jsonb, is_active = $4, password_hash = COALESCE($5, password_hash), updated_at = now() WHERE id = $6 RETURNING ${COLS}`,
    [v.name ?? cur.name, v.email ?? cur.email, JSON.stringify(perms), active, hash, id]);
  if (!active || hash) await db.run('DELETE FROM sec_sessions WHERE user_id = $1', [id]); // signed out everywhere
  await audit(req, staffActor(req), hash ? 'Reset a Secretariat user password / changed access' : 'Changed Secretariat staff access', 'sec_users', id, `${row.name} [${perms.join(', ')}]${active ? '' : ' DISABLED'}`);
  res.json(row);
});

router.use('/team', requireStaff(), team);

/** Recent audit entries for the Lead (who did what). */
router.get('/audit', requireLead, async (req, res) => {
  const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 50, 1), 200);
  const s = String(req.query.q || '').trim().slice(0, 100);
  const rows = s
    ? await db.all(`SELECT * FROM ext_audit_log WHERE action ILIKE $1 OR actor_name ILIKE $1 OR details ILIKE $1 ORDER BY id DESC LIMIT $2`, ['%' + s.replace(/[%_\\]/g, '\\$&') + '%', limit])
    : await db.all('SELECT * FROM ext_audit_log ORDER BY id DESC LIMIT $1', [limit]);
  res.json({ items: rows });
});

module.exports = { router, loadStaff, requireStaff, requireLead, purgeSessions, MODULES, MODULE_KEYS, present, COOKIE };
