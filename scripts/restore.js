'use strict';
/**
 * npm run restore -- path/to/wod-backup-....json [--replace] [--dry-run]
 * Loads a JSON backup (made by "npm run backup" or the dashboard) into the database.
 * By default it REFUSES if the database already has data. --replace wipes it first.
 */
const fs = require('fs');
const db = require('../server/db');
const { importData } = require('./lib/importer');

const file = process.argv.slice(2).find((a) => !a.startsWith('--'));
const fail = (m) => { console.error('Error: ' + m); process.exit(1); };
if (!file || !fs.existsSync(file)) fail('Usage: npm run restore -- <backup.json> [--replace] [--dry-run]');

let data;
try { data = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { fail('That file is not valid JSON.'); }
if (!data || data.format !== 'wod-backup-v1' || !data.tables) fail('That file does not look like a WOD backup.');

(async () => {
  await db.ensureSchema();
  await importData(data.tables, { extension: data.extension || null, replace: process.argv.includes('--replace'), dryRun: process.argv.includes('--dry-run') });
  await db.close();
})().catch((e) => { console.error('\nRestore failed: ' + e.message); process.exit(1); });
