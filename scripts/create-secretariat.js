'use strict';
/**
 * npm run create-secretariat
 * Creates the Secretariat LEAD account (the person who then adds staff inside the workspace). Prompts for name, email and a hidden password.
 * Non-interactive:  node scripts/create-secretariat.js --name "Min. Vycentia" --email v@example.com --password '...'
 * Only works while there is no Secretariat Lead yet. There is no default password anywhere in the application.
 */
const readline = require('readline');
const bcrypt = require('bcryptjs');
const db = require('../server/db');
const { config } = require('../server/config');
const { strongPassword } = require('../server/lib');

const arg = (n) => { const i = process.argv.indexOf('--' + n); return i > -1 ? process.argv[i + 1] : undefined; };
const fail = (m) => { console.error('\nError: ' + m); process.exit(1); };
const ask = (q, hidden) => new Promise((res) => {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true });
  if (hidden && process.stdin.isTTY) rl._writeToOutput = (s) => { if (s.includes(q)) rl.output.write(s); else if (/[\r\n]/.test(s)) rl.output.write('\n'); };
  rl.question(q, (a) => { rl.close(); res(a); });
});

(async () => {
  await db.ensureSchema();
  if (!(await db.get("SELECT to_regclass('sec_users') AS x")).x) fail('Database migration 002 has not been applied yet. Run  npm run migrate  first (or paste supabase/migrations/002_*.sql into the Supabase SQL Editor).');
  if (await db.get("SELECT 1 AS x FROM sec_users WHERE role = 'lead'")) fail('A Secretariat Lead already exists. The Lead can add staff inside the workspace, or use  npm run reset-secretariat-password  if the Lead is locked out.');
  let name = arg('name') || (await ask('Full name of the Secretariat Lead: ')).trim();
  let email = String(arg('email') || (await ask('Email: '))).trim().toLowerCase();
  if (!name || name.length > 120) fail('A name (up to 120 characters) is required.');
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) fail('Enter a valid email address.');
  let pw = arg('password');
  if (!pw) { pw = await ask('Password (min 10 characters, letters + numbers): ', true); if (pw !== (await ask('Repeat password: ', true))) fail('The passwords do not match.'); }
  const problem = strongPassword(pw, email); if (problem) fail(problem);
  const row = await db.get(`INSERT INTO sec_users (name, email, password_hash, role) VALUES ($1,$2,$3,'lead') RETURNING id`, [name, email, await bcrypt.hash(pw, config.bcryptRounds)]);
  await db.run(`INSERT INTO ext_audit_log (actor_type, actor_name, action, resource, resource_id, details) VALUES ('system','(command line)','Created the first Secretariat Lead','sec_users',$1,$2)`, [String(row.id), email]);
  console.log(`\nSecretariat Lead created: ${name} <${email}>\nSign in at  /secretariat/`);
  await db.close();
})().catch((e) => { console.error('\nError: ' + e.message); process.exit(1); });
