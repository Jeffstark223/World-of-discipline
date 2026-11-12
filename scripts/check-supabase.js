'use strict';
/**
 * npm run check:supabase
 * Tests, step by step, that this computer/server can reach your Supabase database AND Supabase Storage,
 * and says in plain English what to fix if something fails. It writes one tiny test file and deletes it again.
 */
const crypto = require('crypto');
const { config, configProblems } = require('../server/config');
const db = require('../server/db');
const storage = require('../server/storage');

let failed = 0;
const ok = (m) => console.log('  \u2713 ' + m);
const bad = (m, hint) => { failed++; console.log('  \u2717 ' + m); if (hint) console.log('      -> ' + hint); };

(async () => {
  console.log('Checking your Supabase connection...\n');
  console.log('Settings');
  const problems = configProblems();
  if (problems.length) problems.forEach((p) => bad(p)); else ok('All required environment variables are set');

  console.log('\nDatabase');
  if (config.databaseUrl) {
    try { await db.ping(10000); ok('Connected to the database'); } catch (e) {
      bad('Could not connect: ' + e.message, /ENOTFOUND|ETIMEDOUT|ENETUNREACH/.test(e.message + e.code)
        ? 'Use the "Session pooler" connection string (not "Direct connection"); Render cannot reach the direct one.'
        : /password/i.test(e.message) ? 'The password in DATABASE_URL is wrong. Reset it in Supabase -> Project Settings -> Database.' : 'Check DATABASE_URL, and that the project is not paused.');
    }
    if (!failed) {
      try { await db.ensureSchema(); ok('Tables exist'); } catch (e) { bad(e.message); }
      try {
        const r = await db.get('SELECT (SELECT COUNT(*)::int FROM admins) AS admins, (SELECT COUNT(*)::int FROM sermons) AS sermons, (SELECT COUNT(*)::int FROM leaders) AS leaders');
        ok(`Can read data (admins: ${r.admins}, sermons: ${r.sermons}, leaders: ${r.leaders})`);
      } catch { /* schema message already shown */ }
    }
  } else bad('DATABASE_URL is missing');

  console.log('\nStorage');
  if (storage.mode() !== 'supabase') bad('Supabase Storage is not configured', 'Set SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY.');
  else {
    try {
      const info = await storage.init();
      ok(`Bucket "${info.bucket}" is ready${info.created ? ' (it was just created)' : ''}${info.public ? ' and public' : ''}`);
      const key = crypto.randomBytes(12).toString('hex') + '.png';
      const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
      const saved = await storage.put(key, png, 'image/png');
      ok('Uploaded a test image');
      const res = await fetch(saved.url);
      if (res.ok && (await res.arrayBuffer()).byteLength === png.length) ok('The test image is publicly viewable (this is what website visitors will see)');
      else bad(`The test image URL returned HTTP ${res.status}`, 'Make sure the bucket is PUBLIC (Supabase -> Storage -> your bucket -> Edit bucket -> Public bucket).');
      if (await storage.removeByUrl(saved.url)) ok('Deleted the test image'); else bad('Could not delete the test image');
    } catch (e) { bad('Storage problem: ' + e.message, 'Check SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY (use the secret "service_role" key).'); }
  }

  console.log(failed ? `\n${failed} problem(s) found. Fix the lines marked \u2717 and run this again.` : '\nAll good: the database and file storage both work.');
  await db.close();
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error('Unexpected error:', e.message); process.exit(1); });
