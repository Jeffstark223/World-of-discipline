'use strict';
const express = require('express');
const db = require('../db');
const { like } = require('../lib');
const { requireAuth, logActivity } = require('../middleware');
const { storageStatus } = require('../storage-status');
const { exportAll } = require('../export');

const router = express.Router();
router.use(requireAuth);

const count = async (sql) => (await db.get(sql)).c;

// Every number below is a live COUNT from the database.
router.get('/dashboard', async (req, res) => {
  const [sermons, upcoming, ministries, leaders, gallery, unread, admins] = await Promise.all([
    count('SELECT COUNT(*)::int AS c FROM sermons'),
    count(`SELECT COUNT(*)::int AS c FROM events WHERE status = 'published' AND event_date >= ${db.TODAY}`),
    count('SELECT COUNT(*)::int AS c FROM ministries'),
    count('SELECT COUNT(*)::int AS c FROM leaders'),
    count('SELECT COUNT(*)::int AS c FROM gallery'),
    count('SELECT COUNT(*)::int AS c FROM contact_messages WHERE is_read = 0'),
    count('SELECT COUNT(*)::int AS c FROM admins WHERE is_active = 1'),
  ]);
  const [recent_sermons, upcoming_events, recent_messages, recent_activity] = await Promise.all([
    db.all('SELECT id, title, speaker, preached_on, is_published FROM sermons ORDER BY preached_on DESC, id DESC LIMIT 5'),
    db.all(`SELECT id, name, event_date, start_time, location, status FROM events WHERE status = 'published' AND event_date >= ${db.TODAY} ORDER BY event_date, start_time LIMIT 5`),
    db.all('SELECT id, name, subject, message, is_read, created_at FROM contact_messages ORDER BY created_at DESC, id DESC LIMIT 5'),
    db.all('SELECT id, admin_name, admin_email, action, resource, details, created_at FROM activity_logs ORDER BY id DESC LIMIT 8'),
  ]);
  const { status, problems } = storageStatus();
  res.json({
    stats: { sermons, upcoming_events: upcoming, ministries, leaders, gallery, unread_messages: unread, active_admins: admins },
    recent_sermons, upcoming_events, recent_messages, recent_activity,
    storage: { status, problems },
  });
});

router.get('/activity', async (req, res) => {
  const where = []; const params = [];
  const add = (v) => { params.push(v); return '$' + params.length; };
  const q = String(req.query.q || '').trim().slice(0, 100);
  if (q) {
    const p = add(like(q));
    where.push(`(admin_name ILIKE ${p} ESCAPE '\\' OR admin_email ILIKE ${p} ESCAPE '\\' OR action ILIKE ${p} ESCAPE '\\' OR resource ILIKE ${p} ESCAPE '\\' OR details ILIKE ${p} ESCAPE '\\')`);
  }
  if (req.query.admin_id) where.push(`admin_id = ${add(Math.min(Number(req.query.admin_id) || 0, 2147483647))}`);
  const W = where.length ? 'WHERE ' + where.join(' AND ') : '';
  const total = (await db.get(`SELECT COUNT(*)::int AS c FROM activity_logs ${W}`, params)).c;
  const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 25, 1), 100);
  const pages = Math.max(1, Math.ceil(total / limit));
  const page = Math.min(Math.max(parseInt(req.query.page, 10) || 1, 1), pages);
  const items = await db.all(`SELECT * FROM activity_logs ${W} ORDER BY id DESC LIMIT ${add(limit)} OFFSET ${add((page - 1) * limit)}`, params);
  res.json({ items, total, page, pages, limit });
});

// Downloads a JSON copy of all content, messages and administrator accounts (passwords stay one-way hashes).
router.get('/settings/backup', async (req, res) => {
  const data = await exportAll();
  await logActivity(req, 'Downloaded data backup', 'settings');
  const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-');
  res.set('Content-Type', 'application/json; charset=utf-8');
  res.set('Content-Disposition', `attachment; filename="wod-backup-${stamp}.json"`);
  res.send(JSON.stringify(data, null, 2));
});

module.exports = router;
