'use strict';
const express = require('express');
const db = require('../db');
const { HttpError, validate, like, cleanStr, toId } = require('../lib');
const { requireAuth, contactLimiter, logActivity } = require('../middleware');

const router = express.Router();

const spec = {
  name: { type: 'text', max: 120, required: true },
  email: { type: 'email', required: true },
  phone: { type: 'text', max: 40 },
  subject: { type: 'text', max: 100 },
  message: { type: 'long', max: 5000, required: true },
};
const getRow = (id) => db.get('SELECT * FROM contact_messages WHERE id = $1', [id]);
const notFound = () => new HttpError(404, 'Message not found.');

// PUBLIC: used by the contact form on the website.
router.post('/', contactLimiter, async (req, res) => {
  const body = req.body || {};
  // Honeypot: real visitors never see/fill this hidden field. Pretend success so bots don't retry.
  if (cleanStr(body.website, 200)) return res.status(201).json({ ok: true });
  const v = validate(spec, body);
  await db.run('INSERT INTO contact_messages (name, email, phone, subject, message) VALUES ($1,$2,$3,$4,$5)',
    [v.name, v.email, v.phone, v.subject, v.message]);
  res.status(201).json({ ok: true });
});

router.get('/', requireAuth, async (req, res) => {
  const where = []; const params = [];
  const add = (v) => { params.push(v); return '$' + params.length; };
  const q = String(req.query.q || '').trim().slice(0, 100);
  if (q) {
    const p = add(like(q));
    where.push(`(name ILIKE ${p} ESCAPE '\\' OR email ILIKE ${p} ESCAPE '\\' OR subject ILIKE ${p} ESCAPE '\\' OR message ILIKE ${p} ESCAPE '\\')`);
  }
  if (req.query.status === 'unread') where.push('is_read = 0');
  if (req.query.status === 'read') where.push('is_read = 1');
  if (req.query.subject) where.push(`subject = ${add(String(req.query.subject))}`);
  const W = where.length ? 'WHERE ' + where.join(' AND ') : '';
  const total = (await db.get(`SELECT COUNT(*)::int AS c FROM contact_messages ${W}`, params)).c;
  const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 20, 1), 100);
  const pages = Math.max(1, Math.ceil(total / limit));
  const page = Math.min(Math.max(parseInt(req.query.page, 10) || 1, 1), pages);
  const items = await db.all(`SELECT * FROM contact_messages ${W} ORDER BY created_at DESC, id DESC LIMIT ${add(limit)} OFFSET ${add((page - 1) * limit)}`, params);
  const unread = (await db.get('SELECT COUNT(*)::int AS c FROM contact_messages WHERE is_read = 0')).c;
  const subjects = (await db.all("SELECT DISTINCT subject FROM contact_messages WHERE subject != '' ORDER BY subject")).map((r) => r.subject);
  res.json({ items, total, page, pages, limit, unread, subjects });
});

router.get('/:id', requireAuth, async (req, res) => {
  const id = toId(req.params.id);
  const row = id && await getRow(id);
  if (!row) throw notFound();
  res.json(row);
});

router.put('/:id', requireAuth, async (req, res) => {
  const id = toId(req.params.id);
  const row = id && await getRow(id);
  if (!row) throw notFound();
  const v = validate({ is_read: { type: 'bool', required: true } }, req.body);
  await db.run('UPDATE contact_messages SET is_read = $1 WHERE id = $2', [v.is_read, row.id]);
  res.json({ ...row, is_read: v.is_read });
});

router.delete('/:id', requireAuth, async (req, res) => {
  const id = toId(req.params.id);
  const row = id && await getRow(id);
  if (!row) throw notFound();
  await db.run('DELETE FROM contact_messages WHERE id = $1', [row.id]);
  await logActivity(req, 'Deleted message', 'messages', row.id, `From ${row.name}`);
  res.json({ ok: true });
});

module.exports = router;
