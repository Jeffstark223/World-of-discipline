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
  // Secretariat / Registrations / Bookshop / Payments data, only if migration 002 has been applied
  if (await require('./ext/guard').isReady()) {
    out.extension = {};
    for (const t of EXT_TABLES) out.extension[t.name] = await q.all(`SELECT * FROM ${t.name} ORDER BY ${t.identity ? 'id' : t.key}`);
  }
  return out;
}

module.exports = { exportAll };
