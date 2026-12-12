# Files changed: manual payment verification update

No existing file is deleted or renamed. No npm packages were added. Migrations 001/002 are untouched and not rerun.

## New database migration
- `supabase/migrations/003_manual_payment_verification.sql` (additive; safe to run twice)
- `supabase/migrations/003_manual_payment_verification_DOWN.sql` (manual rollback only)

## New files
- `server/ext/registrations/receipts.js` receipts, status wording, Check My Registration lookup + throttling, transaction-reference submission
- `server/ext/registrations/verification.js` verification queue/detail/verify/reject (+ router used by Secretariat and Admin)
- `server/ext/registrations/my-registration.js` public endpoints (`/api/my-registration/...`)
- `admin/payverify.js` shared verification screen (Secretariat + Admin)
- `public/receipt-view.js`, `public/registration-receipt.html`, `public/registration-receipt.js`
- `public/check-registration.html`, `public/check-registration.js`
- `scripts/test-payment-verification.js`
- `docs/PAYMENT_VERIFICATION_GUIDE.md`

## Modified files
| File | Change |
|---|---|
| `server/ext/guard.js` | migration-003 readiness check (new features say "not set up yet" until applied) |
| `server/ext/index.js` | mounts the new public/admin/Secretariat routes; purges old lookup attempts |
| `server/ext/audit.js` | in-transaction audit helper |
| `server/ext/util.js` | phone-number normalisation |
| `server/ext/payments/service.js` | `settle()` split into `settle()` + `settleTx()` (no behaviour change); optional per-kind receipt-number hook |
| `server/ext/payments/settings.js`, `routes.js`, `providers/manual.js` | account name / number / network settings; legacy admin "mark as received" records who confirmed |
| `server/ext/registrations/service.js` | receipt created with each registration; result carries receipt link and payment details; paid programme needs a phone question to publish |
| `server/ext/registrations/routes.js` | registration detail shows transaction reference, reviewer, participant receipt link |
| `server/ext/secretariat/auth.js` | new permission `payment_verification` |
| `admin/extras.js`, `admin/regmanage.js`, `admin/index.html` | account-detail settings fields; Payment verification tab; review button |
| `secretariat/sec.js`, `secretariat/index.html` | Payment verification page (permission-gated) |
| `public/register.js`, `register.html`, `regform.css` | payment details + transaction reference step; receipt link for free registrations; styles |
| `public/payment-status.js`, `wod-menu-groups.js`, `register-directory.html` | receipt link; "Check My Registration" in the menu and directory |
| `package.json`, `README.md`, `.env.example` | `test:payments` script; pointers; optional `PUBLIC_CHECK_LIMIT` |
