'use strict';
/**
 * End-to-end tests for: manual payment verification, registration receipts, Check My Registration (migration 003).
 * Runs against a real PostgreSQL (TEST_DATABASE_URL or the local default) inside throw-away schemas it creates and drops itself.
 * The payment "test" provider is used ONLY here (PAYMENT_TEST_MODE=true, never on a live server).
 *   npm run test:payments
 */
const { spawn, spawnSync } = require('child_process');
const fs = require('fs'); const os = require('os'); const path = require('path'); const http = require('http'); const crypto = require('crypto');
const { Client: PgClient } = require('pg');

const ROOT = path.join(__dirname, '..');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wod-ext-'));
const PORT = 5200 + Math.floor(Math.random() * 400);
const ADMIN_URL = process.env.TEST_DATABASE_URL || process.env.DATABASE_URL || 'postgresql://postgres:localtest@127.0.0.1:5432/wodtest';
const LOCAL = ['localhost', '127.0.0.1'].includes(new URL(ADMIN_URL).hostname);
const BASE_SQL = fs.readFileSync(path.join(ROOT, 'supabase', 'schema.sql'), 'utf8');
const MIG_SQL = fs.readFileSync(path.join(ROOT, 'supabase', 'migrations', '002_secretariat_registrations_bookshop.sql'), 'utf8');
const MIG3_SQL = fs.readFileSync(path.join(ROOT, 'supabase', 'migrations', '003_manual_payment_verification.sql'), 'utf8');
const DOWN3_SQL = fs.readFileSync(path.join(ROOT, 'supabase', 'migrations', '003_manual_payment_verification_DOWN.sql'), 'utf8');
const schemas = [];
let pass = 0; let fail = 0;
const ok = (c, name, extra = '') => { if (c) { pass++; console.log('  \u2713 ' + name); } else { fail++; console.log('  \u2717 ' + name + (extra ? '  -> ' + String(extra).slice(0, 300) : '')); } };
const section = (t) => console.log('\n' + t);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function pg(fn, schema) {
  const c = new PgClient({ connectionString: ADMIN_URL, ssl: LOCAL ? false : { rejectUnauthorized: false } });
  await c.connect(); try { if (schema) await c.query(`SET search_path TO ${schema}`); return await fn(c); } finally { await c.end(); }
}
async function makeSchema(withExt = true) {
  const name = 'wod_ext_' + Math.random().toString(36).slice(2, 10); schemas.push(name);
  await pg(async (c) => { await c.query(`CREATE SCHEMA ${name}`); await c.query(`SET search_path TO ${name}`); await c.query(BASE_SQL); if (withExt) await c.query(MIG_SQL); });
  return name;
}
const baseEnv = { ...process.env, NODE_ENV: 'test', DATABASE_URL: ADMIN_URL, DATABASE_SSL: LOCAL ? 'false' : '', RENDER: '', SUPABASE_URL: '', SUPABASE_SERVICE_ROLE_KEY: '', SETUP_TOKEN: '', SECRETARIAT_SETUP_TOKEN: '',
  API_RATE_LIMIT: '100000', PUBLIC_SUBMIT_LIMIT: '100000', PUBLIC_LOOKUP_LIMIT: '100000', PAYMENT_TEST_MODE: 'true', PAYMENT_TEST_WEBHOOK_SECRET: 'unit-test-secret', UPLOAD_DIR: path.join(tmp, 'uploads'), PRIVATE_DIR: path.join(tmp, 'private') };
let server;
function startServer(schema, port, extra = {}) {
  server = spawn('node', ['server/server.js'], { cwd: ROOT, env: { ...baseEnv, ...extra, DB_SCHEMA: schema, PORT: String(port) }, stdio: ['ignore', 'pipe', 'pipe'] });
  let out = ''; server.stderr.on('data', (d) => { out += d; });
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('server did not start: ' + out)), 20000);
    server.stdout.on('data', (d) => { out += d; if (String(d).includes('Admin ')) { clearTimeout(t); resolve(out); } });
    server.on('exit', (c) => { clearTimeout(t); if (c) reject(new Error('server exited ' + c + ' ' + out)); });
  });
}
const stopServer = () => new Promise((r) => { if (!server || server.exitCode !== null || server.signalCode) return r(); server.removeAllListeners('exit'); server.once('exit', r); server.kill('SIGTERM'); });

class Client {
  constructor(base) { this.base = base; this.jar = new Map(); }
  async req(method, url, body, opts = {}) {
    const headers = { ...(opts.headers || {}) };
    if (this.jar.size) headers.cookie = [...this.jar].map(([k, v]) => `${k}=${v}`).join('; ');
    let b;
    if (body instanceof FormData) b = body; else if (body !== undefined) { headers['content-type'] = 'application/json'; b = typeof body === 'string' ? body : JSON.stringify(body); }
    if (method !== 'GET' && opts.origin !== false) headers.origin = opts.origin || this.base;
    const r = await fetch(this.base + url, { method, headers, body: b, redirect: 'manual' });
    for (const sc of (r.headers.getSetCookie ? r.headers.getSetCookie() : [])) {
      const [kv] = sc.split(';'); const i = kv.indexOf('='); const k = kv.slice(0, i); const v = kv.slice(i + 1);
      if (!v || /Expires=Thu, 01 Jan 1970/i.test(sc)) this.jar.delete(k); else this.jar.set(k, v);
    }
    const text = Buffer.from(await r.arrayBuffer()).toString('utf8'); let json = null; try { json = JSON.parse(text); } catch { /* not json */ }
    return { status: r.status, json, text, headers: r.headers, setCookie: r.headers.getSetCookie ? r.headers.getSetCookie().join('|') : '' };
  }
  get(u, o) { return this.req('GET', u, undefined, o); } post(u, b, o) { return this.req('POST', u, b === undefined ? {} : b, o); }
  put(u, b, o) { return this.req('PUT', u, b, o); } del(u, o) { return this.req('DELETE', u, undefined, o); }
}
const PW = 'SomeStrongPass2026';
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

(async () => {
  console.log('WOD manual payment verification test  (receipts, Secretariat verification, Check My Registration)\n');
  let r;
  const B = `http://localhost:${PORT}`;

  /* ============ A. deployed BEFORE migration 003: nothing existing breaks, and records survive the migration ============ */
  section('A. Before migration 003 (code deployed first) and the migration itself');
  const S = await makeSchema(true); // base + 002 only
  await startServer(S, PORT);
  const admin = new Client(B); const lead = new Client(B);
  r = await admin.post('/api/auth/setup', { name: 'Main Admin', email: 'admin@wod.test', password: PW }); ok(r.status === 201, 'administrator created');
  r = await lead.post('/api/sec/auth/setup', { name: 'Sec Lead', email: 'lead@wod.test', password: PW }); ok(r.status === 201, 'Secretariat Lead created');
  r = await admin.put('/api/manage/payments/settings', { provider: 'manual', enabled: true, manual_instructions: 'Send the fee by Mobile Money, then keep your confirmation SMS.' }); ok(r.status === 200, 'manual payments enabled (existing settings system)');
  r = await admin.post('/api/manage/registrations/programmes', { name: 'Legacy Conference', payment_mode: 'paid', fee: '50' }); const legacyP = r.json.id;
  r = await admin.get('/api/manage/registrations/programmes/' + legacyP); const lf = Object.fromEntries(r.json.fields.map((f) => [f.role, f.id]));
  r = await admin.post(`/api/manage/registrations/programmes/${legacyP}/status`, { status: 'published' }); ok(r.status === 200, 'paid programme publishes (migration 003 rules are not enforced before 003 exists)');
  const pubA = new Client(B);
  r = await pubA.post('/api/public/registrations/legacy-conference/submit', { answers: { ['f_' + lf.name]: 'Old Timer', ['f_' + lf.phone]: '0244000111' }, submit_token: 'legacy-1' });
  ok(r.status === 201 && r.json.status === 'pending_payment' && !r.json.receipt_url && !r.json.needs_transaction_reference, 'before 003: paid registration works exactly as before (no receipt link, no crash)');
  const legacyRef = r.json.reference; const legacyPayRef = /ref=(REG-[A-Z0-9]+)/.exec(r.json.status_url)[1];
  r = await pubA.post('/api/my-registration/lookup', { reference: legacyRef, phone: '0244000111' }); ok(r.status === 503 && /migration 003/.test(r.json.error), 'Check My Registration answers a clear "not set up yet" before 003');
  r = await admin.post(`/api/manage/payments/registration/${legacyPayRef}/confirm`, { provider_reference: 'OLDMM1' }); ok(r.status === 200 && /^WOD-R-/.test(r.json.receipt_number), 'before 003: an administrator can still confirm a payment the old way');
  const legacyReceipt = r.json.receipt_number;
  await stopServer();

  const regBefore = await pg((c) => c.query('SELECT id, reference, participant_name, participant_phone, status, payment_status, fee_minor FROM reg_registrations ORDER BY id'), S).then((x) => x.rows);
  const payBefore = await pg((c) => c.query('SELECT id, reference, status, receipt_number, amount_minor FROM registration_payments ORDER BY id'), S).then((x) => x.rows);
  await pg((c) => c.query(MIG3_SQL), S);
  await pg((c) => c.query(MIG3_SQL), S); ok(true, 'migration 003 can be applied twice without error');
  const regAfter = await pg((c) => c.query('SELECT id, reference, participant_name, participant_phone, status, payment_status, fee_minor FROM reg_registrations ORDER BY id'), S).then((x) => x.rows);
  const payAfter = await pg((c) => c.query('SELECT id, reference, status, receipt_number, amount_minor FROM registration_payments ORDER BY id'), S).then((x) => x.rows);
  ok(same(regBefore, regAfter) && same(payBefore, payAfter), 'migration 003 leaves every existing registration and payment record exactly as it was');
  const cols = await pg((c) => c.query(`SELECT count(*)::int n FROM information_schema.columns WHERE table_schema = $1 AND table_name = 'registration_payments' AND column_name IN ('transaction_reference','reviewed_by_name','review_note')`, [S]), S).then((x) => x.rows[0].n);
  ok(cols === 3, 'new columns exist after the migration');

  await startServer(S, PORT);
  r = await admin.post('/api/auth/login', { email: 'admin@wod.test', password: PW }); ok(r.status === 200, 'existing administrator still signs in after 003');
  r = await lead.post('/api/sec/auth/login', { email: 'lead@wod.test', password: PW }); ok(r.status === 200, 'existing Secretariat Lead still signs in after 003');

  /* ============ B. configuration ============ */
  section('B. Payment settings (no account details hard-coded) and permissions');
  r = await admin.put('/api/manage/payments/settings', { manual_account_name: 'World of Discipline Ministry', manual_account_number: '0244 999 888', manual_bank_name: 'MTN Mobile Money' }); ok(r.status === 200, 'administrator saves account name / number / network');
  r = await admin.put('/api/manage/payments/settings', { manual_account_number: '<script>' }); ok(r.status === 400, 'an account number with unsafe characters is refused');
  r = await admin.get('/api/manage/payments/settings'); ok(r.json.settings.manual_account_number === '0244 999 888' && r.json.settings.manual_bank_name === 'MTN Mobile Money', 'saved details are returned from the database');
  r = await new Client(B).get('/api/manage/payments/settings'); ok(r.status === 401, 'payment settings need an administrator');
  r = await lead.get('/api/sec/auth/me'); ok(r.json.modules && r.json.modules.payment_verification, 'a new "Verify registration payments" permission exists for the Lead to grant');
  const verifier = new Client(B); const regOnly = new Client(B);
  r = await lead.post('/api/sec/team', { name: 'Vera Verifier', email: 'vera@wod.test', password: PW, permissions: ['payment_verification'] }); ok(r.status === 201, 'Lead adds a staff member who may verify payments');
  r = await lead.post('/api/sec/team', { name: 'Rita Registrar', email: 'rita@wod.test', password: PW, permissions: ['registrations'] }); ok(r.status === 201, 'Lead adds a staff member with only the Registrations permission');
  await verifier.post('/api/sec/auth/login', { email: 'vera@wod.test', password: PW }); await regOnly.post('/api/sec/auth/login', { email: 'rita@wod.test', password: PW });
  const VQ = '/api/sec/payment-verification';

  r = await admin.post('/api/manage/registrations/programmes', { name: 'Masterclass', payment_mode: 'paid', fee: '120.50', starter_questions: false }); const mcId = r.json.id;
  await admin.post(`/api/manage/registrations/programmes/${mcId}/fields`, { label: 'Full name', field_type: 'short_answer', is_required: true, role: 'name' });
  r = await admin.post(`/api/manage/registrations/programmes/${mcId}/status`, { status: 'published' }); ok(r.status === 409 && /Phone number question/.test(r.json.error), 'a PAID programme without a phone question cannot be published (participants could never look it up)');
  await admin.post(`/api/manage/registrations/programmes/${mcId}/fields`, { label: 'Phone number', field_type: 'phone', is_required: true, role: 'phone' });
  r = await admin.post(`/api/manage/registrations/programmes/${mcId}/status`, { status: 'published' }); ok(r.status === 200, 'with a phone question it publishes');
  r = await admin.get('/api/manage/registrations/programmes/' + mcId); const mf = Object.fromEntries(r.json.fields.map((f) => [f.role, f.id]));
  r = await admin.post('/api/manage/registrations/programmes', { name: 'Open Evening', payment_mode: 'free' }); const freeId = r.json.id;
  await admin.post(`/api/manage/registrations/programmes/${freeId}/status`, { status: 'published' });
  r = await admin.get('/api/manage/registrations/programmes/' + freeId); const ff = Object.fromEntries(r.json.fields.map((f) => [f.role, f.id]));
  r = await new Client(B).get('/api/public/registrations/masterclass'); ok(r.status === 200 && !JSON.stringify(r.json).includes('0244 999 888'), 'account details are NOT in the public programme page: they appear only after registering');

  /* ============ C. paid registration ============ */
  section('C. Paid registration → receipt → transaction reference (nothing is auto-confirmed)');
  const person = new Client(B);
  const reg = (name, phone, tok) => person.post('/api/public/registrations/masterclass/submit', { answers: { ['f_' + mf.name]: name, ['f_' + mf.phone]: phone }, submit_token: tok });
  r = await reg('Ama Mensah', '024 412 3456', 'tok-ama');
  const ama = r.json;
  ok(r.status === 201 && ama.status === 'pending_payment' && /^WOD-[A-Z0-9]{8}$/.test(ama.reference), 'paid registration saved as pending payment with a unique reference');
  ok(ama.receipt_url && ama.needs_transaction_reference === true && /^WOD-R-\d{6}$/.test(ama.receipt_number), 'a receipt is generated immediately');
  ok(ama.payment.action === 'instructions' && ama.payment.account.account_number === '0244 999 888' && ama.payment.account.bank_name === 'MTN Mobile Money' && ama.amount_minor === 12050, 'configured payment details + amount are returned after submitting');
  const amaTok = new URL(ama.receipt_url, B).searchParams.get('t');
  r = await new Client(B).get(`/api/my-registration/receipt?ref=${ama.reference}&t=${amaTok}`);
  let rc = r.json;
  ok(r.status === 200 && rc.status_label === 'AWAITING PAYMENT VERIFICATION' && rc.state === 'awaiting', 'receipt initially shows AWAITING PAYMENT VERIFICATION');
  ok(rc.participant_name === 'Ama Mensah' && rc.programme_name === 'Masterclass' && rc.amount_minor === 12050 && rc.registration_date && rc.receipt_date && rc.receipt_number === ama.receipt_number, 'receipt has name, event, amount, dates, receipt number');
  ok(rc.can_submit_reference && rc.payment_details.account_name === 'World of Discipline Ministry' && !('access_token' in rc) && !JSON.stringify(rc).includes('412 3456'), 'receipt link shows payment details but never the phone number or secret');
  r = await new Client(B).get(`/api/my-registration/receipt?ref=${ama.reference}&t=wrong-token`); ok(r.status === 404, 'wrong receipt secret is refused');
  r = await new Client(B).get(`/api/my-registration/receipt?ref=${ama.reference}`); ok(r.status === 404, 'missing receipt secret is refused');
  r = await person.post('/api/my-registration/reference', { ref: ama.reference, t: amaTok, transaction_reference: '' }); ok(r.status === 400, 'empty transaction reference refused');
  r = await person.post('/api/my-registration/reference', { ref: ama.reference, t: amaTok, transaction_reference: '<b>x</b>' }); ok(r.status === 400, 'unsafe transaction reference refused');
  r = await person.post('/api/my-registration/reference', { ref: ama.reference, t: 'nope', transaction_reference: 'MP260101.1234.A12345' }); ok(r.status === 404, 'cannot submit a reference without the receipt secret');
  r = await person.post('/api/my-registration/reference', { ref: ama.reference, t: amaTok, transaction_reference: 'MP260101.1234.A12345' });
  ok(r.status === 200 && r.json.transaction_reference === 'MP260101.1234.A12345' && r.json.status_label === 'AWAITING PAYMENT VERIFICATION', 'transaction reference saved; receipt still AWAITING PAYMENT VERIFICATION');
  r = await admin.get('/api/manage/registrations/registrations?q=' + ama.reference); ok(r.json.items[0].status === 'pending_payment' && r.json.items[0].payment_status === 'pending', 'submitting a reference did NOT confirm the registration');
  r = await person.post('/api/my-registration/reference', { ref: ama.reference, t: amaTok, transaction_reference: 'MP260101.1234.A99999' }); ok(r.status === 200 && r.json.transaction_reference === 'MP260101.1234.A99999', 'reference can be corrected while awaiting verification');

  /* ============ D. Secretariat verification ============ */
  section('D. Secretariat verification: queue, permissions, verify, reject, audit');
  r = await new Client(B).get(VQ + '/queue'); ok(r.status === 401, 'signed-out visitors cannot see the verification queue');
  r = await regOnly.get(VQ + '/queue'); ok(r.status === 403, 'staff WITHOUT the verification permission cannot open the queue');
  r = await verifier.get(VQ + '/queue');
  const row = r.json.items.find((i) => i.registration_reference === ama.reference);
  ok(r.status === 200 && row && row.transaction_reference === 'MP260101.1234.A99999' && row.participant_phone === '024 412 3456' && row.amount_minor === 12050 && r.json.counts.awaiting >= 1, 'authorised staff see awaiting registrations with participant details + submitted reference');
  const amaPay = row.payment_reference;
  // second person reuses the same reference -> flagged
  r = await reg('Kofi Boateng', '0201112222', 'tok-kofi'); const kofi = r.json; const kofiTok = new URL(kofi.receipt_url, B).searchParams.get('t');
  await person.post('/api/my-registration/reference', { ref: kofi.reference, t: kofiTok, transaction_reference: 'MP260101.1234.A99999' });
  r = await verifier.get(VQ + '/queue'); ok(r.json.items.find((i) => i.registration_reference === kofi.reference).duplicate_reference_count === 1, 'the same transaction reference used for two registrations is flagged to staff');
  r = await verifier.get(`${VQ}/${amaPay}`); ok(r.status === 200 && r.json.answers.length >= 2 && r.json.same_reference.length === 1 && Array.isArray(r.json.history), 'detail shows answers, other registrations with the same reference, and the audit history');

  r = await regOnly.post(`${VQ}/${amaPay}/verify`, {}); ok(r.status === 403, 'staff without permission cannot verify');
  r = await new Client(B).post(`${VQ}/${amaPay}/verify`, {}); ok(r.status === 401, 'signed-out visitors cannot verify');
  r = await person.post(`${VQ}/${amaPay}/verify`, {}); ok(r.status === 401, 'a participant cannot verify their own payment');
  r = await verifier.post(`${VQ}/${amaPay}/reject`, { reason: '' }); ok(r.status === 400, 'a rejection needs a reason');
  r = await verifier.post(`${VQ}/${amaPay}/reject`, { reason: 'We could not find this transaction on the account statement.' }); ok(r.status === 200 && r.json.status === 'failed', 'authorised staff reject a payment');
  r = await new Client(B).get(`/api/my-registration/receipt?ref=${ama.reference}&t=${amaTok}`); rc = r.json;
  ok(rc.status_label === 'PAYMENT NEEDS ATTENTION' && rc.state === 'needs_attention' && /could not find/.test(rc.attention_reason) && rc.can_submit_reference && rc.registration_status === 'pending_payment', 'receipt now shows PAYMENT NEEDS ATTENTION with the reason; registration still unconfirmed');
  r = await verifier.post(`${VQ}/${amaPay}/verify`, {}); ok(r.status === 409, 'a rejected payment cannot be verified until the participant submits again');
  r = await person.post('/api/my-registration/reference', { ref: ama.reference, t: amaTok, transaction_reference: 'MP260102.0900.B55555' });
  ok(r.status === 200 && r.json.state === 'awaiting' && r.json.status_label === 'AWAITING PAYMENT VERIFICATION', 'participant resubmits a corrected reference: back to AWAITING PAYMENT VERIFICATION');
  r = await verifier.get(VQ + '/queue?status=awaiting'); const row2 = r.json.items.find((i) => i.registration_reference === ama.reference); const amaPay2 = row2.payment_reference;
  ok(amaPay2 !== amaPay && row2.transaction_reference === 'MP260102.0900.B55555', 'a NEW payment attempt is recorded');
  r = await verifier.get(VQ + '/queue?status=rejected'); ok(r.json.items.some((i) => i.payment_reference === amaPay && i.reviewed_by_name === 'Vera Verifier' && i.reviewed_at), 'the rejected attempt stays in history with who rejected it and when');

  // double-click / two staff at once: exactly one verification happens
  const both = await Promise.all([verifier.post(`${VQ}/${amaPay2}/verify`, { note: 'seen on statement' }), admin.post(`/api/manage/payment-verification/${amaPay2}/verify`, {})]);
  ok(both.every((x) => x.status === 200) && both.filter((x) => x.json.changed).length === 1, 'two simultaneous verifications: exactly one takes effect, the other is a harmless no-op');
  r = await new Client(B).get(`/api/my-registration/receipt?ref=${ama.reference}&t=${amaTok}`); rc = r.json;
  ok(rc.status_label === 'PAYMENT CONFIRMED – REGISTRATION SUCCESSFUL' && rc.state === 'confirmed' && rc.registration_status === 'confirmed' && rc.verified_at && rc.receipt_number === ama.receipt_number, 'receipt updates to PAYMENT CONFIRMED – REGISTRATION SUCCESSFUL, same receipt number');
  r = await admin.get('/api/manage/registrations/registrations?q=' + ama.reference); ok(r.json.items[0].status === 'confirmed' && r.json.items[0].payment_status === 'paid', 'registration is confirmed and paid in the dashboards');
  r = await verifier.get(`${VQ}/${amaPay2}`); const d = r.json;
  ok(d.payment_status === 'successful' && d.reviewed_by_name && d.reviewed_at && d.verified_at, 'verification date and the staff member who verified it are recorded');
  const oldHist = (await verifier.get(`${VQ}/${amaPay}`)).json.history;
  ok(['Participant submitted payment transaction reference', 'Rejected registration payment', 'Verified registration payment'].every((a) => d.history.concat(oldHist).some((h) => h.action === a)), 'audit trail contains the submission, the rejection and the verification');
  const audit = await pg((c) => c.query(`SELECT actor_type, actor_name FROM ext_audit_log WHERE action = 'Verified registration payment'`), S).then((x) => x.rows);
  ok(audit.length === 1 && /Vera|Main Admin/.test(audit[0].actor_name), 'the verification is in the audit log with the actor');
  r = await verifier.post(`${VQ}/${amaPay2}/reject`, { reason: 'changed my mind' }); ok(r.status === 409, 'a verified payment cannot be rejected');
  r = await person.post('/api/my-registration/reference', { ref: ama.reference, t: amaTok, transaction_reference: 'ZZZZ9999' }); ok(r.status === 409, 'a confirmed registration cannot have its reference changed');
  const rcpts = await pg((c) => c.query(`SELECT receipt_number FROM registration_payments WHERE reference = $1`, [amaPay2]), S).then((x) => x.rows[0].receipt_number);
  ok(rcpts === ama.receipt_number, 'the payment record and the registration share ONE receipt number');

  // verification needs a reference; cancelled registrations are protected
  r = await reg('No Ref Person', '0555000111', 'tok-noref'); const nr = r.json;
  r = await verifier.get(VQ + '/queue?q=No%20Ref'); const nrPay = r.json.items[0].payment_reference;
  r = await verifier.post(`${VQ}/${nrPay}/verify`, {}); ok(r.status === 409 && /transaction reference/.test(r.json.error), 'cannot verify a payment with no transaction reference');
  r = await verifier.post(`${VQ}/${nrPay}/verify`, { transaction_reference: 'STMT-778899' }); ok(r.status === 200 && r.json.status === 'successful', 'staff may record the reference they found on the account statement and verify');
  r = await reg('Cancel Me', '0555000222', 'tok-cancel'); const cm = r.json;
  r = await admin.get('/api/manage/registrations/registrations?q=' + cm.reference); const cmId = r.json.items[0].id;
  await admin.post(`/api/manage/registrations/registrations/${cmId}/action`, { action: 'cancel' });
  r = await new Client(B).get(`/api/my-registration/receipt?ref=${cm.reference}&t=${new URL(cm.receipt_url, B).searchParams.get('t')}`); ok(r.json.status_label === 'REGISTRATION CANCELLED', 'a cancelled registration shows REGISTRATION CANCELLED');
  r = await verifier.get(VQ + '/queue?q=Cancel%20Me&status=all'); r = await verifier.post(`${VQ}/${r.json.items[0].payment_reference}/verify`, { transaction_reference: 'CANCEL-123' }); ok(r.status === 409, 'a cancelled registration cannot be verified');

  // legacy admin "mark as received" now records who confirmed
  r = await reg('Admin Path', '0555000333', 'tok-admin'); const ap = r.json;
  r = await verifier.get(VQ + '/queue?q=Admin%20Path'); const apPay = r.json.items[0].payment_reference;
  r = await admin.post(`/api/manage/payments/registration/${apPay}/confirm`, { provider_reference: 'ADM-1' }); ok(r.status === 200, 'administrators keep the existing "mark as received" action');
  r = await verifier.get(`${VQ}/${apPay}`); ok(r.json.reviewed_by_name === 'Main Admin' && r.json.reviewed_by_type === 'admin', '...and it now records which administrator confirmed it');
  r = await admin.get('/api/manage/payment-verification/summary'); ok(r.status === 200 && r.json.verified >= 3, 'administrators can use the same verification queue');

  /* ============ E. free registration ============ */
  section('E. Free registrations');
  r = await new Client(B).post('/api/public/registrations/open-evening/submit', { answers: { ['f_' + ff.name]: 'Free Person', ['f_' + ff.phone]: '0244777888' }, submit_token: 'free-1' });
  const fr = r.json;
  ok(r.status === 201 && fr.status === 'confirmed' && fr.receipt_url && !fr.payment && !fr.needs_transaction_reference, 'free registration is confirmed immediately, no payment, no reference requested');
  r = await new Client(B).get(`/api/my-registration/receipt?ref=${fr.reference}&t=${new URL(fr.receipt_url, B).searchParams.get('t')}`); rc = r.json;
  ok(rc.status_label === 'REGISTRATION CONFIRMED – NO PAYMENT REQUIRED' && rc.payment_required === false && rc.can_submit_reference === false && !rc.payment_details && rc.transaction_reference === '', 'free receipt says no payment is required and shows no payment details');
  r = await new Client(B).post('/api/my-registration/reference', { ref: fr.reference, t: new URL(fr.receipt_url, B).searchParams.get('t'), transaction_reference: 'ABCD1234' }); ok(r.status === 409, 'a transaction reference cannot be attached to a free registration');
  const noPay = await pg((c) => c.query('SELECT count(*)::int n FROM registration_payments rp JOIN reg_registrations r ON r.id = rp.registration_id WHERE r.reference = $1', [fr.reference]), S).then((x) => x.rows[0].n); ok(noPay === 0, 'free registrations create no payment record');

  /* ============ F. Check My Registration ============ */
  section('F. Check My Registration (reference + phone), after leaving the website');
  const stranger = new Client(B);
  r = await stranger.post('/api/my-registration/lookup', { reference: ama.reference.toLowerCase(), phone: '+233 24 412 3456' });
  ok(r.status === 200 && r.json.reference === ama.reference && r.json.status_label === 'PAYMENT CONFIRMED – REGISTRATION SUCCESSFUL' && r.json.receipt_number === ama.receipt_number, 'a fresh browser (no cookies, no account) retrieves the receipt with reference + phone, in a different phone format, and sees the latest status');
  ok(r.json.access_token && r.json.receipt_path, 'a verified lookup also returns the private receipt link');
  r = await stranger.post('/api/my-registration/lookup', { reference: ama.reference, phone: '0244123457' }); const wrongPhone = r;
  r = await stranger.post('/api/my-registration/lookup', { reference: 'WOD-ZZZZZZZZ', phone: '0244123456' }); const noRef = r;
  ok(wrongPhone.status === 404 && noRef.status === 404 && wrongPhone.text === noRef.text, 'wrong phone and unknown reference give the IDENTICAL answer (references cannot be discovered)');
  r = await stranger.post('/api/my-registration/lookup', { reference: ama.reference, phone: '' }); ok(r.status === 400 && r.json.fields.phone, 'both fields are validated on the server');
  r = await stranger.post('/api/my-registration/lookup', { reference: "x' OR '1'='1", phone: '1' }); ok(r.status === 404, 'injection-style input is just "not found"');
  r = await stranger.post('/api/my-registration/lookup', { reference: kofi.reference, phone: '0000000000' }); ok(r.status === 404, 'another person\'s reference with a guessed phone is refused');
  r = await stranger.post('/api/my-registration/lookup', { reference: fr.reference, phone: '0244777888' }); ok(r.status === 200 && r.json.state === 'free', 'free registrations are retrievable the same way');
  r = await stranger.post('/api/my-registration/lookup', { reference: legacyRef, phone: '0244000111' });
  ok(r.status === 200 && r.json.receipt_number === legacyReceipt && r.json.state === 'confirmed', 'a registration made BEFORE this update is retrievable and keeps its original receipt number');

  // brute force
  await pg((c) => c.query('DELETE FROM reg_lookup_attempts'), S);
  const bf = new Client(B); const codes = [];
  for (let i = 0; i < 8; i++) codes.push((await bf.post('/api/my-registration/lookup', { reference: kofi.reference, phone: '05500000' + i })).status);
  ok(codes.slice(0, 6).every((c) => c === 404) && codes[6] === 429, 'after 6 wrong guesses on one reference the lookup is blocked', codes.join(','));
  r = await new Client(B).post('/api/my-registration/lookup', { reference: kofi.reference, phone: '0201112222' }); ok(r.status === 429, 'the block applies even with the CORRECT phone (an attacker cannot just keep trying), and from any connection');
  await pg((c) => c.query("UPDATE reg_lookup_attempts SET created_at = now() - interval '20 minutes'"), S);
  r = await new Client(B).post('/api/my-registration/lookup', { reference: kofi.reference, phone: '0201112222' }); ok(r.status === 200, 'the block expires after 15 minutes');
  await pg((c) => c.query('DELETE FROM reg_lookup_attempts'), S);
  const codes2 = []; for (let i = 0; i < 12; i++) codes2.push((await bf.post('/api/my-registration/lookup', { reference: 'WOD-AAAAAA' + (10 + i), phone: '0550000000' })).status);
  ok(codes2[9] === 404 && codes2[10] === 429, 'one connection trying many different references is blocked after 10 failures', codes2.join(','));
  const stored = await pg((c) => c.query('SELECT reference_key FROM reg_lookup_attempts LIMIT 1'), S).then((x) => x.rows[0]);
  ok(stored && stored.reference_key.length === 16, 'failed attempts store only a hashed key, never the typed text');
  await pg((c) => c.query('DELETE FROM reg_lookup_attempts'), S);

  /* ============ G. pages ============ */
  section('G. Pages and existing features');
  for (const p of ['/check-registration', '/registration-receipt.html', '/receipt-view.js', '/receipt.html', '/register-directory.html', '/secretariat/', '/admin/']) { r = await new Client(B).get(p); ok(r.status === 200, `${p} is served`); }
  r = await new Client(B).get('/check-registration'); ok(/Check My Registration/.test(r.text), 'Check My Registration page exists');
  r = await new Client(B).get('/wod-menu-groups.js'); ok(/Check My Registration/.test(r.text), 'it is linked from the website menu');
  r = await admin.get('/api/manage/registrations/registrations/' + (await admin.get('/api/manage/registrations/registrations?q=' + ama.reference)).json.items[0].id);
  ok(r.json.payments.some((p) => p.transaction_reference === 'MP260102.0900.B55555' && p.reviewed_by_name) && r.json.participant_receipt_path && r.json.access_token === undefined, 'admin registration detail shows transaction reference, reviewer, and the receipt link');
  r = await lead.get('/api/sec/dashboard'); ok(r.status === 200, 'Secretariat dashboard still works');
  r = await lead.get('/api/sec/registrations/programmes'); ok(r.status === 200, 'Secretariat registrations still work');
  r = await new Client(B).get('/api/public/registrations'); ok(r.status === 200 && r.json.some((p) => p.slug === 'masterclass'), 'public registration links still work');

  /* ============ H. rollback ============ */
  section('H. Rollback');
  await stopServer();
  const n1 = (await pg((c) => c.query('SELECT count(*)::int n FROM reg_registrations'), S)).rows[0].n;
  await pg((c) => c.query(DOWN3_SQL), S);
  const n2 = (await pg((c) => c.query('SELECT count(*)::int n FROM reg_registrations'), S)).rows[0].n;
  const gone = (await pg((c) => c.query(`SELECT count(*)::int n FROM information_schema.columns WHERE table_schema = $1 AND (table_name, column_name) IN (('registration_payments','transaction_reference'),('reg_registrations','receipt_number'),('reg_registrations','access_token'))`, [S]), S)).rows[0].n;
  ok(n1 === n2 && gone === 0, '003 can be rolled back; registrations themselves are kept');
  await startServer(S, PORT);
  r = await new Client(B).get('/api/public/registrations/masterclass'); ok(r.status === 200, 'after rollback the website still runs');
  await stopServer();
})().catch((e) => { fail++; console.error('\nTEST CRASHED:', e); }).finally(async () => {
  try { await stopServer(); } catch { /* ignore */ }
  await pg(async (c) => { for (const s of schemas) await c.query(`DROP SCHEMA IF EXISTS ${s} CASCADE`); }).catch(() => {});
  console.log(fail ? `\nFAILED: ${pass} passed, ${fail} failed` : `\nALL PASSED: ${pass} passed, 0 failed`);
  process.exit(fail ? 1 : 0);
});
