'use strict';
/**
 * Permanent file storage.
 *
 *  - LIVE (Render):  every upload goes to a PUBLIC Supabase Storage bucket. The database stores the
 *                    file's public URL, so images/audio/video keep working after Render restarts
 *                    or redeploys (Render's own disk is wiped).
 *  - DEVELOPMENT:    if Supabase is not configured and the server is NOT live, files are kept in
 *                    ./data/uploads so you can try the dashboard on your computer.
 *                    A live server refuses to start in this mode (see config.configProblems).
 *
 * The Supabase service-role key is only ever used here, on the server. It is never sent to a browser.
 */
const fs = require('fs');
const path = require('path');
const { createClient } = require('@supabase/supabase-js');
const { config } = require('./config');

let client = null;
const supa = () => {
  if (!client) {
    client = createClient(config.supabaseUrl, config.supabaseServiceKey, {
      auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    });
  }
  return client;
};
const bucket = () => supa().storage.from(config.bucket);

const mode = () => (config.supabaseStorageConfigured() ? 'supabase' : 'local');

// File names we create ourselves: 24 hex characters + an extension. Anything else is never touched.
const OWN_NAME = /^[a-f0-9]{24}\.(?:jpg|png|gif|webp|mp4|m4a|mov|webm|ogg|wav|mp3|aac)$/;

/** Public URL for an object key (does not call the network). */
function publicUrl(key) {
  return bucket().getPublicUrl(key).data.publicUrl;
}

/**
 * Turns a stored URL into one of our object keys, or null if it is not one of our files.
 * Understands the new Supabase URLs AND the old "/uploads/<name>" references from the SQLite days.
 */
function keyFromUrl(url) {
  if (typeof url !== 'string' || !url) return null;
  let m = /^\/uploads\/([^/?#]+)$/.exec(url);
  if (m && OWN_NAME.test(m[1])) return m[1];
  if (config.supabaseUrl) {
    const prefix = `${config.supabaseUrl}/storage/v1/object/public/${config.bucket}/`;
    if (url.startsWith(prefix)) {
      const key = url.slice(prefix.length);
      if (OWN_NAME.test(key)) return key;
    }
  }
  return null;
}

/** Makes sure the bucket exists (creates a PUBLIC one if missing). Called at startup. */
async function init() {
  if (mode() === 'local') {
    fs.mkdirSync(config.uploadDir, { recursive: true });
    return { mode: 'local' };
  }
  const { data, error } = await supa().storage.getBucket(config.bucket);
  if (data) {
    if (!data.public) console.warn(`[storage] Bucket "${config.bucket}" is PRIVATE, so images will not show on the public website. In Supabase -> Storage -> ${config.bucket} -> Edit bucket, switch "Public bucket" ON.`);
    return { mode: 'supabase', bucket: config.bucket, created: false, public: !!data.public };
  }
  // Not found (or not readable): try to create it.
  const created = await supa().storage.createBucket(config.bucket, { public: true });
  if (created.error && !/already exists|duplicate/i.test(created.error.message || '')) {
    const why = (error && error.message) || created.error.message || 'unknown error';
    throw new Error(`Could not use the Supabase Storage bucket "${config.bucket}": ${created.error.message}. (First lookup said: ${why}). Check SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY, or create a PUBLIC bucket with that name in Supabase -> Storage.`);
  }
  return { mode: 'supabase', bucket: config.bucket, created: true, public: true };
}

/** Saves a file. body = Buffer. Returns { url, key }. */
async function put(key, body, contentType) {
  if (!OWN_NAME.test(key)) throw new Error('Refusing to store a file with an unexpected name.');
  if (mode() === 'local') {
    fs.mkdirSync(config.uploadDir, { recursive: true });
    fs.writeFileSync(path.join(config.uploadDir, key), body, { flag: 'wx', mode: 0o644 });
    return { url: '/uploads/' + key, key };
  }
  const { error } = await bucket().upload(key, body, { contentType, cacheControl: '31536000', upsert: false });
  if (error) {
    const err = new Error('Supabase Storage upload failed: ' + error.message);
    err.code = 'WOD_STORAGE';
    throw err;
  }
  return { url: publicUrl(key), key };
}

/** Deletes a file given the URL stored in the database. Never throws; returns true if something was removed. */
async function removeByUrl(url) {
  const key = keyFromUrl(url);
  if (!key) return false; // external links (YouTube, etc.) and site images such as logo.jpg are left alone
  try {
    if (mode() === 'local') {
      fs.unlinkSync(path.join(config.uploadDir, key));
      return true;
    }
    const { error } = await bucket().remove([key]);
    if (error) { console.error('[storage] delete failed:', error.message); return false; }
    return true;
  } catch (e) {
    if (e.code !== 'ENOENT') console.error('[storage] delete failed:', e.message);
    return false;
  }
}

/* ============== PRIVATE files (Secretariat documents) ==============
   Kept in a PRIVATE bucket: there is no public address. The server hands a file out only after checking
   who is asking (see ext/secretariat/files). Keys are random 32-hex strings. */
const PRIVATE_KEY = /^[a-f0-9]{32}$/;
const privBucket = () => supa().storage.from(config.privateBucket);
let privateReady = false;

async function initPrivate() {
  if (privateReady) return;
  if (mode() === 'local') { fs.mkdirSync(config.privateDir, { recursive: true }); privateReady = true; return; }
  const { data } = await supa().storage.getBucket(config.privateBucket);
  if (data) {
    if (data.public) throw new Error(`[storage] Refusing to store confidential files or digital books because bucket "${config.privateBucket}" is PUBLIC. In Supabase → Storage → ${config.privateBucket} → Edit bucket, turn OFF "Public bucket" first.`);
  } else {
    const c = await supa().storage.createBucket(config.privateBucket, { public: false });
    if (c.error && !/already exists|duplicate/i.test(c.error.message || '')) throw new Error(`Could not create the private storage bucket "${config.privateBucket}": ${c.error.message}`);
  }
  privateReady = true;
}
async function putPrivate(key, body, contentType) {
  if (!PRIVATE_KEY.test(key)) throw new Error('Refusing to store a file with an unexpected name.');
  await initPrivate();
  if (mode() === 'local') { fs.writeFileSync(path.join(config.privateDir, key), body, { flag: 'wx', mode: 0o600 }); return key; }
  const { error } = await privBucket().upload(key, body, { contentType: contentType || 'application/octet-stream', cacheControl: '0', upsert: false });
  if (error) { const e = new Error('Supabase Storage upload failed: ' + error.message); e.code = 'WOD_STORAGE'; throw e; }
  return key;
}
async function getPrivate(key) {
  if (!PRIVATE_KEY.test(key)) throw new Error('bad key');
  if (mode() === 'local') return fs.readFileSync(path.join(config.privateDir, key));
  const { data, error } = await privBucket().download(key);
  if (error || !data) { const e = new Error('Supabase Storage download failed: ' + (error && error.message)); e.code = 'WOD_STORAGE'; throw e; }
  return Buffer.from(await data.arrayBuffer());
}
async function removePrivate(key) {
  try {
    if (!PRIVATE_KEY.test(key)) return false;
    if (mode() === 'local') { fs.unlinkSync(path.join(config.privateDir, key)); return true; }
    const { error } = await privBucket().remove([key]);
    return !error;
  } catch { return false; }
}

module.exports = { mode, init, put, removeByUrl, keyFromUrl, publicUrl, OWN_NAME, supa, initPrivate, putPrivate, getPrivate, removePrivate, PRIVATE_KEY };
