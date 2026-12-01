'use strict';
/**
 * npm run migrate            apply any database migration that has not been applied yet (safe to run repeatedly)
 * npm run migrate -- --status  show which migrations are applied
 * Migrations live in supabase/migrations/NNN_name.sql. They are ADDITIVE and idempotent. A migration is recorded in the
 * existing `meta` table as "migration_NNN". The matching *_DOWN.sql files are for manual rollback only and are never run here.
 * You can get the same result by pasting the .sql file into the Supabase SQL Editor.
 */
const fs = require('fs');
const path = require('path');
const db = require('../server/db');
const { config } = require('../server/config');

(async () => {
  await db.ensureSchema(); // the original tables must exist first
  const dir = path.join(config.ROOT, 'supabase', 'migrations');
  const files = fs.readdirSync(dir).filter((f) => /^\d{3}_.*\.sql$/.test(f) && !/_DOWN\.sql$/.test(f)).sort();
  const status = process.argv.includes('--status');
  for (const f of files) {
    const id = 'migration_' + f.slice(0, 3);
    const done = await db.get('SELECT value FROM meta WHERE key = $1', [id]);
    if (status) { console.log(`${done ? 'applied ' : 'PENDING '} ${f}`); continue; }
    if (done) { console.log(`already applied: ${f}`); continue; }
    console.log(`applying ${f} ...`);
    await db.query(fs.readFileSync(path.join(dir, f), 'utf8'));
    console.log('  done');
  }
  await db.close();
})().catch((e) => { console.error('Migration failed: ' + e.message + '\nNothing else was changed. You can safely fix the problem and run it again.'); process.exit(1); });
