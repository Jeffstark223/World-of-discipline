'use strict';
const db = require('./db');
const { TABLES } = require('./tables');

/** Reads every content table into a plain object: { format, exported_at, tables: { name: [rows] } }. */
async function exportAll(q = db) {
  const tables = {};
  for (const t of TABLES) {
    const order = t.identity ? 'id' : t.key;
    tables[t.name] = await q.all(`SELECT * FROM ${t.name} ORDER BY ${order}`);
  }
  return { format: 'wod-backup-v1', exported_at: new Date().toISOString(), tables };
}

module.exports = { exportAll };
