# WOD Digital Bookshop — installation and operation

This update changes the Bookshop from physical delivery/collection orders to digital books for protected online reading.

## What changed

- Admins create a book record, upload the actual PDF, then publish the book.
- Book PDFs are stored in the existing private Supabase Storage bucket (`wod-private`). They are not stored in the public media bucket and their storage keys are never returned to browsers.
- The public Bookshop lists only published books that have a PDF uploaded.
- Checkout collects the customer's name and phone number. There are no delivery addresses, collection choices, delivery fees or physical stock requirements.
- The Bookshop uses the existing payment provider settings. With Manual confirmation selected, the customer sees the church account details and instructions. An administrator checks the church account and marks the Bookshop payment as received under Admin → Bookshop → Orders.
- A unique 24-character access/recovery code is generated only after the payment is verified. It appears on the payment receipt and status page, not by email.
- Customers enter the code at `/read-book.html` to read the book online or recover access on another device.
- Refunding a digital purchase revokes its access code.
- Existing physical-order records are retained for history; new checkouts use `digital` fulfilment.
- Visible navigation and Admin labels use “Governors”; the `/leadership` URL and CMS identifiers remain unchanged.

## Install safely

1. Keep the existing `.env` file private. Never include it in a ZIP or commit it to Git.
2. In Render → `wod-cms` → Environment, add `WOD_BOOK_CODE_SECRET` with a strong random value. Generate one locally with:

   ```bash
   openssl rand -hex 32
   ```

   Keep this value stable. It encrypts the recoverable access codes shown on receipts. Do not rotate it after customers have received book codes unless you first implement a key-rotation process.
3. Apply `supabase/migrations/004_digital_bookshop.sql` to the existing WOD Supabase project using SQL Editor. Run this migration once. It is additive; it does not delete existing books, orders, payments or registrations. Do not run a `_DOWN.sql` file.
4. Deploy the code update to the existing Render service `wod-cms`.
5. In Admin → Bookshop → Books:
   - Add the book details and save it as unpublished.
   - Use the row's **Upload PDF** action to upload the complete PDF.
   - Edit the book and enable **Published**.
6. In Admin → Bookshop → Payments, confirm the existing Manual confirmation settings are enabled and the church's payment details are correct. These payment settings are shared with paid programme registrations.

## How purchases work

1. Customer chooses a digital book and enters their name and phone number.
2. The website creates a pending Bookshop order and displays the configured payment instructions/account details.
3. Customer pays the church outside the website.
4. An administrator checks the actual church account and selects **Mark as received** on the order in Admin → Bookshop → Orders.
5. The server records the payment, generates the access/recovery code and adds it to the customer's receipt.
6. Customer uses the code at `/read-book.html` to read the book.

Bookshop payments remain in the Bookshop payment records. Registration payments remain in their separate registration payment records and continue using the Secretariat/Admin verification workflow.

## Reader security note

Database backups include the encrypted access-code records, but they do not copy PDF files out of Supabase Storage. Keep the private `wod-private` bucket and the same `WOD_BOOK_CODE_SECRET` when restoring a backup.

The original PDF is kept in private storage and is served only after the submitted code is validated. The reader page does not show a public PDF URL or a download button. However, no browser-based PDF reader can completely prevent screenshots, screen recording, copying or a technically knowledgeable user saving content delivered to their device. Do not advertise this as DRM or copy-proof protection.

## Migration and deployment order

Apply migration 004 before deploying this code. If the code is deployed first, the Bookshop API returns a clear “migration 004 has not been applied” response; the rest of the website and registration system remain separate.

## Verification checklist

- Admin can upload a valid PDF; non-PDF files are rejected.
- Uploaded PDFs are stored privately; public catalogue responses contain no storage key.
- A book cannot be published before its PDF is uploaded.
- Public catalogue excludes unpublished books and books without PDFs.
- Checkout works with no delivery/collection settings.
- Manual payment instructions and church account details appear to the customer.
- No access code is issued before payment confirmation.
- After manual confirmation, the receipt displays the access code.
- A valid code opens the PDF; an invalid code does not.
- Refunding the order revokes the code.
- Existing registration flows and payment-verification routes continue working.
- Public and Admin navigation display “Governors” while `/leadership` continues to work.
