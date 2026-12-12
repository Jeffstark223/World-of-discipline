'use strict';
/**
 * Central configuration. Everything comes from environment variables — nothing secret is
 * written in the code.  On Render you set them in  Dashboard -> your service -> Environment.
 * For local development copy .env.example to .env (the .env file is never committed).
 *
 *   DATABASE_URL               Supabase PostgreSQL connection string (use the "Session pooler" one)
 *   SUPABASE_URL               https://<project-ref>.supabase.co
 *   SUPABASE_SERVICE_ROLE_KEY  Supabase "secret" key (sb_secret_...) or legacy service_role key; used ONLY by this server
 *   SUPABASE_BUCKET            storage bucket name (default: wod-media)
 */
const path = require('path');
const os = require('os');
require('dotenv').config({ path: path.join(__dirname, '..', '.env'), quiet: true });

const ROOT = path.join(__dirname, '..');
const env = (k) => (process.env[k] || '').trim();
const isProd = env('NODE_ENV') === 'production';
const onRender = !!env('RENDER'); // Render sets RENDER=true automatically
const prodLike = isProd || onRender;

const config = {
  ROOT,
  isProd,
  onRender,
  prodLike, // "this is a live server": secure cookies, mandatory Supabase, setup token, ...
  port: parseInt(env('PORT'), 10) || 3000,
  host: '0.0.0.0', // required on Render
  databaseUrl: env('DATABASE_URL'),
  databaseSchema: env('DB_SCHEMA'), // advanced/testing only: PostgreSQL schema to use instead of "public"
  databaseCaCert: env('DATABASE_CA_CERT'), // optional: PEM text of Supabase's CA to fully verify the TLS connection
  databaseSsl: env('DATABASE_SSL').toLowerCase(), // "false" disables TLS (local PostgreSQL only)
  supabaseUrl: env('SUPABASE_URL').replace(/\/+$/, ''),
  // Accepts Supabase's new "secret key" (sb_secret_...) or the older "service_role" key, under either variable name.
  supabaseServiceKey: env('SUPABASE_SERVICE_ROLE_KEY') || env('SUPABASE_SECRET_KEY'),
  bucket: env('SUPABASE_BUCKET') || 'wod-media',
  // Local-disk uploads exist ONLY for development/testing when Supabase Storage is not configured.
  // They are refused on a live server.
  uploadDir: path.resolve(ROOT, env('UPLOAD_DIR') || './data/uploads'),
  tmpDir: path.join(os.tmpdir(), 'wod-uploads'), // transient files while a big upload is being checked
  sessionHours: Math.max(1, parseFloat(env('SESSION_HOURS')) || 12),
  maxUploadMB: Math.max(1, parseInt(env('MAX_UPLOAD_MB'), 10) || 8), // per image
  // Supabase's FREE plan allows at most 50 MB per file, so that is the default for sermon audio/video.
  // ---- Secretariat / Registrations / Bookshop / Payments (migration 002) ----
  privateBucket: env('SUPABASE_PRIVATE_BUCKET') || 'wod-private', // PRIVATE bucket for confidential Secretariat files
  privateDir: path.resolve(ROOT, env('PRIVATE_DIR') || './data/private'), // development only
  bookCodeSecret: env('WOD_BOOK_CODE_SECRET'), // stable secret used to encrypt recoverable digital-book access codes
  secretariatSetupToken: env('SECRETARIAT_SETUP_TOKEN') || env('SETUP_TOKEN'), // lets you create the first Secretariat account in the browser
  publicBaseUrl: (env('PUBLIC_BASE_URL') || env('RENDER_EXTERNAL_URL')).replace(/\/+$/, ''), // used for payment return/webhook addresses
  paymentTestMode: env('PAYMENT_TEST_MODE') === 'true' && !prodLike, // the fake "test" payment provider can NEVER be enabled on a live server
  maxDocMB: Math.max(1, parseInt(env('MAX_DOC_MB'), 10) || 20), // Secretariat document upload limit
  maxMediaMB: Math.max(1, parseInt(env('MAX_MEDIA_MB'), 10) || 50),
  bcryptRounds: 12,
  // Extra origins allowed to call the public API (only if the website is hosted on a different domain).
  corsOrigins: env('CORS_ORIGINS').split(',').map((s) => s.trim()).filter(Boolean),
};

/** True when Supabase Storage credentials are present. */
config.supabaseStorageConfigured = () => !!(config.supabaseUrl && config.supabaseServiceKey);

/**
 * Called once at startup. Returns a list of human-readable problems (empty = fine).
 * A live server refuses to start with missing settings, so mistakes are obvious in Render's logs
 * instead of showing up later as a broken website.
 */
function configProblems() {
  const p = [];
  if (!config.databaseUrl) p.push('DATABASE_URL is not set. Paste your Supabase "Session pooler" connection string.');
  else if (!/^postgres(ql)?:\/\//i.test(config.databaseUrl)) p.push('DATABASE_URL must start with postgresql:// (copy it from Supabase -> Connect -> Session pooler).');
  if (config.prodLike) {
    if (!config.supabaseUrl) p.push('SUPABASE_URL is not set (looks like https://xxxxxxxx.supabase.co). Uploaded images would be lost without it.');
    if (!config.supabaseServiceKey) p.push('SUPABASE_SERVICE_ROLE_KEY is not set. Uploaded images need it to be saved permanently.');
    if (!config.bookCodeSecret) p.push('WOD_BOOK_CODE_SECRET is not set. Add a stable random secret in Render Environment to protect digital-book recovery codes.');
  } else if (config.supabaseUrl && !config.supabaseServiceKey) {
    p.push('SUPABASE_URL is set but SUPABASE_SERVICE_ROLE_KEY is missing.');
  } else if (!config.supabaseUrl && config.supabaseServiceKey) {
    p.push('SUPABASE_SERVICE_ROLE_KEY is set but SUPABASE_URL is missing.');
  }
  if (config.supabaseUrl && !/^https?:\/\//i.test(config.supabaseUrl)) p.push('SUPABASE_URL must start with https://');
  return p;
}

module.exports = { config, configProblems };
