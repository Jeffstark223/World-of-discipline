'use strict';
const path = require('path');
require('./async-errors'); // must load before any route is created
const express = require('express');
const helmet = require('helmet');
const cookieParser = require('cookie-parser');
const { config } = require('./config');
const db = require('./db');
const storage = require('./storage');
const { initialize } = require('./init');
const ext = require('./ext');
const { HttpError } = require('./lib');
const mw = require('./middleware');

function createApp() {
  const app = express();
  app.disable('x-powered-by');
  // Render (and most hosts) terminate HTTPS at a proxy; needed for correct client IPs + secure cookies.
  if (config.isProd || config.onRender) app.set('trust proxy', 1);

  /* ---------- security headers ---------- */
  const common = {
    objectSrc: ["'none'"], baseUri: ["'self'"],
    imgSrc: ["'self'", 'data:', 'https:'], mediaSrc: ["'self'", 'https:'],
    fontSrc: ["'self'", 'https://fonts.gstatic.com', 'data:'],
  };
  const adminCsp = helmet({
    contentSecurityPolicy: { useDefaults: false, directives: {
      ...common, defaultSrc: ["'self'"], scriptSrc: ["'self'"],
      styleSrc: ["'self'", "'unsafe-inline'", 'https://fonts.googleapis.com'],
      connectSrc: ["'self'"], frameAncestors: ["'none'"], formAction: ["'self'"],
    } },
    crossOriginResourcePolicy: { policy: 'cross-origin' },
  });
  // The existing public pages use inline <script>/<style> and onclick handlers, so they need 'unsafe-inline'.
  const publicCsp = helmet({
    contentSecurityPolicy: { useDefaults: false, directives: {
      ...common, defaultSrc: ["'self'"], scriptSrc: ["'self'", "'unsafe-inline'"],
      styleSrc: ["'self'", "'unsafe-inline'", 'https://fonts.googleapis.com'],
      frameSrc: ['blob:', 'https://www.google.com', 'https://maps.google.com'],
      connectSrc: ["'self'"], frameAncestors: ["'self'"], formAction: ["'self'"],
    } },
    crossOriginResourcePolicy: { policy: 'cross-origin' },
  });
  app.use((req, res, next) => (/^\/(admin|secretariat|api)(\/|$)/.test(req.path) ? adminCsp : publicCsp)(req, res, next));

  app.use(cookieParser());
  // the raw bytes of payment-provider webhooks are kept so their signature can be verified
  app.use(express.json({ limit: '200kb', verify: (req, res, buf) => { if (req.originalUrl.startsWith('/api/payments/webhook')) req.rawBody = buf; } }));

  /* ---------- API ---------- */
  const api = express.Router();
  api.use((req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });
  api.use((req, res, next) => { // CORS only for explicitly configured origins, no credentials
    const origin = req.get('origin');
    if (origin && config.corsOrigins.includes(origin)) {
      res.set({ 'Access-Control-Allow-Origin': origin, Vary: 'Origin', 'Access-Control-Allow-Methods': 'GET,POST,OPTIONS', 'Access-Control-Allow-Headers': 'Content-Type' });
      if (req.method === 'OPTIONS') return res.sendStatus(204);
    }
    next();
  });
  api.use(mw.apiLimiter);
  api.use(mw.loadAdmin);
  api.use(mw.sameOriginWrites);

  // Health check for Render: 200 only when the server can really talk to the database.
  api.get('/health', async (req, res) => {
    try { await db.ping(); res.json({ ok: true, database: 'up', storage: storage.mode() }); } catch (e) {
      console.error('[health] database check failed:', e.message);
      res.status(503).json({ ok: false, database: 'down' });
    }
  });
  api.use('/auth', require('./routes/auth'));
  api.use('/admins', require('./routes/admins'));
  const content = require('./routes/content');
  api.use('/sermons', content.sermons);
  api.use('/events', content.events);
  api.use('/ministries', content.ministries);
  api.use('/leaders', content.leaders);
  api.use('/pillars', content.pillars);
  const g = require('./routes/gallery');
  api.use('/gallery', g.gallery);
  api.use('/upload', g.uploadRouter);
  api.use('/messages', require('./routes/messages'));
  // Secretariat, Registrations, Bookshop, Payments (additive). Mounted BEFORE the routers below that apply a blanket login requirement.
  ext.mountApi(api);
  api.use('/', require('./routes/site'));       // homepage, giving, social, settings, public/site
  api.use('/', require('./routes/dashboard'));  // dashboard, activity
  api.use((req, res) => res.status(404).json({ error: 'Not found.' }));
  app.use('/api', api);

  /* ---------- uploaded files ----------
     New uploads live in Supabase Storage and the database holds their full public URL.
     Older records may still say "/uploads/<name>": those are redirected to the same file in Supabase,
     so nothing already saved breaks. (In local development the file is served from ./data/uploads.) */
  app.use('/uploads', express.static(config.uploadDir, {
    index: false, dotfiles: 'deny', maxAge: '30d', immutable: true,
    setHeaders: (res) => { res.set('X-Content-Type-Options', 'nosniff'); res.set('Content-Security-Policy', "default-src 'none'; img-src 'self'; media-src 'self'; style-src 'unsafe-inline'"); },
  }));
  app.get('/uploads/:name', (req, res) => {
    if (storage.mode() !== 'supabase' || !storage.OWN_NAME.test(req.params.name)) return res.status(404).type('text').send('Not found');
    res.set('Cache-Control', 'public, max-age=86400');
    res.redirect(302, storage.publicUrl(req.params.name));
  });

  /* ---------- admin dashboard + existing public website ---------- */
  const noCacheHtml = (res, file) => { if (file.endsWith('.html') || file.endsWith('.js') || file.endsWith('.css')) res.set('Cache-Control', 'no-cache'); };
  ext.mountPages(app);                            // /register/<slug>
  app.use('/secretariat', express.static(path.join(config.ROOT, 'secretariat'), { index: 'index.html', setHeaders: noCacheHtml }));
  app.use('/admin', express.static(path.join(config.ROOT, 'admin'), { index: 'index.html', setHeaders: noCacheHtml }));
  app.use(express.static(path.join(config.ROOT, 'public'), { index: 'index.html', extensions: ['html'], setHeaders: noCacheHtml }));

  app.use((req, res) => res.status(404).type('text').send('Page not found'));

  /* ---------- errors ---------- */
  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, next) => {
    if (err instanceof HttpError) return res.status(err.status).json({ error: err.message, ...(err.fields ? { fields: err.fields } : {}) });
    if (err.status && err.status >= 400 && err.status < 500 && !err.type) return res.status(err.status).type('text').send(err.status === 404 ? 'Not found' : 'Bad request');
    if (err.type === 'entity.too.large') return res.status(413).json({ error: 'That request is too large.' });
    if (err.type === 'entity.parse.failed') return res.status(400).json({ error: 'The request could not be read (invalid JSON).' });
    if (err.code === '23505') return res.status(409).json({ error: 'That value already exists.' });
    if (typeof err.code === 'string' && /^22/.test(err.code)) return res.status(400).json({ error: 'One of the values sent is not valid.' });
    if (err.code === 'WOD_STORAGE') { console.error('[storage]', err.message); return res.status(502).json({ error: 'The file could not be saved to storage. Please try again in a moment.' }); }
    if (['ECONNREFUSED', 'ETIMEDOUT', 'ENOTFOUND', 'ECONNRESET'].includes(err.code) || /^(08|53|57P)/.test(String(err.code))) {
      console.error('[db]', req.method, req.originalUrl, err.message);
      return res.status(503).json({ error: 'The database is temporarily unavailable. Please try again in a moment.' });
    }
    console.error('[error]', req.method, req.originalUrl, config.isProd ? err.message : err);
    res.status(500).json({ error: 'Something went wrong on the server. Please try again.' });
  });
  return app;
}

async function start() {
  try {
    const { initialize } = require('./init');
    await initialize();
  } catch (e) {
    console.error('\n==================== WOD SERVER COULD NOT START ====================');
    console.error(e.message);
    console.error('====================================================================\n');
    process.exit(1);
  }
  await mw.purgeExpiredSessions();
  setInterval(mw.purgeExpiredSessions, 60 * 60 * 1000).unref();
  ext.startJobs();
  const app = createApp();
  // process.env.PORT is set by Render; 0.0.0.0 makes the server reachable from outside the container.
  const server = app.listen(config.port, config.host, () => {
    console.log(`\nWOD website : http://localhost:${config.port}/`);
    console.log(`Admin       : http://localhost:${config.port}/admin/\n`);
  });
  let closing = false;
  const shutdown = () => {
    if (closing) return; closing = true;
    server.close(async () => { await db.close(); process.exit(0); });
    setTimeout(() => process.exit(0), 8000).unref();
  };
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
  return server;
}

if (require.main === module) start().catch((e) => { console.error(e); process.exit(1); });
module.exports = { createApp, start };
