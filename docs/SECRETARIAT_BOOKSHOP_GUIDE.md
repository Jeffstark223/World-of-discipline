# Secretariat Portal, Registrations & Bookshop: install, use and roll back

This extends the live WOD website. **Nothing here changes your existing pages, admin tabs, accounts or data.**
Read Part 1 first: it protects what you already have.

> **Golden rules**
> 1. Back up first (Part 1). 2. Test on a **separate test project** before the live site (Part 3). 3. Deploy to the live site only after the test passes (Part 4). 4. Everything can be undone (Part 8).

---

## What was added

| New thing | Where | Who uses it |
|---|---|---|
| **Secretariat workspace** (own login, 11 modules) | `/secretariat/` | Secretariat Lead + staff (NOT administrators) |
| **Registrations** (programmes + form builder + public pages) | Secretariat → *Registrations*, and the new admin tab **Registrations**; public pages at `/register/<programme>` | Secretariat, administrators, the public |
| **Bookshop** | public `/bookshop.html`; admin tab **Bookshop** | The public, administrators |
| **Payments** (provider-independent) | admin → Bookshop → *Delivery & payments* | Administrators |

The admin dashboard gets **exactly two** new tabs (*Registrations*, *Bookshop*). There is **no** Secretariat tab in the admin dashboard.

---

## Part 1: Protect your existing website (do this first)

### 1.1 Keep a copy of the working code
Your current live code is already safe in GitHub. Mark it so you can always return to it. In Terminal, inside your project folder:
```
git tag backup-before-secretariat
git push origin backup-before-secretariat
```
(That puts a permanent label on exactly what is live now.)

### 1.2 Back up your database
You must do **both**:
1. **Admin dashboard → Settings → Data and storage → Download data backup.** Save the `.json` file somewhere safe (it contains messages and password hashes: keep it private).
2. On your computer, with your `.env` filled in (see the deployment guide): `npm run backup`. This writes a file into the `backups/` folder.

Optional, extra safe (needs PostgreSQL tools installed): `pg_dump "YOUR_DATABASE_URL" -Fc -f wod-full-backup.dump`.

> Supabase's free plan has **no automatic database backups**, so these manual ones matter. Uploaded files already live in Supabase Storage and are not touched.

### 1.3 What the new database step does, and does not do
* The migration (`supabase/migrations/002_…sql`) **only creates new tables**. It does not alter, rename, delete or read your 15 existing tables.
* The only thing it writes to an existing table is **one marker row** in `meta` (`migration_002`).
* It is **safe to run twice**, and it has a matching **rollback** file that removes only what it created.
* **If you deploy the new code before running the migration, your current site keeps working.** Only the new pages say "not set up yet". (This was tested.)

---

## Part 2: Files in this package and where they go

Copy these into the **same folders** of your existing project, replacing the files that exist. (The list of new vs. modified files is in `FILES_CHANGED.md`.)

**Modified existing files (small, additive edits):** `package.json`, `render.yaml`, `.env.example`, `server/server.js`, `server/config.js`, `server/init.js`, `server/storage.js`, `server/uploads.js`, `server/middleware.js`, `server/tables.js`, `server/export.js`, `server/routes/site.js`, `public/cms.js`, `admin/admin.js`, `admin/pages.js`, `admin/index.html`, `scripts/setup.js`, `scripts/backup.js`, `scripts/restore.js`, `scripts/lib/importer.js`, `scripts/smoke-test.js`.

**New:** everything else (`server/ext/…`, `supabase/migrations/…`, `secretariat/…`, `admin/extras.js`, `admin/regmanage.js`, `public/register.html` and the other new public pages, new scripts, docs).

No new npm packages were added.

---

## Part 3: Test it safely, away from the live site

Use a **separate, throw-away Supabase project** (free) so your real data is never involved.
1. Create a second Supabase project called `wod-test` (same steps as the original deployment guide, Part 2: new project, run `supabase/schema.sql`).
2. On your computer, create `.env` from `.env.example` and fill it with the **test** project's `DATABASE_URL`, `SUPABASE_URL` and secret key. Add `PAYMENT_TEST_MODE=true`.
3. In Terminal: `npm install` → `npm run setup` → `npm run migrate` → `npm run create-admin` → `npm run create-secretariat` → `npm start`.
4. Open http://localhost:3000. Try the checklist in Part 7. The fake **test payment** page only exists on your computer (it is impossible to enable on Render).
5. Automated check (optional, needs a local PostgreSQL): `npm test` (existing features) and `npm run test:extension` (new features).

---

## Part 4: Deploy to the live website

1. **Back up** (Part 1) if you have not done so today.
2. **Push the new code:** `git add -A`, `git commit -m "Add Secretariat, Registrations and Bookshop"`, `git push`. Render redeploys. The website and admin keep working exactly as before; the new areas say "not set up yet".
3. **Apply the migration.** Supabase dashboard → **SQL Editor → New query** → paste the whole of `supabase/migrations/002_secretariat_registrations_bookshop.sql` → **Run**. Expected: *Success. No rows returned.* (Alternative: `npm run migrate` on your computer with the live `.env`.)
4. Check the Render log (or restart the service): it now says `Extension: Secretariat / Registrations / Bookshop ready`.
5. **Create the first Secretariat account** (Part 5). The first time the Secretariat uploads a document, a **private** storage bucket `wod-private` is created automatically.
6. Test on the live site using the checklist in Part 7 (use a clearly-labelled test programme and delete/unpublish it afterwards).

**New environment variables** (all optional): `SECRETARIAT_SETUP_TOKEN` (only for first-time Lead setup), `SUPABASE_PRIVATE_BUCKET`, `MAX_DOC_MB`, `PUBLIC_BASE_URL`, `PUBLIC_SUBMIT_LIMIT`, `PUBLIC_LOOKUP_LIMIT`. See `.env.example`. **Do not set `PAYMENT_TEST_MODE` on Render.** Existing variables are unchanged.

---

## Part 5: Creating the first Secretariat account (securely)

There is **no default password anywhere.** Choose one method:

**A. In the browser (easiest).** In Render → Environment add `SECRETARIAT_SETUP_TOKEN` (any secret code you invent; if you leave it out, the existing `SETUP_TOKEN` is used). After it redeploys, open `https://YOUR-SITE.onrender.com/secretariat/`. You are taken to the setup page: enter **Min. Vycentia's** name, email, a strong password and the setup code. This page closes forever once the Lead exists. Then **delete the setup code** from Render.

**B. From your computer.** `npm run create-secretariat` (asks for name, email and a hidden password).

The Lead then opens **Team & Access** and adds each staff member, ticking exactly which areas they may use:
`Documents, Minutes, Meetings, Membership, Membership private details, Attendance, Communications, Registrations, Decisions, Archives, Platforms, Confidential records`.

* **Staff cannot delete records** (they archive/close instead). Only the Lead deletes, reopens finalised minutes, and reads the audit log.
* **Confidential** documents, minutes and communications are invisible (not even "access denied") to anyone without the *Confidential* permission. Their files are kept in a **private** bucket and downloaded only through the server after a permission check.
* **Membership phone/email/address/birth date/notes** are hidden from staff without *Membership private details*.
* Forgot the Lead password? `npm run reset-secretariat-password -- --email you@example.com`.

---

## Part 6: Using the new features

### Registrations (Secretariat or administrator)
1. **Registrations → Create Registration.** Enter programme name, type (free text: "Discipleship programme", "Camp meeting", "Masterclass"…), description, poster, opening/closing dates, programme date, venue, confirmation message, and **Free** or **Paid** (GHS fee).
2. The **form builder** opens with three starter questions (name, phone, email); rename or delete them freely. **Add question** supports: short answer, long answer, email, phone, number, multiple choice, checkboxes, dropdown, date. Mark required/optional, reorder with ▲▼, edit, delete. The **live preview** shows the exact public form.
3. **Publish.** The public page `/register/<programme-name>` exists immediately; **Copy link** to share it. Draft/Unpublished programmes have no public page. **Close** shows "registration is closed". Opening/closing dates are enforced automatically.
4. **Participants** tab: search, filter by programme/status/payment, open a person to see every answer and their payments, cancel/reinstate, add notes, **Export CSV** (opens in Excel). **Overview** tab: totals and money received (verified payments only).
5. **Patria:** to create it as a starting point run `npm run create-patria` (a *draft* discipleship programme with no invented dates/fee), or simply create it yourself in step 1. Future programmes (camp meetings, conference, masterclasses) are created the same way: no code.

**Changing payment settings after people registered:** the system shows exactly how many registered/paid/awaiting and asks you to confirm. It affects **new** registrations only. Existing registrations keep the fee they signed up under and recorded payments are never rewritten. A question that already has answers is **archived** (answers kept) rather than deleted, and its answer type is locked. A programme with registrations cannot be deleted (unpublish/close it).

### Bookshop (administrators: admin dashboard → **Bookshop**)
* **Books:** add title, author, description, cover, price (GHS), opening stock, published yes/no. **Stock** button: add/remove copies with a reason (every change is kept in the history).
* **Delivery & payments tab:** switch on *Collection* and/or *Delivery* (and set the delivery fee) **yourselves**. Nothing is assumed: until at least one is on, customers cannot order.
* **Orders:** search/filter, open an order for customer details, items, payments; move it Processing → Ready → Completed; cancel an unpaid order (releases its books); **Refund** a paid order (puts books back in stock; *you must return the money yourselves*). **Sales & stock:** revenue, units sold, per-book sold/remaining; **Export** orders and sales to CSV.
* **Stock safety:** a customer's checkout *reserves* copies (held for a time you set); stock is only *deducted* after payment is verified; unpaid reservations expire; two people can never take the last copy (tested with 10 simultaneous buyers for 3 copies).
* The public **Bookshop** link appears in the website menu automatically once one book is published.

---

## Part 7: Testing checklist

**Existing website (must still work):** [ ] all pages load; [ ] mobile menu; [ ] Leadership hero; [ ] admin login; [ ] every existing admin tab (Sermons, Events, Ministries, Leadership, Homepage, Gallery, Messages, Giving, Admins, Settings, Activity); [ ] a contact form message arrives; [ ] your earlier content is still there.
**Secretariat:** [ ] `/secretariat/` login works and shows **no** admin tabs; [ ] an admin login does **not** open it (and vice-versa); [ ] a staff account sees only its permitted pages; [ ] a confidential document is invisible to staff without that permission; [ ] create a document, attach a PDF, download it; [ ] minutes: write, finalise, (staff cannot edit), Lead reopens; [ ] attendance, action points, archives work.
**Registrations:** [ ] create a programme, add one question of each type, reorder, preview; [ ] publish; open the link on a **phone**; [ ] a free registration shows your confirmation message; [ ] it appears in Participants (Secretariat **and** admin); [ ] export CSV opens in Excel; [ ] close it, the page says closed.
**Bookshop:** [ ] add a book (with a cover), publish; [ ] it shows in the shop and the menu; [ ] cart +/-; [ ] checkout is blocked until delivery/collection is configured; [ ] a **test** order (local test mode) → payment confirmed → receipt; [ ] stock went down only after payment.
**Security:** [ ] `/secretariat/` and `/admin/` show nothing without login; [ ] the page source never contains any key or secret.

---

## Part 8: Rolling back

| Situation | What to do |
|---|---|
| New pages misbehave but you want the old site back **now** | Render → **Manual Deploy → Deploy a specific commit** and choose the commit labelled `backup-before-secretariat` (or `git revert` the change and push). Your database is untouched; the new tables simply sit unused. |
| Remove the new database tables too | Supabase SQL Editor → run `002_secretariat_registrations_bookshop_DOWN.sql`. **This permanently deletes everything entered in the new areas** (export what you need first). Your original 15 tables are not touched. |
| Something went wrong with the old data | Restore from your backup: `npm run restore -- backups/yourfile.json --replace` (it refuses to overwrite by accident, and refuses to restore an old backup over newer registrations/orders). |

---

## Part 9: Payments: what is and is NOT live

**No real payment provider is connected.** WOD has not yet given its bank / Mobile Money / card gateway details, and nothing here pretends otherwise. What exists:

* The **payment framework**: transactions for registrations and for the Bookshop kept **separately**, status tracking (pending / successful / failed / cancelled / refunded), receipts, a webhook receiver (signature-checked, processes each event once), duplicate protection, and strict **server-side verification of amount, currency and reference**. A browser "success" message is never trusted.
* A **provider adapter** slot. Connecting WOD's chosen provider later means adding **one file** (`server/ext/payments/providers/<name>.js`, copied from `_template.js`) using that provider's official documentation, setting its secret keys as Render environment variables, and registering it. No change to the Bookshop or Registration code. Use the provider's **sandbox** first.
* **Until then**, payments are **OFF**: free registrations work; paid programmes and Bookshop checkout politely say online payment is not available yet. Optionally administrators can switch on the built-in **Manual confirmation** method (customers pay outside the site, e.g. by Mobile Money to a number WOD publishes, and an administrator marks each payment received; it is audited). This is **not** an online gateway.
* Payment settings never hold secrets; the page only shows whether each required variable is set.

**Still needed from WOD to go live with online payments:** the chosen provider (bank / Mobile Money / card gateway) and its sandbox + live credentials; the settlement account details; the provider's webhook/verification documentation; and the delivery/collection policy and fee for the Bookshop.

**Permissions note:** the existing system has one kind of administrator, so every administrator can open Bookshop, Registrations and Payment settings. Secretariat staff cannot reach payments, and only administrators can confirm or waive payments.
