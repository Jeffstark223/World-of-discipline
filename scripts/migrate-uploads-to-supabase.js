'use strict';
/**
 * npm run migrate:uploads -- [path/to/uploads-folder] [--dry-run] [--rewrite-urls]
 *
 * Uploads the old local files (default ./data/uploads) to the Supabase Storage bucket, keeping each
 * file's NAME. Because the names are kept, existing records that say "/uploads/<name>" keep working:
 * the server redirects them to Supabase. Files already in the bucket are skipped (safe to re-run).
 *
 * --rewrite-urls  (optional) also changes those records to the full Supabase address, so browsers load the
 *                 image straight from Supabase. Not required.
 * Local files are never deleted.
 */
const fs = require('fs');
const path = require('path');
const { config } = require('../server/config');
const db = require('../server/db');
const storage = require('../server/storage');
const { detect, detectMedia } = require('../server/uploads');

const fail = (m) => { console.error('\nError: ' + m); process.exit(1); };
const dir = path.resolve(config.ROOT, process.argv.slice(2).find((a) => !a.startsWith('--')) || config.uploadDir);
const dry = process.argv.includes('--dry-run');
const rewrite = process.argv.includes('--rewrite-urls');
if (storage.mode() !== 'supabase') fail('Supabase Storage is not configured. Set SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY first.');

const URL_COLUMNS = [
  ['sermons', 'thumbnail_url'], ['sermons', 'video_url'], ['sermons', 'audio_url'], ['events', 'image_url'],
  ['ministries', 'image_url'], ['leaders', 'image_url'], ['gallery', 'image_url'], ['homepage_content', 'value'],
];

(async () => {
  if (!fs.existsSync(dir)) { console.log(`No uploads folder at ${dir}. Nothing to upload (that is fine if you never uploaded files).`); return; }
  await storage.init();
  const files = fs.readdirSync(dir).filter((f) => storage.OWN_NAME.test(f));
  console.log(`Found ${files.length} uploaded file(s) in ${dir}\n`);
  let sent = 0; let skipped = 0; let failed = 0;
  for (const f of files) {
    const full = path.join(dir, f);
    const head = Buffer.alloc(16); const fd = fs.openSync(full, 'r'); fs.readSync(fd, head, 0, 16, 0); fs.closeSync(fd);
    const type = detect(head) || detectMedia(head);
    if (!type) { console.log(`  ! ${f}: not a recognised image/audio/video, skipped`); failed++; continue; }
    if (dry) { console.log(`  would upload ${f}`); continue; }
    try {
      const { error } = await storage.supa().storage.from(config.bucket).upload(f, fs.readFileSync(full), { contentType: type.mime, cacheControl: '31536000', upsert: false });
      if (error && /exists|duplicate/i.test(error.message)) { skipped++; console.log(`  = ${f}: already in Supabase`); } else if (error) throw error; else { sent++; console.log(`  \u2713 ${f}`); }
    } catch (e) { failed++; console.log(`  \u2717 ${f}: ${e.message}`); }
  }
  console.log(`\nUploaded ${sent}, already there ${skipped}, problems ${failed}.`);
  if (rewrite && !dry && !failed) {
    const base = `${config.supabaseUrl}/storage/v1/object/public/${config.bucket}/`;
    for (const [t, c] of URL_COLUMNS) {
      const r = await db.run(`UPDATE ${t} SET ${c} = $1 || substr(${c}, 10) WHERE ${c} LIKE '/uploads/%'`, [base]);
      if (r.rowCount) console.log(`  rewrote ${r.rowCount} address(es) in ${t}.${c}`);
    }
  } else if (rewrite && failed) console.log('Not rewriting addresses because some files had problems.');
  await db.close();
  if (failed) process.exit(1);
})().catch((e) => { console.error('\nFailed: ' + e.message); process.exit(1); });
