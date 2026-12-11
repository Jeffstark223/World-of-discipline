# Manual payment verification, receipts and "Check My Registration"

This update extends the existing Registrations system. It adds no accounts or passwords for participants, no payment API, and no email/WhatsApp/SMS. It is the **temporary manual arrangement**; see "Future payment API" at the end.

## How it works

**Paid programme**
1. The participant fills in the normal registration form and submits.
2. The page shows the church's payment details (account name, number, bank/Mobile Money network and instructions, all from Payment settings) and asks for the **transaction reference** from their payment SMS or receipt.
3. The registration is saved immediately with a unique reference (`WOD-XXXXXXXX`) and a **receipt** (`WOD-R-000123`) showing **AWAITING PAYMENT VERIFICATION**. Entering a reference never confirms anything.
4. Authorised Secretariat staff (or an administrator) open **Payment verification**, check the church's actual account for that amount and reference, and mark the payment **Verified** or **Rejected** (a rejection needs a reason, which the participant sees).
5. Verified: the registration is confirmed and the receipt shows **PAYMENT CONFIRMED – REGISTRATION SUCCESSFUL**. Rejected: the receipt shows **PAYMENT NEEDS ATTENTION** with the reason, and the participant can submit a corrected reference (a new attempt; the rejected one stays in the history).

**Free programme**: unchanged. Confirmed immediately, no payment details, no reference requested, receipt shows **REGISTRATION CONFIRMED – NO PAYMENT REQUIRED**.

**Finding a receipt later**: the receipt page has a private link (keep it), or on the website choose **More → Check My Registration** and enter the registration reference and the phone number used. Phone formats are matched (`0244123456`, `+233 244 123 456`).

## Who can do what

| Action | Who |
|---|---|
| Set account details / instructions | Administrators (Admin → Bookshop → *Delivery & payments* → Payments) |
| Verify or reject a payment | Secretariat staff given **Verify registration payments**, the Secretariat Lead, and administrators |
| See the verification queue | Same people |
| Cancel / reinstate a registration, edit notes | Unchanged (Secretariat with *Registrations*, administrators) |
| Waive a payment | Unchanged (administrators only) |

Existing Secretariat staff do **not** receive the new permission automatically. The Lead grants it under **Team & Access**.

Every submission, verification and rejection is written to the audit trail (Secretariat → Audit log for the Lead; also in each payment's review screen). Verifications and their audit entries are saved together in one database transaction.

## Applying it safely (live Render + Supabase)

The code is safe to deploy **before** the migration: until migration 003 is applied, registration and payments behave exactly as before and only the new features reply "not set up yet". Nothing existing is rerun or reset.

1. Back up: `npm run backup` (or Supabase backup).
2. Deploy the code (git push → Render).
3. Apply the new migration once, either way:
   - Supabase → SQL Editor → paste `supabase/migrations/003_manual_payment_verification.sql` → Run, or
   - `npm run migrate` (applies only migrations not yet applied; 002 is already recorded and is skipped).
4. Admin → Bookshop → *Delivery & payments*: choose provider **Manual confirmation**, switch payments **ON**, and fill in the instructions, bank/network, account name and account number. Save.
5. Secretariat Lead → **Team & Access**: tick **Verify registration payments** for the people who should verify.
6. Each **paid** programme needs a Phone number question (the default form has one) so participants can use Check My Registration. Publishing a paid programme without it is refused.

What migration 003 does: adds empty columns to `reg_registrations` and `registration_payments`, one small table (`reg_lookup_attempts`), and three setting keys. It rewrites no existing row. Registrations made before the update get their receipt the first time it is needed, and a registration that already had a paid receipt keeps that receipt number.

Rollback: `supabase/migrations/003_manual_payment_verification_DOWN.sql` (read its warning: it deletes receipt numbers/links and submitted transaction references, not registrations).

## Protection of Check My Registration

- Needs the reference **and** the phone, checked on the server. "No such reference" and "wrong phone" give an identical answer, so references cannot be discovered.
- Failed attempts are counted in the database: 6 wrong tries on one reference, or 10 from one connection, in 15 minutes blocks further tries for ~15 minutes (even with a correct phone). A general limit of 30 requests / 15 min per connection also applies (`PUBLIC_CHECK_LIMIT`).
- Only a hash of the typed reference is stored for failed attempts. Records are purged after a day.
- Trade-off: someone could deliberately fail 6 times against a known reference to block its owner for 15 minutes. The owner can still use their private receipt link.

## Tests

`npm run test:payments` (new, 99 checks on a real PostgreSQL in throw-away schemas), plus the existing `npm test` and `npm run test:extension`.

## Known limits

- "Download" saves a self-contained **HTML** copy of the receipt (works offline); "Print" lets the browser save a **PDF**. No PDF library was added.
- A verified payment cannot be reversed in the website (use refund/waive procedures outside it, or a database correction).
- Matching a payment to the bank statement is done by a person. The website cannot see the church's account.

## Future payment API

Receipts, registration references, Check My Registration and the verification queue read only the registration/payment records, not a provider. When WOD gets a bank/payment API, add one provider file as described in `server/ext/payments/providers/_template.js` and register it. Payments made through it are confirmed by the existing server-side `settle()` path (amount and currency checked); each registration keeps its single receipt number and the same pages keep working. The manual transaction-reference step only appears for the manual provider.
