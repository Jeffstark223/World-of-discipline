'use strict';
/** Describes where data is kept, for the dashboard banner and Settings page. No secrets are ever included. */
const { config } = require('./config');
const storage = require('./storage');

function storageStatus() {
  const m = storage.mode();
  const problems = [];
  let status;
  if (m === 'supabase') status = 'verified';
  else if (config.prodLike) { status = 'not_persistent'; problems.push('Supabase Storage is not configured, so uploaded files would be lost on restart.'); }
  else status = 'local';
  let host = '';
  try { host = new URL(config.databaseUrl).hostname; } catch { /* not set */ }
  return {
    status, problems,
    database: 'Supabase PostgreSQL',
    databaseHost: host,
    uploads: m === 'supabase' ? `Supabase Storage bucket "${config.bucket}"` : 'Local folder (development only)',
    storageMode: m,
  };
}

module.exports = { storageStatus };
