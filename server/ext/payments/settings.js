'use strict';
/** Payment settings (table payment_settings). Contains NO secrets: provider credentials live only in environment variables. */
const db = require('../../db');

const KEYS = ['provider', 'enabled', 'display_name', 'manual_instructions', 'manual_hold_hours', 'method_mobile_money', 'method_card', 'settlement_notes'];

async function getSettings() {
  const rows = await db.all('SELECT key, value FROM payment_settings');
  const s = Object.fromEntries(rows.map((r) => [r.key, r.value]));
  for (const k of KEYS) if (!(k in s)) s[k] = k === 'provider' ? 'none' : '';
  return s;
}
async function saveSettings(values, who) {
  await db.tx(async (t) => {
    for (const [k, v] of Object.entries(values)) {
      if (!KEYS.includes(k)) continue;
      await t.run(`INSERT INTO payment_settings (key, value, updated_by, updated_at) VALUES ($1,$2,$3,now())
                   ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_by = EXCLUDED.updated_by, updated_at = now()`, [k, String(v), who || '']);
    }
  });
}
module.exports = { getSettings, saveSettings, KEYS };
