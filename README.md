# World of Discipline (WOD): Website + Admin Dashboard (CMS)

A church website with a built-in admin dashboard and a digital Bookshop for private PDF storage and online reading.

| Part | Technology |
|---|---|
| Public website | Plain HTML, CSS and JavaScript (`public/`) |
| Admin dashboard (CMS) | Plain JavaScript single-page app (`admin/`) |
| Server / API | Node.js + Express (`server/server.js`) |
| Database | **Supabase PostgreSQL** (schema: `supabase/schema.sql`) |
| Uploaded files | **Supabase Storage** (public bucket `wod-media`) |
| Hosting | **Render** Web Service (code comes from GitHub) |

> **Want to put the site online?** Follow **[docs/DEPLOYMENT_GUIDE.md](docs/DEPLOYMENT_GUIDE.md)**: it assumes no prior experience.

## What the dashboard manages
Sermons (with audio/video upload), Events, Ministries, Leadership, Homepage content, Vision pillars & core values,
Governors, Gallery, Contact messages, Giving details, Social links, Site settings, Administrators, and an Activity log.
Everything published in the dashboard appears on the public pages through the same API. The public leadership page is labelled **Governors**; its existing `/leadership` URL and CMS identifiers are preserved.

## Environment variables

Set these in **Render → Environment** (production) or in a local `.env` file (copy `.env.example`). Never commit `.env`.

| Variable | Required | Meaning |
|---|---|---|
| `NODE_ENV` | yes on Render | `production` |
| `DATABASE_URL` | **yes** | Supabase **Session pooler** connection string (with your real password) |
| `SUPABASE_URL` | **yes** on a live server | `https://<project-ref>.supabase.co` |
| `SUPABASE_SERVICE_ROLE_KEY` | **yes** on a live server | Supabase **secret** key (`sb_secret_…`) or legacy `service_role` key. Server only. (`SUPABASE_SECRET_KEY` is accepted as an alias.) |
| `WOD_BOOK_CODE_SECRET` | **yes on Render** | Stable random secret used to encrypt recoverable digital-book access codes. Generate with `openssl rand -hex 32`; keep it private and do not change it after issuing codes. |
| `SETUP_TOKEN` | to create the first admin in the browser | A secret code you invent |
| `PORT` | no | Render sets it automatically; the server listens on it and binds `0.0.0.0` |
| `SUPABASE_BUCKET` | no | Bucket name, default `wod-media` (created automatically as public) |
| `MAX_UPLOAD_MB` / `MAX_MEDIA_MB` | no | Image limit (default 8) / sermon audio-video limit (default **50**, the Supabase Free-plan maximum) |
| `SESSION_HOURS` | no | Admin session length, default 12 |
| `CORS_ORIGINS` | no | Only if the website is served from a different domain |
| `DATABASE_CA_CERT` | no | Advanced: Supabase CA certificate to fully verify the database TLS connection |

A live server (`NODE_ENV=production`, or any host that sets `RENDER`) **refuses to start** if the database or Supabase Storage settings
are missing, and prints exactly what to fix.

## Render settings (exact)
- **Build command:** `npm install`
- **Start command:** `npm start` (runs `node server/server.js`)
- **Health check path:** `/api/health` (returns 200 only when the database answers)

## Run it on your computer
1. Install Node.js 24 (or 22+). 2. `npm install`. 3. `cp .env.example .env` and fill in `DATABASE_URL`
(and the two Supabase storage values; without them, development uses a local `data/uploads` folder). 4. `npm run setup`
(creates the tables from `supabase/schema.sql` if missing and adds the starting content). 5. `npm run create-admin`. 6. `npm start` → http://localhost:3000, admin at `/admin/`.

## Scripts
| Command | What it does |
|---|---|
| `npm start` | Start the server |
| `npm run dev` | Start with automatic restart while editing |
| `npm run setup` | Create tables (if missing) + starting content |
| `npm run check:supabase` | Tests the database and Storage connection step by step, in plain English |
| `npm run create-admin` | Create an administrator |
| `npm run reset-password -- --email you@x.com` | Recover a locked-out admin |
| `npm run backup` | Save all data to a JSON file (`backups/`) |
| `npm run restore -- file.json [--replace] [--dry-run]` | Load a backup (refuses to overwrite data unless `--replace`) |
| `npm run migrate:sqlite -- [wod.db] [--dry-run] [--replace]` | Copy the **old SQLite** database into Supabase (read-only on the SQLite file) |
| `npm run migrate:uploads -- [folder] [--dry-run] [--rewrite-urls]` | Upload old local files to Supabase Storage |
| `npm test` | End-to-end test suite (uses a throw-away PostgreSQL schema) |

## How storage works
- **Database:** every table lives in Supabase PostgreSQL. All tables have Row Level Security **on with no policies**, so Supabase's
  public REST API cannot read them; only this server (direct database connection) can.
- **Uploads:** images and sermon audio/video are checked by their real file signature, then saved to the public `wod-media` bucket. Digital book PDFs and confidential Secretariat files are stored in the private `wod-private` bucket and served only through authorised server routes.
  The database stores the file's public URL. Files never depend on Render's disk (which is wiped on every deploy).
  Deleting or replacing a file removes it from storage **only if no other record still uses it**.
- **Older records** that say `/uploads/<name>` keep working: the server redirects them to the same file in Supabase.
- **Secrets:** the Supabase secret key and database password exist only as server environment variables. No browser code receives them.

## Security summary
Passwords hashed with bcrypt (cost 12, async) · session token in an `HttpOnly`, `SameSite=Strict`, `Secure` (on a live server) cookie, only its SHA-256
stored · login rate-limiting + constant-time failure path · same-origin check on all writes · Helmet security headers + CSP ·
parameterised SQL everywhere · file type detected from content, random file names, size limits, SVG refused ·
first-run setup requires a secret code on a live server · last active admin cannot be removed · activity log · no secrets in the repository.

## Testing
`npm test` runs ~220 automated checks against a real PostgreSQL (public API, auth, every CMS section, uploads, Supabase Storage via a mock of its API,
production guards, backup/restore, SQLite migration). Set `TEST_DATABASE_URL` to choose the database (it only creates and deletes its own temporary schema).

## Project layout
```
server/server.js     entry point (npm start)        server/config.js   environment settings
server/db.js         PostgreSQL connection          server/storage.js  Supabase Storage
server/uploads.js    upload validation              server/routes/     API routes
supabase/schema.sql  database schema (run in Supabase SQL Editor)
scripts/             setup, backup, restore, migration, checks, tests
public/              website (nav.css + nav.js = shared navigation)    admin/  dashboard
docs/DEPLOYMENT_GUIDE.md   step-by-step deployment for beginners
```

## Secretariat, Registrations and Bookshop (added later)
A separate **Secretariat workspace** (`/secretariat/`), a dynamic **registration** system (`/register/<programme>`), a public **digital Bookshop** and a
provider-independent **payment framework** were added on top of this project. Everything is documented in
**[docs/SECRETARIAT_BOOKSHOP_GUIDE.md](docs/SECRETARIAT_BOOKSHOP_GUIDE.md)** (install safely, create the first Secretariat Lead, use it, roll back).
New commands: `npm run migrate`, `npm run create-secretariat`, `npm run reset-secretariat-password`, `npm run create-patria`, `npm run test:extension`.
The database change is one additive migration: `supabase/migrations/002_secretariat_registrations_bookshop.sql` (with a matching `_DOWN.sql`).

**Manual payment verification, receipts and Check My Registration:** see **[docs/PAYMENT_VERIFICATION_GUIDE.md](docs/PAYMENT_VERIFICATION_GUIDE.md)** (needs `supabase/migrations/003_manual_payment_verification.sql`). Digital books, PDF uploads, access codes and the online reader are documented in **[docs/DIGITAL_BOOKSHOP_GUIDE.md](docs/DIGITAL_BOOKSHOP_GUIDE.md)** (needs migration 004).
