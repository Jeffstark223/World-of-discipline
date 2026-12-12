'use strict';
/**
 * Shared by "npm run restore" and "npm run migrate:sqlite".
 * Takes { tableName: [row, row, ...] } and writes it to the Supabase database:
 *   - ALL-OR-NOTHING: one transaction. If anything fails, nothing is changed.
 *   - Refuses to touch a database that already has data, unless replace = true.
 *   - Keeps the original ids (so every relationship stays intact) and then fixes the auto-number counters.
 *   - Verifies that the number of rows written equals the number read. Nothing is silently dropped.
 */
const db = require('../../server/db');
const { TABLES, EXT_TABLES } = require('../../server/tables');

const SQL_TIME = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/;

async function targetColumns(q, table) {
  const rows = await q.all(
    `SELECT column_name, data_type FROM information_schema.columns
     WHERE table_schema = current_schema() AND table_name = $1`, [table]);
  return Object.fromEntries(rows.map((r) => [r.column_name, r.data_type]));
}

function convert(value, type) {
  if (value === undefined || value === null) return null;
  if (type === 'jsonb' || type === 'json') return JSON.stringify(value); // JS arrays would otherwise be sent as PostgreSQL arrays
  if (type === 'timestamp with time zone') {
    if (value === '') return null;
    if (typeof value === 'string' && SQL_TIME.test(value)) return value + '+00'; // old timestamps are UTC
  }
  return value;
}

async function importData(data, { replace = false, dryRun = false, log = console.log, extension = null } = {}) {
  const extPresent = !!(await db.get("SELECT to_regclass('sec_users') AS x")).x; // has migration 002 been applied here?
  if (extPresent && !extension && replace) {
    throw new Error('This database already has the Secretariat / Registrations / Bookshop tables, but the backup file does not contain them (it is an older backup).\nRestoring with --replace would erase that newer data. Nothing was changed.');
  }
  const useExt = extPresent && !!extension;
  const hasBookAccess = !!(await db.get("SELECT to_regclass('book_access_codes') AS x")).x;
  const extTables = hasBookAccess ? EXT_TABLES : EXT_TABLES.filter((t) => t.name !== 'book_access_codes');
  const plan = [...TABLES, ...(useExt ? extTables : [])].map((t) => {
    const src = EXT_TABLES.includes(t) ? extension : data;
    let rows = Array.isArray(src && src[t.name]) ? src[t.name] : [];
    // "migration_NNN" markers describe THIS database's schema, never the backup's: a restore must not claim a migration was applied
    if (t.name === 'meta') rows = rows.filter((r) => !/^migration_/.test(r.key));
    return { ...t, rows };
  });
  if (!useExt && extension && Object.values(extension).some((rows) => rows.length)) {
    log('\nNOTE: the backup contains Secretariat / Registrations / Bookshop / Payments data, but this database does not have those tables (migration 002 has not been applied). That data was NOT restored. Run  npm run migrate  and restore again to include it.');
  }
  if (useExt && !hasBookAccess && extension.book_access_codes && extension.book_access_codes.length) {
    log('\nNOTE: this backup contains digital-book access codes, but the target database does not have migration 004. Those codes were NOT restored. Apply migration 004 and restore again to include them.');
  }
  const unknown = Object.keys(data).filter((k) => !TABLES.some((t) => t.name === k) && k !== 'sessions');
  if (unknown.length) log('Ignoring tables that this version does not use: ' + unknown.join(', '));

  const existing = {};
  for (const t of plan) existing[t.name] = (await db.get(`SELECT COUNT(*)::int AS c FROM ${t.name}`)).c;
  const busy = plan.filter((t) => existing[t.name] > 0 && !t.upsert);
  if (busy.length && !replace) {
    throw new Error('The Supabase database already contains data (' + busy.map((t) => `${t.name}: ${existing[t.name]}`).join(', ') +
      ').\nNothing was changed. If you really want to REPLACE it with the imported data, run the same command again with --replace.');
  }

  log('\nTable                 rows to import');
  for (const t of plan) log(`  ${t.name.padEnd(20)} ${t.rows.length}`);
  if (dryRun) { log('\nDry run only - nothing was written.'); return { dryRun: true }; }

  const report = await db.tx(async (q) => {
    if (replace) await q.run(`TRUNCATE ${plan.map((t) => t.name).join(', ')}, sessions${useExt ? ', sec_sessions' : ''} RESTART IDENTITY CASCADE`);
    const out = {};
    for (const t of plan) {
      const cols = await targetColumns(q, t.name);
      let n = 0;
      for (const row of t.rows) {
        const keys = Object.keys(row).filter((k) => k in cols);
        if (!keys.length) continue;
        const upsert = t.upsert ? ` ON CONFLICT (${t.upsert}) DO UPDATE SET ${keys.filter((k) => k !== t.upsert).map((k) => `${k} = EXCLUDED.${k}`).join(', ')}` : '';
        await q.run(`INSERT INTO ${t.name} (${keys.join(',')}) VALUES (${keys.map((_, i) => '$' + (i + 1)).join(',')})${upsert}`,
          keys.map((k) => convert(row[k], cols[k])));
        n++;
      }
      if (t.identity) {
        await q.run(`SELECT setval(pg_get_serial_sequence('${t.name}', 'id'), COALESCE((SELECT MAX(id) FROM ${t.name}), 1), (SELECT MAX(id) FROM ${t.name}) IS NOT NULL)`);
      }
      const after = (await q.get(`SELECT COUNT(*)::int AS c FROM ${t.name}`)).c;
      if (n !== t.rows.length || (!t.upsert && after !== t.rows.length) || (t.upsert && after < t.rows.length)) {
        throw new Error(`Verification failed for "${t.name}": read ${t.rows.length}, wrote ${n}, database now has ${after}. Rolled back; nothing changed.`);
      }
      out[t.name] = after;
    }
    if (useExt) { // keep receipt numbers counting upwards after the highest one already issued
      for (const [seq, tbl] of [['registration_receipt_seq', 'registration_payments'], ['bookshop_receipt_seq', 'bookshop_payments']]) {
        await q.run(`SELECT setval('${seq}', COALESCE((SELECT MAX(substring(receipt_number from '[0-9]+$')::int) FROM ${tbl}), 1), (SELECT COUNT(*) > 0 FROM ${tbl} WHERE receipt_number IS NOT NULL))`);
      }
    }
    return out;
  });
  log('\nImported and verified (rows now in Supabase):');
  for (const [k, v] of Object.entries(report)) log(`  ${k.padEnd(20)} ${v}`);
  return report;
}

module.exports = { importData };
