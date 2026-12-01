# Files changed or added

Copy each file into the same path in your existing project. **No file is deleted or renamed. No npm packages were added.**

## Modified existing files (22)

| File | Change |
|---|---|
| `.env.example` | documents the new optional environment variables |
| `README.md` | short pointer to the new guide |
| `admin/admin.js` | adds configurable login/upload URLs, extra row-action hooks and more icons (defaults keep every existing page identical) |
| `admin/index.html` | loads the three new admin scripts and stylesheet |
| `admin/pages.js` | adds the two new sidebar entries: Registrations and Bookshop (nothing removed or reordered) |
| `package.json` | new npm scripts only; NO new dependencies |
| `public/cms.js` | shows a "Bookshop" menu link once a book is published (same mechanism as the Gallery link) |
| `render.yaml` | optional extra setup-code variable |
| `scripts/backup.js` | backup now also reports the new tables |
| `scripts/lib/importer.js` | restore can load the new tables (safely) |
| `scripts/restore.js` | passes the new tables to the importer |
| `scripts/setup.js` | prints a reminder to run npm run migrate |
| `scripts/smoke-test.js` | can optionally re-run the existing tests with the migration applied (WITH_EXT=1) |
| `server/config.js` | new optional settings (private bucket, setup code, public address, test-mode flag) |
| `server/export.js` | dashboard backup includes the new tables when they exist |
| `server/init.js` | reports whether the new feature set is active |
| `server/middleware.js` | the global API rate limit can be tuned by an env variable (default unchanged: 300/min) |
| `server/routes/site.js` | public site payload gains a has_books flag |
| `server/server.js` | mounts the new routes (before the blanket-login routers), keeps raw webhook bytes, serves /secretariat and /register/<slug>, starts background jobs |
| `server/storage.js` | adds PRIVATE-bucket functions for confidential Secretariat files |
| `server/tables.js` | adds the list of new tables for backup/restore (original list untouched) |
| `server/uploads.js` | file clean-up also checks the new book/programme image columns |

## New files (54)

### Database migration (apply deliberately, see the guide)

- `supabase/migrations/002_secretariat_registrations_bookshop.sql`
- `supabase/migrations/002_secretariat_registrations_bookshop_DOWN.sql`

### Server: new modules (all additive)

- `server/ext/audit.js`
- `server/ext/bookshop/routes.js`
- `server/ext/bookshop/service.js`
- `server/ext/csv.js`
- `server/ext/guard.js`
- `server/ext/index.js`
- `server/ext/limits.js`
- `server/ext/payments/providers/_template.js`
- `server/ext/payments/providers/manual.js`
- `server/ext/payments/providers/test.js`
- `server/ext/payments/registry.js`
- `server/ext/payments/routes.js`
- `server/ext/payments/service.js`
- `server/ext/payments/settings.js`
- `server/ext/registrations/routes.js`
- `server/ext/registrations/service.js`
- `server/ext/secretariat/auth.js`
- `server/ext/secretariat/dashboard.js`
- `server/ext/secretariat/files.js`
- `server/ext/secretariat/resources.js`
- `server/ext/util.js`

### Secretariat workspace (own login and pages)

- `secretariat/config.js`
- `secretariat/index.html`
- `secretariat/login.html`
- `secretariat/login.js`
- `secretariat/sec.js`
- `secretariat/setup.html`
- `secretariat/setup.js`

### Admin dashboard: the two new tabs

- `admin/extras.js`
- `admin/regmanage.js`

### Public pages: registration, payment status, receipt, Bookshop, cart

- `public/bookshop.html`
- `public/bookshop.js`
- `public/cart.html`
- `public/cart.js`
- `public/pay-test.html`
- `public/pay-test.js`
- `public/payment-status.html`
- `public/payment-status.js`
- `public/receipt.html`
- `public/receipt.js`
- `public/regform.css`
- `public/regform.js`
- `public/register.html`
- `public/register.js`
- `public/shop.css`
- `public/shop.js`

### Scripts

- `scripts/create-patria-draft.js`
- `scripts/create-secretariat.js`
- `scripts/migrate.js`
- `scripts/reset-secretariat-password.js`
- `scripts/test-extension.js`

### Documentation

- `docs/SECRETARIAT_BOOKSHOP_GUIDE.md`

