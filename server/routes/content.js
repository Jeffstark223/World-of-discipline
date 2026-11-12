'use strict';
/**
 * One well-tested CRUD implementation reused for sermons, events, ministries, leaders
 * and vision pillars. All SQL is parameterised ($1, $2 ...); column names come from the static
 * specs below, never from user input.
 *
 * GET routes are PUBLIC and return only published/active rows, unless the caller is a
 * signed-in admin (and does not pass ?public=1), in which case everything is returned.
 */
const express = require('express');
const db = require('../db');
const { HttpError, validate, like, toId } = require('../lib');
const { requireAuth, logActivity } = require('../middleware');
const { removeUploaded } = require('../uploads');

const TODAY = db.TODAY;

function crud(cfg) {
  const {
    table, label, spec, search = [], publicWhere = 'TRUE', order = 'id DESC',
    orderable = false, filters = {}, toggle = null, transform = (r) => r, beforeSave = () => {},
    publicOrder, labelOf = (r) => r.name || r.title || r.id, fileCols = [],
  } = cfg;
  // columns holding uploaded files: remove the file from storage when the row is deleted or the file is replaced
  const dropFiles = (before, after) => Promise.all(fileCols.map((c) => (before[c] && (!after || after[c] !== before[c]) ? removeUploaded(before[c]) : null)));
  const router = express.Router();
  const getRow = (id) => db.get(`SELECT * FROM ${table} WHERE id = $1`, [id]);
  const isAdminView = (req) => !!req.admin && req.query.public !== '1';
  const lbl = typeof label === 'function' ? label : () => label;
  const notFound = () => new HttpError(404, `${lbl({})} not found.`.replace(/^./, (c) => c.toUpperCase()));

  router.get('/', async (req, res) => {
    const admin = isAdminView(req);
    const where = []; const params = [];
    const add = (v) => { params.push(v); return '$' + params.length; };
    if (!admin) where.push(publicWhere);
    const q = String(req.query.q || '').trim().slice(0, 100);
    if (q && search.length) {
      const p = add(like(q));
      where.push('(' + search.map((c) => `${c} ILIKE ${p} ESCAPE '\\'`).join(' OR ') + ')');
    }
    for (const [name, fn] of Object.entries(filters)) {
      const val = req.query[name];
      if (val === undefined || val === '') continue;
      const sql = fn(String(val), add);
      if (sql) where.push(sql);
    }
    const W = where.length ? 'WHERE ' + where.join(' AND ') : '';
    const total = (await db.get(`SELECT COUNT(*)::int AS c FROM ${table} ${W}`, params)).c;
    const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || (admin ? 20 : 100), 1), 200);
    const pages = Math.max(1, Math.ceil(total / limit));
    const page = Math.min(Math.max(parseInt(req.query.page, 10) || 1, 1), pages);
    const ord = (!admin && publicOrder ? publicOrder(req.query) : null) || (typeof order === 'function' ? order(req.query) : order);
    const items = (await db.all(`SELECT * FROM ${table} ${W} ORDER BY ${ord} LIMIT ${add(limit)} OFFSET ${add((page - 1) * limit)}`, params)).map(transform);
    res.json({ items, total, page, pages, limit });
  });

  // Reorder must be registered before /:id
  if (orderable) {
    router.post('/reorder', requireAuth, async (req, res) => {
      const ids = Array.isArray(req.body && req.body.ids) ? req.body.ids.map(toId) : [];
      if (!ids.length || ids.length > 1000 || ids.some((n) => n === null)) throw new HttpError(400, 'Nothing to reorder.');
      // one atomic statement: row N in the list gets display_order N
      await db.run(`UPDATE ${table} AS t SET display_order = v.ord::int, updated_at = now()
                    FROM unnest($1::int[]) WITH ORDINALITY AS v(id, ord) WHERE t.id = v.id`, [ids]);
      await logActivity(req, `Reordered ${lbl({})}s`, table, '', `${ids.length} items`);
      res.json({ ok: true });
    });
  }

  router.get('/:id', async (req, res) => {
    const id = toId(req.params.id);
    const row = id && await getRow(id);
    if (!row || (!isAdminView(req) && !(await db.get(`SELECT 1 AS x FROM ${table} WHERE id = $1 AND ${publicWhere}`, [row.id])))) throw notFound();
    res.json(transform(row));
  });

  router.post('/', requireAuth, async (req, res) => {
    const v = validate(spec, req.body);
    beforeSave(v, null);
    if (orderable && !(req.body && req.body.display_order)) {
      v.display_order = (await db.get(`SELECT COALESCE(MAX(display_order),0)+1 AS n FROM ${table}`)).n;
    }
    if ('created_by' in (cfg.extraCols || {})) v.created_by = req.admin.id;
    const keys = Object.keys(v);
    const row = await db.get(`INSERT INTO ${table} (${keys.join(',')}) VALUES (${keys.map((_, i) => '$' + (i + 1)).join(',')}) RETURNING *`, keys.map((k) => v[k]));
    await logActivity(req, `Added ${lbl(row)}`, table, row.id, labelOf(row));
    res.status(201).json(transform(row));
  });

  router.put('/:id', requireAuth, async (req, res) => {
    const id = toId(req.params.id);
    const existing = id && await getRow(id);
    if (!existing) throw notFound();
    const v = validate(spec, req.body, { partial: true });
    beforeSave(v, existing);
    const keys = Object.keys(v);
    let row = existing;
    if (keys.length) {
      row = await db.get(`UPDATE ${table} SET ${keys.map((k, i) => `${k} = $${i + 1}`).join(', ')}, updated_at = now() WHERE id = $${keys.length + 1} RETURNING *`,
        [...keys.map((k) => v[k]), existing.id]);
    }
    await dropFiles(existing, row);
    let action = `Edited ${lbl(row)}`;
    if (toggle && keys.length === 1 && keys[0] === toggle.field && v[toggle.field] !== existing[toggle.field]) {
      action = `${v[toggle.field] ? toggle.on : toggle.off} ${lbl(row)}`;
    }
    await logActivity(req, action, table, row.id, labelOf(row));
    res.json(transform(row));
  });

  router.delete('/:id', requireAuth, async (req, res) => {
    const id = toId(req.params.id);
    const existing = id && await getRow(id);
    if (!existing) throw notFound();
    await db.run(`DELETE FROM ${table} WHERE id = $1`, [existing.id]);
    await dropFiles(existing, null);
    await logActivity(req, `Deleted ${lbl(existing)}`, table, existing.id, labelOf(existing));
    res.json({ ok: true });
  });

  return router;
}

const status2 = (col, on, off) => (val) => (val === on ? `${col} = 1` : val === off ? `${col} = 0` : null);

const sermons = crud({
  table: 'sermons', label: 'sermon',
  spec: {
    title: { type: 'text', max: 200, required: true },
    speaker: { type: 'text', max: 120 },
    preached_on: { type: 'date', required: true, label: 'date' },
    duration: { type: 'text', max: 40 },
    description: { type: 'long', max: 5000 },
    series: { type: 'text', max: 120, label: 'series' },
    thumbnail_url: { type: 'url', label: 'thumbnail' },
    video_url: { type: 'url', label: 'video link' },
    audio_url: { type: 'url', label: 'audio link' },
    is_featured: { type: 'bool', default: 0 },
    is_published: { type: 'bool', default: 1 },
  },
  extraCols: { created_by: 1 },
  fileCols: ['thumbnail_url', 'video_url', 'audio_url'],
  search: ['title', 'speaker', 'series', 'description'],
  order: 'preached_on DESC, id DESC',
  publicWhere: 'is_published = 1',
  publicOrder: (q) => (q.featured_first === '1' ? 'is_featured DESC, preached_on DESC, id DESC' : null),
  filters: {
    status: status2('is_published', 'published', 'draft'),
    featured: (v) => (v === '1' ? 'is_featured = 1' : null),
    series: (v, add) => `series = ${add(v)}`,
  },
  toggle: { field: 'is_published', on: 'Published', off: 'Unpublished' },
});

const events = crud({
  table: 'events', label: 'event',
  spec: {
    name: { type: 'text', max: 200, required: true, label: 'event name' },
    description: { type: 'long', max: 5000 },
    event_date: { type: 'date', required: true, label: 'date' },
    start_time: { type: 'time', label: 'start time' },
    end_time: { type: 'time', label: 'end time' },
    extra_info: { type: 'text', max: 200, label: 'extra info' },
    location: { type: 'text', max: 200 },
    category: { type: 'text', max: 60, label: 'category' },
    image_url: { type: 'url', label: 'image' },
    registration_url: { type: 'url', label: 'registration link' },
    status: { type: 'enum', values: ['draft', 'published', 'cancelled'], default: 'published' },
  },
  extraCols: { created_by: 1 },
  search: ['name', 'description', 'location', 'category'],
  order: (q) => (q.when === 'past' ? 'event_date DESC, start_time DESC' : q.when === 'upcoming' ? 'event_date ASC, start_time ASC' : 'event_date DESC, start_time DESC'),
  publicWhere: "status = 'published'",
  filters: {
    status: (v, add) => (['draft', 'published', 'cancelled'].includes(v) ? `status = ${add(v)}` : null),
    when: (v) => (v === 'upcoming' ? `event_date >= ${TODAY}` : v === 'past' ? `event_date < ${TODAY}` : null),
  },
  beforeSave(v, existing) {
    const s = 'start_time' in v ? v.start_time : existing && existing.start_time;
    const e = 'end_time' in v ? v.end_time : existing && existing.end_time;
    if (s && e && e <= s) throw new HttpError(400, 'Please fix the highlighted fields.', { end_time: 'End time must be after the start time' });
  },
});

const ministries = crud({
  table: 'ministries', label: 'ministry', orderable: true,
  spec: {
    name: { type: 'text', max: 120, required: true, label: 'ministry name' },
    description: { type: 'long', max: 2000 },
    icon: { type: 'text', max: 16 },
    image_url: { type: 'url', label: 'image' },
    leader_name: { type: 'text', max: 120, label: 'leader' },
    meeting_info: { type: 'text', max: 300, label: 'meeting information' },
    contact_info: { type: 'text', max: 300, label: 'contact information' },
    display_order: { type: 'int', min: 0, max: 100000, default: 0 },
    is_active: { type: 'bool', default: 1 },
  },
  search: ['name', 'description', 'leader_name'],
  order: 'display_order, id',
  publicWhere: 'is_active = 1',
  filters: { status: status2('is_active', 'active', 'disabled') },
  toggle: { field: 'is_active', on: 'Enabled', off: 'Disabled' },
});

const leaders = crud({
  table: 'leaders', label: 'leader', orderable: true,
  spec: {
    name: { type: 'text', max: 120, required: true },
    position: { type: 'text', max: 120, label: 'position' },
    bio: { type: 'long', max: 3000, label: 'biography' },
    image_url: { type: 'url', label: 'profile image' },
    social_links: { type: 'social', label: 'social links' },
    display_order: { type: 'int', min: 0, max: 100000, default: 0 },
    is_active: { type: 'bool', default: 1 },
  },
  search: ['name', 'position', 'bio'],
  order: 'display_order, id',
  publicWhere: 'is_active = 1',
  filters: { status: status2('is_active', 'active', 'disabled') },
  transform: (r) => ({ ...r, social_links: safeJson(r.social_links) }),
  toggle: { field: 'is_active', on: 'Enabled', off: 'Disabled' },
});

const pillars = crud({
  table: 'vision_pillars', label: (r) => (r.section === 'core_value' ? 'core value' : 'vision pillar'),
  orderable: true,
  spec: {
    section: { type: 'enum', values: ['pillar', 'core_value'], default: 'pillar' },
    icon: { type: 'text', max: 16 },
    title: { type: 'text', max: 120, required: true },
    description: { type: 'long', max: 600 },
    display_order: { type: 'int', min: 0, max: 100000, default: 0 },
    is_active: { type: 'bool', default: 1 },
  },
  search: ['title', 'description'],
  order: 'section, display_order, id',
  publicWhere: 'is_active = 1',
  filters: {
    section: (v, add) => (['pillar', 'core_value'].includes(v) ? `section = ${add(v)}` : null),
    status: status2('is_active', 'active', 'disabled'),
  },
  toggle: { field: 'is_active', on: 'Enabled', off: 'Disabled' },
});

function safeJson(s) { try { const o = JSON.parse(s); return o && typeof o === 'object' ? o : {}; } catch { return {}; } }

module.exports = { sermons, events, ministries, leaders, pillars, safeJson };
