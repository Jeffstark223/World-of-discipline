'use strict';
// npm run setup -> creates the tables in the database from supabase/schema.sql (if missing) and adds first-run content.
// Same result as pasting supabase/schema.sql into the Supabase SQL Editor.
const fs = require('fs');
const path = require('path');
const db = require('../server/db');
const { config, configProblems } = require('../server/config');

(async () => {
  console.log('WOD setup\n');
  const bad = configProblems().filter((p) => !/^SUPABASE_/.test(p)); // storage settings are checked by check:supabase
  if (bad.length) { console.error(' - ' + bad.join('\n - ')); process.exit(1); }
  try { await db.ensureSchema(); console.log('Tables   : already exist'); } catch (e) {
    if (e.code !== 'WOD_NO_SCHEMA') throw e;
    const sql = fs.readFileSync(path.join(config.ROOT, 'supabase', 'schema.sql'), 'utf8');
    await db.query(sql); // plain text query, so the whole file runs in one go
    console.log('Tables   : created from supabase/schema.sql');
  }
  const { initialize } = require('../server/init');
  const { seeded } = await initialize({ quiet: true });
  console.log(seeded ? 'Content  : first-run website content added' : 'Content  : already present');
  const admins = (await db.get('SELECT COUNT(*)::int AS c FROM admins')).c;
  console.log(`Admins   : ${admins}`);
  console.log('\nTo add the Secretariat / Registrations / Bookshop tables run:  npm run migrate   (it is a separate, deliberate step).');
  if (!admins) console.log('\nNext: create an administrator with  npm run create-admin  (or use the browser setup page).');
  await db.close();
})().catch((e) => { console.error('\nSetup failed: ' + e.message); process.exit(1); });
