'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const multer = require('multer');
const { config } = require('./config');
const { HttpError } = require('./lib');
const storage = require('./storage');
const db = require('./db');

/**
 * Upload safety (unchanged from the original project):
 *  - Only real JPEG / PNG / GIF / WebP images are accepted. The type is detected from the file's leading
 *    bytes ("magic numbers"), NOT from the filename or the browser-supplied MIME type.
 *  - The stored filename is random and its extension comes from the detected type, so a file called
 *    "evil.html" or "photo.jpg.php" can never be stored or served under a dangerous name.
 *  - SVG is deliberately NOT allowed (it can contain scripts).
 *
 * What changed: files are now saved to Supabase Storage (permanent) instead of the server's disk.
 */
function detect(buf) {
  if (buf.length < 12) return null;
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return { ext: '.jpg', mime: 'image/jpeg' };
  if (buf.slice(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return { ext: '.png', mime: 'image/png' };
  const head = buf.slice(0, 6).toString('latin1');
  if (head === 'GIF87a' || head === 'GIF89a') return { ext: '.gif', mime: 'image/gif' };
  if (buf.slice(0, 4).toString('latin1') === 'RIFF' && buf.slice(8, 12).toString('latin1') === 'WEBP') return { ext: '.webp', mime: 'image/webp' };
  return null;
}

/** Audio / video detection (again from the file's leading bytes, never the filename). */
function detectMedia(b) {
  if (b.length < 12) return null;
  const s4 = b.slice(4, 8).toString('latin1');
  if (s4 === 'ftyp') {
    const brand = b.slice(8, 12).toString('latin1');
    if (/^M4[AB]/.test(brand)) return { ext: '.m4a', mime: 'audio/mp4', kind: 'audio' };
    if (brand === 'qt  ') return { ext: '.mov', mime: 'video/quicktime', kind: 'video' };
    return { ext: '.mp4', mime: 'video/mp4', kind: 'video' };
  }
  if (b[0] === 0x1a && b[1] === 0x45 && b[2] === 0xdf && b[3] === 0xa3) return { ext: '.webm', mime: 'video/webm', kind: 'both' };
  if (b.slice(0, 4).toString('latin1') === 'OggS') return { ext: '.ogg', mime: 'audio/ogg', kind: 'audio' };
  if (b.slice(0, 4).toString('latin1') === 'RIFF' && b.slice(8, 12).toString('latin1') === 'WAVE') return { ext: '.wav', mime: 'audio/wav', kind: 'audio' };
  if (b.slice(0, 3).toString('latin1') === 'ID3') return { ext: '.mp3', mime: 'audio/mpeg', kind: 'audio' };
  if (b[0] === 0xff && (b[1] & 0xe0) === 0xe0) {
    if ((b[1] & 0xf6) === 0xf0) return { ext: '.aac', mime: 'audio/aac', kind: 'audio' };
    return { ext: '.mp3', mime: 'audio/mpeg', kind: 'audio' };
  }
  return null;
}

const safeOriginalName = (n) => path.basename(n || '').replace(/[^\w.\- ]+/g, '_').slice(0, 120);
const randomName = (ext) => crypto.randomBytes(12).toString('hex') + ext;

// Big audio/video files are streamed to a TEMPORARY file (not held in memory) while they are checked.
// Render's local disk is fine for this: the temp file is deleted as soon as the upload finishes.
const mediaUpload = multer({
  storage: multer.diskStorage({
    destination: (req, file, cb) => { fs.mkdirSync(config.tmpDir, { recursive: true }); cb(null, config.tmpDir); },
    filename: (req, file, cb) => cb(null, 'tmp-' + crypto.randomBytes(8).toString('hex') + '.part'),
  }),
  limits: { fileSize: config.maxMediaMB * 1024 * 1024, files: 1 },
});

/** Validates a streamed temp file, sends it to permanent storage, always deletes the temp file. */
async function saveMedia(file, kind) {
  const tmpPath = file.path;
  try {
    const fd = fs.openSync(tmpPath, 'r'); const head = Buffer.alloc(16); fs.readSync(fd, head, 0, 16, 0); fs.closeSync(fd);
    const type = detectMedia(head);
    const okKind = type && (type.kind === 'both' || type.kind === kind);
    if (!okKind) {
      throw new HttpError(400, kind === 'audio'
        ? `"${file.originalname}" is not a supported audio file. Use MP3, M4A, WAV, OGG or AAC.`
        : `"${file.originalname}" is not a supported video file. Use MP4, WebM or MOV.`);
    }
    const name = randomName(type.ext);
    const saved = await storage.put(name, fs.readFileSync(tmpPath), type.mime);
    return { url: saved.url, stored_name: name, file_name: safeOriginalName(file.originalname), mime_type: type.mime, size_bytes: file.size };
  } finally { fs.rmSync(tmpPath, { force: true }); }
}

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: config.maxUploadMB * 1024 * 1024, files: 20 },
});

/** Checks an uploaded image (without saving it). Throws HttpError(400) if it is not a real image. */
function checkImage(file) {
  const type = detect(file.buffer);
  if (!type) throw new HttpError(400, `"${file.originalname}" is not a supported image. Upload a JPG, PNG, GIF or WebP file.`);
  return type;
}

async function saveImage(file, checked) {
  const type = checked || checkImage(file);
  const name = randomName(type.ext);
  const saved = await storage.put(name, file.buffer, type.mime);
  return { url: saved.url, stored_name: name, file_name: safeOriginalName(file.originalname), mime_type: type.mime, size_bytes: file.size };
}

// Every place an uploaded file's address can be stored.
const URL_COLUMNS = [
  ['sermons', 'thumbnail_url'], ['sermons', 'video_url'], ['sermons', 'audio_url'],
  ['events', 'image_url'], ['ministries', 'image_url'], ['leaders', 'image_url'],
  ['gallery', 'image_url'], ['homepage_content', 'value'],
];

/** True if any record still points at this file. Table/column names come from the fixed list above. */
// Columns added by migration 002. Only consulted once that migration exists, so the original features are unaffected.
const EXT_URL_COLUMNS = [['books', 'cover_url'], ['reg_programmes', 'cover_image_url']];
async function isReferenced(url) {
  const cols = (await require('./ext/guard').isReady()) ? URL_COLUMNS.concat(EXT_URL_COLUMNS) : URL_COLUMNS;
  for (const [table, col] of cols) {
    if (await db.get(`SELECT 1 AS x FROM ${table} WHERE ${col} = $1 LIMIT 1`, [url])) return true;
  }
  return false;
}

/**
 * Removes a previously uploaded file (new Supabase URL or an old /uploads/ reference) -- but only once
 * nothing else uses it, so deleting or replacing media can never break another page. Never throws.
 */
async function removeUploaded(url) {
  try {
    if (!storage.keyFromUrl(url)) return false;
    if (await isReferenced(url)) return false;
    return await storage.removeByUrl(url);
  } catch (e) { console.error('[uploads] cleanup failed:', e.message); return false; }
}

/** Wraps multer so its errors become friendly JSON errors. */
function handle(mw) {
  return (req, res, next) => mw(req, res, (err) => {
    if (!err) return next();
    if (err.code === 'LIMIT_FILE_SIZE') {
      // clean up any partial temp file left by an oversized upload
      try { for (const f of fs.readdirSync(config.tmpDir)) if (f.startsWith('tmp-') && f.endsWith('.part') && Date.now() - fs.statSync(path.join(config.tmpDir, f)).mtimeMs < 120000) fs.rmSync(path.join(config.tmpDir, f), { force: true }); } catch { /* ignore */ }
      return next(new HttpError(413, req.originalUrl.includes('/media') ? `That file is too large. The maximum is ${config.maxMediaMB} MB. For longer recordings, upload to YouTube or similar and paste the link instead.` : `That file is too large. The maximum size is ${config.maxUploadMB} MB per image.`));
    }
    if (err.code === 'LIMIT_FILE_COUNT' || err.code === 'LIMIT_UNEXPECTED_FILE') return next(new HttpError(400, 'Too many files, or an unexpected file field.'));
    next(err);
  });
}

module.exports = { upload, mediaUpload, checkImage, saveImage, saveMedia, removeUploaded, handle, detect, detectMedia };
