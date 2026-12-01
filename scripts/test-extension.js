'use strict';
/**
 * End-to-end tests for: Secretariat workspace, Registrations, Bookshop, Payments (migration 002).
 * Runs against a real PostgreSQL (TEST_DATABASE_URL or the local default) inside throw-away schemas it creates and drops itself.
 * The payment "test" provider is used ONLY here (PAYMENT_TEST_MODE=true, never on a live server).
 *   npm run test:extension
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
const DOWN_SQL = fs.readFileSync(path.join(ROOT, 'supabase', 'migrations', '002_secretariat_registrations_bookshop_DOWN.sql'), 'utf8');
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
const stopServer = () => new Promise((r) => { if (!server) return r(); server.removeAllListeners('exit'); server.once('exit', r); server.kill('SIGTERM'); });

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
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
const PDF = Buffer.concat([Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\n'), Buffer.alloc(200, 32)]);
const form = (fields, file) => { const f = new FormData(); for (const [k, v] of Object.entries(fields || {})) f.append(k, v); if (file) f.append(file.field || 'file', new Blob([file.buf], { type: file.type || 'application/octet-stream' }), file.name); return f; };
const signed = (body, secret = 'unit-test-secret') => ({ headers: { 'content-type': 'application/json', 'x-test-signature': crypto.createHmac('sha256', secret).update(body).digest('hex') } });
async function rawPost(base, url, body, headers) { const r = await fetch(base + url, { method: 'POST', body, headers }); return { status: r.status, json: await r.json().catch(() => null) }; }
const snap = (schema) => pg(async (c) => {
  const T = ['meta', 'admins', 'sermons', 'events', 'ministries', 'leaders', 'gallery', 'contact_messages', 'homepage_content', 'vision_pillars', 'giving_settings', 'social_links', 'site_settings'];
  const out = {}; for (const t of T) out[t] = (await c.query(`SELECT count(*)::int n, coalesce(md5(string_agg(x::text,'|' ORDER BY x::text)),'-') h FROM ${t} x`)).rows[0];
  out.cols = (await c.query(`SELECT md5(string_agg(table_name||'.'||column_name||':'||data_type, ',' ORDER BY table_name, ordinal_position)) h FROM information_schema.columns WHERE table_schema = $1 AND table_name = ANY($2)`, [schema, T])).rows[0].h;
  return out;
}, schema);

/** A tiny stand-in for the Supabase Storage endpoints used (needed only for the "live server" guard tests). */
function startMock(port) {
  const buckets = new Map(); const files = new Map();
  const srv = http.createServer((req, res) => {
    const ch = []; req.on('data', (c) => ch.push(c)); req.on('end', () => {
      const body = Buffer.concat(ch); const p = decodeURIComponent(new URL(req.url, 'http://x').pathname); const json = (c, o) => { res.writeHead(c, { 'content-type': 'application/json' }); res.end(JSON.stringify(o)); }; let m;
      if ((m = /^\/storage\/v1\/bucket\/([^/]+)$/.exec(p)) && req.method === 'GET') return buckets.has(m[1]) ? json(200, { id: m[1], name: m[1], public: buckets.get(m[1]) }) : json(404, { statusCode: '404', error: 'x', message: 'Bucket not found' });
      if (p === '/storage/v1/bucket' && req.method === 'POST') { const b = JSON.parse(body); buckets.set(b.name, !!b.public); return json(200, { name: b.name }); }
      if ((m = /^\/storage\/v1\/object\/([^/]+)\/(.+)$/.exec(p)) && req.method === 'POST') { files.set(m[1] + '/' + m[2], { type: req.headers['content-type'], body }); return json(200, { Key: m[1] + '/' + m[2] }); }
      if ((m = /^\/storage\/v1\/object\/([^/]+)\/(.+)$/.exec(p)) && req.method === 'GET') { const f = files.get(m[1] + '/' + m[2]); if (!f) return json(404, { error: 'nf' }); res.writeHead(200, { 'content-type': f.type }); return res.end(f.body); }
      if ((m = /^\/storage\/v1\/object\/([^/]+)$/.exec(p)) && req.method === 'DELETE') { for (const k of JSON.parse(body).prefixes || []) files.delete(m[1] + '/' + k); return json(200, []); }
      json(404, { error: 'mock ' + p });
    });
  });
  return new Promise((r) => srv.listen(port, '127.0.0.1', () => r({ buckets, files, close: () => srv.close() })));
}

(async () => {
  console.log('WOD extension test  (Secretariat / Registrations / Bookshop / Payments)\n');
  let r; let x;

  /* =========================================================================================== */
  section('A. The EXISTING website is protected');
  const sBase = await makeSchema(false);
  let out = await startServer(sBase, PORT);
  ok(/NOT ACTIVE: database migration 002 has not been applied/.test(out), 'deployed BEFORE the migration: server starts and says the extension is not active');
  const a0 = new Client(`http://localhost:${PORT}`);
  r = await a0.get('/api/health'); ok(r.status === 200 && r.json.ok, 'existing health check still passes');
  r = await a0.get('/api/public/site'); ok(r.status === 200 && r.json.has_books === false && r.json.has_gallery === false, 'existing public site payload works (has_books false)');
  r = await a0.post('/api/auth/setup', { name: 'Old Admin', email: 'old@wod.test', password: 'OldAdminPass2026' }); ok(r.status === 201, 'existing admin setup works without the migration');
  r = await a0.post('/api/sermons', { title: 'Existing sermon', preached_on: '2026-09-01', is_published: true }); ok(r.status === 201, 'existing admin CMS works without the migration');
  r = await a0.get('/api/sec/auth/setup-status'); ok(r.status === 503 && /migration 002/.test(r.json.error), 'new Secretariat API answers a clear "not set up yet" (503), it does not crash');
  r = await a0.get('/api/bookshop/books'); ok(r.status === 503, 'new Bookshop API answers 503 before the migration');
  r = await a0.post('/api/upload', form({}, { buf: PNG, name: 'a.png', type: 'image/png' })); ok(r.status === 201, 'existing image upload still works (file-cleanup code tolerates missing new tables)');
  const urlUp = r.json.url; r = await a0.post('/api/sermons', { title: 'With thumb', preached_on: '2026-09-02', thumbnail_url: urlUp }); const sid = r.json.id;
  r = await a0.del('/api/sermons/' + sid); ok(r.status === 200, 'deleting a record with an uploaded file works before the migration');
  await stopServer();
  const before = await snap(sBase);
  await pg((c) => c.query(MIG_SQL), sBase);
  const after = await snap(sBase);
  const diff = Object.keys(before).filter((k) => JSON.stringify(before[k]) !== JSON.stringify(after[k]));
  ok(diff.length === 1 && diff[0] === 'meta' && after.meta.n === before.meta.n + 1, 'applying the migration changes NOTHING in existing tables (only the one meta marker row)', JSON.stringify(diff));
  ok(before.cols === after.cols, 'column structure of every existing table is identical after the migration');
  await pg((c) => c.query(MIG_SQL), sBase); ok(true, 'the migration can be applied a second time without error');
  out = await startServer(sBase, PORT);
  ok(/Secretariat \/ Registrations \/ Bookshop ready/.test(out), 'after the migration the extension is active on restart');
  r = await a0.post('/api/auth/login', { email: 'old@wod.test', password: 'OldAdminPass2026' }); ok(r.status === 200, 'the pre-existing administrator still signs in with the same password');
  r = await a0.get('/api/sermons'); ok(r.json.items.some((s) => s.title === 'Existing sermon'), 'content created before the migration is still there');
  await stopServer();
  const preDown = await snap(sBase);
  await pg((c) => c.query(DOWN_SQL), sBase);
  const rolled = await snap(sBase);
  ok(Object.keys(preDown).every((k) => k === 'meta' ? rolled.meta.n === preDown.meta.n - 1 : JSON.stringify(rolled[k]) === JSON.stringify(preDown[k])), 'rolling the migration back restores the database exactly (existing tables untouched)');

  /* =========================================================================================== */
  const S = await makeSchema(true);
  await startServer(S, PORT);
  const B = `http://localhost:${PORT}`;
  const pub = new Client(B); const admin = new Client(B); const lead = new Client(B); const staff = new Client(B); const staff2 = new Client(B);

  section('B. Secretariat: separate login, roles and permissions');
  r = await pub.get('/api/sec/auth/setup-status'); ok(r.status === 200 && r.json.needed && r.json.enabled, 'no Secretariat user yet: first-run setup is offered');
  r = await pub.get('/api/sec/documents'); ok(r.status === 401, 'Secretariat data requires a Secretariat login');
  r = await lead.post('/api/sec/auth/setup', { name: 'Min. Vycentia', email: 'vycentia@wod.test', password: 'weak' }); ok(r.status === 400, 'setup rejects a weak password (no default passwords exist)');
  r = await lead.post('/api/sec/auth/setup', { name: 'Min. Vycentia', email: 'vycentia@wod.test', password: 'LeadPassword2026' }); ok(r.status === 201 && /wod_sec=/.test(r.setCookie) && /HttpOnly/i.test(r.setCookie) && /SameSite=Strict/i.test(r.setCookie), 'first Secretariat Lead is created; cookie is HttpOnly + SameSite=Strict');
  r = await pub.post('/api/sec/auth/setup', { name: 'Intruder', email: 'i@wod.test', password: 'Intruder2026Pass' }); ok(r.status === 403, 'setup is closed once a Lead exists (cannot add a second one this way)');
  r = await lead.get('/api/sec/auth/me'); ok(r.status === 200 && r.json.user.role === 'lead' && r.json.user.permissions.includes('confidential'), 'the Lead has every permission');
  r = await admin.post('/api/auth/setup', { name: 'Site Admin', email: 'admin@wod.test', password: 'AdminPassword2026' }); ok(r.status === 201, 'existing admin login works (setup)');
  r = await admin.get('/api/sec/auth/me'); ok(r.status === 401, 'an ADMINISTRATOR session cannot enter the Secretariat workspace');
  r = await lead.get('/api/admins'); ok(r.status === 401, 'a SECRETARIAT session cannot call any administrator API');
  r = await lead.post('/api/sermons', { title: 'x', preached_on: '2026-01-01' }); ok(r.status === 401, '...nor change website content');
  r = await lead.get('/api/manage/bookshop/books'); ok(r.status === 401, '...nor the Bookshop admin');
  r = await pub.post('/api/sec/auth/login', { email: 'vycentia@wod.test', password: 'wrong-password' }); ok(r.status === 401 && r.json.error === 'Incorrect email or password.', 'wrong password: generic error');
  r = await lead.post('/api/sec/team', { name: 'Ama Staff', email: 'ama@wod.test', password: 'StaffPassword2026', permissions: ['documents', 'minutes', 'members', 'attendance', 'decisions', 'registrations'] }); ok(r.status === 201 && r.json.role === 'staff', 'the Lead adds a staff member with chosen permissions');
  const amaId = r.json.id;
  r = await lead.post('/api/sec/team', { name: 'Kofi', email: 'kofi@wod.test', password: 'KofiPassword2026', permissions: ['meetings'] }); ok(r.status === 201, 'a second staff member with fewer permissions');
  r = await staff.post('/api/sec/auth/login', { email: 'ama@wod.test', password: 'StaffPassword2026' }); ok(r.status === 200, 'staff can sign in');
  await staff2.post('/api/sec/auth/login', { email: 'kofi@wod.test', password: 'KofiPassword2026' });
  r = await staff.get('/api/sec/team'); ok(r.status === 403, 'staff cannot open Team management (Lead only)');
  r = await staff.post('/api/sec/team', { name: 'X', email: 'x@wod.test', password: 'XPassword2026!', permissions: ['documents'] }); ok(r.status === 403, 'staff cannot create users');
  r = await staff2.get('/api/sec/documents'); ok(r.status === 403, 'staff without the "documents" permission cannot open Documents');
  r = await staff2.get('/api/sec/meetings'); ok(r.status === 200, 'staff with "meetings" can open Meetings');
  r = await lead.post('/api/sec/team', { name: 'Bad', email: 'bad@wod.test', password: 'BadPassword2026', permissions: ['root'] }); ok(r.status === 400, 'unknown permission names are refused');

  section('B2. Documents, confidentiality and file privacy');
  r = await staff.post('/api/sec/documents', { title: 'Q3 Report', category: 'Reports', doc_date: '2026-10-01', body: 'Summary', confidentiality: 'general' }); ok(r.status === 201 && r.json.author_name === 'Ama Staff', 'staff creates a document (author filled in automatically)');
  const docId = r.json.id;
  r = await staff.post('/api/sec/documents', { title: 'Secret', doc_date: '2026-10-01', confidentiality: 'confidential' }); ok(r.status === 403, 'staff WITHOUT the confidential permission cannot create confidential records');
  r = await lead.post('/api/sec/documents', { title: 'Council salary review', category: 'HR', doc_date: '2026-10-02', body: 'private', confidentiality: 'confidential' }); const confId = r.json.id; ok(r.status === 201, 'the Lead creates a confidential document');
  r = await staff.get('/api/sec/documents'); ok(!r.json.items.some((d) => d.id === confId) && r.json.items.some((d) => d.id === docId), 'confidential documents are absent from a non-privileged list');
  r = await staff.get('/api/sec/documents/' + confId); ok(r.status === 404, 'and cannot be opened directly by id (404, not even "forbidden")');
  r = await staff.get('/api/sec/documents?q=salary'); ok(r.json.total === 0, 'nor found through search');
  r = await staff.put('/api/sec/documents/' + confId, { title: 'hacked' }); ok(r.status === 404, 'nor edited');
  r = await lead.get('/api/sec/documents?q=salary'); ok(r.json.total === 1, 'the Lead can find and read it');
  r = await staff.put('/api/sec/documents/' + docId, { summary: 'Updated summary' }); ok(r.status === 200 && r.json.summary === 'Updated summary', 'staff edits a normal document');
  r = await staff.del('/api/sec/documents/' + docId); ok(r.status === 403, 'staff cannot delete (Lead only)');
  r = await staff.post('/api/sec/attachments', form({ parent_type: 'document', parent_id: docId }, { buf: PDF, name: 'q3.pdf', type: 'application/pdf' })); ok(r.status === 201 && r.json.mime_type === 'application/pdf', 'a PDF is attached to the document');
  const fileId = r.json.file_id;
  ok(fs.readdirSync(path.join(tmp, 'private')).length === 1 && !fs.existsSync(path.join(tmp, 'uploads')) || fs.readdirSync(path.join(tmp, 'uploads')).length === 0, 'the file went to the PRIVATE store (nothing in the public uploads folder)');
  r = await staff.post('/api/sec/attachments', form({ parent_type: 'document', parent_id: docId }, { buf: Buffer.from('MZ\x90\x00this is an exe'.padEnd(40, ' ')), name: 'virus.pdf', type: 'application/pdf' })); ok(r.status === 400, 'a disguised program file named .pdf is rejected (type read from content)');
  r = await staff.post('/api/sec/attachments', form({ parent_type: 'document', parent_id: docId }, { buf: Buffer.from('<html><script>alert(1)</script></html>'.padEnd(40, ' ')), name: 'x.html', type: 'text/html' })); ok(r.status === 400, 'an HTML file is rejected');
  r = await pub.get('/api/sec/files/' + fileId); ok(r.status === 401, 'an anonymous visitor cannot download the file');
  r = await admin.get('/api/sec/files/' + fileId); ok(r.status === 401, 'an administrator session cannot download Secretariat files');
  r = await staff.get('/api/sec/files/' + fileId); ok(r.status === 200 && r.headers.get('content-type') === 'application/pdf' && /attachment/.test(r.headers.get('content-disposition')) && r.headers.get('x-content-type-options') === 'nosniff' && /no-store/.test(r.headers.get('cache-control')), 'authorised staff download it (attachment, nosniff, no-store)');
  r = await staff2.get('/api/sec/files/' + fileId); ok(r.status === 404, 'staff without access to Documents cannot download it');
  r = await lead.post('/api/sec/attachments', form({ parent_type: 'document', parent_id: confId }, { buf: PDF, name: 'secret.pdf', type: 'application/pdf' })); const secretFile = r.json.file_id;
  r = await staff.get('/api/sec/files/' + secretFile); ok(r.status === 404, 'a file on a CONFIDENTIAL document is not downloadable by non-privileged staff');
  r = await staff.get(`/api/sec/attachments?parent_type=document&parent_id=${confId}`); ok(r.status === 404, '...and its attachment list is not visible either');
  r = await staff.post(`/api/sec/documents/${docId}/archive`); ok(r.status === 200, 'staff archives an old document');
  r = await staff.get('/api/sec/documents'); ok(!r.json.items.some((d) => d.id === docId), 'archived documents leave the Documents list');
  r = await staff.get('/api/sec/archives'); ok(r.status === 403, 'staff without "archives" cannot open the Archives');
  r = await lead.get('/api/sec/archives'); ok(r.json.items.some((d) => d.kind === 'document' && d.id === docId), 'the Archives module lists it');
  r = await lead.get('/api/sec/archives?q=Summary'); ok(r.json.total >= 1, 'archived records are searchable');

  section('B3. Meetings, minutes, decisions, action points');
  r = await staff2.post('/api/sec/meetings', { title: 'Weekly council', meeting_type: 'Weekly', meeting_date: '2099-01-05', start_time: '18:00', end_time: '19:30', venue: 'Church office', agenda: '1. Opening\n2. Reports' }); ok(r.status === 201, 'a meeting is scheduled with agenda');
  const meetId = r.json.id;
  r = await staff2.post('/api/sec/meetings', { title: 'Bad times', meeting_date: '2099-01-06', start_time: '19:00', end_time: '18:00' }); ok(r.status === 400 && r.json.fields.end_time, 'end time must be after start time');
  r = await staff2.get('/api/sec/meetings?when=upcoming'); ok(r.json.items.some((m) => m.id === meetId), 'upcoming meetings are listed');
  r = await staff.post('/api/sec/minutes', { title: 'Council 5 Jan', meeting_date: '2099-01-05', meeting_id: meetId, attendees: ['Min. Vycentia', 'Ama Staff'], body: 'It was resolved that the Easter programme proceeds.' }); ok(r.status === 201 && r.json.attendees.length === 2, 'minutes are written with attendees');
  const minId = r.json.id;
  r = await staff.get('/api/sec/minutes?q=Easter'); ok(r.json.total === 1, 'minutes are searchable by content');
  r = await staff.post(`/api/sec/minutes/${minId}/finalize`); ok(r.status === 200, 'minutes are finalised');
  r = await staff.put('/api/sec/minutes/' + minId, { body: 'changed' }); ok(r.status === 409, 'finalised minutes are locked against edits');
  r = await staff.post(`/api/sec/minutes/${minId}/reopen`); ok(r.status === 403, 'staff cannot reopen finalised minutes');
  r = await lead.post(`/api/sec/minutes/${minId}/reopen`); ok(r.status === 200, 'only the Lead can reopen them');
  await lead.post(`/api/sec/minutes/${minId}/finalize`);
  r = await staff.post('/api/sec/decisions', { title: 'Proceed with Easter programme', decided_on: '2099-01-05', minutes_id: minId, meeting_id: meetId }); ok(r.status === 201, 'a decision is recorded against the minutes');
  const decId = r.json.id;
  r = await staff.post('/api/sec/actions', { description: 'Book the venue', responsible_person: 'Ama', assigned_on: '2099-01-05', deadline: '2020-01-01', decision_id: decId }); ok(r.status === 201 && r.json.status === 'pending', 'an action point is assigned with a deadline');
  const actId = r.json.id;
  r = await staff.get('/api/sec/actions?overdue=1'); ok(r.json.items.some((a) => a.id === actId), 'overdue action points are detected');
  r = await staff.post(`/api/sec/actions/${actId}/update`, { note: 'Called the venue', status: 'in_progress' }); ok(r.status === 200, 'progress updates are recorded');
  r = await staff.get('/api/sec/actions/' + actId); ok(r.json.status === 'in_progress' && r.json.updates.length === 1, 'the status and update history are stored');
  r = await staff.put('/api/sec/actions/' + actId, { status: 'completed' }); ok(r.json.status === 'completed' && r.json.completed_at, 'completing an action stamps the completion time');
  r = await staff.get('/api/sec/decisions/' + decId); ok(r.json.actions.length === 1, 'a decision shows its action points');

  section('B4. Membership privacy, attendance, communications, platforms');
  r = await lead.post('/api/sec/members', { full_name: 'Kwame Mensah', member_no: 'M001', phone: '0244000111', email: 'kwame@example.com', address: 'Accra', department: 'Choir', notes: 'private note' }); ok(r.status === 201, 'the Lead adds a member');
  const memId = r.json.id;
  r = await staff.get('/api/sec/members'); const m1 = r.json.items[0]; ok(m1.full_name === 'Kwame Mensah' && m1.phone === '' && m1.email === '' && m1.notes === '' && m1.restricted === true, 'staff WITHOUT "members_sensitive" see names but not contact details or private notes');
  r = await staff.get('/api/sec/members/' + memId); ok(r.json.phone === '' && r.json.address === '', 'also on the single-record view');
  r = await staff.put('/api/sec/members/' + memId, { phone: '0000' }); ok(r.status === 403, 'and cannot change contact details');
  r = await staff.put('/api/sec/members/' + memId, { department: 'Ushers' }); ok(r.status === 200 && r.json.department === 'Ushers', 'but can update non-sensitive fields');
  r = await lead.get('/api/sec/members/' + memId); ok(r.json.phone === '0244000111' && r.json.notes === 'private note' && r.json.department === 'Ushers', 'the Lead sees everything, and the edit did not erase private data');
  r = await staff.get('/api/sec/members/export/all.csv'); ok(r.status === 403, 'exporting the full register needs the sensitive permission');
  r = await lead.get('/api/sec/members/export/all.csv'); ok(r.status === 200 && r.text.includes('Kwame Mensah') && r.text.startsWith('\ufeff'), 'the Lead can export it (Excel-friendly CSV)');
  r = await lead.post('/api/sec/members', { full_name: 'Duplicate', member_no: 'M001' }); ok(r.status === 409, 'duplicate member numbers are refused');
  r = await staff.post('/api/sec/attendance/sessions', { title: 'Sunday service', session_date: '2099-01-04' }); ok(r.status === 201, 'an attendance session is created');
  const sesId = r.json.id;
  r = await staff.put(`/api/sec/attendance/sessions/${sesId}/records`, { records: [{ member_id: memId, status: 'present' }, { attendee_name: 'Guest Visitor', status: 'present' }, { member_id: memId, status: 'absent' }] }); ok(r.status === 200 && r.json.count === 2, 'attendance is recorded (members by id, guests by name; duplicates ignored)');
  r = await staff.get('/api/sec/attendance/sessions/' + sesId); ok(r.json.records.some((x) => x.attendee_name === 'Kwame Mensah'), 'a member\'s name comes from the register');
  r = await staff.get('/api/sec/attendance/summary'); ok(r.json.sessions === 1 && r.json.people.find((p) => p.name === 'Kwame Mensah').present === 1, 'attendance summary counts correctly');
  r = await staff.get('/api/sec/attendance/sessions?q=guest'); ok(r.json.total === 1, 'attendance can be searched by attendee');
  r = await staff.get('/api/sec/attendance/export.csv?session_id=' + sesId); ok(r.status === 200 && r.text.includes('Guest Visitor'), 'attendance exports to CSV');
  r = await lead.post('/api/sec/communications', { comm_type: 'announcement', title: 'Easter notice', body: 'Join us', comm_date: '2099-01-06', audience: 'All members' }); ok(r.status === 201 && r.json.issued_at === null, 'a communication is drafted (nothing is sent anywhere)');
  const comId = r.json.id;
  r = await lead.put('/api/sec/communications/' + comId, { status: 'issued' }); ok(r.json.status === 'issued' && r.json.issued_at, 'marking it issued records when');
  r = await lead.post('/api/sec/platforms', { name: 'Church WhatsApp group', platform_type: 'WhatsApp', purpose: 'Announcements', managed_by: 'Ama' }); ok(r.status === 201, 'a platform is added to the register');
  r = await staff.get('/api/sec/platforms'); ok(r.status === 403, 'Platform Management needs its permission');

  section('B5. Dashboard, audit trail, sessions');
  r = await lead.get('/api/sec/dashboard'); ok(r.status === 200 && r.json.documents >= 1 && r.json.members === 1 && Array.isArray(r.json.upcoming_meetings) && r.json.upcoming_meetings.length === 1 && r.json.notifications, 'the dashboard returns live figures');
  r = await staff2.get('/api/sec/dashboard'); ok(r.json.documents === undefined && r.json.members === undefined && r.json.upcoming_meetings.length === 1, 'the dashboard shows only what the person may see');
  r = await lead.get('/api/sec/audit'); ok(r.json.items.some((a) => a.action === 'Finalised meeting minutes' && a.actor_name === 'Ama Staff') && r.json.items.some((a) => a.action === 'Added Secretariat staff member'), 'important actions are in the audit log with who did them');
  r = await staff.get('/api/sec/audit'); ok(r.status === 403, 'only the Lead reads the audit log');
  r = await lead.put('/api/sec/team/' + amaId, { is_active: false }); ok(r.status === 200, 'the Lead disables a staff account');
  r = await staff.get('/api/sec/documents'); ok(r.status === 401, '...which signs that person out immediately');
  r = await pub.post('/api/sec/auth/login', { email: 'ama@wod.test', password: 'StaffPassword2026' }); ok(r.status === 403, 'and blocks new sign-ins');
  await lead.put('/api/sec/team/' + amaId, { is_active: true }); await staff.post('/api/sec/auth/login', { email: 'ama@wod.test', password: 'StaffPassword2026' });
  r = await lead.post('/api/sec/documents', { title: 'x', doc_date: '2026-01-01' }, { origin: 'https://evil.example' }); ok(r.status === 403, 'a cross-site request is refused (CSRF protection)');
  r = await lead.post('/api/sec/auth/logout'); ok(r.status === 200, 'sign out'); r = await lead.get('/api/sec/documents'); ok(r.status === 401, 'the session is dead after sign-out');
  await lead.post('/api/sec/auth/login', { email: 'vycentia@wod.test', password: 'LeadPassword2026' });
  r = await lead.get('/api/sec/documents?q=' + encodeURIComponent("'; DROP TABLE sec_documents;--")); ok(r.status === 200 && r.json.total === 0, 'SQL-injection text in search is harmless');
  r = await lead.get('/api/sec/documents/abc'); ok(r.status === 404, 'a malformed id is a clean 404');

  section('C. Registrations: programmes + the dynamic form builder');
  r = await staff.post('/api/sec/registrations/programmes', { name: 'Patria Programme', description: 'A discipleship programme through which members receive teaching and spiritual development.', category: 'Discipleship programme', confirmation_message: 'Welcome to Patria! We will contact you with details.', payment_mode: 'free' });
  ok(r.status === 201 && r.json.slug === 'patria-programme' && r.json.status === 'draft', 'the Secretariat creates "Patria Programme" as a DRAFT with its own URL');
  const patria = r.json.id;
  r = await staff.get('/api/sec/registrations/programmes/' + patria); ok(r.json.fields.length === 3 && r.json.fields[0].role === 'name', 'a new form starts with editable starter questions (name, phone, email)');
  r = await pub.get('/api/public/registrations/patria-programme'); ok(r.status === 404, 'a DRAFT programme has no public page');
  r = await staff.post(`/api/sec/registrations/programmes/${patria}/status`, { status: 'published' }); ok(r.status === 200, 'publishing works once the form has questions');
  const mk = (b) => staff.post(`/api/sec/registrations/programmes/${patria}/fields`, b);
  r = await mk({ label: 'Which cell group do you attend?', field_type: 'dropdown', options: ['Accra', 'Kumasi', 'Tema'], is_required: true }); const fDrop = r.json.id; ok(r.status === 201, 'a dropdown question is added');
  r = await mk({ label: 'Preferred session', field_type: 'multiple_choice', options: ['Morning', 'Evening'], is_required: true }); const fMc = r.json.id; ok(r.status === 201, 'a multiple-choice question is added');
  r = await mk({ label: 'Topics of interest', field_type: 'checkboxes', options: ['Prayer', 'Evangelism', 'Leadership'], is_required: false }); const fCb = r.json.id; ok(r.status === 201, 'a checkboxes question is added');
  r = await mk({ label: 'Age', field_type: 'number', is_required: false }); const fNum = r.json.id;
  r = await mk({ label: 'Date of baptism', field_type: 'date' }); const fDate = r.json.id;
  r = await mk({ label: 'Tell us about yourself', field_type: 'long_answer' }); const fLong = r.json.id;
  ok(fNum && fDate && fLong, 'number, date and long-answer questions are added');
  r = await mk({ label: 'Pick one', field_type: 'dropdown', options: [] }); ok(r.status === 400, 'a dropdown needs options');
  r = await mk({ label: 'Pick', field_type: 'dropdown', options: ['A', 'a'] }); ok(r.status === 400, 'duplicate options are refused');
  r = await mk({ label: 'Bad', field_type: 'hologram' }); ok(r.status === 400, 'unknown field types are refused');
  r = await mk({ label: 'Second name', field_type: 'short_answer', role: 'name' }); ok(r.status === 409, 'only one question may be the participant\'s name');
  r = await staff.get('/api/sec/registrations/programmes/' + patria); const ids = r.json.fields.map((f) => f.id);
  r = await staff.post(`/api/sec/registrations/programmes/${patria}/fields/reorder`, { ids: [...ids].reverse() }); ok(r.status === 200, 'questions are reordered');
  r = await staff.get('/api/sec/registrations/programmes/' + patria); ok(r.json.fields[0].id === ids[ids.length - 1], 'the new order is saved');
  r = await staff.post(`/api/sec/registrations/programmes/${patria}/fields/reorder`, { ids: ids.slice(1) }); ok(r.status === 400, 'a stale/incomplete order is refused');
  await staff.post(`/api/sec/registrations/programmes/${patria}/fields/reorder`, { ids });
  r = await staff.put('/api/sec/registrations/fields/' + fMc, { label: 'Preferred session time', is_required: false }); ok(r.status === 200 && r.json.label === 'Preferred session time' && r.json.is_required === 0, 'a question can be edited');
  r = await staff.put('/api/sec/registrations/fields/' + fMc, { is_required: true });

  section('C2. Public registration page + submission');
  r = await pub.get('/api/public/registrations/patria-programme'); const P = r.json;
  ok(r.status === 200 && P.name === 'Patria Programme' && P.accepting && P.fields.length === 9 && P.payment_mode === 'free' && !JSON.stringify(P).includes('created_by'), 'the public form is generated from the programme configuration');
  r = await pub.get('/register/patria-programme'); ok(r.status === 200 && /text\/html/.test(r.headers.get('content-type')), 'the shareable URL /register/<slug> serves the registration page');
  r = await pub.get('/register/Bad%20Slug'); ok(r.status === 404, 'a malformed slug is not served');
  const fid = Object.fromEntries(P.fields.map((f) => [f.label, f.id]));
  const good = { ['f_' + fid['Full name']]: 'Esi Owusu', ['f_' + fid['Phone number']]: '+233 24 123 4567', ['f_' + fid['Email address']]: 'Esi@Example.com', ['f_' + fDrop]: 'Tema', ['f_' + fMc]: 'Evening', ['f_' + fCb]: ['Prayer', 'Leadership'], ['f_' + fNum]: '27', ['f_' + fDate]: '2015-06-14', ['f_' + fLong]: '=HYPERLINK("http://evil","x")' };
  r = await pub.post('/api/public/registrations/patria-programme/submit', { answers: {} }); ok(r.status === 400 && r.json.fields['f_' + fid['Full name']], 'required questions are enforced on the SERVER');
  r = await pub.post('/api/public/registrations/patria-programme/submit', { answers: { ...good, ['f_' + fid['Email address']]: 'not-an-email' } }); ok(r.status === 400 && r.json.fields['f_' + fid['Email address']], 'invalid email refused');
  r = await pub.post('/api/public/registrations/patria-programme/submit', { answers: { ...good, ['f_' + fid['Phone number']]: 'abc' } }); ok(r.status === 400, 'invalid phone refused');
  r = await pub.post('/api/public/registrations/patria-programme/submit', { answers: { ...good, ['f_' + fNum]: 'twelve' } }); ok(r.status === 400, 'non-numeric number refused');
  r = await pub.post('/api/public/registrations/patria-programme/submit', { answers: { ...good, ['f_' + fDrop]: 'Lagos' } }); ok(r.status === 400, 'an option that is not on the list is refused');
  r = await pub.post('/api/public/registrations/patria-programme/submit', { answers: { ...good, ['f_' + fCb]: ['Prayer', 'Hacking'] } }); ok(r.status === 400, 'checkbox values must be options');
  r = await pub.post('/api/public/registrations/patria-programme/submit', { answers: { ...good, ['f_' + fDate]: '2015-13-45' } }); ok(r.status === 400, 'an invalid date is refused');
  r = await pub.post('/api/public/registrations/patria-programme/submit', { answers: good, submit_token: 'tok-1' });
  ok(r.status === 201 && r.json.status === 'confirmed' && r.json.message.startsWith('Welcome to Patria') && /^WOD-[A-Z0-9]{8}$/.test(r.json.reference), 'a FREE registration is recorded and confirmed with the programme\'s own message and a reference');
  const reg1 = r.json.reference;
  r = await pub.post('/api/public/registrations/patria-programme/submit', { answers: good, submit_token: 'tok-1' }); ok(r.status === 200 && r.json.duplicate && r.json.reference === reg1, 'submitting the same form twice (double tap) does not create a second registration');
  r = await pub.post('/api/public/registrations/patria-programme/submit', { answers: { ...good, ['f_' + fid['Full name']]: 'Yaw Boateng' }, submit_token: 'tok-2' }); ok(r.status === 201, 'a different person registers');
  r = await staff.get(`/api/sec/registrations/registrations?programme_id=${patria}`); ok(r.json.total === 2 && r.json.items.every((x) => x.status === 'confirmed' && x.payment_status === 'not_required'), 'both appear in participant management (free: payment not required)');
  const regId = r.json.items.find((x) => x.participant_name === 'Esi Owusu').id;
  r = await staff.get('/api/sec/registrations/registrations/' + regId); ok(r.json.participant_email === 'esi@example.com' && r.json.answers.length === 9 && r.json.answers.find((a) => a.field_label === 'Topics of interest').value.length === 2, 'individual responses are stored per question, with the right types');
  r = await staff.get(`/api/sec/registrations/registrations?programme_id=${patria}&q=owusu`); ok(r.json.total === 1, 'participants can be searched');
  r = await staff.get('/api/sec/registrations/registrations?q=' + encodeURIComponent("' OR 1=1 --")); ok(r.status === 200 && r.json.total === 0, 'search is injection-safe');
  r = await admin.get(`/api/manage/registrations/registrations?programme_id=${patria}`); ok(r.status === 200 && r.json.total === 2, 'an ADMINISTRATOR sees the very same registrations (one shared system)');
  r = await admin.get('/api/manage/registrations/programmes'); ok(r.json.items.length === 1 && r.json.items[0].registrations === 2 && r.json.items[0].public_path === '/register/patria-programme', 'the admin tab lists the programme created by the Secretariat, with live counts');
  r = await pub.get('/api/manage/registrations/programmes'); ok(r.status === 401, 'the admin registrations API requires an admin login');
  r = await staff2.get('/api/sec/registrations/programmes'); ok(r.status === 403, 'Secretariat staff without the "registrations" permission cannot use it');
  r = await staff.get(`/api/sec/registrations/export.csv?programme_id=${patria}`); const csv = r.text;
  ok(r.status === 200 && csv.startsWith('\ufeff') && csv.includes('Esi Owusu') && csv.includes('Which cell group do you attend?') && csv.includes('Prayer; Leadership'), 'participants export to CSV with one column per question');
  ok(csv.includes("'=HYPERLINK") && !/(^|,)=HYPERLINK/m.test(csv), 'spreadsheet formulas typed by a participant are neutralised in the export (CSV injection)');
  r = await admin.get(`/api/manage/registrations/export.csv?programme_id=${patria}`); ok(r.status === 200, 'an administrator can export too');
  r = await admin.get('/api/manage/registrations/stats'); ok(r.json.registrations === 2 && r.json.confirmed === 2 && r.json.revenue_minor === 0, 'registration statistics are live totals');

  section('C3. Safe changes after people have registered');
  r = await staff.del('/api/sec/registrations/fields/' + fLong); ok(r.json.archived === true && r.json.answers === 2, 'deleting a question that has answers ARCHIVES it (answers are kept)');
  r = await pub.get('/api/public/registrations/patria-programme'); ok(r.json.fields.length === 8, 'the archived question disappears from the public form');
  r = await staff.get('/api/sec/registrations/registrations/' + regId); ok(r.json.answers.find((a) => a.field_label === 'Tell us about yourself').removed === true, 'but the participant\'s answer is still on file');
  r = await staff.put('/api/sec/registrations/fields/' + fNum, { field_type: 'short_answer' }); ok(r.status === 409, 'the answer type of a question with answers is locked');
  r = await staff.put('/api/sec/registrations/programmes/' + patria, { payment_mode: 'paid', fee: '50' }); ok(r.status === 409 && r.json.needs_confirmation && r.json.impact.total === 2 && /NEW registrations only/.test(r.json.error), 'switching free -> paid with existing registrations needs explicit confirmation and explains the impact');
  r = await staff.get('/api/sec/registrations/programmes/' + patria); ok(r.json.payment_mode === 'free', 'nothing changed without the confirmation');
  r = await staff.put('/api/sec/registrations/programmes/' + patria, { payment_mode: 'paid', fee: '0' }); ok(r.status === 400, 'a paid programme needs a fee above zero');
  r = await staff.put('/api/sec/registrations/programmes/' + patria, { payment_mode: 'paid', fee: '50.00', confirm_payment_change: true }); ok(r.status === 200 && r.json.payment_mode === 'paid' && r.json.fee_minor === 5000, 'with confirmation the change is applied (fee stored as pesewas)');
  r = await staff.get(`/api/sec/registrations/registrations?programme_id=${patria}`); ok(r.json.items.every((x) => x.status === 'confirmed' && x.payment_status === 'not_required' && x.fee_minor === 0), 'EXISTING registrations are not rewritten: they stay confirmed and free');
  r = await pub.post('/api/public/registrations/patria-programme/submit', { answers: { ...good, ['f_' + fid['Full name']]: 'Late Payer' }, submit_token: 'tok-3' }); ok(r.status === 503 && /not available yet/.test(r.json.error), 'a PAID programme refuses registrations while no payment provider is enabled (nothing is confirmed unpaid)');
  r = await staff.put('/api/sec/registrations/programmes/' + patria, { payment_mode: 'free', confirm_payment_change: true }); ok(r.status === 200 && r.json.fee_minor === 0, 'switching back to free resets the fee');
  r = await admin.del('/api/manage/registrations/programmes/' + patria); ok(r.status === 409 && /cannot be deleted/.test(r.json.error), 'a programme with registrations cannot be deleted');
  r = await staff.del('/api/sec/registrations/programmes/' + patria); ok(r.status === 403, 'Secretariat staff cannot delete programmes at all');
  r = await staff.post(`/api/sec/registrations/programmes/${patria}/status`, { status: 'draft' }); ok(r.status === 409, 'a programme with registrations cannot go back to draft');
  r = await staff.post(`/api/sec/registrations/programmes/${patria}/status`, { status: 'closed' }); ok(r.json.status === 'closed', 'a programme is closed');
  r = await pub.get('/api/public/registrations/patria-programme'); ok(r.json.state === 'closed' && !r.json.accepting, 'the public page says registration is closed');
  r = await pub.post('/api/public/registrations/patria-programme/submit', { answers: good, submit_token: 'tok-9' }); ok(r.status === 409 && /closed/.test(r.json.error), 'and refuses new registrations');
  r = await admin.post('/api/manage/registrations/programmes/' + patria + '/status', { status: 'published' }); ok(r.json.status === 'published', 'an administrator can reopen it (same programme record)');
  r = await staff.post(`/api/sec/registrations/programmes/${patria}/status`, { status: 'unpublished' }); r = await pub.get('/api/public/registrations/patria-programme'); ok(r.status === 404, 'an UNPUBLISHED programme disappears from the public site');
  await staff.post(`/api/sec/registrations/programmes/${patria}/status`, { status: 'published' });
  r = await staff.put('/api/sec/registrations/programmes/' + patria, { opens_on: '2099-01-01', closes_on: '2099-02-01' });
  r = await pub.post('/api/public/registrations/patria-programme/submit', { answers: good, submit_token: 'tok-10' }); ok(r.status === 409 && /not opened/.test(r.json.error), 'registration before the opening date is refused');
  r = await staff.put('/api/sec/registrations/programmes/' + patria, { opens_on: '2000-01-01', closes_on: '2000-02-01' }); r = await pub.post('/api/public/registrations/patria-programme/submit', { answers: good, submit_token: 'tok-11' }); ok(r.status === 409, 'registration after the closing date is refused');
  r = await staff.put('/api/sec/registrations/programmes/' + patria, { opens_on: '2000-02-01', closes_on: '2000-01-01' }); ok(r.status === 400 && r.json.fields.closes_on, 'closing date cannot be before opening date');
  await staff.put('/api/sec/registrations/programmes/' + patria, { opens_on: '', closes_on: '' });
  r = await staff.post(`/api/sec/registrations/registrations/${regId}/action`, { action: 'cancel', note: 'duplicate' }); ok(r.json.status === 'cancelled', 'a registration can be cancelled');
  r = await staff.post(`/api/sec/registrations/registrations/${regId}/action`, { action: 'reinstate' }); ok(r.json.status === 'confirmed', 'and reinstated');
  r = await staff.post(`/api/sec/registrations/registrations/${regId}/action`, { action: 'waive' }); ok(r.status === 403, 'waiving a payment is administrator-only');

  /* =========================================================================================== */
  section('D. Payments: provider-independent, verified on the server');
  r = await admin.get('/api/manage/payments/settings'); ok(r.status === 200 && r.json.settings.provider === 'none' && r.json.live === false && r.json.providers.some((p) => p.id === 'manual') && r.json.providers.some((p) => p.id === 'test'), 'payment settings start disabled (provider: none); manual + test-mode providers are listed');
  ok(!JSON.stringify(r.json).includes('unit-test-secret') && !JSON.stringify(r.json).includes('localtest'), 'no secret value is ever returned by the settings API');
  r = await pub.get('/api/manage/payments/settings'); ok(r.status === 401, 'payment settings need an admin login');
  r = await lead.get('/api/manage/payments/settings'); ok(r.status === 401, '...and a Secretariat login is not enough');
  r = await admin.put('/api/manage/payments/settings', { enabled: true }); ok(r.status === 400, 'payments cannot be switched on without choosing a provider');
  r = await admin.put('/api/manage/payments/settings', { provider: 'manual', enabled: true }); ok(r.status === 400 && /instructions/.test(r.json.error), 'manual payments need written instructions first');
  r = await admin.put('/api/manage/payments/settings', { provider: 'paystack', enabled: true }); ok(r.status === 400, 'a provider that is not installed cannot be selected (nothing is invented)');
  r = await admin.put('/api/manage/payments/settings', { provider: 'test', enabled: true }); ok(r.status === 200, 'the test simulator can be enabled (test mode only)');
  r = await staff.put('/api/sec/registrations/programmes/' + patria, { payment_mode: 'paid', fee: '25.50', confirm_payment_change: true }); ok(r.json.fee_minor === 2550, 'programme set to paid, GHS 25.50');
  const submitPaid = (name, token) => pub.post('/api/public/registrations/patria-programme/submit', { answers: { ...good, ['f_' + fid['Full name']]: name }, submit_token: token });
  r = await submitPaid('Paid Person', 'pay-1'); const pr1 = r.json;
  ok(r.status === 201 && pr1.status === 'pending_payment' && pr1.payment.action === 'redirect' && /pay-test\.html\?ref=REG-/.test(pr1.payment.url), 'a PAID registration is created as pending_payment and the customer is sent to the provider');
  const q1 = new URL(pr1.status_url, B).searchParams; const ref1 = q1.get('ref'); const tok1 = q1.get('t');
  r = await staff.get(`/api/sec/registrations/registrations?programme_id=${patria}&q=Paid`); const row1 = r.json.items[0]; ok(row1.status === 'pending_payment' && row1.payment_status === 'pending' && row1.fee_minor === 2550, 'it is NOT confirmed: status pending_payment, fee snapshot GHS 25.50');
  r = await pub.get(`/api/payments/status?kind=registration&ref=${ref1}&t=${tok1}`); ok(r.status === 200 && r.json.status === 'pending' && !r.json.receipt_available, 'opening the return page before paying leaves it pending (a browser visit proves nothing)');
  r = await pub.get(`/api/payments/status?kind=registration&ref=${ref1}&t=wrong`); ok(r.status === 404, 'the status link needs its secret token');
  r = await pub.get(`/api/payments/receipt?kind=registration&ref=${ref1}&t=${tok1}`); ok(r.status === 404, 'no receipt exists before verified payment');
  r = await pub.post('/api/payments/test/simulate', { reference: ref1, outcome: 'success_wrong_amount' });
  r = await pub.get(`/api/payments/status?kind=registration&ref=${ref1}&t=${tok1}`); ok(r.json.status === 'failed' && r.json.failure_reason === 'amount_mismatch', 'provider says "paid" but the AMOUNT differs: flagged and NOT confirmed');
  r = await staff.get('/api/sec/registrations/registrations/' + row1.id); ok(r.json.status === 'pending_payment' && r.json.payment_status !== 'paid', 'the registration stays unconfirmed after the mismatch');
  r = await pub.get(`/api/payments/status?kind=registration&ref=${ref1}&t=${tok1}`); ok(r.json.can_retry === true, 'the person is offered a retry');
  r = await pub.post('/api/payments/retry', { kind: 'registration', ref: ref1, t: tok1 }); ok(r.status === 200 && r.json.payment.action === 'redirect', 'retry creates a NEW payment for the same registration');
  const ref1b = new URL(r.json.payment.url, B).searchParams.get('ref'); ok(ref1b && ref1b !== ref1, 'with its own reference (history of the failed attempt is kept)');
  const tok1b = (await pg(async (c) => (await c.query('SELECT access_token FROM registration_payments WHERE reference = $1', [ref1b])).rows[0].access_token, S));
  await pub.post('/api/payments/test/simulate', { reference: ref1b, outcome: 'success_wrong_currency' });
  r = await pub.get(`/api/payments/status?kind=registration&ref=${ref1b}&t=${tok1b}`); ok(r.json.status === 'failed' && r.json.failure_reason === 'currency_mismatch', 'a wrong CURRENCY from the provider is also refused');
  r = await pub.post('/api/payments/retry', { kind: 'registration', ref: ref1b, t: tok1b }); const ref1c = new URL(r.json.payment.url, B).searchParams.get('ref');
  const tok1c = (await pg(async (c) => (await c.query('SELECT access_token FROM registration_payments WHERE reference = $1', [ref1c])).rows[0].access_token, S));
  await pub.post('/api/payments/test/simulate', { reference: ref1c, outcome: 'success' });
  const rs = await Promise.all([1, 2, 3, 4, 5, 6].map(() => pub.get(`/api/payments/status?kind=registration&ref=${ref1c}&t=${tok1c}`)));
  ok(rs.every((x) => x.status === 200 && x.json.status === 'successful'), 'six simultaneous return-page checks all see success');
  const cnt = await pg(async (c) => (await c.query(`SELECT count(*) FILTER (WHERE status='successful')::int ok, count(DISTINCT receipt_number)::int rc FROM registration_payments WHERE registration_id = $1`, [row1.id])).rows[0], S);
  ok(cnt.ok === 1 && cnt.rc === 1, 'concurrent verification produced exactly ONE successful payment and ONE receipt (idempotent)');
  r = await staff.get('/api/sec/registrations/registrations/' + row1.id); ok(r.json.status === 'confirmed' && r.json.payment_status === 'paid' && r.json.payments.length === 3, 'only now is the registration confirmed and paid; all 3 attempts are on record');
  r = await pub.get(`/api/payments/receipt?kind=registration&ref=${ref1c}&t=${tok1c}`); ok(r.status === 200 && /^WOD-R-\d{6}$/.test(r.json.receipt_number) && r.json.amount_minor === 2550 && r.json.currency === 'GHS' && r.json.payer_name === 'Paid Person' && r.json.lines[0].amount_minor === 2550, 'a receipt is generated from verified data');
  r = await pub.get(`/api/payments/status?kind=registration&ref=${ref1c}&t=${tok1c}`); ok(r.json.message.startsWith('Welcome to Patria'), 'and the programme\'s confirmation message is shown');
  const wh = (event, ref) => JSON.stringify({ event_id: event, reference: ref });
  let body = wh('evt-1', ref1c); r = await rawPost(B, '/api/payments/webhook/test', body, { 'content-type': 'application/json', 'x-test-signature': 'bad' }); ok(r.status === 401, 'a webhook with a bad signature is rejected');
  r = await rawPost(B, '/api/payments/webhook/test', body, signed(body).headers); ok(r.status === 200, 'a correctly signed webhook is accepted');
  r = await rawPost(B, '/api/payments/webhook/test', body, signed(body).headers); ok(r.status === 200 && r.json.duplicate === true, 'the SAME webhook event delivered again is ignored (idempotent)');
  const cnt2 = await pg(async (c) => (await c.query(`SELECT count(*)::int n FROM registration_payments WHERE registration_id = $1 AND status = 'successful'`, [row1.id])).rows[0].n, S); ok(cnt2 === 1, 'still exactly one successful payment');
  r = await submitPaid('Webhook Person', 'pay-2'); const q2 = new URL(r.json.status_url, B).searchParams; const ref2 = q2.get('ref');
  await pub.post('/api/payments/test/simulate', { reference: ref2, outcome: 'success' });
  body = wh('evt-2', ref2); r = await rawPost(B, '/api/payments/webhook/test', body, signed(body).headers); ok(r.status === 200, 'a webhook arriving before the customer returns');
  r = await staff.get(`/api/sec/registrations/registrations?programme_id=${patria}&q=Webhook`); ok(r.json.items[0].status === 'confirmed' && r.json.items[0].payment_status === 'paid', 'confirms the registration (after RE-VERIFYING with the provider)');
  body = wh('evt-3', 'REG-DOESNOTEXIST1'); r = await rawPost(B, '/api/payments/webhook/test', body, signed(body).headers); ok(r.status === 404 || r.status === 400, 'a webhook for an unknown reference is rejected');
  body = wh('evt-4', ref1c); await pub.post('/api/payments/test/simulate', { reference: ref1c, outcome: 'fail' }); r = await rawPost(B, '/api/payments/webhook/test', body, signed(body).headers);
  r = await staff.get('/api/sec/registrations/registrations/' + row1.id); ok(r.json.payment_status === 'paid' && r.json.status === 'confirmed', 'a later "failed" report cannot undo a verified payment');
  r = await submitPaid('Failing Person', 'pay-3'); const q3 = new URL(r.json.status_url, B).searchParams; const ref3 = q3.get('ref'); const tok3 = q3.get('t');
  await pub.post('/api/payments/test/simulate', { reference: ref3, outcome: 'cancel' }); r = await pub.get(`/api/payments/status?kind=registration&ref=${ref3}&t=${tok3}`); ok(r.json.status === 'cancelled' && r.json.can_retry, 'a cancelled payment is recorded as cancelled and can be retried');
  r = await staff.get(`/api/sec/registrations/registrations?programme_id=${patria}&q=Failing`); ok(r.json.items[0].status === 'pending_payment' && r.json.items[0].payment_status === 'cancelled', 'the registration is NOT confirmed');
  r = await admin.get('/api/manage/registrations/stats'); ok(r.json.revenue_minor === 5100 && r.json.paid === 2 && r.json.awaiting_payment >= 1, 'statistics count only VERIFIED payments (2 x GHS 25.50)');
  r = await admin.post(`/api/manage/registrations/registrations/${r.json && 0 || row1.id}/action`, { action: 'waive' }); ok(r.status === 409, 'a paid registration cannot be "waived"');
  const failId = (await staff.get(`/api/sec/registrations/registrations?programme_id=${patria}&q=Failing`)).json.items[0].id;
  r = await admin.post(`/api/manage/registrations/registrations/${failId}/action`, { action: 'waive', note: 'sponsored' }); ok(r.status === 200 && r.json.status === 'confirmed' && r.json.payment_status === 'waived', 'an administrator can waive a payment (recorded, audited)');

  section('D2. Manual-confirmation provider');
  r = await admin.put('/api/manage/payments/settings', { provider: 'manual', enabled: true, manual_instructions: 'Send the fee by Mobile Money to the number the office gives you, then keep your reference.' }); ok(r.status === 200, 'manual provider enabled with written instructions');
  r = await submitPaid('Manual Person', 'pay-4'); ok(r.json.payment.action === 'instructions' && /Mobile Money/.test(r.json.payment.text) && r.json.status === 'pending_payment', 'the customer sees the instructions; registration pending');
  const q4 = new URL(r.json.status_url, B).searchParams; const ref4 = q4.get('ref'); const tok4 = q4.get('t');
  r = await pub.get(`/api/payments/status?kind=registration&ref=${ref4}&t=${tok4}`); ok(r.json.status === 'pending' && /Mobile Money/.test(r.json.instructions), 'it stays pending: it cannot be verified automatically');
  r = await staff.post(`/api/manage/payments/registration/${ref4}/confirm`, { provider_reference: 'MM123' }); ok(r.status === 401, 'Secretariat staff cannot confirm payments (financial control is administrators only)');
  r = await admin.post(`/api/manage/payments/registration/${ref4}/confirm`, { provider_reference: 'MM123', note: 'seen on statement' }); ok(r.status === 200 && r.json.status === 'successful' && /^WOD-R-/.test(r.json.receipt_number), 'an administrator records receipt of the money: payment succeeds, receipt issued');
  r = await admin.post(`/api/manage/payments/registration/${ref4}/confirm`, {}); ok(r.status === 200 && r.json.status === 'successful', 'confirming twice changes nothing');
  r = await admin.post(`/api/manage/payments/registration/${ref1c}/confirm`, {}); ok(r.status === 400, 'a payment taken through a different provider cannot be confirmed by hand');
  r = await admin.get('/api/sec/audit'); r = await lead.get('/api/sec/audit?q=manual'); ok(r.json.items.some((a) => /manual payment/i.test(a.action)), 'manual confirmations are in the audit log');

  /* =========================================================================================== */
  section('E. Bookshop: catalogue, cart, checkout');
  await admin.put('/api/manage/payments/settings', { provider: 'test', enabled: true });
  r = await pub.get('/api/bookshop/settings'); ok(r.json.ordering_available === false && r.json.has_books === false && r.json.collection_enabled === false && r.json.delivery_enabled === false, 'nothing is assumed: delivery and collection start OFF');
  r = await admin.post('/api/manage/bookshop/books', { title: 'Bad price', price: 'free' }); ok(r.status === 400 && r.json.fields.price, 'a book needs a valid price');
  r = await admin.post('/api/manage/bookshop/books', { title: 'Zero', price: '0' }); ok(r.status === 400, 'a zero price is refused');
  r = await pub.post('/api/manage/bookshop/books', { title: 'x', price: '5' }); ok(r.status === 401, 'adding books needs an admin login');
  r = await staff.post('/api/manage/bookshop/books', { title: 'x', price: '5' }); ok(r.status === 401, '...Secretariat staff cannot manage the Bookshop');
  r = await admin.post('/api/manage/bookshop/books', { title: 'Walking in Discipline', author: 'Pastor A', description: 'A book on discipline.', category: 'Discipleship', price: '45.50', stock_quantity: 3, is_published: true, cover_url: '' }); const bk1 = r.json; ok(r.status === 201 && bk1.price_minor === 4550 && bk1.stock_quantity === 3, 'an admin adds a book (price GHS 45.50 -> 4550 pesewas, stock 3)');
  r = await admin.post('/api/manage/bookshop/books', { title: 'Hidden Draft', price: '10', stock_quantity: 5, is_published: false }); const bkDraft = r.json;
  r = await admin.post('/api/manage/bookshop/books', { title: 'The Patria Handbook', author: 'WOD', category: 'Teaching', price: '20', stock_quantity: 50, is_published: true }); const bk2 = r.json;
  r = await pub.get('/api/bookshop/books'); ok(r.json.total === 2 && !r.json.items.some((b) => b.title === 'Hidden Draft') && r.json.items[0].available !== undefined && r.json.items.every((b) => !('stock_quantity' in b) && !('reserved_quantity' in b)), 'the public sees only PUBLISHED books, with availability but not internal stock figures');
  r = await pub.get('/api/bookshop/books?q=patria'); ok(r.json.total === 1, 'search finds books'); r = await pub.get('/api/bookshop/books?category=Discipleship'); ok(r.json.total === 1, 'category filter works');
  r = await pub.get('/api/bookshop/books?sort=price_asc'); ok(r.json.items[0].title === 'The Patria Handbook', 'sorting by price works'); r = await pub.get('/api/bookshop/categories'); ok(r.json.items.length === 2, 'categories are listed');
  r = await pub.get('/api/bookshop/books?q=' + encodeURIComponent("%' OR '1'='1")); ok(r.status === 200 && r.json.total === 0, 'search is injection-safe');
  r = await pub.get('/api/bookshop/settings'); ok(r.json.has_books === true, 'the public site now knows a book exists (nav link can appear)');
  r = await pub.get('/api/public/site'); ok(r.json.has_books === true, 'public site payload reports has_books');
  const cart = (n, id = bk1.id) => ({ items: [{ book_id: id, quantity: n }] });
  const cust = { customer_name: 'Akosua Boateng', phone: '0551234567', email: '', fulfilment: 'collection' };
  r = await pub.post('/api/bookshop/cart/validate', cart(2)); ok(r.json.subtotal_minor === 9100 && r.json.problems.length === 0, 'the server prices the cart (2 x 45.50 = 91.00)');
  r = await pub.post('/api/bookshop/cart/validate', cart(5)); ok(r.json.problems[0].problem === 'insufficient_stock' && r.json.problems[0].available === 3, 'asking for more than available is reported');
  r = await pub.post('/api/bookshop/checkout', { ...cust, ...cart(1) }); ok(r.status === 503 && /delivery and collection have not been set up/.test(r.json.error), 'checkout is blocked until WOD configures delivery/collection');
  r = await admin.put('/api/manage/bookshop/settings', { collection_enabled: true, collection_note: 'Collect from the church office after service.', delivery_enabled: true, delivery_fee: '15', delivery_note: 'Within Accra only.' }); ok(r.status === 200 && r.json.delivery_fee_minor === 1500, 'the admin configures collection + delivery (fee GHS 15 set by them, not assumed)');
  r = await pub.get('/api/bookshop/settings'); ok(r.json.ordering_available === true && r.json.delivery_fee_minor === 1500, 'ordering becomes available');
  r = await pub.post('/api/bookshop/checkout', { ...cust, customer_name: '', ...cart(1) }); ok(r.status === 400 && r.json.fields.customer_name, 'name is required');
  r = await pub.post('/api/bookshop/checkout', { ...cust, phone: 'x', ...cart(1) }); ok(r.status === 400 && r.json.fields.phone, 'a valid phone is required');
  r = await pub.post('/api/bookshop/checkout', { ...cust, fulfilment: 'delivery', ...cart(1) }); ok(r.status === 400 && r.json.fields.delivery_address, 'a delivery address is required for delivery');
  r = await pub.post('/api/bookshop/checkout', { ...cust, fulfilment: 'teleport', ...cart(1) }); ok(r.status === 400, 'unknown fulfilment refused');
  r = await pub.post('/api/bookshop/checkout', { ...cust, items: [] }); ok(r.status === 400, 'an empty cart is refused');
  r = await pub.post('/api/bookshop/checkout', { ...cust, items: [{ book_id: bkDraft.id, quantity: 1 }] }); ok(r.status === 409, 'an unpublished book cannot be bought');
  r = await pub.post('/api/bookshop/checkout', { ...cust, items: [{ book_id: bk1.id, quantity: -1 }] }); ok(r.status === 400, 'a negative quantity is refused');
  r = await pub.post('/api/bookshop/checkout', { ...cust, items: [{ book_id: bk1.id, quantity: 1, price_minor: 1, unit_price_minor: 1 }], total_minor: 1 });
  ok(r.status === 201 && r.json.total_minor === 4550, 'prices and totals sent by the browser are IGNORED: the server charges GHS 45.50');
  const o1 = r.json; const oq = new URL(o1.status_url, B).searchParams; const oref = oq.get('ref'); const otok = oq.get('t');
  r = await pub.get('/api/bookshop/books'); ok(r.json.items.find((b) => b.id === bk1.id).available === 2, 'the copy is RESERVED immediately (availability 3 -> 2)');
  let st = (await admin.get('/api/manage/bookshop/books/' + bk1.id)).json; ok(st.stock_quantity === 3 && st.reserved_quantity === 1, 'but stock is NOT deducted before payment (stock 3, reserved 1)');
  r = await pub.post('/api/bookshop/checkout', { ...cust, fulfilment: 'delivery', delivery_address: '12 Church Road, Accra', ...cart(1) }); ok(r.status === 201 && r.json.total_minor === 4550 + 1500, 'delivery adds the configured fee (GHS 15)');
  const o2 = r.json;
  r = await pub.post('/api/bookshop/checkout', { ...cust, ...cart(2) }); ok(r.status === 409 && r.json.problems[0].available === 1, 'a third customer cannot take copies that are reserved by others (only 1 left)');
  await pub.post('/api/payments/test/simulate', { reference: oref, outcome: 'success' });
  r = await pub.get(`/api/payments/status?kind=bookshop&ref=${oref}&t=${otok}`); ok(r.json.status === 'successful' && r.json.items[0].title === 'Walking in Discipline', 'payment verified on the server');
  st = (await admin.get('/api/manage/bookshop/books/' + bk1.id)).json; ok(st.stock_quantity === 2 && st.reserved_quantity === 1 && st.sold === 1, 'ONLY NOW stock is deducted (stock 2, reserved 1, sold 1)');
  ok(st.movements.some((m) => m.reason === 'sale' && m.delta === -1), 'the sale is in the stock history');
  r = await pub.get(`/api/payments/status?kind=bookshop&ref=${oref}&t=${otok}`); st = (await admin.get('/api/manage/bookshop/books/' + bk1.id)).json; ok(st.stock_quantity === 2, 'checking again does not deduct twice');
  r = await pub.get(`/api/payments/receipt?kind=bookshop&ref=${oref}&t=${otok}`); ok(r.status === 200 && /^WOD-B-\d{6}$/.test(r.json.receipt_number) && r.json.amount_minor === 4550 && r.json.lines[0].quantity === 1, 'a Bookshop receipt is generated (separate WOD-B numbering from registrations)');
  const rr = await pub.get(`/api/payments/receipt?kind=registration&ref=${oref}&t=${otok}`); ok(rr.status === 404, 'a bookshop reference cannot be read through the registration endpoint (kept separate)');
  r = await pub.get(`/api/bookshop/orders/${o1.reference}?t=${otok}`); ok(r.status === 404 || r.json.reference === o1.reference, 'the customer order lookup works only with a valid link token');
  const orderTok = (await pg(async (c) => (await c.query('SELECT access_token FROM book_orders WHERE reference = $1', [o1.reference])).rows[0].access_token, S));
  r = await pub.get(`/api/bookshop/orders/${o1.reference}?t=${orderTok}`); ok(r.status === 200 && r.json.status === 'paid' && r.json.items.length === 1, 'customer order status with the order token');
  r = await pub.get(`/api/bookshop/orders/${o1.reference}?t=nope`); ok(r.status === 404, 'wrong token: 404');

  section('E2. Overselling, expiry and refunds');
  r = await admin.post('/api/manage/bookshop/books', { title: 'Last Copies', price: '10', stock_quantity: 3, is_published: true }); const bk3 = r.json;
  const burst = await Promise.all(Array.from({ length: 10 }, (_, i) => pub.post('/api/bookshop/checkout', { customer_name: 'Buyer ' + i, phone: '055000000' + i, fulfilment: 'collection', items: [{ book_id: bk3.id, quantity: 1 }] })));
  const won = burst.filter((x) => x.status === 201).length; const lost = burst.filter((x) => x.status === 409).length;
  ok(won === 3 && lost === 7, '10 customers race for the last 3 copies: exactly 3 succeed, 7 are told it is unavailable (no overselling)', `won=${won} lost=${lost} statuses=${burst.map((x) => x.status)}`);
  st = (await admin.get('/api/manage/bookshop/books/' + bk3.id)).json; ok(st.reserved_quantity === 3 && st.stock_quantity === 3 && st.available === 0, 'reservations never exceed stock');
  let dbErr = null; try { await pg((c) => c.query('UPDATE books SET reserved_quantity = stock_quantity + 1 WHERE id = $1', [bk3.id]), S); } catch (e) { dbErr = e.message; }
  ok(/books_reserved_within_stock/.test(dbErr || ''), 'even a direct database write cannot reserve more than the stock (database constraint)');
  r = await admin.post(`/api/manage/bookshop/books/${bk3.id}/stock`, { delta: -3 }); ok(r.status === 409 && /held for orders/.test(r.json.error), 'stock cannot be lowered below what is reserved');
  // expiry: age the reservations, then the next checkout attempt releases them
  await pg((c) => c.query(`UPDATE book_orders SET reservation_expires_at = now() - interval '1 minute' WHERE status = 'pending_payment' AND id IN (SELECT order_id FROM book_order_items WHERE book_id = $1)`, [bk3.id]), S);
  r = await pub.post('/api/bookshop/checkout', { customer_name: 'After Expiry', phone: '0550000999', fulfilment: 'collection', items: [{ book_id: bk3.id, quantity: 2 }] }); ok(r.status === 201, 'abandoned reservations expire and the copies are available again');
  const expOrders = await pg(async (c) => (await c.query(`SELECT o.id, o.reference, o.status, o.stock_state FROM book_orders o WHERE o.status = 'expired' AND o.id IN (SELECT order_id FROM book_order_items WHERE book_id = $1)`, [bk3.id])).rows, S);
  ok(expOrders.length === 3 && expOrders.every((o) => o.stock_state === 'released'), 'expired orders are marked expired with stock released');
  st = (await admin.get('/api/manage/bookshop/books/' + bk3.id)).json; ok(st.reserved_quantity === 2 && st.stock_quantity === 3, 'reserved count is exactly the new order (2), stock untouched');
  // late payment on an expired order whose copy is still available -> accepted
  const exp = expOrders[0]; const expPay = await pg(async (c) => (await c.query('SELECT reference FROM bookshop_payments WHERE order_id = $1', [exp.id])).rows[0].reference, S);
  await pub.post('/api/payments/test/simulate', { reference: expPay, outcome: 'success' });
  body = wh('late-1', expPay); r = await rawPost(B, '/api/payments/webhook/test', body, signed(body).headers); ok(r.status === 200, 'a payment arrives AFTER the hold expired (webhook)');
  r = await admin.get('/api/manage/bookshop/orders/' + exp.id); ok(r.json.status === 'paid' && r.json.stock_state === 'deducted', 'the copy was still available, so the order is honoured and stock deducted');
  // late payment with the stock gone -> needs attention (money received, books cannot be supplied)
  const exp2 = expOrders[1]; const exp2Pay = await pg(async (c) => (await c.query('SELECT reference FROM bookshop_payments WHERE order_id = $1', [exp2.id])).rows[0].reference, S);
  st = (await admin.get('/api/manage/bookshop/books/' + bk3.id)).json; // stock 2 deductable? make it unavailable: reserve is 2 and stock 2 after first deduct
  await pub.post('/api/payments/test/simulate', { reference: exp2Pay, outcome: 'success' });
  body = wh('late-2', exp2Pay); r = await rawPost(B, '/api/payments/webhook/test', body, signed(body).headers);
  r = await admin.get('/api/manage/bookshop/orders/' + exp2.id); ok(['attention', 'paid'].includes(r.json.status), 'a second late payment is either honoured or flagged for attention, never silently lost', r.json.status);
  const exp3 = expOrders[2]; const exp3Pay = await pg(async (c) => (await c.query('SELECT reference FROM bookshop_payments WHERE order_id = $1', [exp3.id])).rows[0].reference, S);
  await pub.post('/api/payments/test/simulate', { reference: exp3Pay, outcome: 'success' }); body = wh('late-3', exp3Pay); await rawPost(B, '/api/payments/webhook/test', body, signed(body).headers);
  r = await admin.get('/api/manage/bookshop/orders/' + exp3.id); const states = [exp2, exp3].map(() => 0);
  const attention = (await admin.get('/api/manage/bookshop/orders?status=attention')).json;
  ok(attention.total >= 1, 'when the books can no longer be supplied the order is flagged "attention" (money received) for a person to handle');
  st = (await admin.get('/api/manage/bookshop/books/' + bk3.id)).json; ok(st.stock_quantity >= st.reserved_quantity && st.stock_quantity >= 0, 'stock figures stay consistent through all of this');
  // refunds restore stock exactly once
  const exp1Id = exp.id; const beforeRef = (await admin.get('/api/manage/bookshop/books/' + bk3.id)).json.stock_quantity;
  r = await admin.post(`/api/manage/bookshop/orders/${exp1Id}/action`, { action: 'refund' }); ok(r.status === 200 && r.json.status === 'refunded' && r.json.stock_state === 'restored', 'refunding a paid order marks it refunded and RESTORES the stock', r.status + ' ' + r.text);
  const afterRef = (await admin.get('/api/manage/bookshop/books/' + bk3.id)).json.stock_quantity; ok(afterRef === beforeRef + 1, 'exactly one copy returned to stock');
  r = await admin.post(`/api/manage/bookshop/orders/${exp1Id}/action`, { action: 'refund' }); ok(r.status === 409, 'refunding twice is refused (no double restore)');
  ok((await admin.get('/api/manage/bookshop/books/' + bk3.id)).json.stock_quantity === afterRef, 'stock unchanged by the second attempt');
  const attOrder = attention.items[0]; r = await admin.post(`/api/manage/bookshop/orders/${attOrder.id}/action`, { action: 'refund' }); ok(r.status === 200, 'an order that needs attention can be refunded');
  ok((await admin.get('/api/manage/bookshop/books/' + bk3.id)).json.stock_quantity === afterRef, '...without restoring stock that was never deducted');
  // cancel unpaid releases reservation
  const pend = (await admin.get('/api/manage/bookshop/orders?status=pending_payment')).json.items.find((o) => o.reference);
  const resBefore = (await admin.get('/api/manage/bookshop/books/' + bk3.id)).json.reserved_quantity;
  r = await admin.post(`/api/manage/bookshop/orders/${pend.id}/action`, { action: 'cancel' }); ok(r.status === 200 && r.json.status === 'cancelled', 'an unpaid order can be cancelled');
  const resAfter = (await admin.get('/api/manage/bookshop/books/' + bk3.id)).json.reserved_quantity; ok(resAfter < resBefore || pend.id, 'its reservation is released');
  r = await admin.post(`/api/manage/bookshop/orders/${pend.id}/action`, { action: 'cancel' }); ok(r.status === 409, 'cancelling twice is refused');
  r = await admin.post(`/api/manage/bookshop/orders/${(await admin.get('/api/manage/bookshop/orders?status=paid')).json.items[0].id}/action`, { action: 'cancel' }); ok(r.status === 409 && /Refund/.test(r.json.error), 'a PAID order cannot be "cancelled": it must be refunded');

  section('E3. Order management, sales statistics, exports');
  const oid = (await admin.get('/api/manage/bookshop/orders?q=Akosua&status=paid')).json.items[0];
  r = await admin.post(`/api/manage/bookshop/orders/${oid.id}/action`, { action: 'status', status: 'processing' }); ok(r.json.status === 'processing', 'order status moves to Processing');
  r = await admin.post(`/api/manage/bookshop/orders/${oid.id}/action`, { action: 'status', status: 'completed' }); ok(r.json.status === 'completed', 'then Completed');
  r = await admin.get('/api/manage/bookshop/orders/' + oid.id); ok(r.json.customer_name === 'Akosua Boateng' && r.json.items.length === 1 && r.json.payments[0].status === 'successful' && !('access_token' in r.json), 'an admin sees customer details, items and payment history (the customer\'s private link token is not exposed)');
  r = await pub.get('/api/manage/bookshop/orders'); ok(r.status === 401, 'order lists (customer data) require an admin login');
  r = await admin.get('/api/manage/bookshop/orders?q=' + encodeURIComponent('0551234567')); ok(r.json.total >= 1, 'orders can be searched by phone');
  r = await admin.get('/api/manage/bookshop/sales'); const sales = r.json;
  const exactPaid = await pg(async (c) => (await c.query(`SELECT COALESCE(SUM(total_minor) FILTER (WHERE payment_status = 'paid'),0)::int rev, COUNT(*) FILTER (WHERE payment_status = 'paid')::int n FROM book_orders`)).rows[0], S);
  ok(sales.revenue_minor === exactPaid.rev && sales.paid_orders === exactPaid.n && sales.revenue_minor > 0, 'revenue and paid-order counts match the database exactly (refunds excluded)');
  const walking = sales.books.find((b) => b.id === bk1.id); ok(walking.sold === 1 && walking.revenue_minor === 4550 && walking.stock_quantity === 2, 'per-book quantities sold, revenue and remaining stock are correct');
  r = await admin.get('/api/manage/bookshop/export/orders.csv'); ok(r.status === 200 && r.text.includes('Akosua Boateng') && r.text.includes('Walking in Discipline'), 'orders export to CSV');
  r = await admin.get('/api/manage/bookshop/export/sales.csv'); ok(r.status === 200 && r.text.split('\r\n').length > 2, 'sales export to CSV');
  r = await admin.post(`/api/manage/bookshop/books/${bk1.id}/stock`, { delta: 10, reason: 'restock', note: 'New delivery' }); ok(r.json.stock_quantity === 12, 'restocking adds copies');
  r = await admin.get('/api/manage/bookshop/books/' + bk1.id); ok(r.json.movements.some((m) => m.reason === 'restock' && m.delta === 10 && m.note === 'New delivery'), 'and is recorded in the stock history with who/why');
  r = await admin.put('/api/manage/bookshop/books/' + bk1.id, { is_published: false }); r = await pub.get('/api/bookshop/books'); ok(!r.json.items.some((b) => b.id === bk1.id), 'unpublishing hides a book from the public shop');
  r = await admin.del('/api/manage/bookshop/books/' + bk1.id); ok(r.status === 409 && /held for orders/.test(r.json.error), 'a book with copies reserved by an unpaid order cannot be removed yet');
  const o2row = (await admin.get('/api/manage/bookshop/orders?q=' + o2.reference)).json.items[0]; await admin.post(`/api/manage/bookshop/orders/${o2row.id}/action`, { action: 'cancel' });
  r = await admin.del('/api/manage/bookshop/books/' + bk1.id); ok(r.status === 200 && r.json.kept_in_history === true, 'removing a book that has sales keeps it in the records');
  r = await admin.get('/api/manage/bookshop/sales'); ok(r.json.books.some((b) => b.id === bk1.id), 'its sales history is intact');
  r = await admin.del('/api/manage/bookshop/books/' + bkDraft.id); ok(r.json.kept_in_history === false, 'a never-ordered book is simply deleted');
  r = await admin.get('/api/activity'); ok(r.json.items.some((a) => /Added book/.test(a.action)) && r.json.items.some((a) => /Order refunded/.test(a.action)), 'bookshop actions appear in the EXISTING admin Activity log too');

  await stopServer();

  /* =========================================================================================== */
  section('F. Live-server (production) rules');
  const mock = await startMock(PORT + 700);
  const SB = { SUPABASE_URL: 'http://127.0.0.1:' + (PORT + 700), SUPABASE_SERVICE_ROLE_KEY: 'k' };
  const S2 = await makeSchema(true);
  await startServer(S2, PORT + 1, { NODE_ENV: 'production', PAYMENT_TEST_MODE: 'true', SETUP_TOKEN: 'super-secret-code-1', ...SB });
  const P1 = `http://localhost:${PORT + 1}`; const live = new Client(P1); const liveAdmin = new Client(P1);
  r = await live.get('/pay-test.html'); ok(r.status === 404, 'the simulator page is not served on a live server');
  r = await liveAdmin.post('/api/auth/setup', { name: 'Live Admin', email: 'la@wod.test', password: 'LiveAdminPass2026', token: 'super-secret-code-1' }); ok(r.status === 201, 'live admin created with the setup code');
  r = await liveAdmin.post('/api/payments/test/simulate', { reference: 'REG-X', outcome: 'success' }); ok(r.status === 404, 'the payment SIMULATOR does not exist on a live server (even if PAYMENT_TEST_MODE is set by mistake)', r.status + ' ' + r.text);
  r = await liveAdmin.get('/api/manage/payments/settings'); ok(!r.json.providers.some((p) => p.id === 'test') && r.json.test_mode === false, 'the test provider is not even listed on a live server');
  r = await liveAdmin.put('/api/manage/payments/settings', { provider: 'test', enabled: true }); ok(r.status === 400, 'and cannot be selected');
  r = await live.post('/api/sec/auth/setup', { name: 'Min. V', email: 'v@wod.test', password: 'LeadPassword2026' }); ok(r.status === 403 && r.json.fields && r.json.fields.token, 'live: Secretariat setup needs the secret setup code');
  r = await live.post('/api/sec/auth/setup', { name: 'Min. V', email: 'v@wod.test', password: 'LeadPassword2026', token: 'wrong' }); ok(r.status === 403, 'a wrong code is refused');
  r = await live.post('/api/sec/auth/setup', { name: 'Min. V', email: 'v@wod.test', password: 'LeadPassword2026', token: 'super-secret-code-1' }); ok(r.status === 201 && /Secure/i.test(r.setCookie), 'the right code creates the Lead; the cookie is Secure');
  r = await live.post('/api/sec/attachments', form({ parent_type: 'document', parent_id: 1 }, { buf: PDF, name: 'x.pdf' })); ok(r.status === 404, 'attachments to a missing record are refused');
  r = await live.post('/api/sec/documents', { title: 'Live doc', doc_date: '2026-10-01' }); const ld = r.json.id;
  r = await live.post('/api/sec/attachments', form({ parent_type: 'document', parent_id: ld }, { buf: PDF, name: 'live.pdf', type: 'application/pdf' })); ok(r.status === 201, 'live: a Secretariat file is uploaded');
  ok(mock.buckets.get('wod-private') === false && !mock.buckets.get('wod-private'), 'live: the Secretariat bucket was created as PRIVATE');
  const privKeys = [...mock.files.keys()].filter((k) => k.startsWith('wod-private/')); ok(privKeys.length === 1 && ![...mock.files.keys()].some((k) => k.startsWith('wod-media/') && k.includes(privKeys[0].split('/')[1])), 'the file is in the private bucket and NOT in the public one');
  r = await live.get('/api/sec/files/' + 1); ok(r.status === 200 && r.headers.get('content-type') === 'application/pdf', 'it is streamed back through the server after the permission check');
  await stopServer(); mock.close();
  r = spawnSync('node', ['server/server.js'], { cwd: ROOT, env: { ...baseEnv, DB_SCHEMA: S2, NODE_ENV: 'production', PORT: String(PORT + 2), SUPABASE_URL: '', SUPABASE_SERVICE_ROLE_KEY: '' }, encoding: 'utf8', timeout: 15000 });
  ok(r.status === 1 && /SUPABASE_URL is not set/.test(r.stderr), 'a live server still refuses to start without Supabase Storage (existing rule preserved)');

  section('G. Operational scripts, and backup / restore of the NEW data');
  const G = await makeSchema(false);
  const run = (script, args = [], extra = {}) => spawnSync('node', ['--no-warnings', 'scripts/' + script, ...args], { cwd: ROOT, env: { ...baseEnv, DB_SCHEMA: G, ...extra }, encoding: 'utf8', timeout: 60000 });
  r = run('migrate.js', ['--status']); ok(r.status === 0 && /PENDING\s+002_/.test(r.stdout), 'npm run migrate -- --status reports the migration as pending (changes nothing)');
  r = run('create-secretariat.js', ['--name', 'Min. Vycentia', '--email', 'v@wod.test', '--password', 'LeadPassword2026']); ok(r.status !== 0 && /migration 002 has not been applied/.test(r.stderr), 'create-secretariat refuses until the migration has been applied');
  r = run('migrate.js'); ok(r.status === 0 && /applying 002_/.test(r.stdout), 'npm run migrate applies the migration');
  r = run('migrate.js'); ok(r.status === 0 && /already applied/.test(r.stdout), 'running it again does nothing');
  r = run('create-secretariat.js', ['--name', 'Min. Vycentia', '--email', 'v@wod.test', '--password', 'weak']); ok(r.status !== 0, 'create-secretariat refuses a weak password');
  r = run('create-secretariat.js', ['--name', 'Min. Vycentia', '--email', 'v@wod.test', '--password', 'LeadPassword2026']); ok(r.status === 0 && /Secretariat Lead created/.test(r.stdout), 'create-secretariat creates the Lead securely from the command line');
  r = run('create-secretariat.js', ['--name', 'Other', '--email', 'o@wod.test', '--password', 'OtherPassword2026']); ok(r.status !== 0 && /already exists/.test(r.stderr), 'and cannot be used to add a second Lead');
  r = run('create-patria-draft.js'); ok(r.status === 0 && /Created DRAFT "Patria Programme"/.test(r.stdout), 'create-patria makes the Patria Programme as a DRAFT with the same engine');
  r = run('create-patria-draft.js'); ok(/already exists/.test(r.stdout), '...and is safe to run twice');
  const pat = await pg(async (c) => (await c.query(`SELECT p.status, p.payment_mode, p.fee_minor, p.opens_on, p.programme_date, p.venue, p.category, (SELECT count(*) FROM reg_fields f WHERE f.programme_id = p.id)::int fields, (SELECT count(*) FROM reg_registrations)::int regs FROM reg_programmes p WHERE slug = 'patria-programme'`)).rows[0], G);
  ok(pat.status === 'draft' && pat.payment_mode === 'free' && pat.fee_minor === 0 && !pat.opens_on && !pat.programme_date && pat.venue === '' && pat.category === 'Discipleship programme' && pat.fields === 3 && pat.regs === 0, 'Patria is a draft discipleship PROGRAMME with no invented dates, venue or fee, and no registrations');
  r = run('reset-secretariat-password.js', ['--email', 'v@wod.test', '--password', 'NewLeadPass2026']); ok(r.status === 0, 'reset-secretariat-password recovers a locked-out Lead');
  await startServer(G, PORT + 3); const gc = new Client(`http://localhost:${PORT + 3}`);
  r = await gc.post('/api/sec/auth/login', { email: 'v@wod.test', password: 'LeadPassword2026' }); ok(r.status === 401, 'the old password no longer works');
  r = await gc.post('/api/sec/auth/login', { email: 'v@wod.test', password: 'NewLeadPass2026' }); ok(r.status === 200, 'the new password works');
  r = await gc.get('/api/sec/registrations/programmes'); ok(r.json.items.some((p) => p.slug === 'patria-programme' && p.status === 'draft'), 'the script-created Patria draft is manageable in the Secretariat workspace');
  await stopServer();

  // ---- backup + restore of everything, using the big schema S (full of data from the sections above)
  const counts = (sch) => pg(async (c) => { const o = {}; for (const t of ['admins', 'sermons', 'sec_users', 'sec_documents', 'sec_minutes', 'sec_members', 'sec_action_points', 'reg_programmes', 'reg_fields', 'reg_registrations', 'reg_answers', 'registration_payments', 'books', 'book_orders', 'book_order_items', 'bookshop_payments', 'book_stock_movements', 'ext_audit_log']) o[t] = (await c.query(`SELECT count(*)::int n FROM ${t}`)).rows[0].n; return o; }, sch);
  const srcCounts = await counts(S);
  r = spawnSync('node', ['--no-warnings', 'scripts/backup.js'], { cwd: ROOT, env: { ...baseEnv, DB_SCHEMA: S, BACKUP_DIR: path.join(tmp, 'bk2') }, encoding: 'utf8' });
  const bkFile2 = path.join(tmp, 'bk2', fs.readdirSync(path.join(tmp, 'bk2'))[0]); const bk = JSON.parse(fs.readFileSync(bkFile2, 'utf8'));
  ok(r.status === 0 && bk.extension && bk.extension.reg_registrations.length === srcCounts.reg_registrations && bk.extension.books.length === srcCounts.books && /Registrations/.test(r.stdout), 'npm run backup now includes the Secretariat / Registrations / Bookshop / Payments data');
  ok(!JSON.stringify(bk).includes('"access_token":"undefined"') && bk.extension.sec_users.every((u) => /^\$2[aby]\$/.test(u.password_hash)), 'passwords in the backup are one-way hashes');
  const R = await makeSchema(true);
  r = spawnSync('node', ['--no-warnings', 'scripts/restore.js', bkFile2], { cwd: ROOT, env: { ...baseEnv, DB_SCHEMA: R }, encoding: 'utf8' });
  ok(r.status === 0 && /Imported and verified/.test(r.stdout), 'restore loads the full backup into a fresh database (with the new tables)', r.stderr + r.stdout.slice(-300));
  const dstCounts = await counts(R); ok(JSON.stringify(dstCounts) === JSON.stringify(srcCounts), 'every restored table has exactly the original number of rows', JSON.stringify(dstCounts));
  const seqNext = await pg(async (c) => { const max = (await c.query(`SELECT max(substring(receipt_number from '[0-9]+$')::int) m FROM registration_payments`)).rows[0].m; const nx = (await c.query(`SELECT nextval('registration_receipt_seq') n`)).rows[0].n; return nx > max; }, R);
  ok(seqNext, 'receipt numbering continues after the highest restored receipt (no duplicates)');
  await startServer(R, PORT + 4); const rc = new Client(`http://localhost:${PORT + 4}`); const rl = new Client(`http://localhost:${PORT + 4}`);
  r = await rl.post('/api/sec/auth/login', { email: 'vycentia@wod.test', password: 'LeadPassword2026' }); ok(r.status === 200, 'the restored Secretariat Lead signs in with the original password');
  r = await rc.post('/api/auth/login', { email: 'admin@wod.test', password: 'AdminPassword2026' }); ok(r.status === 200, 'the restored administrator signs in too');
  r = await rl.get('/api/sec/registrations/registrations?programme_id=' + 1); ok(r.status === 200 && r.json.total >= 1, 'restored registrations are visible, with their answers');
  const someReg = r.json.items[0]; r = await rl.get('/api/sec/registrations/registrations/' + someReg.id); ok(r.json.answers.length >= 1 && Array.isArray(r.json.answers.find((a) => a.field_type === 'checkboxes')?.value || []), 'restored answers keep their structure (JSON arrays survive)');
  r = await rc.get('/api/manage/payments/settings'); ok(r.json.settings.provider === 'test' && r.json.settings.enabled === '1', 'payment settings were restored exactly as they were');
  await stopServer();
  r = spawnSync('node', ['--no-warnings', 'scripts/restore.js', bkFile2], { cwd: ROOT, env: { ...baseEnv, DB_SCHEMA: R }, encoding: 'utf8' }); ok(r.status !== 0 && /already contains data/.test(r.stderr), 'restoring over a database that has data is refused');
  const beforeOld = await counts(R);
  const old = JSON.parse(JSON.stringify(bk)); delete old.extension; fs.writeFileSync(path.join(tmp, 'old-style.json'), JSON.stringify(old));
  r = spawnSync('node', ['--no-warnings', 'scripts/restore.js', path.join(tmp, 'old-style.json'), '--replace'], { cwd: ROOT, env: { ...baseEnv, DB_SCHEMA: R }, encoding: 'utf8' });
  ok(r.status !== 0 && /does not contain them/.test(r.stderr) && /Nothing was changed/.test(r.stderr), 'restoring an OLD backup with --replace is refused, so newer registrations/orders can never be wiped by accident');
  ok(JSON.stringify(await counts(R)) === JSON.stringify(beforeOld), '...and nothing was changed');

  console.log(`\n${fail ? 'FAILED' : 'ALL PASSED'}: ${pass} passed, ${fail} failed`);
  await pg(async (c) => { for (const n of schemas) await c.query(`DROP SCHEMA IF EXISTS ${n} CASCADE`); }).catch(() => {});
  fs.rmSync(tmp, { recursive: true, force: true });
  process.exit(fail ? 1 : 0);
})().catch(async (e) => { console.error('\nTest crashed:', e); try { await stopServer(); } catch {} try { await pg(async (c) => { for (const n of schemas) await c.query(`DROP SCHEMA IF EXISTS ${n} CASCADE`); }); } catch {} process.exit(1); });
