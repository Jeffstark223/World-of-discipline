'use strict';
/**
 * Secretariat files. Stored in a PRIVATE storage bucket (no public address). A file is only returned after the server has
 * checked that the signed-in staff member may open the record it is attached to (module permission + confidentiality).
 * The file type is decided from the file's CONTENT, never from its name; anything else is rejected.
 */
const express = require('express');
const crypto = require('crypto');
const multer = require('multer');
const db = require('../../db');
const { config } = require('../../config');
const { HttpError, toId } = require('../../lib');
const storage = require('../../storage');
const { requireStaff } = require('./auth');
const { detect: detectImage, upload: imageUpload, saveImage, handle } = require('../../uploads');
const { audit, staffActor } = require('../audit');

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: config.maxDocMB * 1024 * 1024, files: 1 } });

function detectDoc(buf, originalName) {
  if (buf.length < 16) return null;
  if (buf.slice(0, 5).toString('latin1') === '%PDF-') return { ext: 'pdf', mime: 'application/pdf' };
  if (buf[0] === 0x50 && buf[1] === 0x4b && buf[2] === 0x03 && buf[3] === 0x04) { // zip container: only genuine Office documents are accepted
    const head = buf.slice(0, Math.min(buf.length, 262144)).toString('latin1');
    if (head.includes('word/')) return { ext: 'docx', mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' };
    if (head.includes('xl/')) return { ext: 'xlsx', mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' };
    if (head.includes('ppt/')) return { ext: 'pptx', mime: 'application/vnd.openxmlformats-officedocument.presentationml.presentation' };
    return null;
  }
  if (buf.slice(0, 8).equals(Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]))) { // legacy Office
    const e = (String(originalName).split('.').pop() || '').toLowerCase();
    if (e === 'doc') return { ext: 'doc', mime: 'application/msword' };
    if (e === 'xls') return { ext: 'xls', mime: 'application/vnd.ms-excel' };
    if (e === 'ppt') return { ext: 'ppt', mime: 'application/vnd.ms-powerpoint' };
    return null;
  }
  const img = detectImage(buf);
  if (img) return { ext: img.ext.slice(1), mime: img.mime };
  return null;
}

const PARENTS = { document: 'sec_documents', minutes: 'sec_minutes', meeting: 'sec_meetings', communication: 'sec_communications' };
const permFor = (type, row) => (type === 'document' ? (row.is_archived ? 'archives' : 'documents') : type === 'minutes' ? (row.is_archived ? 'archives' : 'minutes') : type === 'meeting' ? 'meetings' : 'communications');

/** Throws unless this staff member may open the parent record. Returns the record. */
async function parentFor(staff, type, id) {
  const table = PARENTS[type];
  if (!table) throw new HttpError(400, 'Unknown record type.');
  const pid = toId(id); const row = pid && await db.get(`SELECT * FROM ${table} WHERE id = $1`, [pid]);
  if (!row) throw new HttpError(404, 'The record was not found.');
  if (!staff.can(permFor(type, row))) throw new HttpError(403, 'You do not have permission to use this part of the workspace.');
  if (row.confidentiality === 'confidential' && !staff.can('confidential')) throw new HttpError(404, 'The record was not found.');
  return row;
}

const router = express.Router();
const safeName = (n) => require('path').basename(String(n || 'file')).replace(/[^\w.\- ]+/g, '_').slice(0, 120) || 'file';

router.get('/attachments', requireStaff(), async (req, res) => {
  const type = String(req.query.parent_type || ''); const pid = toId(req.query.parent_id);
  await parentFor(req.staff, type, pid);
  res.json({ items: await db.all(`SELECT a.id, a.file_id, f.original_name AS name, f.mime_type, f.size_bytes, a.created_at FROM sec_attachments a JOIN sec_files f ON f.id = a.file_id WHERE a.parent_type = $1 AND a.parent_id = $2 ORDER BY a.id`, [type, pid]) });
});

router.post('/attachments', requireStaff(), handle(upload.single('file')), async (req, res) => {
  const type = String(req.body.parent_type || ''); const parent = await parentFor(req.staff, type, req.body.parent_id);
  if (!req.file) throw new HttpError(400, 'Choose a file to upload.');
  if (type === 'minutes' && parent.status === 'finalized' && req.staff.role !== 'lead') throw new HttpError(409, 'These minutes are finalised and locked.');
  const kind = detectDoc(req.file.buffer, req.file.originalname);
  if (!kind) throw new HttpError(400, `"${req.file.originalname}" is not a supported file. Upload a PDF, Word, Excel or PowerPoint document, or an image.`);
  const key = crypto.randomBytes(16).toString('hex');
  await storage.putPrivate(key, req.file.buffer, kind.mime);
  let fileRow;
  try {
    fileRow = await db.tx(async (t) => {
      const f = await t.get('INSERT INTO sec_files (storage_key, original_name, mime_type, size_bytes, uploaded_by) VALUES ($1,$2,$3,$4,$5) RETURNING *', [key, safeName(req.file.originalname), kind.mime, req.file.size, req.staff.id]);
      await t.run('INSERT INTO sec_attachments (parent_type, parent_id, file_id) VALUES ($1,$2,$3)', [type, parent.id, f.id]);
      return f;
    });
  } catch (e) { await storage.removePrivate(key); throw e; }
  await audit(req, staffActor(req), 'Attached a file', PARENTS[type], parent.id, fileRow.original_name);
  res.status(201).json({ file_id: fileRow.id, name: fileRow.original_name, mime_type: fileRow.mime_type, size_bytes: fileRow.size_bytes });
});

router.delete('/attachments/:id', requireStaff(), async (req, res) => {
  const id = toId(req.params.id); const a = id && await db.get('SELECT * FROM sec_attachments WHERE id = $1', [id]);
  if (!a) throw new HttpError(404, 'Attachment not found.');
  const parent = await parentFor(req.staff, a.parent_type, a.parent_id);
  if (a.parent_type === 'minutes' && parent.status === 'finalized' && req.staff.role !== 'lead') throw new HttpError(409, 'These minutes are finalised and locked.');
  const f = await db.get('SELECT * FROM sec_files WHERE id = $1', [a.file_id]);
  await db.run('DELETE FROM sec_attachments WHERE id = $1', [id]);
  if (!(await db.get('SELECT 1 AS x FROM sec_attachments WHERE file_id = $1', [a.file_id]))) { await db.run('DELETE FROM sec_files WHERE id = $1', [a.file_id]); await storage.removePrivate(f.storage_key); }
  await audit(req, staffActor(req), 'Removed an attached file', PARENTS[a.parent_type], a.parent_id, f.original_name);
  res.json({ ok: true });
});

router.get('/files/:id', requireStaff(), async (req, res) => {
  const id = toId(req.params.id); const f = id && await db.get('SELECT * FROM sec_files WHERE id = $1', [id]);
  if (!f) throw new HttpError(404, 'File not found.');
  let allowed = false;
  for (const a of await db.all('SELECT * FROM sec_attachments WHERE file_id = $1', [id])) { try { await parentFor(req.staff, a.parent_type, a.parent_id); allowed = true; break; } catch { /* try the next */ } }
  if (!allowed) throw new HttpError(404, 'File not found.');
  const buf = await storage.getPrivate(f.storage_key);
  await audit(req, staffActor(req), 'Downloaded a file', 'sec_files', id, f.original_name);
  res.set({ 'Content-Type': f.mime_type, 'Content-Disposition': `attachment; filename="${f.original_name.replace(/"/g, '')}"`, 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'private, no-store', 'Content-Length': buf.length });
  res.send(buf);
});

// cover images / posters for registration programmes (public bucket: these are shown on the public registration page)
router.post('/upload-image', requireStaff('registrations'), handle(imageUpload.single('file')), async (req, res) => {
  if (!req.file) throw new HttpError(400, 'Choose an image to upload.');
  const s = await saveImage(req.file);
  await audit(req, staffActor(req), 'Uploaded image', 'uploads', s.stored_name, s.file_name);
  res.status(201).json({ url: s.url, file_name: s.file_name, size_bytes: s.size_bytes });
});

module.exports = { router, detectDoc };
