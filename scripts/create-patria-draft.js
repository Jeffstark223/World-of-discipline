'use strict';
/**
 * npm run create-patria
 * OPTIONAL. Creates the "Patria Programme" registration as a DRAFT, using exactly the same engine the Secretariat uses
 * (so it can be edited, previewed and published in the workspace like any other). It sets no dates, no fee and no venue:
 * those are for the Secretariat to decide. Safe to run twice (it does nothing if a programme called Patria already exists).
 */
const db = require('../server/db');
const regs = require('../server/ext/registrations/service');

(async () => {
  await db.ensureSchema();
  if (!(await db.get("SELECT to_regclass('reg_programmes') AS x")).x) { console.error('Run  npm run migrate  first.'); process.exit(1); }
  if (await db.get("SELECT 1 AS x FROM reg_programmes WHERE slug = 'patria-programme'")) { console.log('The Patria Programme already exists. Nothing changed.'); await db.close(); return; }
  const p = await regs.createProgramme({
    name: 'Patria Programme', category: 'Discipleship programme', payment_mode: 'free',
    description: 'Patria is a discipleship programme through which church members receive teaching and spiritual development.',
    confirmation_message: 'Thank you for registering for the Patria Programme. Your registration has been received.',
  }, { type: 'system', id: null, name: '(command line)' });
  console.log(`Created DRAFT "${p.name}" (public address after publishing: /register/${p.slug}).\nOpen the Secretariat workspace -> Registrations to add questions, set dates/fee if needed, preview and publish.`);
  await db.close();
})().catch((e) => { console.error('Failed: ' + e.message); process.exit(1); });
