'use strict';
const express = require('express');
const crypto = require('crypto');
const multer = require('multer');
const db = require('../../db');
const storage = require('../../storage');
const { config } = require('../../config');
const { HttpError, like, toId, isDate } = require('../../lib');
const { requireAuth, clientIp } = require('../../middleware');
const { baseUrl, pageParams, sameToken } = require('../util');
const { sendCSV } = require('../csv');
const { submitLimiter, lookupLimiter } = require('../limits');
const { audit, adminActor } = require('../audit');
const pay = require('../payments/service');
const svc = require('./service');
const guard = require('../guard');
const pdfUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: Math.min(config.maxDocMB || 20, 45) * 1024 * 1024, files: 1 } });
const safeFileName = (name) => require('path').basename(String(name || 'book.pdf')).replace(/[^\w.\- ]+/g, '_').slice(0, 120) || 'book.pdf';

const idOr404 = (v, what) => { const id = toId(v); if (!id) throw new HttpError(404, `${what} not found.`); return id; };
const dateRange = (q, col, add) => {
  const where = [];
  if (q.from && isDate(String(q.from))) where.push(`${col} >= ${add(String(q.from))}::date`);
  if (q.to && isDate(String(q.to))) where.push(`${col} < (${add(String(q.to))}::date + 1)`);
  return where;
};

/* ============================ PUBLIC ============================ */
const pub = express.Router();

pub.get('/books', lookupLimiter, async (req, res) => {
  const where = ['is_published = 1', 'deleted_at IS NULL', "pdf_storage_key <> ''"]; const params = []; const add = (v) => { params.push(v); return '$' + params.length; };
  const q = String(req.query.q || '').trim().slice(0, 100);
  if (q) { const k = add(like(q)); where.push(`(title ILIKE ${k} ESCAPE '\\' OR author ILIKE ${k} ESCAPE '\\' OR description ILIKE ${k} ESCAPE '\\' OR isbn ILIKE ${k} ESCAPE '\\')`); }
  if (req.query.category) where.push(`category = ${add(String(req.query.category).slice(0, 60))}`);

  const order = { price_asc: 'price_minor ASC, id', price_desc: 'price_minor DESC, id', title: 'lower(title), id', newest: 'created_at DESC, id DESC' }[String(req.query.sort)] || 'created_at DESC, id DESC';
  const { limit, page } = pageParams(req.query, 24);
  const W = 'WHERE ' + where.join(' AND ');
  const total = (await db.get(`SELECT COUNT(*)::int AS c FROM books ${W}`, params)).c;
  const items = await db.all(`SELECT * FROM books ${W} ORDER BY ${order} LIMIT ${add(limit)} OFFSET ${add((page - 1) * limit)}`, params);
  res.json({ items: items.map(svc.publicBook), total, page, pages: Math.max(1, Math.ceil(total / limit)), limit });
});

pub.get('/categories', lookupLimiter, async (req, res) => {
  const rows = await db.all("SELECT DISTINCT category FROM books WHERE is_published = 1 AND deleted_at IS NULL AND pdf_storage_key <> '' AND category <> '' ORDER BY category");
  res.json({ items: rows.map((r) => r.category) });
});

pub.get('/settings', lookupLimiter, async (req, res) => {
  const payments = await pay.paymentsAvailable();
  const published = (await db.get("SELECT COUNT(*)::int AS c FROM books WHERE is_published = 1 AND deleted_at IS NULL AND pdf_storage_key <> ''")).c;
  res.json({ payments_available: payments, ordering_available: payments, has_books: published > 0, digital_only: true });
});

/* Access codes are recovery credentials. The original PDF is never exposed as a public Storage URL. */
async function checkBookLookupAttempts(code, req) {
  const ip = clientIp(req) || 'unknown';
  const referenceKey = crypto.createHash('sha256').update(code).digest('hex').slice(0, 16);

  const [ipCount, codeCount] = await Promise.all([
    db.get(`SELECT COUNT(*)::int AS c FROM book_lookup_attempts WHERE ip = $1 AND created_at > now() - interval '15 minutes'`, [ip]),
    db.get(`SELECT COUNT(*)::int AS c FROM book_lookup_attempts WHERE reference_key = $1 AND created_at > now() - interval '15 minutes'`, [referenceKey]),
  ]);

  if ((ipCount && ipCount.c >= 10) || (codeCount && codeCount.c >= 6)) {
    throw new HttpError(429, 'Too many unsuccessful attempts. Please wait about 15 minutes before trying again.');
  }

  return async function recordFailure() {
    await db.run(
      'INSERT INTO book_lookup_attempts (reference_key, ip) VALUES ($1, $2)',
      [referenceKey, ip]
    );
  };
}

pub.post('/read', lookupLimiter, guard.requireReady005, async (req, res) => {
  // Remove spaces so printed codes such as 12345 67890 work on phones.
  // Bound the candidate length before hashing; never store the raw code.
  const code = String(req.body && req.body.code || '')
    .slice(0, 64)
    .replace(/\s+/g, '')
    .toUpperCase();

  const recordFailure = await checkBookLookupAttempts(code, req);
  const validNewCode = /^\d{10}$/.test(code);
  const validLegacyCode = /^[A-F0-9]{24}$/.test(code);

  if (!validNewCode && !validLegacyCode) {
    await recordFailure();
    throw new HttpError(404, 'That access code is not valid, or the book is temporarily unavailable.');
  }

  const row = await db.get(
    `SELECT a.id, b.title, b.pdf_storage_key, b.pdf_original_name
     FROM book_access_codes a
     JOIN books b ON b.id = a.book_id
     WHERE a.code_hash = $1 AND a.revoked_at IS NULL`,
    [svc.hashCode(code)]
  );

  if (!row || !row.pdf_storage_key) {
    await recordFailure();
    throw new HttpError(404, 'That access code is not valid, or the book is temporarily unavailable.');
  }

  const bytes = await storage.getPrivate(row.pdf_storage_key);
  res.set({
    'Content-Type': 'application/pdf',
    'Content-Disposition': `inline; filename="${safeFileName(row.pdf_original_name || row.title + '.pdf')}"`,
    'Cache-Control': 'no-store, private',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    'Content-Security-Policy': "default-src 'self'; frame-ancestors 'self'; object-src 'none'; base-uri 'none'"
  });
  res.send(bytes);
});

pub.post('/cart/validate', lookupLimiter, async (req, res) => res.json(await svc.validateCart(req.body && req.body.items)));

pub.post('/checkout', submitLimiter, async (req, res) => {
  try { res.status(201).json(await svc.checkout(req.body, { baseUrl: baseUrl(req) })); }
  catch (e) { if (e.problems) return res.status(409).json({ error: e.message, problems: e.problems }); throw e; }
});

pub.get('/orders/:reference', lookupLimiter, async (req, res) => {
  const o = await db.get('SELECT * FROM book_orders WHERE reference = $1', [String(req.params.reference)]);
  if (!o || !sameToken(o.access_token, req.query.t)) throw new HttpError(404, 'Order not found.');
  const items = await db.all('SELECT title, unit_price_minor, quantity FROM book_order_items WHERE order_id = $1 ORDER BY id', [o.id]);
  const p = await db.get('SELECT reference, access_token FROM bookshop_payments WHERE order_id = $1 ORDER BY id DESC LIMIT 1', [o.id]);
  res.json({ reference: o.reference, status: o.status, payment_status: o.payment_status, fulfilment: o.fulfilment, total_minor: o.total_minor, delivery_fee_minor: o.delivery_fee_minor, items,
    status_url: p ? `/payment-status.html?kind=bookshop&ref=${encodeURIComponent(p.reference)}&t=${encodeURIComponent(p.access_token)}` : null });
});

/* ============================ ADMIN ============================ */
const admin = express.Router();
admin.use(requireAuth);
const A = (req, action, resource, id, details) => audit(req, adminActor(req), action, resource, id, details);

const SOLD = `COALESCE((SELECT SUM(i.quantity) FROM book_order_items i JOIN book_orders o ON o.id = i.order_id WHERE i.book_id = b.id AND o.stock_state = 'deducted'), 0)::int`;

admin.post('/books/:id/pdf', pdfUpload.single('file'), async (req, res) => {
  const id = idOr404(req.params.id, 'Book');
  if (!req.file || req.file.buffer.length < 8 || req.file.buffer.slice(0, 5).toString('latin1') !== '%PDF-') throw new HttpError(400, 'Choose a valid PDF book file.');
  const current = await db.get('SELECT id, title, pdf_storage_key FROM books WHERE id = $1 AND deleted_at IS NULL', [id]);
  if (!current) throw new HttpError(404, 'Book not found.');
  const key = crypto.randomBytes(16).toString('hex');
  await storage.putPrivate(key, req.file.buffer, 'application/pdf');
  try {
    await db.run('UPDATE books SET pdf_storage_key = $1, pdf_original_name = $2, pdf_size_bytes = $3, pdf_uploaded_at = now(), updated_at = now() WHERE id = $4', [key, safeFileName(req.file.originalname), req.file.size, id]);
  } catch (e) { await storage.removePrivate(key); throw e; }
  if (current.pdf_storage_key) await storage.removePrivate(current.pdf_storage_key);
  await A(req, 'Uploaded private digital book PDF', 'books', id, current.title);
  res.status(201).json({ ok: true, pdf_uploaded: true, file_name: safeFileName(req.file.originalname), size_bytes: req.file.size });
});

admin.get('/books', async (req, res) => {
  const where = ['b.deleted_at IS NULL']; const params = []; const add = (v) => { params.push(v); return '$' + params.length; };
  const q = String(req.query.q || '').trim().slice(0, 100);
  if (q) { const k = add(like(q)); where.push(`(b.title ILIKE ${k} ESCAPE '\\' OR b.author ILIKE ${k} ESCAPE '\\' OR b.isbn ILIKE ${k} ESCAPE '\\')`); }
  if (req.query.status === 'published') where.push('b.is_published = 1'); else if (req.query.status === 'unpublished') where.push('b.is_published = 0');
  if (req.query.stock === 'low') where.push('b.stock_quantity - b.reserved_quantity <= 3');
  const { limit, page } = pageParams(req.query, 30);
  const W = 'WHERE ' + where.join(' AND ');
  const total = (await db.get(`SELECT COUNT(*)::int AS c FROM books b ${W}`, params)).c;
  const items = await db.all(`SELECT b.*, ${SOLD} AS sold, GREATEST(b.stock_quantity - b.reserved_quantity, 0) AS available FROM books b ${W} ORDER BY b.created_at DESC, b.id DESC LIMIT ${add(limit)} OFFSET ${add((page - 1) * limit)}`, params);
  res.json({ items: items.map(({ pdf_storage_key, ...b }) => ({ ...b, pdf_uploaded: !!pdf_storage_key })), total, page, pages: Math.max(1, Math.ceil(total / limit)), limit });
});
admin.post('/books', async (req, res) => {
  const b = await svc.createBook(req.body || {}, adminActor(req));
  await A(req, 'Added book', 'books', b.id, b.title);
  res.status(201).json(b);
});
admin.get('/books/:id', async (req, res) => {
  const id = idOr404(req.params.id, 'Book');
  const b = await db.get(`SELECT b.*, ${SOLD} AS sold, GREATEST(b.stock_quantity - b.reserved_quantity, 0) AS available FROM books b WHERE b.id = $1 AND b.deleted_at IS NULL`, [id]);
  if (!b) throw new HttpError(404, 'Book not found.');
  const { pdf_storage_key, ...safeBook } = b;
  res.json({ ...safeBook, pdf_uploaded: !!pdf_storage_key, movements: await db.all('SELECT * FROM book_stock_movements WHERE book_id = $1 ORDER BY id DESC LIMIT 100', [id]) });
});
admin.put('/books/:id', async (req, res) => {
  const b = await svc.updateBook(idOr404(req.params.id, 'Book'), req.body || {});
  await A(req, 'Edited book', 'books', b.id, b.title);
  const { pdf_storage_key, ...safeBook } = b;
  res.json({ ...safeBook, pdf_uploaded: !!pdf_storage_key });
});
admin.post('/books/:id/stock', async (req, res) => {
  const b = await svc.adjustStock(idOr404(req.params.id, 'Book'), req.body || {}, adminActor(req));
  await A(req, 'Adjusted book stock', 'books', b.id, `${b.title}: ${req.body.delta > 0 ? '+' : ''}${req.body.delta} -> ${b.stock_quantity}`);
  res.json(b);
});
admin.delete('/books/:id', async (req, res) => {
  const out = await svc.removeBook(idOr404(req.params.id, 'Book'));
  await A(req, out.kept ? 'Removed book (kept in sales history)' : 'Deleted book', 'books', out.book.id, out.book.title);
  res.json({ ok: true, kept_in_history: out.kept });
});

/* ---------- orders ---------- */
function orderFilter(q) {
  const where = []; const params = []; const add = (v) => { params.push(v); return '$' + params.length; };
  if (q.status && ['pending_payment', 'paid', 'processing', 'ready', 'completed', 'cancelled', 'refunded', 'expired', 'attention'].includes(String(q.status))) where.push(`o.status = ${add(String(q.status))}`);
  if (q.payment_status && ['pending', 'paid', 'failed', 'cancelled', 'refunded'].includes(String(q.payment_status))) where.push(`o.payment_status = ${add(String(q.payment_status))}`);
  if (q.fulfilment && ['delivery', 'collection', 'digital'].includes(String(q.fulfilment))) where.push(`o.fulfilment = ${add(String(q.fulfilment))}`);
  const s = String(q.q || '').trim().slice(0, 100);
  if (s) { const k = add(like(s)); where.push(`(o.reference ILIKE ${k} ESCAPE '\\' OR o.customer_name ILIKE ${k} ESCAPE '\\' OR o.phone ILIKE ${k} ESCAPE '\\' OR o.email ILIKE ${k} ESCAPE '\\')`); }
  where.push(...dateRange(q, 'o.created_at', add));
  return { W: where.length ? 'WHERE ' + where.join(' AND ') : '', params, add };
}
admin.get('/orders', async (req, res) => {
  const { W, params, add } = orderFilter(req.query);
  const { limit, page } = pageParams(req.query, 20);
  const total = (await db.get(`SELECT COUNT(*)::int AS c FROM book_orders o ${W}`, params)).c;
  const items = await db.all(`SELECT o.id, o.reference, o.customer_name, o.phone, o.email, o.fulfilment, o.total_minor, o.status, o.payment_status, o.stock_state, o.created_at, o.paid_at,
      (SELECT COALESCE(SUM(quantity),0)::int FROM book_order_items WHERE order_id = o.id) AS quantity
    FROM book_orders o ${W} ORDER BY o.created_at DESC, o.id DESC LIMIT ${add(limit)} OFFSET ${add((page - 1) * limit)}`, params);
  res.json({ items, total, page, pages: Math.max(1, Math.ceil(total / limit)), limit });
});
admin.get('/orders/:id', async (req, res) => {
  const id = idOr404(req.params.id, 'Order');
  const o = await db.get('SELECT * FROM book_orders WHERE id = $1', [id]);
  if (!o) throw new HttpError(404, 'Order not found.');
  const items = await db.all('SELECT * FROM book_order_items WHERE order_id = $1 ORDER BY id', [id]);
  const payments = (await db.all('SELECT * FROM bookshop_payments WHERE order_id = $1 ORDER BY id', [id])).map((p) => ({
    reference: p.reference, amount_minor: p.amount_minor, currency: p.currency, status: p.status, provider: p.provider, method: p.method, failure_reason: p.failure_reason,
    receipt_number: p.receipt_number, verified_at: p.verified_at, created_at: p.created_at,
    receipt_path: p.status === 'successful' ? `/receipt.html?kind=bookshop&ref=${encodeURIComponent(p.reference)}&t=${encodeURIComponent(p.access_token)}` : null,
    can_confirm_manually: p.provider === 'manual' && p.status === 'pending',
  }));
  const { access_token, ...safe } = o; // the customer's private link token is never shown in lists
  res.json({ ...safe, items, payments });
});
admin.post('/orders/:id/action', async (req, res) => {
  const id = idOr404(req.params.id, 'Order');
  const out = await svc.orderAction(id, req.body || {}, adminActor(req));
  await A(req, out.label, 'book_orders', id, out.order.reference);
  const { access_token, ...safe } = out.order;
  res.json(safe);
});

/* ---------- sales + exports ---------- */
admin.get('/sales', async (req, res) => {
  const params = []; const add = (v) => { params.push(v); return '$' + params.length; };
  const range = dateRange(req.query, 'o.paid_at', add);
  const R = range.length ? ' AND ' + range.join(' AND ') : '';
  const totals = await db.get(`SELECT
      COUNT(*) FILTER (WHERE o.payment_status = 'paid')::int AS paid_orders,
      COALESCE(SUM(o.total_minor) FILTER (WHERE o.payment_status = 'paid'),0)::int AS revenue_minor,
      COUNT(*) FILTER (WHERE o.payment_status = 'refunded')::int AS refunded_orders,
      COALESCE(SUM(o.total_minor) FILTER (WHERE o.payment_status = 'refunded'),0)::int AS refunded_minor
    FROM book_orders o WHERE o.paid_at IS NOT NULL ${R}`, params);
  const counts = await db.get(`SELECT COUNT(*)::int AS orders, COUNT(*) FILTER (WHERE status = 'pending_payment')::int AS awaiting_payment, COUNT(*) FILTER (WHERE status = 'attention')::int AS needs_attention FROM book_orders`);
  const units = (await db.get(`SELECT COALESCE(SUM(i.quantity),0)::int AS n FROM book_order_items i JOIN book_orders o ON o.id = i.order_id WHERE o.stock_state = 'deducted' ${R}`, params)).n;
  const perBook = await db.all(`SELECT b.id, b.title, b.price_minor, b.stock_quantity, b.reserved_quantity,
      COALESCE(SUM(i.quantity) FILTER (WHERE o.stock_state = 'deducted' ${R}), 0)::int AS sold,
      COALESCE(SUM(i.quantity * i.unit_price_minor) FILTER (WHERE o.stock_state = 'deducted' ${R}), 0)::int AS revenue_minor
    FROM books b LEFT JOIN book_order_items i ON i.book_id = b.id LEFT JOIN book_orders o ON o.id = i.order_id
    WHERE b.deleted_at IS NULL OR i.id IS NOT NULL GROUP BY b.id ORDER BY sold DESC, b.title`, params);
  res.json({ ...totals, ...counts, units_sold: units, books: perBook });
});
admin.get('/export/orders.csv', async (req, res) => {
  const { W, params } = orderFilter(req.query);
  const rows = await db.all(`SELECT o.*, (SELECT string_agg(i.quantity || ' x ' || i.title, '; ' ORDER BY i.id) FROM book_order_items i WHERE i.order_id = o.id) AS items FROM book_orders o ${W} ORDER BY o.created_at, o.id LIMIT 20000`, params);
  await A(req, 'Exported bookshop orders', 'book_orders', '', `${rows.length} rows`);
  sendCSV(res, `bookshop-orders-${new Date().toISOString().slice(0, 10)}.csv`, [
    { label: 'Order', key: 'reference' }, { label: 'Date (UTC)', key: 'created_at' }, { label: 'Customer', key: 'customer_name' }, { label: 'Phone', key: 'phone' }, { label: 'Email', key: 'email' },
    { label: 'Fulfilment', key: 'fulfilment' }, { label: 'Delivery address', key: 'delivery_address' }, { label: 'Items', key: 'items' },
    { label: 'Subtotal (GHS)', get: (r) => (r.subtotal_minor / 100).toFixed(2) }, { label: 'Delivery fee (GHS)', get: (r) => (r.delivery_fee_minor / 100).toFixed(2) }, { label: 'Total (GHS)', get: (r) => (r.total_minor / 100).toFixed(2) },
    { label: 'Order status', key: 'status' }, { label: 'Payment status', key: 'payment_status' }, { label: 'Paid at (UTC)', key: 'paid_at' },
  ], rows);
});
admin.get('/export/sales.csv', async (req, res) => {
  const params = []; const add = (v) => { params.push(v); return '$' + params.length; };
  const range = dateRange(req.query, 'o.paid_at', add);
  const rows = await db.all(`SELECT o.reference, o.paid_at, o.customer_name, o.status, i.title, i.quantity, i.unit_price_minor FROM book_order_items i JOIN book_orders o ON o.id = i.order_id
    WHERE o.stock_state = 'deducted' ${range.length ? ' AND ' + range.join(' AND ') : ''} ORDER BY o.paid_at, o.id, i.id LIMIT 50000`, params);
  await A(req, 'Exported bookshop sales', 'book_orders', '', `${rows.length} lines`);
  sendCSV(res, `bookshop-sales-${new Date().toISOString().slice(0, 10)}.csv`, [
    { label: 'Order', key: 'reference' }, { label: 'Paid at (UTC)', key: 'paid_at' }, { label: 'Customer', key: 'customer_name' }, { label: 'Order status', key: 'status' },
    { label: 'Book', key: 'title' }, { label: 'Quantity', key: 'quantity' }, { label: 'Unit price (GHS)', get: (r) => (r.unit_price_minor / 100).toFixed(2) }, { label: 'Line total (GHS)', get: (r) => (r.unit_price_minor * r.quantity / 100).toFixed(2) },
  ], rows);
});

/* ---------- delivery / collection settings ---------- */
admin.get('/settings', async (req, res) => res.json(await svc.getShopSettings()));
admin.put('/settings', async (req, res) => {
  const changed = await svc.saveShopSettings(req.body || {});
  await A(req, 'Updated bookshop settings', 'bookshop_settings', '', changed.join(', '));
  res.json(await svc.getShopSettings());
});

module.exports = { pub, admin };
