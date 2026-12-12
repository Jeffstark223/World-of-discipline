'use strict';
const db = require('./db');
const { TABLES, EXT_TABLES } = require('./tables');

/** Reads every content table into a plain object: { format, exported_at, tables: { name: [rows] } }. */
async function exportAll(q = db) {
  const tables = {};
  for (const t of TABLES) {
    const order = t.identity ? 'id' : t.key;
    tables[t.name] = await q.all(`SELECT * FROM ${t.name} ORDER BY ${order}`);
  }
  const out = { format: 'wod-backup-v1', exported_at: new Date().toISOString(), tables };
  // Secretariat / Registrations / Bookshop / Payments data; migration-004 access codes are included only when available
  const guard = require('./ext/guard');
  if (await guard.isReady()) {
    out.extension = {};
    const extTables = await guard.isReady004() ? EXT_TABLES : EXT_TABLES.filter((t) => t.name !== 'book_access_codes');
    for (const t of extTables) out.extension[t.name] = await q.all(`SELECT * FROM ${t.name} ORDER BY ${t.identity ? 'id' : t.key}`);
  }
  return out;
}

module.exports = { exportAll };
