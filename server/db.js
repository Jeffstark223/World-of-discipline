'use strict';
/**
 * PostgreSQL (Supabase) access for the whole server.
 *
 * - One shared connection pool (never create a pool per request).
 * - All queries are parameterised ($1, $2 ...); user input is never concatenated into SQL.
 * - Results keep the SAME shapes the SQLite version produced, so the admin dashboard and
 *   public website need no changes:
 *       * COUNT(*) etc. come back as JavaScript numbers, not strings
 *       * DATE columns come back as "YYYY-MM-DD"
 *       * timestamps come back as "YYYY-MM-DD HH:MM:SS" (UTC)
 */
const { Pool, types } = require('pg');
const { config } = require('./config');

/* ---------------------------- result-shape parsers ---------------------------- */
types.setTypeParser(20, (v) => parseInt(v, 10)); // bigint (COUNT, MAX ...) -> number
types.setTypeParser(1082, (v) => v); // date -> 'YYYY-MM-DD'
const formatTs = (v) => {
  // Postgres sends e.g. "2026-10-02 07:23:24.123456+00"; normalise the offset so JS can parse it.
  const d = new Date(v.replace(' ', 'T').replace(/([+-]\d\d)$/, '$1:00'));
  return Number.isNaN(d.getTime()) ? v : d.toISOString().slice(0, 19).replace('T', ' ');
};
types.setTypeParser(1184, formatTs); // timestamptz
types.setTypeParser(1114, (v) => v.slice(0, 19)); // timestamp (already UTC in our schema if ever used)

/* -------------------------------- connection -------------------------------- */
let pool = null;

function sslOption(url) {
  if (config.databaseSsl === 'false' || config.databaseSsl === '0' || config.databaseSsl === 'off') return false;
  if (config.databaseCaCert) return { ca: config.databaseCaCert, rejectUnauthorized: true };
  const host = (url.hostname || '').toLowerCase();
  if (host === 'localhost' || host === '127.0.0.1' || host === '::1') return false;
  // Supabase's pooler certificate is issued by Supabase's own CA, which Node does not know by default.
  // The connection is still ENCRYPTED. To also verify the server identity, set DATABASE_CA_CERT.
  return { rejectUnauthorized: false };
}

function getPool() {
  if (pool) return pool;
  let url;
  try { url = new URL(config.databaseUrl); } catch {
    throw new Error('DATABASE_URL could not be read. If your database password contains characters like @ # / ? % : please change the password to letters and numbers only (Supabase -> Project Settings -> Database -> Reset database password), then paste the connection string again.');
  }
  // We choose the TLS behaviour ourselves (see sslOption), so drop any ?sslmode=... from the URL.
  url.searchParams.delete('sslmode');
  if (config.databaseSchema && !/^[a-z_][a-z0-9_]*$/i.test(config.databaseSchema)) throw new Error('DB_SCHEMA is not a valid schema name.');
  pool = new Pool({
    connectionString: url.toString(),
    // DB_SCHEMA is an advanced/testing option (default: Supabase's normal "public" schema)
    ...(config.databaseSchema ? { options: `-c search_path=${config.databaseSchema}` } : {}),
    ssl: sslOption(url),
    max: parseInt(process.env.DB_POOL_MAX, 10) || 10,
    idleTimeoutMillis: 30000,
    connectionTimeoutMillis: 15000,
    keepAlive: true,
  });
  // An idle connection can be dropped by Supabase (restart/pause). Without this handler Node would crash.
  pool.on('error', (err) => console.error('[db] idle connection error:', err.message));
  return pool;
}

/** Builds { query, all, get, run } on top of anything that has .query() (the pool or a transaction client). */
function api(exec) {
  const query = (text, params) => exec.query(text, params);
  return {
    query,
    all: async (text, params) => (await query(text, params)).rows,
    get: async (text, params) => (await query(text, params)).rows[0],
    run: async (text, params) => query(text, params),
  };
}

const base = {
  query: (t, p) => getPool().query(t, p),
};
const root = api(base);

/** Runs fn(tx) inside a transaction. Rolls back automatically if fn throws. */
async function tx(fn) {
  const client = await getPool().connect();
  try {
    await client.query('BEGIN');
    const out = await fn(api(client));
    await client.query('COMMIT');
    return out;
  } catch (e) {
    try { await client.query('ROLLBACK'); } catch { /* connection already gone */ }
    throw e;
  } finally { client.release(); }
}

/** Checks that the tables exist; gives a clear instruction if they do not. */
async function ensureSchema() {
  const r = await root.get("SELECT to_regclass('admins') AS a, to_regclass('sermons') AS s, to_regclass('sessions') AS x");
  if (!r || !r.a || !r.s || !r.x) {
    const e = new Error('The database tables do not exist yet. Open Supabase -> SQL Editor, paste the contents of supabase/schema.sql, and click Run. (Or run "npm run setup" on your computer.) Then restart.');
    e.code = 'WOD_NO_SCHEMA';
    throw e;
  }
}

/** Fast connectivity check used by /api/health. */
async function ping(timeoutMs = 4000) {
  let timer;
  const timeout = new Promise((_, rej) => { timer = setTimeout(() => rej(new Error('database check timed out')), timeoutMs); });
  try { await Promise.race([root.query('SELECT 1'), timeout]); } finally { clearTimeout(timer); }
}

async function close() { if (pool) { const p = pool; pool = null; await p.end().catch(() => {}); } }

// SQL fragment: today's date in UTC (Ghana is UTC+0, so this is "today" for the church).
const TODAY = "(now() at time zone 'utc')::date";

module.exports = { ...root, tx, ensureSchema, ping, close, getPool, TODAY };
