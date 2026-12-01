'use strict';
// npm run reset-secretariat-password -- --email someone@example.com   (recovery if the Lead is locked out)
const readline = require('readline');
const bcrypt = require('bcryptjs');
const db = require('../server/db');
const { config } = require('../server/config');
const { strongPassword } = require('../server/lib');
const arg = (n) => { const i = process.argv.indexOf('--' + n); return i > -1 ? process.argv[i + 1] : undefined; };
const ask = (q, hidden) => new Promise((res) => { const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true }); if (hidden && process.stdin.isTTY) rl._writeToOutput = (s) => { if (s.includes(q)) rl.output.write(s); else if (/[\r\n]/.test(s)) rl.output.write('\n'); }; rl.question(q, (a) => { rl.close(); res(a); }); });
const fail = (m) => { console.error('Error: ' + m); process.exit(1); };
(async () => {
  await db.ensureSchema();
  const email = String(arg('email') || (await ask('Email of the Secretariat user: '))).trim().toLowerCase();
  const u = await db.get('SELECT * FROM sec_users WHERE lower(email) = $1', [email]); if (!u) fail('No Secretariat user with that email.');
  const pw = arg('password') || (await ask('New password: ', true)); const p = strongPassword(pw, email); if (p) fail(p);
  await db.run('UPDATE sec_users SET password_hash = $1, is_active = 1, updated_at = now() WHERE id = $2', [await bcrypt.hash(pw, config.bcryptRounds), u.id]);
  await db.run('DELETE FROM sec_sessions WHERE user_id = $1', [u.id]);
  await db.run(`INSERT INTO ext_audit_log (actor_type, actor_name, action, resource, resource_id, details) VALUES ('system','(command line)','Reset a Secretariat password','sec_users',$1,$2)`, [String(u.id), email]);
  console.log('Password updated and account enabled for ' + email); await db.close();
})().catch((e) => { console.error('Error: ' + e.message); process.exit(1); });
