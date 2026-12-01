'use strict';
/**
 * npm run backup
 * Saves ALL content, messages and administrator accounts as one JSON file (BACKUP_DIR, default ./backups).
 * Uploaded images/audio/video already live in Supabase Storage and are not copied here.
 * (The same file can be downloaded from the dashboard: Settings -> Data and storage.)
 * Keep the file PRIVATE: it contains messages and password hashes. It is git-ignored.
 */
const fs = require('fs');
const path = require('path');
const db = require('../server/db');
const { config } = require('../server/config');
const { exportAll } = require('../server/export');

(async () => {
  await db.ensureSchema();
  const data = await exportAll();
  const dir = path.resolve(config.ROOT, process.env.BACKUP_DIR || './backups');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `wod-backup-${new Date().toISOString().replace(/[:T]/g, '-').slice(0, 19)}.json`);
  fs.writeFileSync(file, JSON.stringify(data, null, 2), { mode: 0o600 });
  console.log('Backup written: ' + file);
  for (const [k, v] of Object.entries(data.tables)) console.log(`  ${k.padEnd(20)} ${v.length}`);
  if (data.extension) { console.log('  --- Secretariat / Registrations / Bookshop / Payments ---'); for (const [k, v] of Object.entries(data.extension)) console.log(`  ${k.padEnd(24)} ${v.length}`); }
  console.log('\nKeep a copy somewhere OFF your computer too, and keep it private.');
  await db.close();
})().catch((e) => { console.error('Backup failed: ' + e.message); process.exit(1); });
