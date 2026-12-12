'use strict';
const express = require('express');
const db = require('../db');
const { validate, HttpError, cleanStr } = require('../lib');
const { requireAuth, logActivity } = require('../middleware');
const { storageStatus } = require('../storage-status');

const router = express.Router();

/* ---------- helpers for key/value tables (homepage_content, giving_settings, site_settings) ---------- */
const KV_TABLES = ['homepage_content', 'giving_settings', 'site_settings']; // fixed list: table names are never user input
const readKV = async (table) => {
  if (!KV_TABLES.includes(table)) throw new Error('bad table');
  return Object.fromEntries((await db.all(`SELECT key, value FROM ${table}`)).map((r) => [r.key, r.value]));
};
async function writeKV(table, values, adminId) {
  if (!KV_TABLES.includes(table)) throw new Error('bad table');
  await db.tx(async (t) => {
    for (const [k, v] of Object.entries(values)) {
      await t.run(`INSERT INTO ${table} (key, value, updated_by, updated_at) VALUES ($1,$2,$3,now())
                   ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_by = EXCLUDED.updated_by, updated_at = EXCLUDED.updated_at`, [k, v, adminId]);
    }
  });
}
const parseList = (s) => { try { const a = JSON.parse(s); return Array.isArray(a) ? a : []; } catch { return []; } };

/* ---------- specs ---------- */
const homepageSpec = {
  hero_badge: { type: 'text', max: 200 }, hero_heading: { type: 'text', max: 200 },
  hero_description: { type: 'long', max: 1000 },
  hero_btn1_text: { type: 'text', max: 60 }, hero_btn1_url: { type: 'link' },
  hero_btn2_text: { type: 'text', max: 60 }, hero_btn2_url: { type: 'link' },
  hero_video_url: { type: 'url' }, hero_image_url: { type: 'url' },
  about_label: { type: 'text', max: 100 }, about_heading: { type: 'text', max: 200 },
  about_description: { type: 'long', max: 2000 }, about_image: { type: 'url' },
  about_stat_number: { type: 'text', max: 20 }, about_stat_label: { type: 'text', max: 80 },
  mission_text: { type: 'long', max: 2000 }, vision_text: { type: 'long', max: 2000 }, values_text: { type: 'long', max: 2000 },
  about_hero_image: { type: 'url' }, about_hero_description: { type: 'long', max: 1000 },
  about_page_description: { type: 'long', max: 2000 },
  mission_card_text: { type: 'long', max: 2000 }, vision_card_text: { type: 'long', max: 2000 },
  journey_heading: { type: 'text', max: 200 }, journey_text: { type: 'long', max: 2000 },
  leadership_group_image: { type: 'url' },
};
const settingsSpec = {
  church_name: { type: 'text', max: 120 }, footer_tagline: { type: 'long', max: 300 },
  address: { type: 'long', max: 300 }, phone_1: { type: 'text', max: 40 }, phone_2: { type: 'text', max: 40 },
  email: { type: 'email' }, service_times: { type: 'long', max: 500 },
};
const givingSpec = {
  giving_label: { type: 'text', max: 100 }, giving_heading: { type: 'text', max: 200 }, giving_intro: { type: 'long', max: 1000 },
  bank_title: { type: 'text', max: 100 }, momo_title: { type: 'text', max: 100 },
  verse_text: { type: 'long', max: 500 }, verse_cite: { type: 'text', max: 100 },
};

function cleanList(input, fields, name, maxItems = 12) {
  if (!Array.isArray(input)) throw new HttpError(400, `${name} must be a list.`);
  if (input.length > maxItems) throw new HttpError(400, `${name} can have at most ${maxItems} entries.`);
  return input.map((row, i) => {
    const out = {};
    for (const [f, max] of Object.entries(fields)) {
      try { out[f] = cleanStr(row && row[f], max); } catch { throw new HttpError(400, `${name} #${i + 1}: ${f} is not valid.`); }
    }
    return out;
  }).filter((r) => Object.values(r).some(Boolean));
}

/* ---------- public payload builders ---------- */
async function givingPublic() {
  const g = await readKV('giving_settings');
  return {
    ...g,
    giving_cards: parseList(g.giving_cards),
    bank_details: parseList(g.bank_details),
    momo_details: parseList(g.momo_details),
  };
}
async function socialPublic(admin) {
  const rows = await db.all('SELECT platform, url, is_active FROM social_links ORDER BY id');
  return admin ? rows : rows.filter((r) => r.is_active && r.url);
}
const pillarRows = (section) => db.all('SELECT id, icon, title, description FROM vision_pillars WHERE section = $1 AND is_active = 1 ORDER BY display_order, id', [section]);

/** One request gives every public page the site-wide content it needs. */
router.get('/public/site', async (req, res) => {
  const [content, pillars, core_values, giving, social, settings, g] = await Promise.all([
    readKV('homepage_content'), pillarRows('pillar'), pillarRows('core_value'), givingPublic(),
    socialPublic(false), readKV('site_settings'), db.get('SELECT COUNT(*)::int AS c FROM gallery WHERE is_active = 1'),
  ]);
  // additive: lets the public nav show a "Bookshop" link once at least one book is published (only after migration 002)
  let has_books = false;
  try { const guard = require('../ext/guard'); if (await guard.isReady() && await guard.isReady004()) has_books = (await db.get("SELECT COUNT(*)::int AS c FROM books WHERE is_published = 1 AND deleted_at IS NULL AND pdf_storage_key <> ''")).c > 0; } catch { /* ignore */ }
  res.json({ content, pillars, core_values, giving, social, settings, has_gallery: g.c > 0, has_books });
});

/* ---------- homepage ---------- */
router.get('/homepage', async (req, res) => {
  res.json({ content: await readKV('homepage_content'), pillars: await pillarRows('pillar'), core_values: await pillarRows('core_value') });
});
router.put('/homepage', requireAuth, async (req, res) => {
  const v = validate(homepageSpec, req.body && req.body.content, { partial: true });
  if (!Object.keys(v).length) throw new HttpError(400, 'Nothing to update.');
  await writeKV('homepage_content', v, req.admin.id);
  await logActivity(req, 'Updated homepage', 'homepage', '', Object.keys(v).length + ' field(s)');
  res.json({ content: await readKV('homepage_content') });
});

/* ---------- giving ---------- */
router.get('/giving', async (req, res) => res.json(await givingPublic()));
router.put('/giving', requireAuth, async (req, res) => {
  const body = req.body || {};
  const v = validate(givingSpec, body, { partial: true });
  if ('giving_cards' in body) v.giving_cards = JSON.stringify(cleanList(body.giving_cards, { icon: 16, name: 120, description: 600, button: 60 }, 'Giving options'));
  if ('bank_details' in body) v.bank_details = JSON.stringify(cleanList(body.bank_details, { label: 80, value: 200 }, 'Bank details'));
  if ('momo_details' in body) v.momo_details = JSON.stringify(cleanList(body.momo_details, { label: 80, value: 200 }, 'Mobile money details'));
  if (!Object.keys(v).length) throw new HttpError(400, 'Nothing to update.');
  await writeKV('giving_settings', v, req.admin.id);
  await logActivity(req, 'Updated giving', 'giving', '', 'Giving information');
  res.json(await givingPublic());
});

/* ---------- social links ---------- */
router.get('/social', async (req, res) => res.json({ items: await socialPublic(!!req.admin && req.query.public !== '1') }));
router.put('/social', requireAuth, async (req, res) => {
  const links = req.body && req.body.links;
  if (!Array.isArray(links)) throw new HttpError(400, 'Nothing to update.');
  const errors = {};
  const clean = links.map((l) => {
    try {
      const one = validate({ platform: { type: 'enum', values: ['facebook', 'instagram', 'youtube', 'x'], required: true }, url: { type: 'url' }, is_active: { type: 'bool', default: 1 } }, l);
      if (one.url && !/^https?:\/\//i.test(one.url)) throw new HttpError(400, 'x', { url: 'Social links must start with http:// or https://' });
      return one;
    } catch (e) { errors[(l && l.platform) || 'unknown'] = e.fields ? Object.values(e.fields)[0] : 'Invalid link'; return null; }
  });
  if (Object.keys(errors).length) throw new HttpError(400, 'Please fix the highlighted fields.', errors);
  await db.tx(async (t) => {
    for (const c of clean) await t.run('UPDATE social_links SET url = $1, is_active = $2, updated_at = now() WHERE platform = $3', [c.url, c.is_active, c.platform]);
  });
  await logActivity(req, 'Updated social links', 'social', '', clean.filter((c) => c.url).map((c) => c.platform).join(', ') || 'none set');
  res.json({ items: await socialPublic(true) });
});

/* ---------- site settings ---------- */
router.get('/settings', async (req, res) => res.json(await readKV('site_settings')));
router.put('/settings', requireAuth, async (req, res) => {
  const v = validate(settingsSpec, req.body, { partial: true });
  if (!Object.keys(v).length) throw new HttpError(400, 'Nothing to update.');
  await writeKV('site_settings', v, req.admin.id);
  await logActivity(req, 'Updated site settings', 'settings', '', Object.keys(v).join(', '));
  res.json(await readKV('site_settings'));
});

/* ---------- storage status (admin only; never includes secrets) ---------- */
router.get('/settings/storage', requireAuth, (req, res) => res.json(storageStatus()));

module.exports = router;
