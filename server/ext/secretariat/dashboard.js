'use strict';
const express = require('express');
const db = require('../../db');
const { requireStaff } = require('./auth');

const router = express.Router();
const U = "(now() at time zone 'utc')::date";

/** Everything here is a live query, limited to what the signed-in person is allowed to see. Nothing is invented. */
router.get('/', requireStaff(), async (req, res) => {
  const s = req.staff; const out = { permissions: s.permissions, role: s.role }; const conf = s.can('confidential') ? '' : " AND confidentiality = 'general'";
  const notices = [];
  if (s.can('documents')) {
    out.documents = (await db.get(`SELECT COUNT(*)::int AS c FROM sec_documents WHERE is_archived = 0${conf}`)).c;
    out.recent_documents = await db.all(`SELECT id, title, category, doc_date FROM sec_documents WHERE is_archived = 0${conf} ORDER BY created_at DESC LIMIT 5`);
  }
  if (s.can('minutes')) {
    out.recent_minutes = await db.all(`SELECT id, title, meeting_date, status FROM sec_minutes WHERE is_archived = 0${conf} ORDER BY meeting_date DESC, id DESC LIMIT 5`);
    const stale = (await db.get(`SELECT COUNT(*)::int AS c FROM sec_minutes WHERE is_archived = 0 AND status = 'draft'${conf} AND created_at < now() - interval '7 days'`)).c;
    if (stale) notices.push({ level: 'warn', text: `${stale} set${stale === 1 ? '' : 's'} of minutes ${stale === 1 ? 'has' : 'have'} been in draft for over a week.`, link: 'minutes' });
  }
  if (s.can('meetings')) {
    out.upcoming_meetings = await db.all(`SELECT id, title, meeting_date, start_time, venue FROM sec_meetings WHERE status = 'scheduled' AND meeting_date >= ${U} ORDER BY meeting_date, start_time LIMIT 5`);
    const soon = (await db.get(`SELECT COUNT(*)::int AS c FROM sec_meetings WHERE status = 'scheduled' AND meeting_date BETWEEN ${U} AND ${U} + 1`)).c;
    if (soon) notices.push({ level: 'info', text: `${soon} meeting${soon === 1 ? ' is' : 's are'} scheduled for today or tomorrow.`, link: 'meetings' });
  }
  if (s.can('members')) out.members = (await db.get("SELECT COUNT(*)::int AS c FROM sec_members WHERE status = 'active'")).c;
  if (s.can('decisions')) {
    out.pending_actions = (await db.get("SELECT COUNT(*)::int AS c FROM sec_action_points WHERE status <> 'completed'")).c;
    out.pending_action_list = await db.all(`SELECT id, description, responsible_person, deadline, status FROM sec_action_points WHERE status <> 'completed' ORDER BY deadline ASC NULLS LAST, id LIMIT 5`);
    const overdue = (await db.get(`SELECT COUNT(*)::int AS c FROM sec_action_points WHERE status <> 'completed' AND deadline < ${U}`)).c;
    if (overdue) notices.push({ level: 'danger', text: `${overdue} action point${overdue === 1 ? ' is' : 's are'} past the deadline.`, link: 'actions' });
  }
  if (s.can('communications')) {
    out.recent_communications = await db.all(`SELECT id, title, comm_type, status, comm_date FROM sec_communications WHERE 1=1${conf} ORDER BY comm_date DESC, id DESC LIMIT 5`);
  }
  if (s.can('registrations')) {
    out.open_programmes = (await db.get("SELECT COUNT(*)::int AS c FROM reg_programmes WHERE status = 'published'")).c;
    out.recent_registrations = await db.all(`SELECT r.id, r.reference, r.participant_name, r.status, r.payment_status, r.registered_at, p.name AS programme FROM reg_registrations r JOIN reg_programmes p ON p.id = r.programme_id ORDER BY r.registered_at DESC LIMIT 5`);
    const wait = (await db.get("SELECT COUNT(*)::int AS c FROM reg_registrations WHERE status = 'pending_payment'")).c;
    if (wait) notices.push({ level: 'info', text: `${wait} registration${wait === 1 ? ' is' : 's are'} waiting for payment.`, link: 'registrations' });
    const closing = (await db.get(`SELECT COUNT(*)::int AS c FROM reg_programmes WHERE status = 'published' AND closes_on BETWEEN ${U} AND ${U} + 3`)).c;
    if (closing) notices.push({ level: 'warn', text: `${closing} registration programme${closing === 1 ? ' closes' : 's close'} within 3 days.`, link: 'registrations' });
  }
  out.notifications = notices;
  res.json(out);
});

module.exports = { router };
