'use strict';
const express = require('express');
const db = require('../db');
const { HttpError, validate, like, toId } = require('../lib');
const { requireAuth, logActivity } = require('../middleware');
const { upload, mediaUpload, checkImage, saveImage, saveMedia, removeUploaded, handle } = require('../uploads');

const gallery = express.Router();
const uploadRouter = express.Router();

const spec = {
  caption: { type: 'text', max: 300 },
  category: { type: 'text', max: 60 },
  display_order: { type: 'int', min: 0, max: 100000 },
  is_active: { type: 'bool' },
};
const isAdminView = (req) => !!req.admin && req.query.public !== '1';
const getRow = (id) => db.get('SELECT * FROM gallery WHERE id = $1', [id]);
const notFound = () => new HttpError(404, 'Image not found.');

gallery.get('/', async (req, res) => {
  const admin = isAdminView(req);
  const where = []; const params = [];
  const add = (v) => { params.push(v); return '$' + params.length; };
  if (!admin) where.push('is_active = 1');
  const q = String(req.query.q || '').trim().slice(0, 100);
  if (q) { const p = add(like(q)); where.push(`(caption ILIKE ${p} ESCAPE '\\' OR category ILIKE ${p} ESCAPE '\\' OR file_name ILIKE ${p} ESCAPE '\\')`); }
  if (req.query.category) where.push(`category = ${add(String(req.query.category))}`);
  if (admin && req.query.status === 'active') where.push('is_active = 1');
  if (admin && req.query.status === 'disabled') where.push('is_active = 0');
  const W = where.length ? 'WHERE ' + where.join(' AND ') : '';
  const total = (await db.get(`SELECT COUNT(*)::int AS c FROM gallery ${W}`, params)).c;
  const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || (admin ? 24 : 200), 1), 200);
  const pages = Math.max(1, Math.ceil(total / limit));
  const page = Math.min(Math.max(parseInt(req.query.page, 10) || 1, 1), pages);
  const items = await db.all(`SELECT * FROM gallery ${W} ORDER BY display_order, id DESC LIMIT ${add(limit)} OFFSET ${add((page - 1) * limit)}`, params);
  const categories = (await db.all("SELECT DISTINCT category FROM gallery WHERE category != '' " + (admin ? '' : 'AND is_active = 1 ') + 'ORDER BY category')).map((r) => r.category);
  res.json({ items, total, page, pages, limit, categories });
});

// Upload one or many images (multipart field name: "images"), optionally with caption/category applied to each.
gallery.post('/', requireAuth, handle(upload.array('images', 20)), async (req, res) => {
  const files = req.files || [];
  if (!files.length) throw new HttpError(400, 'Choose at least one image to upload.');
  const meta = validate({ caption: spec.caption, category: spec.category }, req.body);
  // Validate every file before saving any, so a bad file doesn't leave a half-finished batch.
  const types = files.map((f) => checkImage(f));
  const saved = [];
  try {
    for (let i = 0; i < files.length; i++) saved.push(await saveImage(files[i], types[i]));
    const next = (await db.get('SELECT COALESCE(MAX(display_order),0) AS n FROM gallery')).n;
    const created = await db.tx(async (t) => {
      const out = [];
      for (let i = 0; i < saved.length; i++) {
        const s = saved[i];
        out.push(await t.get(`INSERT INTO gallery (caption, category, image_url, file_name, mime_type, size_bytes, display_order, uploaded_by)
                              VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,
        [meta.caption, meta.category, s.url, s.file_name, s.mime_type, s.size_bytes, next + i + 1, req.admin.id]));
      }
      return out;
    });
    await logActivity(req, 'Uploaded gallery image', 'gallery', created.map((c) => c.id).join(','), `${created.length} image(s)${meta.category ? ' in ' + meta.category : ''}`);
    res.status(201).json({ items: created });
  } catch (e) {
    // nothing was recorded, so do not leave orphan files in storage
    await Promise.all(saved.map((s) => removeUploaded(s.url)));
    throw e;
  }
});

gallery.post('/reorder', requireAuth, async (req, res) => {
  const ids = Array.isArray(req.body && req.body.ids) ? req.body.ids.map(toId) : [];
  if (!ids.length || ids.length > 1000 || ids.some((n) => n === null)) throw new HttpError(400, 'Nothing to reorder.');
  await db.run(`UPDATE gallery AS t SET display_order = v.ord::int, updated_at = now()
                FROM unnest($1::int[]) WITH ORDINALITY AS v(id, ord) WHERE t.id = v.id`, [ids]);
  await logActivity(req, 'Reordered gallery', 'gallery', '', `${ids.length} images`);
  res.json({ ok: true });
});

gallery.get('/:id', async (req, res) => {
  const id = toId(req.params.id);
  const row = id && await getRow(id);
  if (!row || (!isAdminView(req) && !row.is_active)) throw notFound();
  res.json(row);
});

gallery.put('/:id', requireAuth, async (req, res) => {
  const id = toId(req.params.id);
  const existing = id && await getRow(id);
  if (!existing) throw notFound();
  const v = validate(spec, req.body, { partial: true });
  const keys = Object.keys(v);
  if (keys.length) {
    await db.run(`UPDATE gallery SET ${keys.map((k, i) => `${k} = $${i + 1}`).join(', ')}, updated_at = now() WHERE id = $${keys.length + 1}`, [...keys.map((k) => v[k]), existing.id]);
  }
  let action = 'Edited gallery image';
  if (keys.length === 1 && keys[0] === 'is_active' && v.is_active !== existing.is_active) action = v.is_active ? 'Enabled gallery image' : 'Disabled gallery image';
  await logActivity(req, action, 'gallery', existing.id, existing.caption || existing.file_name);
  res.json(await getRow(existing.id));
});

gallery.delete('/:id', requireAuth, async (req, res) => {
  const id = toId(req.params.id);
  const existing = id && await getRow(id);
  if (!existing) throw notFound();
  await db.run('DELETE FROM gallery WHERE id = $1', [existing.id]);
  await removeUploaded(existing.image_url);
  await logActivity(req, 'Deleted gallery image', 'gallery', existing.id, existing.caption || existing.file_name);
  res.json({ ok: true });
});

// Single-image upload used by the image pickers in the CMS forms (thumbnail, profile photo, etc.).
uploadRouter.post('/', requireAuth, handle(upload.single('file')), async (req, res) => {
  if (!req.file) throw new HttpError(400, 'Choose an image to upload.');
  const s = await saveImage(req.file);
  await logActivity(req, 'Uploaded image', 'uploads', s.stored_name, s.file_name);
  res.status(201).json({ url: s.url, file_name: s.file_name, size_bytes: s.size_bytes });
});

// Sermon audio / video files.  POST /api/upload/media?kind=audio|video   (multipart field: "file")
uploadRouter.post('/media', requireAuth, handle(mediaUpload.single('file')), async (req, res) => {
  const kind = req.query.kind === 'audio' ? 'audio' : req.query.kind === 'video' ? 'video' : null;
  if (!req.file) throw new HttpError(400, 'Choose an audio or video file to upload.');
  if (!kind) { require('fs').rmSync(req.file.path, { force: true }); throw new HttpError(400, 'Specify kind=audio or kind=video.'); }
  const s = await saveMedia(req.file, kind);
  await logActivity(req, `Uploaded sermon ${kind} file`, 'uploads', s.stored_name, `${s.file_name} (${(s.size_bytes / 1048576).toFixed(1)} MB)`);
  res.status(201).json({ url: s.url, file_name: s.file_name, size_bytes: s.size_bytes, mime_type: s.mime_type });
});

module.exports = { gallery, uploadRouter };
