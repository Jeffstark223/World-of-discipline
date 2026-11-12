'use strict';
/**
 * npm run migrate:sqlite -- [path/to/wod.db] [--dry-run] [--replace]
 *
 * Copies every record from the OLD SQLite database (default ./data/wod.db) into Supabase PostgreSQL.
 *  - The SQLite file is only READ (a temporary copy is opened); it is never changed or deleted.
 *  - All-or-nothing, and it verifies the row counts afterwards.
 *  - Refuses to run if Supabase already has data (use --replace to overwrite it).
 *  - Sessions are not copied: administrators simply sign in again.
 * Needs Node 22.5+ (uses the built-in "node:sqlite"); no extra packages.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { config } = require('../server/config');
const db = require('../server/db');
const { TABLES } = require('../server/tables');
const { importData } = require('./lib/importer');

const fail = (m) => { console.error('\nError: ' + m); process.exit(1); };
let DatabaseSync;
try { ({ DatabaseSync } = require('node:sqlite')); } catch { fail('This script needs Node.js 22.5 or newer (your version is ' + process.version + ').'); }

const src = path.resolve(config.ROOT, process.argv.slice(2).find((a) => !a.startsWith('--')) || './data/wod.db');
if (!fs.existsSync(src)) fail(`SQLite database not found at ${src}\nPass the path:  npm run migrate:sqlite -- /path/to/wod.db`);

(async () => {
  // Work on a temporary COPY (including the -wal file, which can hold the newest records) so the original is never touched.
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wod-migrate-'));
  const copy = path.join(tmp, 'wod.db');
  fs.copyFileSync(src, copy);
  for (const ext of ['-wal', '-shm']) if (fs.existsSync(src + ext)) fs.copyFileSync(src + ext, copy + ext);

  const lite = new DatabaseSync(copy);
  const have = new Set(lite.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map((r) => r.name));
  if (!have.has('admins') || !have.has('sermons')) fail('That file does not look like a WOD database.');

  console.log('Source SQLite database : ' + src + '  (read-only copy)');
  const data = {};
  for (const t of TABLES) {
    data[t.name] = have.has(t.name) ? lite.prepare(`SELECT * FROM ${t.name}`).all().map((r) => ({ ...r })) : [];
  }
  lite.close();
  fs.rmSync(tmp, { recursive: true, force: true });

  await db.ensureSchema();
  await importData(data, { replace: process.argv.includes('--replace'), dryRun: process.argv.includes('--dry-run') });
  if (!process.argv.includes('--dry-run')) {
    console.log('\nDone. Your original SQLite file was NOT changed or deleted. Keep it until you have checked the website.');
    if ((data.sermons.length + data.gallery.length)) console.log('If you have uploaded images/audio/video, now run:  npm run migrate:uploads');
  }
  await db.close();
})().catch((e) => { console.error('\nMigration failed: ' + e.message); process.exit(1); });
