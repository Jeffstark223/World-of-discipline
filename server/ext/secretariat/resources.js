'use strict';
/**
 * Secretariat modules. Every module is a real, working CRUD area (no decorative pages).
 *
 * Access rules (enforced here, on the server, for every request):
 *   - a module needs its permission key (the Lead has all)
 *   - CONFIDENTIAL records (documents, minutes, communications) are invisible to staff without the "confidential" permission
 *   - members' contact details and private notes are hidden from staff without "members_sensitive"
 *   - only the Lead can delete records (staff can archive); finalised minutes can only be reopened by the Lead
 *   - every create / edit / delete / publish-type action is written to the audit log
 */
const express = require('express');
const db = require('../../db');
const { HttpError, validate, like, toId, cleanStr, isDate } = require('../../lib');
const { requireStaff } = require('./auth');
const { pageParams, todayUtc } = require('../util');
const { sendCSV } = require('../csv');
const { audit, staffActor } = require('../audit');

const A = (req, action, resource, id, details) => audit(req, staffActor(req), action, resource, id, details);
const CONF = ['general', 'confidential'];
const nullDates = (v, keys) => { for (const k of keys) if (k in v && v[k] === '') v[k] = null; };
const fkOrNull = async (val, table, what) => {
  if (val === undefined || val === null || val === '') return null;
  const id = toId(val); if (!id || !(await db.get(`SELECT 1 AS x FROM ${table} WHERE id = $1`, [id]))) throw new HttpError(400, `The selected ${what} does not exist.`, {});
  return id;
};
const confGuard = (req, v, existing) => {
  if (v.confidentiality === 'confidential' && !req.staff.can('confidential')) throw new HttpError(403, 'You do not have permission to mark records as confidential.');
  if (existing && existing.confidentiality === 'confidential' && !req.staff.can('confidential')) throw new HttpError(404, 'Record not found.');
};

function secCrud(cfg) {
  const { table, perm, label, spec, search = [], order = 'id DESC', filters = {}, confidential = false, nullable = [], transform = (r) => r,
    beforeSave = async () => {}, where = () => [], labelOf = (r) => r.title || r.name || r.full_name || r.description || r.id, allowDelete = true, jsonCols = [] } = cfg;
  const r = express.Router();
  r.use(requireStaff(perm));
  const visible = (req, row) => !(confidential && row.confidentiality === 'confidential' && !req.staff.can('confidential'));
  const notFound = () => new HttpError(404, `${label} not found.`);
  const dbVal = (k, val) => (jsonCols.includes(k) ? JSON.stringify(val) : val);

  r.get('/', async (req, res) => {
    const w = []; const params = []; const add = (v) => { params.push(v); return '$' + params.length; };
    if (confidential && !req.staff.can('confidential')) w.push("confidentiality = 'general'");
    w.push(...where(req, add));
    const q = String(req.query.q || '').trim().slice(0, 100);
    if (q && search.length) { const k = add(like(q)); w.push('(' + search.map((c) => `${c}::text ILIKE ${k} ESCAPE '\\'`).join(' OR ') + ')'); }
    for (const [name, fn] of Object.entries(filters)) { const val = req.query[name]; if (val !== undefined && val !== '') { const s = fn(String(val), add); if (s) w.push(s); } }
    const W = w.length ? 'WHERE ' + w.join(' AND ') : '';
    const { limit, page } = pageParams(req.query, 20);
    const total = (await db.get(`SELECT COUNT(*)::int AS c FROM ${table} ${W}`, params)).c;
    const ord = typeof order === 'function' ? order(req.query) : order;
    const items = await db.all(`SELECT * FROM ${table} ${W} ORDER BY ${ord} LIMIT ${add(limit)} OFFSET ${add((page - 1) * limit)}`, params);
    res.json({ items: items.map((x) => transform(x, req.staff)), total, page, pages: Math.max(1, Math.ceil(total / limit)), limit });
  });

  r.get('/:id', async (req, res) => {
    const id = toId(req.params.id); const row = id && await db.get(`SELECT * FROM ${table} WHERE id = $1`, [id]);
    if (!row || !visible(req, row) || (where(req, () => '$1').length && !(await cfg.matches?.(row, req)))) throw notFound();
    res.json(cfg.detail ? await cfg.detail(transform(row, req.staff), req) : transform(row, req.staff));
  });

  r.post('/', async (req, res) => {
    const v = validate(spec, req.body); nullDates(v, nullable);
    if (confidential) confGuard(req, v, null);
    await beforeSave(v, null, req);
    v.created_by = req.staff.id;
    const keys = Object.keys(v);
    const row = await db.get(`INSERT INTO ${table} (${keys.join(',')}) VALUES (${keys.map((_, i) => '$' + (i + 1)).join(',')}) RETURNING *`, keys.map((k) => dbVal(k, v[k])));
    await A(req, `Added ${label}`, table, row.id, labelOf(row));
    res.status(201).json(transform(row, req.staff));
  });

  r.put('/:id', async (req, res) => {
    const id = toId(req.params.id); const cur = id && await db.get(`SELECT * FROM ${table} WHERE id = $1`, [id]);
    if (!cur || !visible(req, cur) || (cfg.matches && !(await cfg.matches(cur, req)))) throw notFound();
    const v = validate(spec, req.body, { partial: true }); nullDates(v, nullable);
    if (confidential) confGuard(req, v, cur);
    await beforeSave(v, cur, req);
    const keys = Object.keys(v);
    let row = cur;
    if (keys.length) row = await db.get(`UPDATE ${table} SET ${keys.map((k, i) => `${k} = $${i + 1}`).join(', ')}, updated_at = now() WHERE id = $${keys.length + 1} RETURNING *`, [...keys.map((k) => dbVal(k, v[k])), id]);
    await A(req, `Edited ${label}`, table, id, labelOf(row));
    res.json(transform(row, req.staff));
  });

  if (allowDelete) {
    r.delete('/:id', async (req, res) => {
      if (req.staff.role !== 'lead') throw new HttpError(403, 'Only the Secretariat Lead can delete records. You can archive or close it instead.');
      const id = toId(req.params.id); const cur = id && await db.get(`SELECT * FROM ${table} WHERE id = $1`, [id]);
      if (!cur) throw notFound();
      if (cfg.beforeDelete) await cfg.beforeDelete(cur);
      await db.run(`DELETE FROM ${table} WHERE id = $1`, [id]);
      await A(req, `Deleted ${label}`, table, id, labelOf(cur));
      res.json({ ok: true });
    });
  }
  return r;
}

/* ---------------------------------- modules ---------------------------------- */
const R = express.Router();
const names = (v) => (Array.isArray(v) ? v : String(v || '').split('\n')).map((s) => cleanStr(s, 120)).filter(Boolean).slice(0, 300);

// ----- documents & reports
const documents = secCrud({
  table: 'sec_documents', perm: 'documents', label: 'document', confidential: true, nullable: [],
  spec: {
    title: { type: 'text', max: 200, required: true }, doc_type: { type: 'enum', values: ['report', 'document', 'correspondence', 'other'], default: 'report' },
    category: { type: 'text', max: 80 }, summary: { type: 'text', max: 500 }, body: { type: 'long', max: 100000 }, author_name: { type: 'text', max: 120 },
    doc_date: { type: 'date', required: true }, confidentiality: { type: 'enum', values: CONF, default: 'general' },
  },
  search: ['title', 'category', 'summary', 'body', 'author_name'], order: 'doc_date DESC, id DESC',
  where: () => ['is_archived = 0'],
  filters: { category: (v, add) => `category = ${add(v)}`, doc_type: (v, add) => ['report', 'document', 'correspondence', 'other'].includes(v) ? `doc_type = ${add(v)}` : null },
  matches: async (row) => row.is_archived === 0,
  async beforeSave(v, cur, req) { if (!cur && !v.author_name) v.author_name = req.staff.name; },
});
documents.post('/:id/archive', async (req, res) => {
  const id = toId(req.params.id); const cur = id && await db.get('SELECT * FROM sec_documents WHERE id = $1 AND is_archived = 0', [id]);
  if (!cur || (cur.confidentiality === 'confidential' && !req.staff.can('confidential'))) throw new HttpError(404, 'Document not found.');
  await db.run('UPDATE sec_documents SET is_archived = 1, archived_at = now(), updated_at = now() WHERE id = $1', [id]);
  await A(req, 'Archived document', 'sec_documents', id, cur.title); res.json({ ok: true });
});
R.use('/documents', documents);

// ----- meetings
const meetings = secCrud({
  table: 'sec_meetings', perm: 'meetings', label: 'meeting',
  spec: {
    title: { type: 'text', max: 200, required: true }, meeting_type: { type: 'text', max: 60 }, meeting_date: { type: 'date', required: true },
    start_time: { type: 'time' }, end_time: { type: 'time' }, venue: { type: 'text', max: 200 }, agenda: { type: 'long', max: 20000 }, notice: { type: 'long', max: 5000 },
    status: { type: 'enum', values: ['scheduled', 'completed', 'cancelled'], default: 'scheduled' }, notes: { type: 'long', max: 20000 },
  },
  search: ['title', 'venue', 'agenda', 'meeting_type'],
  order: (q) => (q.when === 'upcoming' ? 'meeting_date ASC, start_time ASC' : 'meeting_date DESC, start_time DESC'),
  filters: {
    status: (v, add) => (['scheduled', 'completed', 'cancelled'].includes(v) ? `status = ${add(v)}` : null),
    when: (v) => (v === 'upcoming' ? `meeting_date >= (now() at time zone 'utc')::date AND status = 'scheduled'` : v === 'past' ? `meeting_date < (now() at time zone 'utc')::date` : null),
  },
  async beforeSave(v, cur) {
    const s = 'start_time' in v ? v.start_time : cur && cur.start_time; const e = 'end_time' in v ? v.end_time : cur && cur.end_time;
    if (s && e && e <= s) throw new HttpError(400, 'Please fix the highlighted fields.', { end_time: 'End time must be after the start time' });
  },
});
R.use('/meetings', meetings);

// ----- minutes
const minutes = secCrud({
  table: 'sec_minutes', perm: 'minutes', label: 'meeting minutes', confidential: true, jsonCols: ['attendees'],
  spec: {
    title: { type: 'text', max: 200, required: true }, meeting_date: { type: 'date', required: true }, venue: { type: 'text', max: 200 },
    body: { type: 'long', max: 200000 }, confidentiality: { type: 'enum', values: CONF, default: 'general' },
  },
  search: ['title', 'body', 'venue', 'attendees'], order: 'meeting_date DESC, id DESC',
  where: () => ['is_archived = 0'], matches: async (row) => row.is_archived === 0,
  filters: { status: (v, add) => (['draft', 'finalized'].includes(v) ? `status = ${add(v)}` : null), meeting_id: (v, add) => (toId(v) ? `meeting_id = ${add(toId(v))}` : null) },
  async beforeSave(v, cur, req) {
    if (cur && cur.status === 'finalized') throw new HttpError(409, 'These minutes are finalised and locked. Only the Secretariat Lead can reopen them for editing.');
    const b = req.body || {};
    if ('attendees' in b) v.attendees = names(b.attendees);
    if ('meeting_id' in b) v.meeting_id = await fkOrNull(b.meeting_id, 'sec_meetings', 'meeting');
  },
  async detail(row) { return { ...row, decisions: await db.all('SELECT id, title, decided_on FROM sec_decisions WHERE minutes_id = $1 ORDER BY id', [row.id]) }; },
});
const minuteById = async (req) => { const id = toId(req.params.id); const m = id && await db.get('SELECT * FROM sec_minutes WHERE id = $1 AND is_archived = 0', [id]); if (!m || (m.confidentiality === 'confidential' && !req.staff.can('confidential'))) throw new HttpError(404, 'Minutes not found.'); return m; };
minutes.post('/:id/finalize', async (req, res) => {
  const m = await minuteById(req);
  if (m.status === 'finalized') throw new HttpError(409, 'These minutes are already finalised.');
  if (!m.body.trim()) throw new HttpError(409, 'Write the minutes before finalising them.');
  await db.run(`UPDATE sec_minutes SET status = 'finalized', finalized_at = now(), finalized_by = $1, updated_at = now() WHERE id = $2`, [req.staff.id, m.id]);
  await A(req, 'Finalised meeting minutes', 'sec_minutes', m.id, m.title); res.json({ ok: true });
});
minutes.post('/:id/reopen', async (req, res) => {
  if (req.staff.role !== 'lead') throw new HttpError(403, 'Only the Secretariat Lead can reopen finalised minutes.');
  const m = await minuteById(req);
  if (m.status !== 'finalized') throw new HttpError(409, 'These minutes are not finalised.');
  await db.run(`UPDATE sec_minutes SET status = 'draft', finalized_at = NULL, finalized_by = NULL, updated_at = now() WHERE id = $1`, [m.id]);
  await A(req, 'Reopened finalised minutes', 'sec_minutes', m.id, m.title); res.json({ ok: true });
});
minutes.post('/:id/archive', async (req, res) => {
  const m = await minuteById(req);
  if (m.status !== 'finalized') throw new HttpError(409, 'Finalise the minutes before archiving them.');
  await db.run('UPDATE sec_minutes SET is_archived = 1, updated_at = now() WHERE id = $1', [m.id]);
  await A(req, 'Archived meeting minutes', 'sec_minutes', m.id, m.title); res.json({ ok: true });
});
R.use('/minutes', minutes);

// ----- membership (contact details + private notes hidden unless "members_sensitive")
const SENSITIVE = ['phone', 'email', 'address', 'date_of_birth', 'notes'];
const members = secCrud({
  table: 'sec_members', perm: 'members', label: 'member', nullable: ['date_of_birth', 'join_date'],
  spec: {
    member_no: { type: 'text', max: 30 }, full_name: { type: 'text', max: 160, required: true, label: 'Full name' }, phone: { type: 'text', max: 40 }, email: { type: 'email' },
    address: { type: 'text', max: 300 }, date_of_birth: { type: 'date' }, gender: { type: 'text', max: 20 }, join_date: { type: 'date' },
    status: { type: 'enum', values: ['active', 'inactive'], default: 'active' }, department: { type: 'text', max: 80 }, notes: { type: 'long', max: 2000 },
  },
  search: ['full_name', 'member_no', 'department'], order: 'lower(full_name), id',
  filters: { status: (v, add) => (['active', 'inactive'].includes(v) ? `status = ${add(v)}` : null), department: (v, add) => `department = ${add(v)}` },
  transform(row, staff) {
    if (staff.can('members_sensitive')) return row;
    const out = { ...row, restricted: true };
    for (const k of SENSITIVE) out[k] = k === 'date_of_birth' ? null : '';
    return out;
  },
  async beforeSave(v, cur, req) {
    if (!req.staff.can('members_sensitive')) {
      const touched = SENSITIVE.filter((k) => k in (req.body || {}) && String(req.body[k] ?? '') !== String((cur && cur[k]) ?? ''));
      if (touched.length) throw new HttpError(403, 'You do not have permission to view or change members\' contact details and private notes.');
      for (const k of SENSITIVE) delete v[k];
    }
  },
});
members.get('/export/all.csv', async (req, res) => {
  if (!req.staff.can('members_sensitive')) throw new HttpError(403, 'Exporting membership records needs the permission to see members\' contact details.');
  const rows = await db.all('SELECT * FROM sec_members ORDER BY lower(full_name)');
  await A(req, 'Exported membership records', 'sec_members', '', `${rows.length} rows`);
  sendCSV(res, `membership-${todayUtc()}.csv`, [
    { label: 'Member no', key: 'member_no' }, { label: 'Full name', key: 'full_name' }, { label: 'Status', key: 'status' }, { label: 'Department', key: 'department' }, { label: 'Phone', key: 'phone' },
    { label: 'Email', key: 'email' }, { label: 'Address', key: 'address' }, { label: 'Date of birth', key: 'date_of_birth' }, { label: 'Gender', key: 'gender' }, { label: 'Joined', key: 'join_date' },
  ], rows);
});
R.use('/members', members);

// ----- communications (records only: nothing is sent from here)
const communications = secCrud({
  table: 'sec_communications', perm: 'communications', label: 'communication', confidential: true,
  spec: {
    comm_type: { type: 'enum', values: ['announcement', 'notice', 'bulletin', 'correspondence', 'internal'], default: 'announcement' },
    direction: { type: 'enum', values: ['outgoing', 'incoming', 'internal'], default: 'outgoing' }, title: { type: 'text', max: 200, required: true },
    body: { type: 'long', max: 50000 }, audience: { type: 'text', max: 200 }, counterparty: { type: 'text', max: 200 }, reference_no: { type: 'text', max: 60 },
    comm_date: { type: 'date', required: true }, status: { type: 'enum', values: ['draft', 'approved', 'issued'], default: 'draft' }, confidentiality: { type: 'enum', values: CONF, default: 'general' },
  },
  search: ['title', 'body', 'audience', 'counterparty', 'reference_no'], order: 'comm_date DESC, id DESC',
  filters: { comm_type: (v, add) => (['announcement', 'notice', 'bulletin', 'correspondence', 'internal'].includes(v) ? `comm_type = ${add(v)}` : null), status: (v, add) => (['draft', 'approved', 'issued'].includes(v) ? `status = ${add(v)}` : null) },
  async beforeSave(v, cur) { if (v.status === 'issued' && (!cur || cur.status !== 'issued')) v.issued_at = new Date(); },
});
R.use('/communications', communications);

// ----- platform register
R.use('/platforms', secCrud({
  table: 'sec_platforms', perm: 'platforms', label: 'platform',
  spec: {
    name: { type: 'text', max: 120, required: true }, platform_type: { type: 'text', max: 60 }, purpose: { type: 'long', max: 2000 }, url: { type: 'url' },
    handle: { type: 'text', max: 120 }, managed_by: { type: 'text', max: 120 }, status: { type: 'enum', values: ['active', 'inactive'], default: 'active' }, notes: { type: 'long', max: 2000 },
  },
  search: ['name', 'platform_type', 'purpose', 'handle', 'managed_by'], order: 'lower(name), id',
  filters: { status: (v, add) => (['active', 'inactive'].includes(v) ? `status = ${add(v)}` : null) },
}));

// ----- decisions
const decisions = secCrud({
  table: 'sec_decisions', perm: 'decisions', label: 'decision',
  spec: { title: { type: 'text', max: 300, required: true }, description: { type: 'long', max: 10000 }, decided_on: { type: 'date', required: true } },
  search: ['title', 'description'], order: 'decided_on DESC, id DESC',
  async beforeSave(v, cur, req) {
    const b = req.body || {};
    if ('meeting_id' in b) v.meeting_id = await fkOrNull(b.meeting_id, 'sec_meetings', 'meeting');
    if ('minutes_id' in b) {
      v.minutes_id = await fkOrNull(b.minutes_id, 'sec_minutes', 'minutes');
      const m = v.minutes_id && await db.get('SELECT confidentiality FROM sec_minutes WHERE id = $1', [v.minutes_id]);
      if (m && m.confidentiality === 'confidential' && !req.staff.can('confidential')) throw new HttpError(403, 'Those minutes are confidential.');
    }
  },
  async detail(row) { return { ...row, actions: await db.all('SELECT id, description, responsible_person, deadline, status FROM sec_action_points WHERE decision_id = $1 ORDER BY id', [row.id]) }; },
});
R.use('/decisions', decisions);

// ----- action points
const actions = secCrud({
  table: 'sec_action_points', perm: 'decisions', label: 'action point',
  spec: {
    description: { type: 'long', max: 2000, required: true }, responsible_person: { type: 'text', max: 120 }, assigned_on: { type: 'date', required: true }, deadline: { type: 'date' },
    status: { type: 'enum', values: ['pending', 'in_progress', 'completed'], default: 'pending' }, notes: { type: 'long', max: 5000 },
  },
  nullable: ['deadline'], search: ['description', 'responsible_person', 'notes'],
  order: `CASE status WHEN 'completed' THEN 1 ELSE 0 END, deadline ASC NULLS LAST, id DESC`,
  filters: {
    status: (v, add) => (['pending', 'in_progress', 'completed'].includes(v) ? `status = ${add(v)}` : null),
    overdue: (v) => (v === '1' ? `status <> 'completed' AND deadline < (now() at time zone 'utc')::date` : null),
    responsible: (v, add) => `responsible_person ILIKE ${add(like(v))} ESCAPE '\\'`,
  },
  async beforeSave(v, cur, req) {
    const b = req.body || {};
    if ('decision_id' in b) v.decision_id = await fkOrNull(b.decision_id, 'sec_decisions', 'decision');
    if ('meeting_id' in b) v.meeting_id = await fkOrNull(b.meeting_id, 'sec_meetings', 'meeting');
    if (v.status === 'completed' && (!cur || cur.status !== 'completed')) v.completed_at = new Date();
    if (v.status && v.status !== 'completed' && cur && cur.status === 'completed') v.completed_at = null;
  },
  async detail(row) { return { ...row, updates: await db.all('SELECT * FROM sec_action_updates WHERE action_id = $1 ORDER BY id DESC', [row.id]) }; },
});
actions.post('/:id/update', async (req, res) => {
  const id = toId(req.params.id); const cur = id && await db.get('SELECT * FROM sec_action_points WHERE id = $1', [id]);
  if (!cur) throw new HttpError(404, 'Action point not found.');
  const note = cleanStr(req.body && req.body.note, 1000); const status = req.body && req.body.status ? String(req.body.status) : cur.status;
  if (!['pending', 'in_progress', 'completed'].includes(status)) throw new HttpError(400, 'Unknown status.');
  if (!note && status === cur.status) throw new HttpError(400, 'Write an update or change the status.');
  await db.tx(async (t) => {
    await t.run('INSERT INTO sec_action_updates (action_id, note, status_after, author_name) VALUES ($1,$2,$3,$4)', [id, note, status, req.staff.name]);
    await t.run(`UPDATE sec_action_points SET status = $1, completed_at = CASE WHEN $1 = 'completed' THEN COALESCE(completed_at, now()) ELSE NULL END, updated_at = now() WHERE id = $2`, [status, id]);
  });
  await A(req, `Action point update (${status})`, 'sec_action_points', id, cur.description.slice(0, 80)); res.json({ ok: true });
});
R.use('/actions', actions);

// ----- attendance
const att = express.Router();
att.use(requireStaff('attendance'));
att.get('/sessions', async (req, res) => {
  const w = []; const params = []; const add = (v) => { params.push(v); return '$' + params.length; };
  const q = String(req.query.q || '').trim().slice(0, 100);
  if (q) { const k = add(like(q)); w.push(`(s.title ILIKE ${k} ESCAPE '\\' OR EXISTS (SELECT 1 FROM sec_attendance_records r WHERE r.session_id = s.id AND r.attendee_name ILIKE ${k} ESCAPE '\\'))`); }
  if (req.query.from && isDate(String(req.query.from))) w.push(`s.session_date >= ${add(String(req.query.from))}`);
  if (req.query.to && isDate(String(req.query.to))) w.push(`s.session_date <= ${add(String(req.query.to))}`);
  const W = w.length ? 'WHERE ' + w.join(' AND ') : '';
  const { limit, page } = pageParams(req.query, 20);
  const total = (await db.get(`SELECT COUNT(*)::int AS c FROM sec_attendance_sessions s ${W}`, params)).c;
  const items = await db.all(`SELECT s.*, (SELECT COUNT(*) FILTER (WHERE status IN ('present','late'))::int FROM sec_attendance_records r WHERE r.session_id = s.id) AS present,
      (SELECT COUNT(*)::int FROM sec_attendance_records r WHERE r.session_id = s.id) AS recorded FROM sec_attendance_sessions s ${W} ORDER BY s.session_date DESC, s.id DESC LIMIT ${add(limit)} OFFSET ${add((page - 1) * limit)}`, params);
  res.json({ items, total, page, pages: Math.max(1, Math.ceil(total / limit)), limit });
});
const SESSION_SPEC = { title: { type: 'text', max: 200, required: true }, session_date: { type: 'date', required: true }, notes: { type: 'long', max: 2000 } };
att.post('/sessions', async (req, res) => {
  const v = validate(SESSION_SPEC, req.body);
  v.meeting_id = await fkOrNull(req.body.meeting_id, 'sec_meetings', 'meeting');
  const row = await db.get('INSERT INTO sec_attendance_sessions (title, session_date, notes, meeting_id, created_by) VALUES ($1,$2,$3,$4,$5) RETURNING *', [v.title, v.session_date, v.notes, v.meeting_id, req.staff.id]);
  await A(req, 'Created attendance session', 'sec_attendance_sessions', row.id, row.title); res.status(201).json(row);
});
att.get('/sessions/:id', async (req, res) => {
  const id = toId(req.params.id); const s = id && await db.get('SELECT * FROM sec_attendance_sessions WHERE id = $1', [id]);
  if (!s) throw new HttpError(404, 'Attendance session not found.');
  res.json({ ...s, records: await db.all('SELECT * FROM sec_attendance_records WHERE session_id = $1 ORDER BY lower(attendee_name), id', [id]) });
});
att.put('/sessions/:id', async (req, res) => {
  const id = toId(req.params.id); const s = id && await db.get('SELECT * FROM sec_attendance_sessions WHERE id = $1', [id]);
  if (!s) throw new HttpError(404, 'Attendance session not found.');
  const v = validate(SESSION_SPEC, req.body, { partial: true });
  const row = await db.get('UPDATE sec_attendance_sessions SET title = $1, session_date = $2, notes = $3, updated_at = now() WHERE id = $4 RETURNING *', [v.title ?? s.title, v.session_date ?? s.session_date, v.notes ?? s.notes, id]);
  await A(req, 'Edited attendance session', 'sec_attendance_sessions', id, row.title); res.json(row);
});
/** Replaces the attendance list of a session. Members are matched by id (their name is read from the register). */
att.put('/sessions/:id/records', async (req, res) => {
  const id = toId(req.params.id); const s = id && await db.get('SELECT * FROM sec_attendance_sessions WHERE id = $1', [id]);
  if (!s) throw new HttpError(404, 'Attendance session not found.');
  const list = Array.isArray(req.body && req.body.records) ? req.body.records : null;
  if (!list || list.length > 2000) throw new HttpError(400, 'Send the list of people to record.');
  const seen = new Set(); const clean = [];
  for (const x of list) {
    const status = ['present', 'absent', 'excused', 'late'].includes(x && x.status) ? x.status : 'present';
    let name = cleanStr(x && x.attendee_name, 160); let mid = null;
    if (x && x.member_id) {
      mid = toId(x.member_id); const m = mid && await db.get('SELECT full_name FROM sec_members WHERE id = $1', [mid]);
      if (!m) throw new HttpError(400, 'One of the selected members does not exist.'); name = m.full_name;
      if (seen.has(mid)) continue; seen.add(mid);
    }
    if (!name) continue;
    clean.push({ mid, name, status, notes: cleanStr(x && x.notes, 200) });
  }
  await db.tx(async (t) => {
    await t.run('DELETE FROM sec_attendance_records WHERE session_id = $1', [id]);
    for (const c of clean) await t.run('INSERT INTO sec_attendance_records (session_id, member_id, attendee_name, status, notes) VALUES ($1,$2,$3,$4,$5)', [id, c.mid, c.name, c.status, c.notes]);
  });
  await A(req, 'Recorded attendance', 'sec_attendance_sessions', id, `${s.title}: ${clean.length} people`); res.json({ ok: true, count: clean.length });
});
att.delete('/sessions/:id', async (req, res) => {
  if (req.staff.role !== 'lead') throw new HttpError(403, 'Only the Secretariat Lead can delete records.');
  const id = toId(req.params.id); const s = id && await db.get('SELECT * FROM sec_attendance_sessions WHERE id = $1', [id]);
  if (!s) throw new HttpError(404, 'Attendance session not found.');
  await db.run('DELETE FROM sec_attendance_sessions WHERE id = $1', [id]); await A(req, 'Deleted attendance session', 'sec_attendance_sessions', id, s.title); res.json({ ok: true });
});
att.get('/summary', async (req, res) => {
  const params = []; const add = (v) => { params.push(v); return '$' + params.length; };
  const w = [];
  if (req.query.from && isDate(String(req.query.from))) w.push(`s.session_date >= ${add(String(req.query.from))}`);
  if (req.query.to && isDate(String(req.query.to))) w.push(`s.session_date <= ${add(String(req.query.to))}`);
  const W = w.length ? 'WHERE ' + w.join(' AND ') : '';
  const people = await db.all(`SELECT COALESCE(m.full_name, r.attendee_name) AS name, r.member_id,
      COUNT(*) FILTER (WHERE r.status = 'present')::int AS present, COUNT(*) FILTER (WHERE r.status = 'late')::int AS late,
      COUNT(*) FILTER (WHERE r.status = 'excused')::int AS excused, COUNT(*) FILTER (WHERE r.status = 'absent')::int AS absent, COUNT(*)::int AS recorded
    FROM sec_attendance_records r JOIN sec_attendance_sessions s ON s.id = r.session_id LEFT JOIN sec_members m ON m.id = r.member_id ${W}
    GROUP BY COALESCE(m.full_name, r.attendee_name), r.member_id ORDER BY recorded DESC, name LIMIT 500`, params);
  const sessions = (await db.get(`SELECT COUNT(*)::int AS c FROM sec_attendance_sessions s ${W}`, params)).c;
  res.json({ sessions, people });
});
att.get('/export.csv', async (req, res) => {
  const params = []; const w = [];
  const sid = toId(req.query.session_id); if (sid) { params.push(sid); w.push(`s.id = $${params.length}`); }
  const rows = await db.all(`SELECT s.title, s.session_date, r.attendee_name, r.status, r.notes FROM sec_attendance_records r JOIN sec_attendance_sessions s ON s.id = r.session_id ${w.length ? 'WHERE ' + w.join(' AND ') : ''} ORDER BY s.session_date, s.id, lower(r.attendee_name) LIMIT 50000`, params);
  await A(req, 'Exported attendance', 'sec_attendance_records', sid || '', `${rows.length} rows`);
  sendCSV(res, `attendance-${todayUtc()}.csv`, [{ label: 'Session', key: 'title' }, { label: 'Date', key: 'session_date' }, { label: 'Name', key: 'attendee_name' }, { label: 'Status', key: 'status' }, { label: 'Notes', key: 'notes' }], rows);
});
R.use('/attendance', att);

// ----- archives (archived documents + archived minutes)
const arch = express.Router();
arch.use(requireStaff('archives'));
arch.get('/', async (req, res) => {
  const params = []; const add = (v) => { params.push(v); return '$' + params.length; };
  const conf = req.staff.can('confidential') ? '' : "AND confidentiality = 'general'";
  const q = String(req.query.q || '').trim().slice(0, 100); const k = q ? add(like(q)) : null;
  const cat = req.query.category ? add(String(req.query.category).slice(0, 80)) : null;
  const kind = String(req.query.kind || '');
  const parts = [];
  if (kind !== 'minutes') parts.push(`SELECT id, 'document' AS kind, title, category, doc_date AS record_date, confidentiality, archived_at FROM sec_documents WHERE is_archived = 1 ${conf} ${k ? `AND (title ILIKE ${k} ESCAPE '\\' OR summary ILIKE ${k} ESCAPE '\\' OR body ILIKE ${k} ESCAPE '\\' OR category ILIKE ${k} ESCAPE '\\')` : ''} ${cat ? `AND category = ${cat}` : ''}`);
  if (kind !== 'document' && !cat) parts.push(`SELECT id, 'minutes' AS kind, title, '' AS category, meeting_date AS record_date, confidentiality, updated_at AS archived_at FROM sec_minutes WHERE is_archived = 1 ${conf} ${k ? `AND (title ILIKE ${k} ESCAPE '\\' OR body ILIKE ${k} ESCAPE '\\')` : ''}`);
  const { limit, page } = pageParams(req.query, 25);
  const items = parts.length ? await db.all(`SELECT * FROM (${parts.join(' UNION ALL ')}) x ORDER BY record_date DESC, id DESC LIMIT ${add(limit)} OFFSET ${add((page - 1) * limit)}`, params) : [];
  const total = parts.length ? (await db.get(`SELECT COUNT(*)::int AS c FROM (${parts.join(' UNION ALL ')}) x`, params.slice(0, params.length - 2))).c : 0;
  const cats = (await db.all("SELECT DISTINCT category FROM sec_documents WHERE is_archived = 1 AND category <> '' ORDER BY category")).map((r) => r.category);
  res.json({ items, total, page, pages: Math.max(1, Math.ceil(total / limit)), limit, categories: cats });
});
const archDoc = async (req, table) => {
  const id = toId(req.params.id); const row = id && await db.get(`SELECT * FROM ${table} WHERE id = $1 AND is_archived = 1`, [id]);
  if (!row || (row.confidentiality === 'confidential' && !req.staff.can('confidential'))) throw new HttpError(404, 'Archived record not found.');
  return row;
};
arch.get('/documents/:id', async (req, res) => res.json(await archDoc(req, 'sec_documents')));
arch.get('/minutes/:id', async (req, res) => res.json(await archDoc(req, 'sec_minutes')));
arch.post('/documents', async (req, res) => { // add an older record straight into the archive
  const v = validate({ title: { type: 'text', max: 200, required: true }, category: { type: 'text', max: 80 }, summary: { type: 'text', max: 500 }, body: { type: 'long', max: 100000 },
    doc_date: { type: 'date', required: true }, confidentiality: { type: 'enum', values: CONF, default: 'general' } }, req.body);
  confGuard(req, v, null);
  const row = await db.get(`INSERT INTO sec_documents (title, category, summary, body, doc_date, confidentiality, author_name, is_archived, archived_at, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,1,now(),$8) RETURNING *`,
    [v.title, v.category, v.summary, v.body, v.doc_date, v.confidentiality, req.staff.name, req.staff.id]);
  await A(req, 'Added archive record', 'sec_documents', row.id, row.title); res.status(201).json(row);
});
arch.post('/:kind(documents|minutes)/:id/restore', async (req, res) => {
  const table = req.params.kind === 'documents' ? 'sec_documents' : 'sec_minutes'; const row = await archDoc(req, table);
  await db.run(`UPDATE ${table} SET is_archived = 0, ${table === 'sec_documents' ? 'archived_at = NULL,' : ''} updated_at = now() WHERE id = $1`, [row.id]);
  await A(req, 'Restored from archive', table, row.id, row.title); res.json({ ok: true });
});
R.use('/archives', arch);

module.exports = { router: R, secCrud };
