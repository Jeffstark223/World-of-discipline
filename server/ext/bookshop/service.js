'use strict';
/**
 * BOOKSHOP: inventory + orders.
 *
 * Stock model (all in the `books` table):
 *   stock_quantity     copies physically owned
 *   reserved_quantity  copies held for orders that are waiting for payment
 *   available          = stock - reserved   (what the public sees and can buy)
 * - Checkout RESERVES copies atomically (rows locked in a fixed order, so simultaneous customers can never take the same
 *   last copy, and a database constraint forbids reserved > stock as a final safety net).
 * - Stock is only DEDUCTED after the payment is verified. Unpaid reservations expire and are released.
 * - Cancelling / refunding restores stock according to the order's real stock_state, so nothing is double counted.
 * Prices always come from the database at checkout; the browser's cart is never trusted.
 */
const db = require('../../db');
const crypto = require('crypto');
const { config } = require('../../config');
const storage = require('../../storage');
const { HttpError, validate, cleanStr, toId } = require('../../lib');
const { toMinor, randomCode, token, PHONE_RE, intIn } = require('../util');
const pay = require('../payments/service');
const guard = require('../guard');

/* ------------------------------ settings ------------------------------ */
async function getShopSettings() {
  const rows = await db.all('SELECT key, value FROM bookshop_settings');
  const s = Object.fromEntries(rows.map((r) => [r.key, r.value]));
  return {
    collection_enabled: s.collection_enabled === '1', collection_note: s.collection_note || '',
    delivery_enabled: s.delivery_enabled === '1', delivery_note: s.delivery_note || '',
    delivery_fee_minor: parseInt(s.delivery_fee_minor, 10) || 0, reservation_minutes: parseInt(s.reservation_minutes, 10) || 30,
  };
}
async function saveShopSettings(b) {
  const out = {};
  const flag = (k) => { if (k in b) out[k] = (b[k] === true || b[k] === 1 || b[k] === '1' || b[k] === 'true') ? '1' : '0'; };
  flag('collection_enabled'); flag('delivery_enabled');
  if ('collection_note' in b) out.collection_note = String(b.collection_note || '').slice(0, 500).trim();
  if ('delivery_note' in b) out.delivery_note = String(b.delivery_note || '').slice(0, 500).trim();
  if ('delivery_fee' in b) {
    const m = String(b.delivery_fee).trim() === '' ? 0 : toMinor(b.delivery_fee, { allowZero: true });
    if (m === null) throw new HttpError(400, 'Enter the delivery fee in GHS (for example 15 or 15.50), or leave it as 0.', { delivery_fee: 'Enter a valid amount' });
    out.delivery_fee_minor = String(m);
  }
  if ('reservation_minutes' in b) {
    const n = intIn(b.reservation_minutes, 5, 1440);
    if (n === null) throw new HttpError(400, 'The reservation time must be between 5 and 1440 minutes.', { reservation_minutes: 'Enter 5 to 1440' });
    out.reservation_minutes = String(n);
  }
  await db.tx(async (t) => {
    for (const [k, v] of Object.entries(out)) await t.run(`INSERT INTO bookshop_settings (key, value, updated_at) VALUES ($1,$2,now()) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`, [k, v]);
  });
  return Object.keys(out);
}

/* ------------------------------ books (admin) ------------------------------ */
const bookSpec = {
  title: { type: 'text', max: 200, required: true },
  author: { type: 'text', max: 120 },
  description: { type: 'long', max: 5000 },
  category: { type: 'text', max: 60 },
  isbn: { type: 'text', max: 30 },
  cover_url: { type: 'url', label: 'Cover image' },
  is_published: { type: 'bool' },
};
function cleanBook(body, { partial }) {
  const v = validate(bookSpec, body, { partial });
  if (!partial || 'price' in body || 'price_minor' in body) {
    const raw = 'price' in body ? body.price : Number(body.price_minor) / 100;
    const m = toMinor(raw);
    if (m === null) throw new HttpError(400, 'Enter the price in GHS (for example 45 or 45.50). It must be more than zero.', { price: 'Enter a price greater than zero' });
    v.price_minor = m;
  }
  return v;
}

async function createBook(body, actor) {
  const v = cleanBook(body, { partial: false });
  if (v.is_published) throw new HttpError(400, 'Upload the book PDF first, then publish the book.');
  const stock = body.stock_quantity === undefined || body.stock_quantity === '' ? 0 : intIn(Number(body.stock_quantity), 0, 1000000);
  if (stock === null) throw new HttpError(400, 'Stock must be a whole number (0 or more).', { stock_quantity: 'Enter a whole number' });
  return db.tx(async (t) => {
    const b = await t.get(`INSERT INTO books (title, author, description, category, isbn, price_minor, cover_url, stock_quantity, is_published, created_by)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING *`,
    [v.title, v.author, v.description, v.category, v.isbn, v.price_minor, v.cover_url, stock, v.is_published ? 1 : 0, actor.id || null]);
    if (stock > 0) await t.run(`INSERT INTO book_stock_movements (book_id, delta, reason, note, actor_name) VALUES ($1,$2,'initial','Opening stock',$3)`, [b.id, stock, actor.name || '']);
    return b;
  });
}
async function updateBook(id, body) {
  const cur = await db.get('SELECT * FROM books WHERE id = $1 AND deleted_at IS NULL', [id]);
  if (!cur) throw new HttpError(404, 'Book not found.');
  const v = cleanBook(body, { partial: true });
  if (v.is_published && !cur.pdf_storage_key) throw new HttpError(400, 'Upload the book PDF before publishing it.', { is_published: 'Upload the PDF first' });
  if ('is_published' in v) v.is_published = v.is_published ? 1 : 0;
  const keys = Object.keys(v);
  if (!keys.length) return cur;
  return db.get(`UPDATE books SET ${keys.map((k, i) => `${k} = $${i + 1}`).join(', ')}, updated_at = now() WHERE id = $${keys.length + 1} RETURNING *`, [...keys.map((k) => v[k]), id]);
}
/** Stock changes are always a recorded movement (history), never a silent overwrite. */
async function adjustStock(id, body, actor) {
  const delta = Number(body && body.delta);
  if (!Number.isInteger(delta) || delta === 0 || Math.abs(delta) > 1000000) throw new HttpError(400, 'Enter how many copies to add (or a negative number to remove).', { delta: 'Enter a whole number, not zero' });
  const reason = body.reason === 'restock' ? 'restock' : 'adjustment';
  return db.tx(async (t) => {
    const b = await t.get('SELECT * FROM books WHERE id = $1 AND deleted_at IS NULL FOR UPDATE', [id]);
    if (!b) throw new HttpError(404, 'Book not found.');
    if (b.stock_quantity + delta < b.reserved_quantity) throw new HttpError(409, `Stock cannot go below ${b.reserved_quantity}: ${b.reserved_quantity} copies are held for orders awaiting payment.`, { delta: 'Too low' });
    const row = await t.get('UPDATE books SET stock_quantity = stock_quantity + $1, updated_at = now() WHERE id = $2 RETURNING *', [delta, id]);
    await t.run('INSERT INTO book_stock_movements (book_id, delta, reason, note, actor_name) VALUES ($1,$2,$3,$4,$5)', [id, delta, reason, cleanStr(body.note, 200), actor.name || '']);
    return row;
  });
}
/** A book with order history is hidden and kept (so sales records stay intact); a never-ordered book is removed. */
async function removeBook(id) {
  const b = await db.get('SELECT * FROM books WHERE id = $1 AND deleted_at IS NULL', [id]);
  if (!b) throw new HttpError(404, 'Book not found.');
  const used = (await db.get('SELECT COUNT(*)::int AS c FROM book_order_items WHERE book_id = $1', [id])).c;
  if (used > 0) {
    if (b.reserved_quantity > 0) throw new HttpError(409, `${b.reserved_quantity} copies are held for orders awaiting payment. Try again after those orders are paid or expire.`);
    await db.run('UPDATE books SET deleted_at = now(), is_published = 0, updated_at = now() WHERE id = $1', [id]);
    return { book: b, kept: true };
  }
  await db.run('DELETE FROM books WHERE id = $1', [id]);
  if (b.pdf_storage_key) await storage.removePrivate(b.pdf_storage_key);
  return { book: b, kept: false };
}

/* ------------------------------ public catalogue ------------------------------ */
const publicBook = (b) => ({ id: b.id, title: b.title, author: b.author, description: b.description, category: b.category, isbn: b.isbn,
  price_minor: b.price_minor, cover_url: b.cover_url, available: 99, digital: true });

function codeKey() {
  const secret = String(config.bookCodeSecret || '').trim();
  if (!secret) {
    const error = new Error('WOD_BOOK_CODE_SECRET is required to protect digital-book access codes.');
    error.code = 'WOD_CONFIG';
    throw error;
  }
  // Keep the existing SHA-256 -> AES-256-GCM key derivation and ciphertext format.
  return crypto.createHash('sha256').update(secret, 'utf8').digest();
}
function encryptCode(value) { const iv = crypto.randomBytes(12); const c = crypto.createCipheriv('aes-256-gcm', codeKey(), iv); const data = Buffer.concat([c.update(value, 'utf8'), c.final()]); return [iv.toString('base64'), c.getAuthTag().toString('base64'), data.toString('base64')].join('.'); }
function decryptCode(value) { const [iv, tag, data] = String(value).split('.'); const d = crypto.createDecipheriv('aes-256-gcm', codeKey(), Buffer.from(iv, 'base64')); d.setAuthTag(Buffer.from(tag, 'base64')); return Buffer.concat([d.update(Buffer.from(data, 'base64')), d.final()]).toString('utf8'); }
function hashCode(value) { return crypto.createHash('sha256').update(String(value).trim().toUpperCase()).digest('hex'); }

async function priceLines(items, { lock = false, t = db } = {}) {
  if (!Array.isArray(items) || !items.length || items.length > 50) throw new HttpError(400, 'Your cart is empty.');
  const merged = new Map();
  for (const it of items) {
    const id = toId(it && it.book_id); const q = intIn(Number(it && it.quantity), 1, 99);
    if (!id || !q) throw new HttpError(400, 'One of the items in your cart is not valid.');
    merged.set(id, (merged.get(id) || 0) + q);
  }
  const ids = [...merged.keys()].sort((a, b) => a - b); // fixed order: two simultaneous checkouts can never deadlock
  const books = await t.all(`SELECT * FROM books WHERE id = ANY($1::int[]) AND is_published = 1 AND deleted_at IS NULL ORDER BY id ${lock ? 'FOR UPDATE' : ''}`, [ids]);
  const byId = new Map(books.map((b) => [b.id, b]));
  const lines = []; const problems = [];
  for (const id of ids) {
    const b = byId.get(id); const q = merged.get(id);
    if (!b) { problems.push({ book_id: id, problem: 'no_longer_available', message: 'This book is no longer available.' }); continue; }
    if (!b.pdf_storage_key) { problems.push({ book_id: id, title: b.title, problem: 'book_file_missing', message: `"${b.title}" is not available for digital reading yet.` }); continue; }
    if (q !== 1) problems.push({ book_id: id, title: b.title, problem: 'digital_quantity', message: `Only one digital copy of "${b.title}" can be purchased per order.` });
    const available = 99;
    lines.push({ book_id: id, title: b.title, unit_price_minor: b.price_minor, quantity: 1, line_minor: b.price_minor, cover_url: b.cover_url, available });
  }
  return { lines, problems };
}

async function validateCart(items) {
  const { lines, problems } = await priceLines(items);
  const subtotal = lines.reduce((s, l) => s + l.line_minor, 0);
  return { lines, problems, subtotal_minor: subtotal };
}

/* ------------------------------ checkout ------------------------------ */
async function releaseReservation(t, order) {
  const items = await t.all('SELECT book_id, quantity FROM book_order_items WHERE order_id = $1 ORDER BY book_id', [order.id]);
  if (order.fulfilment !== 'digital') for (const it of items) await t.run('UPDATE books SET reserved_quantity = GREATEST(reserved_quantity - $1, 0), updated_at = now() WHERE id = $2', [it.quantity, it.book_id]);
}
/** Re-take stock for an order that had been released. Returns false if the books are no longer available. */
async function reacquire(t, order, { deduct }) {
  const items = await t.all('SELECT book_id, title, quantity FROM book_order_items WHERE order_id = $1 ORDER BY book_id', [order.id]);
  const books = await t.all('SELECT * FROM books WHERE id = ANY($1::int[]) ORDER BY id FOR UPDATE', [items.map((i) => i.book_id)]);
  const by = new Map(books.map((b) => [b.id, b]));
  for (const it of items) { const b = by.get(it.book_id); if (!b || b.deleted_at || b.stock_quantity - b.reserved_quantity < it.quantity) return false; }
  for (const it of items) {
    if (deduct) {
      await t.run('UPDATE books SET stock_quantity = stock_quantity - $1, updated_at = now() WHERE id = $2', [it.quantity, it.book_id]);
      await t.run(`INSERT INTO book_stock_movements (book_id, delta, reason, order_id, note) VALUES ($1,$2,'sale',$3,'Order paid after its reservation had expired')`, [it.book_id, -it.quantity, order.id]);
    } else await t.run('UPDATE books SET reserved_quantity = reserved_quantity + $1, updated_at = now() WHERE id = $2', [it.quantity, it.book_id]);
  }
  return true;
}

async function checkout(body, { baseUrl }) {
  body = body || {};
  const { provider, settings: pset } = await pay.activeProvider();
  if (!provider) throw new HttpError(503, 'Digital book purchases are temporarily unavailable because payment setup is incomplete. Please check back soon.');
  const v = validate({ customer_name: { type: 'text', max: 120, required: true, label: 'Full name' }, email: { type: 'email', label: 'Email' } }, body);
  const errors = {};
  if (v.customer_name.length < 2) errors.customer_name = 'Enter your full name';
  const phone = cleanStr(body.phone, 25);
  if (!PHONE_RE.test(phone)) errors.phone = 'Enter a valid phone number';
  if (Object.keys(errors).length) throw new HttpError(400, 'Please fix the highlighted fields.', errors);
  const holdMinutes = provider.reservationMinutes(pset) || 2880;
  const created = await db.tx(async (t) => {
    const { lines, problems } = await priceLines(body.items, { lock: true, t });
    if (problems.length) { const e = new HttpError(409, problems.map((p) => p.message).join(' '), {}); e.problems = problems; throw e; }
    const total = lines.reduce((sum, line) => sum + line.line_minor, 0);
    if (total <= 0) throw new HttpError(400, 'This order has no payable amount.');
    const order = await t.get(`INSERT INTO book_orders (reference, access_token, customer_name, phone, email, fulfilment, delivery_address, customer_note, subtotal_minor, delivery_fee_minor, total_minor, reservation_expires_at)
      VALUES ($1,$2,$3,$4,$5,'digital','', '',$6,0,$6, now() + ($7 || ' minutes')::interval) RETURNING *`,
      [`ORD-${randomCode(8)}`, token(), v.customer_name, phone, v.email, total, String(holdMinutes)]);
    for (const line of lines) await t.run('INSERT INTO book_order_items (order_id, book_id, title, unit_price_minor, quantity) VALUES ($1,$2,$3,$4,1)', [order.id, line.book_id, line.title, line.unit_price_minor]);
    const payment = await pay.createPayment('bookshop', t, { subjectId: order.id, amountMinor: total, providerId: provider.id });
    return { order, payment };
  });
  let init = null; let initError = false;
  try { init = await pay.initiate('bookshop', created.payment, { payer: { name: created.order.customer_name, email: created.order.email, phone: created.order.phone }, description: `Digital book purchase ${created.order.reference}`, baseUrl }); }
  catch { initError = true; }
  const statusUrl = `/payment-status.html?kind=bookshop&ref=${encodeURIComponent(created.payment.reference)}&t=${encodeURIComponent(created.payment.access_token)}`;
  return { reference: created.order.reference, total_minor: created.order.total_minor, status_url: statusUrl, payment_start_failed: initError,
    payment: init ? (init.action === 'redirect' ? { action: 'redirect', url: init.url } : { action: 'instructions', text: init.text, status_url: statusUrl }) : null };
}

/** Releases stock held by orders whose payment window has passed. Runs every minute and before each checkout. */
async function releaseExpired() {
  return db.tx(async (t) => {
    const due = await t.all(`SELECT * FROM book_orders WHERE status = 'pending_payment' AND stock_state = 'reserved' AND reservation_expires_at < now() ORDER BY id FOR UPDATE SKIP LOCKED LIMIT 100`);
    for (const o of due) {
      await releaseReservation(t, o);
      await t.run(`UPDATE book_orders SET status = 'expired', stock_state = 'released', payment_status = 'cancelled', updated_at = now() WHERE id = $1`, [o.id]);
    }
    return due.length;
  });
}

/* ------------------------------ orders (admin) ------------------------------ */
const ORDER_FLOW = ['paid', 'processing', 'ready', 'completed'];
async function orderAction(id, body, actor) {
  const action = String(body && body.action || '');
  return db.tx(async (t) => {
    const o = await t.get('SELECT * FROM book_orders WHERE id = $1 FOR UPDATE', [id]);
    if (!o) throw new HttpError(404, 'Order not found.');
    let row; let label;
    if (action === 'status') {
      const to = String(body.status || '');
      if (!ORDER_FLOW.includes(to) || to === 'paid') throw new HttpError(400, 'Choose Processing, Ready or Completed.');
      if (!ORDER_FLOW.includes(o.status) || o.stock_state !== 'deducted') throw new HttpError(409, 'Only a paid order can be moved through processing, ready and completed.');
      row = await t.get('UPDATE book_orders SET status = $1, updated_at = now() WHERE id = $2 RETURNING *', [to, id]); label = `Order marked ${to}`;
    } else if (action === 'cancel') {
      if (!['pending_payment', 'expired'].includes(o.status)) throw new HttpError(409, o.payment_status === 'paid' ? 'This order is already paid: use Refund instead.' : 'Only an unpaid order can be cancelled.');
      if (o.stock_state === 'reserved') await releaseReservation(t, o);
      await t.run(`UPDATE bookshop_payments SET status = 'cancelled', updated_at = now() WHERE order_id = $1 AND status = 'pending'`, [id]);
      row = await t.get(`UPDATE book_orders SET status = 'cancelled', stock_state = 'released', payment_status = 'cancelled', updated_at = now() WHERE id = $1 RETURNING *`, [id]); label = 'Order cancelled';
    } else if (action === 'refund') {
      if (o.payment_status !== 'paid') throw new HttpError(409, 'Only a paid order can be refunded.');
      if (o.stock_state === 'deducted' && o.fulfilment !== 'digital') {
        const items = await t.all('SELECT book_id, quantity FROM book_order_items WHERE order_id = $1 ORDER BY book_id', [id]);
        for (const it of items) {
          await t.run('UPDATE books SET stock_quantity = stock_quantity + $1, updated_at = now() WHERE id = $2', [it.quantity, it.book_id]);
          await t.run(`INSERT INTO book_stock_movements (book_id, delta, reason, order_id, note, actor_name) VALUES ($1,$2,'sale_reversed',$3,'Order refunded',$4)`, [it.book_id, it.quantity, id, actor.name || '']);
        }
      }
      await t.run(`UPDATE bookshop_payments SET status = 'refunded', updated_at = now() WHERE order_id = $1 AND status = 'successful'`, [id]);
      if (o.fulfilment === 'digital') await t.run('UPDATE book_access_codes SET revoked_at = now() WHERE order_id = $1 AND revoked_at IS NULL', [id]);
      row = await t.get(`UPDATE book_orders SET status = 'refunded', payment_status = 'refunded', stock_state = CASE WHEN stock_state = 'deducted' THEN 'restored' ELSE stock_state END, updated_at = now() WHERE id = $1 RETURNING *`, [id]); label = 'Order refunded (money must be returned outside the website)';
    } else if (action === 'note') {
      row = await t.get('UPDATE book_orders SET internal_notes = $1, updated_at = now() WHERE id = $2 RETURNING *', [cleanStr(body.note, 500), id]); label = 'Edited order note';
    } else throw new HttpError(400, 'Unknown action.');
    return { order: row, label };
  });
}

/* ------------------------------ payment "kind" ------------------------------ */
const orderOf = (p) => db.get('SELECT * FROM book_orders WHERE id = $1', [p.order_id]);
const itemsOf = (orderId) => db.all('SELECT title, unit_price_minor, quantity, book_id FROM book_order_items WHERE order_id = $1 ORDER BY id', [orderId]);

pay.registerKind('bookshop', {
  table: 'bookshop_payments', fk: 'order_id', prefix: 'BKS', receiptPrefix: 'WOD-B', receiptSeq: 'bookshop_receipt_seq', auditResource: 'bookshop_payments',
  async onSuccess(t, p) {
    const o = await t.get('SELECT * FROM book_orders WHERE id = $1 FOR UPDATE', [p.order_id]);
    const items = await t.all('SELECT book_id, title, quantity FROM book_order_items WHERE order_id = $1 ORDER BY book_id', [o.id]);
    // A late confirmed payment for a cancelled/refunded order must be reviewed manually.
    // Keep the successful payment record, but never issue digital access for this order.
    if (['cancelled', 'refunded'].includes(o.status)) {
      await t.run(`UPDATE book_orders SET status = 'attention', payment_status = 'paid', paid_at = COALESCE(paid_at, now()), updated_at = now() WHERE id = $1`, [o.id]);
      return;
    }
    if (o.fulfilment === 'digital') {
      for (const item of items) {
        const exists = await t.get('SELECT id FROM book_access_codes WHERE order_id = $1 AND book_id = $2', [o.id, item.book_id]);
        if (!exists) {
          let inserted = null;

          // Generate a unique 10-digit numeric access code.
          for (let attempt = 0; attempt < 10 && !inserted; attempt++) {
            const code = crypto.randomInt(0, 10000000000)
              .toString()
              .padStart(10, '0');

            inserted = await t.get(
              `INSERT INTO book_access_codes
               (order_id, book_id, code_hash, code_ciphertext)
               VALUES ($1, $2, $3, $4)
               ON CONFLICT (code_hash) DO NOTHING
               RETURNING id`,
              [o.id, item.book_id, hashCode(code), encryptCode(code)]
            );
          }

          if (!inserted) {
            throw new Error('Could not generate a unique book access code. Please retry payment verification.');
          }
        }
      }
      await t.run(`UPDATE book_orders SET status = 'paid', payment_status = 'paid', stock_state = 'deducted', paid_at = now(), updated_at = now() WHERE id = $1`, [o.id]);
      return;
    }
    if (o.stock_state === 'reserved' && o.status === 'pending_payment') {
      await t.all('SELECT id FROM books WHERE id = ANY($1::int[]) ORDER BY id FOR UPDATE', [items.map((i) => i.book_id)]);
      for (const it of items) {
        await t.run('UPDATE books SET stock_quantity = stock_quantity - $1, reserved_quantity = reserved_quantity - $1, updated_at = now() WHERE id = $2', [it.quantity, it.book_id]);
        await t.run(`INSERT INTO book_stock_movements (book_id, delta, reason, order_id, note) VALUES ($1,$2,'sale',$3,'Payment verified')`, [it.book_id, -it.quantity, o.id]);
      }
      await t.run(`UPDATE book_orders SET status = 'paid', payment_status = 'paid', stock_state = 'deducted', paid_at = now(), updated_at = now() WHERE id = $1`, [o.id]);
      return;
    }
    if (o.status === 'expired' && await reacquire(t, o, { deduct: true })) { // paid just after the hold expired, and the copies are still there
      await t.run(`UPDATE book_orders SET status = 'paid', payment_status = 'paid', stock_state = 'deducted', paid_at = now(), updated_at = now() WHERE id = $1`, [o.id]);
      return;
    }
    // Money arrived but the books cannot be supplied (hold expired and sold out, or the order was cancelled): needs a person
    await t.run(`UPDATE book_orders SET status = 'attention', payment_status = 'paid', paid_at = now(), updated_at = now() WHERE id = $1`, [o.id]);
  },
  async onFailure(t, p, status) {
    const o = await t.get('SELECT * FROM book_orders WHERE id = $1 FOR UPDATE', [p.order_id]);
    if (o.status !== 'pending_payment') return;
    const other = await t.get(`SELECT 1 AS x FROM bookshop_payments WHERE order_id = $1 AND id <> $2 AND status IN ('pending','successful')`, [o.id, p.id]);
    if (!other) await t.run('UPDATE book_orders SET payment_status = $1, updated_at = now() WHERE id = $2', [status === 'cancelled' ? 'cancelled' : 'failed', o.id]);
  },
  async beforeRetry(t, old) {
    const o = await t.get('SELECT * FROM book_orders WHERE id = $1 FOR UPDATE', [old.order_id]);
    if (o.fulfilment === 'digital') {
      await t.run(`UPDATE book_orders SET status = 'pending_payment', stock_state = 'reserved', payment_status = 'pending', reservation_expires_at = now() + interval '48 hours', updated_at = now() WHERE id = $1`, [o.id]);
    } else if (o.status === 'expired') {
      if (!(await reacquire(t, o, { deduct: false }))) throw new HttpError(409, 'Some of these books are no longer available, so this order cannot be paid for. Please place a new order.');
      await t.run(`UPDATE book_orders SET status = 'pending_payment', stock_state = 'reserved', payment_status = 'pending', reservation_expires_at = now() + interval '30 minutes', updated_at = now() WHERE id = $1`, [o.id]);
    } else await t.run(`UPDATE book_orders SET payment_status = 'pending', updated_at = now() WHERE id = $1`, [o.id]);
  },
  async canRetry(p) { const o = await orderOf(p); return !!o && ['pending_payment', 'expired'].includes(o.status); },
  async publicSummary(p) {
    const o = await orderOf(p);
    const access = p.status === 'successful' && o.fulfilment === 'digital' && await guard.isReady004() ? await db.all(`SELECT a.code_ciphertext, b.title FROM book_access_codes a JOIN books b ON b.id = a.book_id WHERE a.order_id = $1 AND a.revoked_at IS NULL ORDER BY a.id`, [o.id]) : [];
    return { title: `${o.fulfilment === 'digital' ? 'Digital book purchase' : 'Bookshop order'} ${o.reference}`, subject_reference: o.reference, order_status: o.status, fulfilment: o.fulfilment, items: await itemsOf(o.id), total_minor: o.total_minor,
      access_codes: access.map((a) => ({ title: a.title, code: formatAccessCode(decryptCode(a.code_ciphertext)) })),
      message: p.status === 'successful' ? (o.fulfilment === 'digital' ? 'Your payment has been confirmed. Your book access code is below. Keep it safe to recover your book on another device.' : 'Thank you! Your order has been received and paid for.') : '' };
  },
  async payer(p) { const o = await orderOf(p); return { name: o.customer_name, email: o.email, phone: o.phone }; },
  async description(p) { const o = await orderOf(p); return `Bookshop order ${o.reference}`; },
  async receiptData(p) {
    const o = await orderOf(p); const items = await itemsOf(o.id);
    const lines = items.map((i) => ({ label: i.title, quantity: i.quantity, unit_minor: i.unit_price_minor, amount_minor: i.unit_price_minor * i.quantity }));
    const access = o.fulfilment === 'digital' && await guard.isReady004() ? await db.all(`SELECT a.code_ciphertext, b.title FROM book_access_codes a JOIN books b ON b.id = a.book_id WHERE a.order_id = $1 AND a.revoked_at IS NULL ORDER BY a.id`, [o.id]) : [];
    return { description: `${o.fulfilment === 'digital' ? 'Digital book purchase' : 'Bookshop order'} ${o.reference}`, payer_name: o.customer_name, payer_email: o.email, payer_phone: o.phone, lines, subject_reference: o.reference, fulfilment: o.fulfilment, access_codes: p.status === 'successful' ? access.map((a) => ({ title: a.title, code: formatAccessCode(decryptCode(a.code_ciphertext)) })) : [] };
  },
});

function formatAccessCode(code) {
  return /^[0-9]{10}$/.test(code) ? code.slice(0, 5) + ' ' + code.slice(5) : code;
}

module.exports = {
  getShopSettings, saveShopSettings, createBook, updateBook, adjustStock, removeBook, publicBook, validateCart, checkout, releaseExpired, orderAction, ORDER_FLOW, hashCode,
};
