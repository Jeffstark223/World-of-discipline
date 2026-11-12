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
const { TABLES } = require('../../server/tables');

const SQL_TIME = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/;

async function targetColumns(q, table) {
  const rows = await q.all(
    `SELECT column_name, data_type FROM information_schema.columns
     WHERE table_schema = current_schema() AND table_name = $1`, [table]);
  return Object.fromEntries(rows.map((r) => [r.column_name, r.data_type]));
}

function convert(value, type) {
  if (value === undefined || value === null) return null;
  if (type === 'timestamp with time zone') {
    if (value === '') return null;
    if (typeof value === 'string' && SQL_TIME.test(value)) return value + '+00'; // old timestamps are UTC
  }
  return value;
}

async function importData(data, { replace = false, dryRun = false, log = console.log } = {}) {
  const plan = TABLES.map((t) => ({ ...t, rows: Array.isArray(data[t.name]) ? data[t.name] : [] }));
  const unknown = Object.keys(data).filter((k) => !TABLES.some((t) => t.name === k) && k !== 'sessions');
  if (unknown.length) log('Ignoring tables that this version does not use: ' + unknown.join(', '));

  const existing = {};
  for (const t of plan) existing[t.name] = (await db.get(`SELECT COUNT(*)::int AS c FROM ${t.name}`)).c;
  const busy = plan.filter((t) => existing[t.name] > 0);
  if (busy.length && !replace) {
    throw new Error('The Supabase database already contains data (' + busy.map((t) => `${t.name}: ${existing[t.name]}`).join(', ') +
      ').\nNothing was changed. If you really want to REPLACE it with the imported data, run the same command again with --replace.');
  }

  log('\nTable                 rows to import');
  for (const t of plan) log(`  ${t.name.padEnd(20)} ${t.rows.length}`);
  if (dryRun) { log('\nDry run only - nothing was written.'); return { dryRun: true }; }

  const report = await db.tx(async (q) => {
    if (replace) await q.run(`TRUNCATE ${plan.map((t) => t.name).join(', ')}, sessions RESTART IDENTITY CASCADE`);
    const out = {};
    for (const t of plan) {
      const cols = await targetColumns(q, t.name);
      let n = 0;
      for (const row of t.rows) {
        const keys = Object.keys(row).filter((k) => k in cols);
        if (!keys.length) continue;
        await q.run(`INSERT INTO ${t.name} (${keys.join(',')}) VALUES (${keys.map((_, i) => '$' + (i + 1)).join(',')})`,
          keys.map((k) => convert(row[k], cols[k])));
        n++;
      }
      if (t.identity) {
        await q.run(`SELECT setval(pg_get_serial_sequence('${t.name}', 'id'), COALESCE((SELECT MAX(id) FROM ${t.name}), 1), (SELECT MAX(id) FROM ${t.name}) IS NOT NULL)`);
      }
      const after = (await q.get(`SELECT COUNT(*)::int AS c FROM ${t.name}`)).c;
      if (n !== t.rows.length || after !== t.rows.length) {
        throw new Error(`Verification failed for "${t.name}": read ${t.rows.length}, wrote ${n}, database now has ${after}. Rolled back; nothing changed.`);
      }
      out[t.name] = after;
    }
    return out;
  });
  log('\nImported and verified (rows now in Supabase):');
  for (const [k, v] of Object.entries(report)) log(`  ${k.padEnd(20)} ${v}`);
  return report;
}

module.exports = { importData };
