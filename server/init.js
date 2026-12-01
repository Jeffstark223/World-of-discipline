'use strict';
const { config, configProblems } = require('./config');
const db = require('./db');
const storage = require('./storage');
const { seed } = require('./seed');

/**
 * Startup checks, in order: settings -> database connection + tables -> storage bucket -> first-run content.
 * Every failure produces a plain-English message (they appear in Render -> Logs) and a non-zero exit.
 */
async function initialize({ quiet = false } = {}) {
  const problems = configProblems();
  if (problems.length) {
    const e = new Error('Configuration problem(s):\n - ' + problems.join('\n - '));
    e.code = 'WOD_CONFIG';
    throw e;
  }
  try { await db.ensureSchema(); } catch (e) {
    if (e.code === 'WOD_NO_SCHEMA') throw e;
    const w = new Error(`Could not connect to the database: ${e.message}\nCheck DATABASE_URL (use the Supabase "Session pooler" string, with your real password) and that the Supabase project is not paused.`);
    w.code = 'WOD_DB'; throw w;
  }
  const store = await storage.init();
  const seeded = await seed();
  let extReady = false;
  try { extReady = await require('./ext/guard').check(); } catch { /* ignore */ }
  if (!quiet) {
    console.log(`Database : Supabase PostgreSQL${config.databaseSchema ? ' (schema ' + config.databaseSchema + ')' : ''} - connected`);
    console.log(`Uploads  : ${store.mode === 'supabase' ? `Supabase Storage bucket "${store.bucket}"${store.created ? ' (created)' : ''}` : 'LOCAL folder ' + config.uploadDir + ' (development only)'}`);
    console.log(`Extension: ${extReady ? 'Secretariat / Registrations / Bookshop ready' : 'NOT ACTIVE: database migration 002 has not been applied yet (the existing website is unaffected)'}`);
    if (seeded) console.log('Seeded   : initial content copied from the existing WOD website');
  }
  return { store, seeded };
}

module.exports = { initialize };
