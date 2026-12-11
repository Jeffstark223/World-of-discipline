'use strict';
/**
 * THE registration engine. One implementation serves: the Secretariat workspace, the admin "Registrations" tab
 * and the public registration pages. Patria, camp meetings, conferences and masterclasses are all just rows here:
 * there is no programme-specific code anywhere.
 */
const db = require('../../db');
const { HttpError, validate, cleanStr, isDate } = require('../../lib');
const { toMinor, randomCode, slugify, todayUtc, PHONE_RE } = require('../util');
const pay = require('../payments/service');
const guard = require('../guard');
const receipts = require('./receipts');
const { activeProvider } = pay;

const FIELD_TYPES = ['short_answer', 'long_answer', 'email', 'phone', 'number', 'multiple_choice', 'checkboxes', 'dropdown', 'date'];
const CHOICE = ['multiple_choice', 'checkboxes', 'dropdown'];
const STATUSES = ['draft', 'published', 'closed', 'unpublished'];
const ROLES = ['name', 'email', 'phone'];

/* ---------------------------- programmes ---------------------------- */
const programmeSpec = {
  name: { type: 'text', max: 160, required: true, label: 'Programme name' },
  description: { type: 'long', max: 5000 },
  category: { type: 'text', max: 60, label: 'Programme type' },
  cover_image_url: { type: 'url', label: 'Cover image' },
  opens_on: { type: 'date', label: 'Opening date' },
  closes_on: { type: 'date', label: 'Closing date' },
  programme_date: { type: 'date', label: 'Programme date' },
  programme_end_date: { type: 'date', label: 'Programme end date' },
  venue: { type: 'text', max: 200 },
  confirmation_message: { type: 'long', max: 2000, label: 'Confirmation message' },
};
const NULLABLE_DATES = ['opens_on', 'closes_on', 'programme_date', 'programme_end_date'];

function cleanProgramme(body, { partial }) {
  const v = validate(programmeSpec, body, { partial });
  for (const k of NULLABLE_DATES) if (k in v && v[k] === '') v[k] = null;
  const errors = {};
  const opens = 'opens_on' in v ? v.opens_on : undefined; const closes = 'closes_on' in v ? v.closes_on : undefined;
  if (opens && closes && closes < opens) errors.closes_on = 'Closing date must be on or after the opening date';
  if (v.programme_date && v.programme_end_date && v.programme_end_date < v.programme_date) errors.programme_end_date = 'End date must be on or after the start date';
  if (Object.keys(errors).length) throw new HttpError(400, 'Please fix the highlighted fields.', errors);
  return v;
}

/** Payment settings of a programme, validated: mutually exclusive free/paid; paid needs a fee in GHS. */
function cleanPayment(body, current) {
  const mode = 'payment_mode' in body ? String(body.payment_mode) : (current ? current.payment_mode : 'free');
  if (!['free', 'paid'].includes(mode)) throw new HttpError(400, 'Choose Free or Paid registration.', { payment_mode: 'Choose Free or Paid' });
  let fee = current ? current.fee_minor : 0;
  if (mode === 'free') fee = 0;
  else if ('fee' in body || 'fee_minor' in body || !current || current.payment_mode !== 'paid') {
    const raw = 'fee' in body ? body.fee : (Number(body.fee_minor) / 100);
    fee = toMinor(raw);
    if (fee === null) throw new HttpError(400, 'Enter the registration fee in GHS (for example 50 or 50.00).', { fee: 'Enter a fee greater than zero' });
  }
  return { payment_mode: mode, fee_minor: fee };
}

async function uniqueSlug(t, name) {
  const base = slugify(name);
  for (let i = 0; i < 30; i++) {
    const slug = i === 0 ? base : `${base}-${i + 1}`;
    if (!(await t.get('SELECT 1 AS x FROM reg_programmes WHERE slug = $1', [slug]))) return slug;
  }
  return `${base}-${randomCode(4).toLowerCase()}`;
}

// Starting questions so a new form is never empty. They are ordinary questions: rename, change or delete them freely.
const STARTER = [
  { label: 'Full name', field_type: 'short_answer', is_required: 1, role: 'name' },
  { label: 'Phone number', field_type: 'phone', is_required: 1, role: 'phone' },
  { label: 'Email address', field_type: 'email', is_required: 0, role: 'email' },
];

async function createProgramme(body, actor) {
  body = body || {};
  const v = cleanProgramme(body, { partial: false });
  const p = cleanPayment(body, null);
  return db.tx(async (t) => {
    const slug = await uniqueSlug(t, v.name);
    const row = await t.get(`INSERT INTO reg_programmes (slug, name, description, category, cover_image_url, opens_on, closes_on, programme_date, programme_end_date, venue,
        confirmation_message, payment_mode, fee_minor, created_by_type, created_by_id, created_by_name)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16) RETURNING *`,
    [slug, v.name, v.description, v.category, v.cover_image_url, v.opens_on || null, v.closes_on || null, v.programme_date || null, v.programme_end_date || null, v.venue,
      v.confirmation_message, p.payment_mode, p.fee_minor, actor.type === 'admin' ? 'admin' : 'secretariat', actor.id || null, actor.name || '']);
    if (body.starter_questions !== false) {
      for (let i = 0; i < STARTER.length; i++) {
        const f = STARTER[i];
        await t.run('INSERT INTO reg_fields (programme_id, label, field_type, is_required, role, display_order) VALUES ($1,$2,$3,$4,$5,$6)', [row.id, f.label, f.field_type, f.is_required, f.role, i + 1]);
      }
    }
    return row;
  });
}

async function impactOf(programmeId) {
  return db.get(`SELECT COUNT(*)::int AS total,
      COUNT(*) FILTER (WHERE status = 'confirmed')::int AS confirmed,
      COUNT(*) FILTER (WHERE status = 'pending_payment')::int AS awaiting_payment,
      COUNT(*) FILTER (WHERE payment_status = 'paid')::int AS paid
    FROM reg_registrations WHERE programme_id = $1 AND status <> 'cancelled'`, [programmeId]);
}

/**
 * Edit a programme. Changing the payment mode or fee when people have already registered needs an explicit confirmation;
 * it never rewrites anyone's existing registration or payment (each registration keeps the fee it was made under).
 */
async function updateProgramme(id, body, actor) {
  body = body || {};
  const cur = await db.get('SELECT * FROM reg_programmes WHERE id = $1', [id]);
  if (!cur) throw new HttpError(404, 'Programme not found.');
  const v = cleanProgramme(body, { partial: true });
  const touchesPay = 'payment_mode' in body || 'fee' in body || 'fee_minor' in body;
  let pay_ = {};
  let needs = null;
  if (touchesPay) {
    pay_ = cleanPayment(body, cur);
    if (pay_.payment_mode !== cur.payment_mode || pay_.fee_minor !== cur.fee_minor) {
      const impact = await impactOf(id);
      if (impact.total > 0 && !(body.confirm_payment_change === true || body.confirm_payment_change === 'true')) {
        needs = { impact, message: describePaymentChange(cur, pay_, impact) };
      }
    } else pay_ = {};
  }
  if (needs) return { needsConfirmation: true, ...needs };
  const all = { ...v, ...pay_ };
  const keys = Object.keys(all);
  if (!keys.length) return { programme: cur };
  const row = await db.get(`UPDATE reg_programmes SET ${keys.map((k, i) => `${k} = $${i + 1}`).join(', ')}, updated_at = now() WHERE id = $${keys.length + 1} RETURNING *`, [...keys.map((k) => all[k]), id]);
  return { programme: row, payment_changed: !!Object.keys(pay_).length };
}

function describePaymentChange(cur, next, i) {
  const was = cur.payment_mode === 'paid' ? `paid (GHS ${(cur.fee_minor / 100).toFixed(2)})` : 'free';
  const now = next.payment_mode === 'paid' ? `paid (GHS ${(next.fee_minor / 100).toFixed(2)})` : 'free';
  let m = `This programme already has ${i.total} registration${i.total === 1 ? '' : 's'} (${i.paid} paid, ${i.awaiting_payment} awaiting payment). Changing it from ${was} to ${now} will apply to NEW registrations only. `;
  m += 'Existing registrations and payment records are NOT changed: everyone keeps the fee they registered under, and recorded payments stay exactly as they are.';
  if (i.awaiting_payment > 0 && next.payment_mode === 'free') m += ` The ${i.awaiting_payment} registration(s) still awaiting payment stay unconfirmed until they pay or an administrator waives their payment.`;
  return m;
}

const ALLOWED = { draft: ['published'], published: ['closed', 'unpublished'], closed: ['published', 'unpublished'], unpublished: ['published', 'draft'] };

async function setStatus(id, status) {
  if (!STATUSES.includes(status)) throw new HttpError(400, 'Unknown status.');
  const cur = await db.get('SELECT * FROM reg_programmes WHERE id = $1', [id]);
  if (!cur) throw new HttpError(404, 'Programme not found.');
  if (cur.status === status) return cur;
  if (!ALLOWED[cur.status].includes(status)) throw new HttpError(409, `A ${cur.status} programme cannot be changed directly to ${status}.`);
  if (status === 'published') {
    const n = (await db.get('SELECT COUNT(*)::int AS c FROM reg_fields WHERE programme_id = $1 AND archived_at IS NULL', [id])).c;
    if (n === 0) throw new HttpError(409, 'Add at least one question to the form before publishing.');
    if (cur.payment_mode === 'paid' && cur.fee_minor <= 0) throw new HttpError(409, 'Set a registration fee before publishing a paid programme.');
    if (cur.payment_mode === 'paid' && (await guard.isReady003())) {
      // participants find their registration and receipt again with their reference + the phone number they registered with
      const hasPhone = (await db.get(`SELECT COUNT(*)::int AS c FROM reg_fields WHERE programme_id = $1 AND archived_at IS NULL AND role = 'phone'`, [id])).c;
      if (!hasPhone) throw new HttpError(409, 'A paid programme needs a Phone number question (marked as the phone question), so participants can look up their registration and receipt later.');
    }
  }
  if (status === 'draft') {
    if ((await impactOf(id)).total > 0) throw new HttpError(409, 'A programme that already has registrations cannot go back to draft. Close or unpublish it instead.');
  }
  return db.get(`UPDATE reg_programmes SET status = $1, published_at = CASE WHEN $1 = 'published' AND published_at IS NULL THEN now() ELSE published_at END, updated_at = now() WHERE id = $2 RETURNING *`, [status, id]);
}

async function deleteProgramme(id) {
  const cur = await db.get('SELECT * FROM reg_programmes WHERE id = $1', [id]);
  if (!cur) throw new HttpError(404, 'Programme not found.');
  const n = (await db.get('SELECT COUNT(*)::int AS c FROM reg_registrations WHERE programme_id = $1', [id])).c;
  if (n > 0) throw new HttpError(409, `This programme has ${n} registration${n === 1 ? '' : 's'}, so it cannot be deleted (their records must be kept). Unpublish or close it instead.`);
  await db.run('DELETE FROM reg_programmes WHERE id = $1', [id]);
  return cur;
}

/* ---------------------------- form builder ---------------------------- */
function cleanField(body, { partial, currentType }) {
  body = body && typeof body === 'object' ? body : {};
  const v = validate({
    label: { type: 'text', max: 200, required: true, label: 'Question' },
    field_type: { type: 'enum', values: FIELD_TYPES, label: 'Answer type' },
    help_text: { type: 'text', max: 300 },
    is_required: { type: 'bool' },
  }, body, { partial });
  const type = v.field_type || currentType;
  if (!type) throw new HttpError(400, 'Choose an answer type.', { field_type: 'Choose an answer type' });
  if ('options' in body || (!partial && CHOICE.includes(type))) {
    let opts = Array.isArray(body.options) ? body.options : String(body.options || '').split('\n');
    opts = opts.map((o) => cleanStr(o, 120)).filter(Boolean);
    if (new Set(opts.map((o) => o.toLowerCase())).size !== opts.length) throw new HttpError(400, 'Each answer option must be different.', { options: 'Remove duplicate options' });
    if (opts.length > 50) throw new HttpError(400, 'A question can have at most 50 options.', { options: 'Too many options' });
    if (CHOICE.includes(type) && opts.length < 1) throw new HttpError(400, 'Add at least one answer option.', { options: 'Add at least one option' });
    v.options = CHOICE.includes(type) ? opts : [];
  }
  if ('role' in body) {
    const r = body.role ? String(body.role) : null;
    if (r !== null && !ROLES.includes(r)) throw new HttpError(400, 'Unknown question role.', { role: 'Unknown role' });
    const okType = { name: ['short_answer'], email: ['email'], phone: ['phone'] };
    if (r && !okType[r].includes(type)) throw new HttpError(400, `A "${r}" question must be a ${okType[r][0].replace('_', ' ')} question.`, { role: 'Does not match the answer type' });
    v.role = r;
  }
  return { ...v, type };
}

const roleConflict = (e) => (e.code === '23505' && /reg_fields_role_key/.test(e.constraint || e.message || ''))
  ? new HttpError(409, 'This form already has a question marked for that role (name / email / phone). Change the other one first.', { role: 'Already used by another question' }) : e;

async function addField(programmeId, body) {
  const p = await db.get('SELECT id FROM reg_programmes WHERE id = $1', [programmeId]);
  if (!p) throw new HttpError(404, 'Programme not found.');
  const v = cleanField(body, { partial: false });
  const order = (await db.get('SELECT COALESCE(MAX(display_order),0)+1 AS n FROM reg_fields WHERE programme_id = $1', [programmeId])).n;
  try {
    return await db.get(`INSERT INTO reg_fields (programme_id, label, field_type, options, is_required, help_text, role, display_order)
      VALUES ($1,$2,$3,$4::jsonb,$5,$6,$7,$8) RETURNING *`, [programmeId, v.label, v.type, JSON.stringify(v.options || []), v.is_required, v.help_text || '', v.role || null, order]);
  } catch (e) { throw roleConflict(e); }
}

async function updateField(fieldId, body) {
  const cur = await db.get('SELECT * FROM reg_fields WHERE id = $1 AND archived_at IS NULL', [fieldId]);
  if (!cur) throw new HttpError(404, 'Question not found.');
  const v = cleanField(body, { partial: true, currentType: cur.field_type });
  if (v.field_type && v.field_type !== cur.field_type) {
    const answered = (await db.get('SELECT COUNT(*)::int AS c FROM reg_answers WHERE field_id = $1', [fieldId])).c;
    if (answered > 0) throw new HttpError(409, `${answered} people have already answered this question, so its answer type cannot be changed. Add a new question instead.`, { field_type: 'Locked: it already has answers' });
  }
  const set = {}; for (const k of ['label', 'help_text', 'is_required', 'role']) if (k in v) set[k] = v[k];
  if (v.field_type) set.field_type = v.field_type;
  if ('options' in v) set.options = JSON.stringify(v.options);
  const keys = Object.keys(set);
  if (!keys.length) return cur;
  try {
    return await db.get(`UPDATE reg_fields SET ${keys.map((k, i) => `${k} = $${i + 1}${k === 'options' ? '::jsonb' : ''}`).join(', ')}, updated_at = now() WHERE id = $${keys.length + 1} RETURNING *`, [...keys.map((k) => set[k]), fieldId]);
  } catch (e) { throw roleConflict(e); }
}

/** Questions that already have answers are archived (hidden from the form, kept in the data); others are deleted. */
async function deleteField(fieldId) {
  const cur = await db.get('SELECT * FROM reg_fields WHERE id = $1 AND archived_at IS NULL', [fieldId]);
  if (!cur) throw new HttpError(404, 'Question not found.');
  const answered = (await db.get('SELECT COUNT(*)::int AS c FROM reg_answers WHERE field_id = $1', [fieldId])).c;
  if (answered > 0) { await db.run('UPDATE reg_fields SET archived_at = now(), updated_at = now() WHERE id = $1', [fieldId]); return { archived: true, answers: answered, field: cur }; }
  await db.run('DELETE FROM reg_fields WHERE id = $1', [fieldId]);
  return { archived: false, answers: 0, field: cur };
}

async function reorderFields(programmeId, ids) {
  const have = (await db.all('SELECT id FROM reg_fields WHERE programme_id = $1 AND archived_at IS NULL', [programmeId])).map((r) => r.id).sort((a, b) => a - b);
  const want = [...ids].sort((a, b) => a - b);
  if (have.length !== want.length || have.some((x, i) => x !== want[i])) throw new HttpError(400, 'The list of questions is out of date. Reload the page and try again.');
  await db.run(`UPDATE reg_fields AS f SET display_order = v.ord::int, updated_at = now() FROM unnest($1::int[]) WITH ORDINALITY AS v(id, ord) WHERE f.id = v.id AND f.programme_id = $2`, [ids, programmeId]);
}

const activeFields = (programmeId) => db.all('SELECT * FROM reg_fields WHERE programme_id = $1 AND archived_at IS NULL ORDER BY display_order, id', [programmeId]);

/* ---------------------------- public submission ---------------------------- */
function availability(p, today = todayUtc()) {
  if (p.status === 'closed') return { accepting: false, state: 'closed' };
  if (p.status !== 'published') return { accepting: false, state: 'unavailable' };
  if (p.opens_on && today < p.opens_on) return { accepting: false, state: 'not_open_yet' };
  if (p.closes_on && today > p.closes_on) return { accepting: false, state: 'closed' };
  return { accepting: true, state: 'open' };
}

/** What the public page needs. Draft and unpublished programmes simply do not exist publicly. */
async function publicProgramme(slug) {
  const p = await db.get('SELECT * FROM reg_programmes WHERE slug = $1', [String(slug || '')]);
  if (!p || !['published', 'closed'].includes(p.status)) throw new HttpError(404, 'This registration page is not available.');
  const fields = await activeFields(p.id);
  const av = availability(p);
  const { provider } = await activeProvider();
  return {
    slug: p.slug, name: p.name, description: p.description, category: p.category, cover_image_url: p.cover_image_url,
    opens_on: p.opens_on, closes_on: p.closes_on, programme_date: p.programme_date, programme_end_date: p.programme_end_date, venue: p.venue,
    payment_mode: p.payment_mode, fee_minor: p.fee_minor, currency: p.currency,
    accepting: av.accepting, state: av.state,
    payment_available: p.payment_mode === 'free' ? true : !!provider,
    fields: fields.map((f) => ({ id: f.id, label: f.label, field_type: f.field_type, options: f.options, is_required: f.is_required, help_text: f.help_text })),
  };
}


async function publicProgrammes() {
  const rows = await db.all(`
    SELECT slug, name, description, category, cover_image_url, status,
           opens_on, closes_on, programme_date, programme_end_date,
           venue, payment_mode, fee_minor, currency
    FROM reg_programmes
    WHERE status = 'published'
    ORDER BY published_at DESC NULLS LAST, id DESC
  `);
  return rows.map((p) => {
    const av = availability(p);
    return {
      slug: p.slug, name: p.name, description: p.description,
      category: p.category, cover_image_url: p.cover_image_url,
      opens_on: p.opens_on, closes_on: p.closes_on,
      programme_date: p.programme_date,
      programme_end_date: p.programme_end_date,
      venue: p.venue, payment_mode: p.payment_mode,
      fee_minor: p.fee_minor, currency: p.currency,
      accepting: av.accepting, state: av.state
    };
  });
}

function validateAnswers(fields, answers) {
  answers = answers && typeof answers === 'object' && !Array.isArray(answers) ? answers : {};
  const clean = {}; const errors = {};
  for (const f of fields) {
    const key = 'f_' + f.id; const raw = answers[key];
    const label = f.label.length > 60 ? f.label.slice(0, 57) + '…' : f.label;
    const empty = raw === undefined || raw === null || raw === '' || (Array.isArray(raw) && raw.length === 0);
    if (empty) { if (f.is_required) errors[key] = `${label} is required`; else clean[f.id] = null; continue; }
    try {
      switch (f.field_type) {
        case 'short_answer': clean[f.id] = cleanStr(raw, 300); break;
        case 'long_answer': clean[f.id] = cleanStr(raw, 5000); break;
        case 'email': { const s = cleanStr(raw, 254).toLowerCase(); if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s)) throw new Error('Enter a valid email address'); clean[f.id] = s; break; }
        case 'phone': { const s = cleanStr(raw, 25); if (!PHONE_RE.test(s)) throw new Error('Enter a valid phone number'); clean[f.id] = s; break; }
        case 'number': { const n = Number(String(raw).trim()); if (String(raw).trim() === '' || !Number.isFinite(n) || Math.abs(n) > 1e12) throw new Error('Enter a valid number'); clean[f.id] = n; break; }
        case 'date': { const s = cleanStr(raw, 10); if (!isDate(s)) throw new Error('Enter a valid date'); clean[f.id] = s; break; }
        case 'multiple_choice': case 'dropdown': { const s = cleanStr(raw, 120); if (!f.options.includes(s)) throw new Error('Choose one of the options'); clean[f.id] = s; break; }
        case 'checkboxes': {
          if (!Array.isArray(raw)) throw new Error('Choose from the options');
          const picked = [...new Set(raw.map((x) => cleanStr(x, 120)))];
          if (picked.some((x) => !f.options.includes(x))) throw new Error('Choose from the options');
          clean[f.id] = picked; break;
        }
        default: throw new Error('Unsupported question');
      }
    } catch (e) { errors[key] = `${label}: ${e.message}`; }
  }
  return { clean, errors };
}

const defaultConfirmation = (p) => `Thank you for registering for ${p.name}. Your registration has been received.`;

/**
 * Public submit. Free programmes are confirmed immediately. Paid programmes create the registration as
 * "pending_payment" and are only confirmed after the payment has been verified on the server (see payments/service).
 */
async function submit(slug, body, { baseUrl }) {
  const p = await db.get('SELECT * FROM reg_programmes WHERE slug = $1', [String(slug || '')]);
  if (!p || !['published', 'closed'].includes(p.status)) throw new HttpError(404, 'This registration page is not available.');
  const av = availability(p);
  if (!av.accepting) throw new HttpError(409, av.state === 'not_open_yet' ? 'Registration for this programme has not opened yet.' : 'Registration for this programme is closed.');
  const fields = await activeFields(p.id);
  const { clean, errors } = validateAnswers(fields, body && body.answers);
  if (Object.keys(errors).length) throw new HttpError(400, 'Please fix the highlighted answers.', errors);

  const submitToken = cleanStr(body && body.submit_token, 64) || null;
  if (submitToken) { // the same form submitted twice (double tap / retry) returns the first result
    const dup = await db.get('SELECT * FROM reg_registrations WHERE programme_id = $1 AND submit_token = $2', [p.id, submitToken]);
    if (dup) return resultFor(p, dup, null, baseUrl, true);
  }
  const byRole = (role) => { const f = fields.find((x) => x.role === role); const v = f ? clean[f.id] : null; return typeof v === 'string' ? v : ''; };
  const paid = p.payment_mode === 'paid';
  let provider = null;
  if (paid) {
    ({ provider } = await activeProvider());
    if (!provider) throw new HttpError(503, 'Online payment for this programme is not available yet. Please try again later, or contact the church office.');
  }
  const withReceipt = await guard.isReady003(); // false until migration 003 is applied: then registration behaves exactly as it did before
  const created = await db.tx(async (t) => {
    const fresh = await t.get('SELECT status, opens_on, closes_on FROM reg_programmes WHERE id = $1', [p.id]);
    if (!availability(fresh).accepting) throw new HttpError(409, 'Registration for this programme has just closed.');
    let reg;
    for (let i = 0; ; i++) {
      try {
        reg = await t.get(`INSERT INTO reg_registrations (programme_id, reference, submit_token, status, payment_status, fee_minor, participant_name, participant_email, participant_phone, confirmed_at)
          VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9, CASE WHEN $4 = 'confirmed' THEN now() END) RETURNING *`,
        [p.id, `WOD-${randomCode(8)}`, submitToken, paid ? 'pending_payment' : 'confirmed', paid ? 'pending' : 'not_required', paid ? p.fee_minor : 0,
          byRole('name').slice(0, 200), byRole('email'), byRole('phone')]);
        break;
      } catch (e) { if (!(e.code === '23505' && /reference/.test(e.constraint || e.detail || '') && i < 5)) throw e; }
    }
    for (const f of fields) {
      await t.run('INSERT INTO reg_answers (registration_id, field_id, field_label, field_type, value) VALUES ($1,$2,$3,$4,$5::jsonb)', [reg.id, f.id, f.label, f.field_type, JSON.stringify(clean[f.id] ?? null)]);
    }
    const payment = paid ? await pay.createPayment('registration', t, { subjectId: reg.id, amountMinor: p.fee_minor, providerId: provider.id }) : null;
    // every registration gets its receipt (number + private link) in the same transaction that creates it
    if (withReceipt) reg = await receipts.ensureReceiptTx(t, reg.id);
    return { reg, payment };
  });
  let init = null; let initError = false;
  if (created.payment) {
    try { init = await pay.initiate('registration', created.payment, { payer: { name: created.reg.participant_name, email: created.reg.participant_email, phone: created.reg.participant_phone }, description: `Registration: ${p.name}`, baseUrl }); }
    catch (e) { initError = true; }
  }
  return resultFor(p, created.reg, created.payment, baseUrl, false, init, initError);
}

function resultFor(p, reg, payment, baseUrl, duplicate, init, initError) {
  const receiptUrl = reg.access_token ? receipts.receiptPath(reg) : null; // null until migration 003 is applied
  if (reg.status === 'confirmed') return { reference: reg.reference, status: 'confirmed', message: p.confirmation_message || defaultConfirmation(p), programme: p.name, duplicate: !!duplicate, receipt_url: receiptUrl, receipt_number: reg.receipt_number || null };
  const statusUrl = payment ? `/payment-status.html?kind=registration&ref=${encodeURIComponent(payment.reference)}&t=${encodeURIComponent(payment.access_token)}` : null;
  return {
    reference: reg.reference, status: reg.status, programme: p.name, duplicate: !!duplicate,
    message: 'Your registration has been received and will be confirmed once your payment is verified.',
    status_url: statusUrl,
    receipt_url: receiptUrl, receipt_number: reg.receipt_number || null, amount_minor: reg.fee_minor,
    // the participant is asked for their transaction reference only when the church takes payment manually
    needs_transaction_reference: !!(receiptUrl && init && init.action === 'instructions'),
    payment: init ? (init.action === 'redirect' ? { action: 'redirect', url: init.url } : { action: 'instructions', text: init.text, account: init.account || null, status_url: init.returnUrl }) : null,
    payment_start_failed: !!initError,
  };
}

/* ---------------------------- payment "kind" for the shared payment service ---------------------------- */
const loadReg = (paymentRow) => db.get(`SELECT r.*, p.name AS programme_name, p.slug, p.confirmation_message, p.status AS programme_status
  FROM reg_registrations r JOIN reg_programmes p ON p.id = r.programme_id WHERE r.id = $1`, [paymentRow.registration_id]);

pay.registerKind('registration', {
  table: 'registration_payments', fk: 'registration_id', prefix: 'REG', receiptPrefix: 'WOD-R', receiptSeq: 'registration_receipt_seq', auditResource: 'registration_payments',
  // one receipt number per REGISTRATION (so it never changes when a payment is confirmed or a provider is replaced later)
  async receiptNumber(t, p) { return (await guard.isReady003()) ? (await receipts.ensureReceiptTx(t, p.registration_id)).receipt_number : undefined; },
  async onSuccess(t, p) {
    const r = await t.get('SELECT * FROM reg_registrations WHERE id = $1 FOR UPDATE', [p.registration_id]);
    if (r.status === 'cancelled') { await t.run(`UPDATE reg_registrations SET payment_status = 'paid', updated_at = now() WHERE id = $1`, [r.id]); return; } // paid after cancellation: stays cancelled, flagged for an administrator
    await t.run(`UPDATE reg_registrations SET status = 'confirmed', payment_status = 'paid', confirmed_at = COALESCE(confirmed_at, now()), updated_at = now() WHERE id = $1`, [r.id]);
  },
  async onFailure(t, p, status) {
    const r = await t.get('SELECT * FROM reg_registrations WHERE id = $1 FOR UPDATE', [p.registration_id]);
    if (r.status !== 'pending_payment') return;
    const other = await t.get(`SELECT 1 AS x FROM registration_payments WHERE registration_id = $1 AND id <> $2 AND status IN ('pending','successful')`, [r.id, p.id]);
    if (!other) await t.run(`UPDATE reg_registrations SET payment_status = $1, updated_at = now() WHERE id = $2`, [status === 'cancelled' ? 'cancelled' : 'failed', r.id]);
  },
  async beforeRetry(t, old) { await t.run(`UPDATE reg_registrations SET payment_status = 'pending', updated_at = now() WHERE id = $1 AND status = 'pending_payment'`, [old.registration_id]); },
  async canRetry(p) { const r = await loadReg(p); return !!r && r.status === 'pending_payment' && ['published', 'closed'].includes(r.programme_status); },
  async publicSummary(p) {
    const r = await loadReg(p);
    const receipt_url = (await guard.isReady003()) ? receipts.receiptPath(await receipts.ensureReceipt(r.id)) : null;
    return { title: r.programme_name, subject_reference: r.reference, participant_name: r.participant_name, programme_slug: r.slug, receipt_url,
      registration_status: r.status, message: p.status === 'successful' ? (r.confirmation_message || defaultConfirmation({ name: r.programme_name })) : '' };
  },
  async payer(p) { const r = await loadReg(p); return { name: r.participant_name, email: r.participant_email, phone: r.participant_phone }; },
  async description(p) { const r = await loadReg(p); return `Registration: ${r.programme_name}`; },
  async receiptData(p) {
    const r = await loadReg(p);
    return { description: `Registration: ${r.programme_name}`, payer_name: r.participant_name, payer_email: r.participant_email, payer_phone: r.participant_phone,
      lines: [{ label: `${r.programme_name} registration`, quantity: 1, amount_minor: p.amount_minor }], subject_reference: r.reference };
  },
});

module.exports = {
  FIELD_TYPES, CHOICE, STATUSES, createProgramme, updateProgramme, setStatus, deleteProgramme, impactOf,
  addField, updateField, deleteField, reorderFields, activeFields, publicProgramme, publicProgrammes, submit, availability, validateAnswers,
};
