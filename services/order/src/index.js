/**
 * order-service — lunch orders (core function 2); orchestrates the order saga
 * DB: order_db
 *
 * Employee (gateway: role EMPLOYEE):
 *   POST /orders                       { items: [{ dishId, quantity }], note }   + Idempotency-Key
 *   GET  /orders/me                    my orders (today first)
 *   GET  /orders/:id
 * Kitchen / manager (gateway: KITCHEN or MANAGER):
 *   POST /staff/orders/:id/cancel      { reason }  restaurant cancels before cooking: refund + stock back
 * Manager:
 *   GET  /manager/orders?date=         orders of a day
 * Internal:
 *   POST /internal/orders/:id/status   { status: PREPARING | READY | SERVED }  from kitchen-service
 *   GET  /internal/reports/day?date=   sales of a day (report-service)
 *
 * Saga of POST /orders (every step idempotent per order id):
 *   1. menu-service    quote: dishes on today's menu, ordering open, prices, ingredients needed
 *   2. order_db        INSERT order PENDING with a pickup code (unique per day)
 *   3. inventory       RESERVE the ingredients (all or nothing)       409 -> FAILED, nothing taken
 *   4. account         CHARGE the wallet                              422 -> RELEASE stock -> FAILED
 *   5. order_db        PENDING -> PAID; kitchen-service gets the ticket; email with the pickup code
 * Unknown outcome (timeout / 5xx) -> the order stays PENDING and the sweeper finishes it from the facts:
 * charged + stock held -> PAID; otherwise refund / release -> FAILED.
 */
const { randomUUID, randomInt } = require('crypto');
const { z } = require('zod');
const { createApp, start } = require('../../../shared/app');
const { createPool } = require('../../../shared/db');
const { createClient, currentUserId, currentRole, requireRole } = require('../../../shared/http');
const { log } = require('../../../shared/logger');
const metrics = require('../../../shared/metrics');
const { validate, badRequest, notFoundError, conflict, forbidden } = require('../../../shared/errors');

const SERVICE = 'order-service';
const PORT = Number(process.env.PORT || 3003);
const RECOVERY_AFTER_SECONDS = Number(process.env.RECOVERY_AFTER_SECONDS || 60);

const pool = createPool(process.env.DATABASE_URL || 'postgres://postgres:postgres@localhost:5432/order_db');
const account = createClient(process.env.ACCOUNT_URL || 'http://localhost:3001', 'account-service');
const menu = createClient(process.env.MENU_URL || 'http://localhost:3002', 'menu-service');
const inventory = createClient(process.env.INVENTORY_URL || 'http://localhost:3005', 'inventory-service');
const kitchen = createClient(process.env.KITCHEN_URL || 'http://localhost:3006', 'kitchen-service');
const notification = createClient(process.env.NOTIFICATION_URL || 'http://localhost:3004', 'notification-service');

const app = createApp(SERVICE);
metrics.declare('order', ['PAID', 'FAILED_INSUFFICIENT_STOCK', 'FAILED_INSUFFICIENT_BALANCE', 'PREPARING', 'READY', 'SERVED', 'CANCELLED', 'PENDING_RECOVERY']);

const vnd = (n) => `${new Intl.NumberFormat('vi-VN').format(n)} VND`;
const isUuid = (s) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(s);
const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // no 0/O, 1/I: read aloud at the counter
const newCode = () => Array.from({ length: 6 }, () => CODE_CHARS[randomInt(CODE_CHARS.length)]).join('');

const toOrder = (o, items) => ({
  id: o.id,
  employeeName: o.employee_name,
  businessDate: o.business_date,
  items: items?.map((i) => ({ dishId: i.dish_id, dishName: i.dish_name, unitPrice: i.unit_price, quantity: i.quantity })),
  total: o.total,
  note: o.note,
  pickupCode: ['PAID', 'PREPARING', 'READY', 'SERVED'].includes(o.status) ? o.pickup_code : null,
  status: o.status,
  failureCode: o.failure_code,
  failureMessage: o.failure_message,
  cancelReason: o.cancel_reason,
  createdAt: o.created_at,
  paidAt: o.paid_at,
  readyAt: o.ready_at,
  servedAt: o.served_at,
});

async function itemsOf(ids) {
  const { rows } = await pool.query('SELECT * FROM order_items WHERE order_id = ANY($1::uuid[]) ORDER BY dish_id', [ids]);
  const m = new Map();
  for (const r of rows) (m.get(r.order_id) || m.set(r.order_id, []).get(r.order_id)).push(r);
  return m;
}
async function getOrder(id, db = pool) {
  if (!isUuid(id)) throw notFoundError('ORDER_NOT_FOUND', 'Order not found');
  const o = (await db.query('SELECT * FROM orders WHERE id = $1', [id])).rows[0];
  if (!o) throw notFoundError('ORDER_NOT_FOUND', 'Order not found');
  return o;
}
async function withItems(o) {
  return toOrder(o, (await itemsOf([o.id])).get(o.id) || []);
}

/** Atomic state change: only one request can move an order out of `from`. */
async function transition(id, from, to, extra = {}) {
  const { rows } = await pool.query(
    `UPDATE orders SET status = $3::varchar, failure_code = COALESCE($4, failure_code), failure_message = COALESCE($5, failure_message),
            cancel_reason = COALESCE($6, cancel_reason),
            paid_at   = CASE WHEN $3::varchar = 'PAID'   THEN now() ELSE paid_at END,
            ready_at  = CASE WHEN $3::varchar = 'READY'  THEN now() ELSE ready_at END,
            served_at = CASE WHEN $3::varchar = 'SERVED' THEN now() ELSE served_at END,
            updated_at = now()
      WHERE id = $1 AND status = ANY($2::varchar[]) RETURNING *`,
    [id, Array.isArray(from) ? from : [from], to, extra.code ?? null, extra.message ?? null, extra.reason ?? null],
  );
  if (rows[0]) metrics.event('order', to === 'FAILED' ? `FAILED_${extra.code || 'ERROR'}` : to);
  return rows[0] || null;
}

function email(to, subject, lines, requestId) {
  notification('POST', '/internal/notifications/email', { requestId, body: { to, subject, text: lines.join('\n') } }).catch((err) =>
    log(SERVICE, 'error', 'email failed', { requestId, to, error: err.message }),
  );
}
async function safe(step, fn, orderId, requestId) {
  try {
    return await fn();
  } catch (err) {
    log(SERVICE, 'error', 'COMPENSATION_FAILED', { requestId, orderId, step, error: err.message });
    return undefined;
  }
}
const releaseStock = (o, requestId) => safe('release-stock', () => inventory('POST', `/internal/reservations/${o.id}/release`, { requestId }), o.id, requestId);
const refund = (o, why, requestId) =>
  safe('refund', () => account('POST', `/internal/wallets/${o.employee_id}/refunds`, { requestId, body: { transactionId: o.id, description: why } }), o.id, requestId);

/** PAID: hand the ticket to the kitchen (retried by the sweeper until it succeeds) and email the code. */
async function afterPaid(o, requestId, { sendEmail = true } = {}) {
  const items = (await itemsOf([o.id])).get(o.id) || [];
  try {
    await kitchen('POST', '/internal/tickets', {
      requestId,
      body: {
        orderId: o.id, businessDate: o.business_date, pickupCode: o.pickup_code, employeeName: o.employee_name, employeeEmail: o.employee_email,
        note: o.note, items: items.map((i) => ({ dishId: i.dish_id, dishName: i.dish_name, quantity: i.quantity })),
      },
    });
    await pool.query('UPDATE orders SET ticket_sent = true WHERE id = $1', [o.id]);
  } catch (err) {
    log(SERVICE, 'error', 'kitchen ticket not delivered, will retry', { requestId, orderId: o.id, error: err.message });
  }
  if (!sendEmail) return;
  email(o.employee_email, `Đặt món thành công – mã nhận ${o.pickup_code}`, [
    `Chào ${o.employee_name},`,
    '',
    ...items.map((i) => `  ${i.quantity} × ${i.dish_name}  ${vnd(i.unit_price * i.quantity)}`),
    `Tổng: ${vnd(o.total)} (đã trừ ví)`,
    o.note ? `Ghi chú cho bếp: ${o.note}` : '',
    '',
    `Mã nhận món: ${o.pickup_code}. Bạn sẽ nhận email khi món sẵn sàng tại quầy.`,
  ], requestId);
}

// =====================================================================================
// Employee
// =====================================================================================

const orderSchema = z.object({
  items: z.array(z.object({ dishId: z.number().int().positive(), quantity: z.number().int().min(1).max(5) })).min(1, 'choose at least one dish').max(5),
  note: z.string().trim().max(150).default(''),
});

app.post('/orders', async (req, res) => {
  const userId = currentUserId(req);
  if (currentRole(req) !== 'EMPLOYEE') throw forbidden('EMPLOYEES_ONLY', 'Only employees can order');
  const body = validate(orderSchema, req.body);
  const idemKey = req.get('idempotency-key')?.trim().slice(0, 100);
  if (!idemKey) throw badRequest('IDEMPOTENCY_KEY_REQUIRED', 'Send an Idempotency-Key header (a new UUID per order) so a retried click cannot order twice');
  const replay = async () => {
    const prev = (await pool.query('SELECT * FROM orders WHERE employee_id = $1 AND idempotency_key = $2', [userId, idemKey])).rows[0];
    return prev ? res.status(200).json({ order: await withItems(prev), replayed: true }) : null;
  };
  if (await replay()) return;

  // 1. price and check against today's menu
  const quote = await menu('POST', '/internal/quote', { requestId: req.id, body: { items: body.items } });
  const me = await account('GET', `/internal/users/${userId}`, { requestId: req.id });

  // 2. the order, PENDING, with a pickup code unique for the day
  const id = randomUUID();
  let o;
  for (let attempt = 0; !o; attempt++) {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      o = (
        await client.query(
          `INSERT INTO orders (id, employee_id, employee_name, employee_email, business_date, total, note, pickup_code, status, idempotency_key)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'PENDING', $9) RETURNING *`,
          [id, userId, me.fullName, me.email, quote.businessDate, quote.total, body.note, newCode(), idemKey],
        )
      ).rows[0];
      for (const l of quote.lines) {
        await client.query('INSERT INTO order_items (order_id, dish_id, dish_name, unit_price, quantity) VALUES ($1, $2, $3, $4, $5)', [id, l.dishId, l.dishName, l.unitPrice, l.quantity]);
      }
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK');
      o = undefined;
      if (err.constraint === 'orders_employee_id_idempotency_key_key' && (await replay())) return;
      if (err.constraint !== 'uq_pickup_code_per_day' || attempt >= 5) throw err;
    } finally {
      client.release();
    }
  }

  // 3. reserve the ingredients
  try {
    await inventory('POST', '/internal/reservations', { requestId: req.id, body: { orderId: id, items: quote.ingredients } });
  } catch (err) {
    if (err.status >= 500) await releaseStock(o, req.id);
    await transition(id, 'PENDING', 'FAILED', { code: err.code, message: err.message });
    throw err;
  }

  // 4. take the money
  try {
    await account('POST', `/internal/wallets/${userId}/charges`, {
      requestId: req.id,
      body: { transactionId: id, amount: quote.total, description: `Đơn cơm ${quote.businessDate}: ${quote.lines.map((l) => `${l.quantity}× ${l.dishName}`).join(', ')}` },
    });
  } catch (err) {
    if (err.status >= 500) {
      metrics.event('order', 'PENDING_RECOVERY');
      return res.status(202).json({ order: await withItems(o), pending: true, message: 'The payment is being confirmed' });
    }
    await releaseStock(o, req.id);
    await transition(id, 'PENDING', 'FAILED', { code: err.code, message: err.message });
    throw err;
  }

  // 5. paid
  const paid = await transition(id, 'PENDING', 'PAID');
  await afterPaid(paid, req.id);
  log(SERVICE, 'info', 'order paid', { requestId: req.id, orderId: id, total: quote.total });
  res.status(201).json({ order: await withItems(paid) });
});

app.get('/orders/me', async (req, res) => {
  const { rows } = await pool.query('SELECT * FROM orders WHERE employee_id = $1 ORDER BY created_at DESC LIMIT 30', [currentUserId(req)]);
  const items = await itemsOf(rows.map((r) => r.id));
  res.json({ items: rows.map((o) => toOrder(o, items.get(o.id) || [])) });
});

app.get('/orders/:id', async (req, res) => {
  const o = await getOrder(req.params.id);
  if (Number(o.employee_id) !== currentUserId(req) && currentRole(req) === 'EMPLOYEE') throw notFoundError('ORDER_NOT_FOUND', 'Order not found');
  res.json(await withItems(o));
});

// =====================================================================================
// Restaurant staff
// =====================================================================================

/**
 * The restaurant cancels a paid order before the kitchen starts it (e.g. a dish cannot be cooked).
 * kitchen-service decides atomically (QUEUED -> CANCELLED); if the kitchen already started, 409.
 */
app.post('/staff/orders/:id/cancel', async (req, res) => {
  currentUserId(req);
  if (!['KITCHEN', 'MANAGER'].includes(currentRole(req))) throw forbidden('STAFF_ONLY', 'Only restaurant staff can cancel an order');
  const { reason } = validate(z.object({ reason: z.string().trim().min(3, 'a reason is required').max(200) }), req.body);
  const o = await getOrder(req.params.id);
  if (o.status !== 'PAID') throw conflict('ORDER_NOT_CANCELLABLE', `The order is ${o.status}: only a paid order the kitchen has not started can be cancelled`);
  if (o.ticket_sent) await kitchen('POST', `/internal/tickets/${o.id}/cancel`, { requestId: req.id }); // 409 if the kitchen already started
  const c = await transition(o.id, 'PAID', 'CANCELLED', { reason });
  if (!c) throw conflict('ORDER_NOT_CANCELLABLE', 'The order changed while cancelling, please reload');
  await releaseStock(o, req.id);
  await refund(o, `Hoàn tiền: nhà hàng huỷ đơn (${reason})`, req.id);
  email(o.employee_email, 'Đơn cơm của bạn đã bị huỷ, tiền đã hoàn vào ví', [
    `Chào ${o.employee_name},`,
    `Nhà hàng đã huỷ đơn mã ${o.pickup_code}: ${reason}.`,
    `${vnd(o.total)} đã được hoàn vào ví của bạn.`,
  ], req.id);
  res.json(await withItems(c));
});

app.get('/manager/orders', async (req, res) => {
  requireRole(req, 'MANAGER');
  const date = req.query.date ? validate(z.iso.date(), req.query.date) : (await pool.query(`SELECT (now() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date AS d`)).rows[0].d;
  const { rows } = await pool.query('SELECT * FROM orders WHERE business_date = $1 ORDER BY created_at DESC', [date]);
  const items = await itemsOf(rows.map((r) => r.id));
  res.json({ date, items: rows.map((o) => ({ ...toOrder(o, items.get(o.id) || []), pickupCode: o.pickup_code })) });
});

// =====================================================================================
// Internal
// =====================================================================================

const NEXT = { PREPARING: ['PAID'], READY: ['PREPARING'], SERVED: ['READY'] };
app.post('/internal/orders/:id/status', async (req, res) => {
  const { status } = validate(z.object({ status: z.enum(['PREPARING', 'READY', 'SERVED']) }), req.body);
  const o = await getOrder(req.params.id);
  if (o.status === status) return res.json(await withItems(o)); // retried notification
  const u = await transition(o.id, NEXT[status], status);
  if (!u) throw conflict('INVALID_TRANSITION', `Order is ${o.status}, cannot become ${status}`);
  if (status === 'READY') {
    email(o.employee_email, `Món của bạn đã sẵn sàng – mã ${o.pickup_code}`, [
      `Chào ${o.employee_name},`,
      `Đơn mã ${o.pickup_code} đã sẵn sàng tại quầy. Đọc mã này cho nhân viên quầy để nhận khay.`,
    ], req.id);
  }
  res.json(await withItems(u));
});

app.get('/internal/reports/day', async (req, res) => {
  const { date } = validate(z.object({ date: z.iso.date() }), req.query);
  const { rows } = await pool.query('SELECT * FROM orders WHERE business_date = $1', [date]);
  const items = await itemsOf(rows.map((r) => r.id));
  res.json({
    date,
    orders: rows.map((o) => ({ id: o.id, status: o.status, total: o.total, items: (items.get(o.id) || []).map((i) => ({ dishId: i.dish_id, dishName: i.dish_name, quantity: i.quantity, unitPrice: i.unit_price })) })),
  });
});

// =====================================================================================
// Sweeper (every 30 s): finish PENDING orders, re-deliver kitchen tickets
// =====================================================================================

async function recover(o) {
  const requestId = 'recovery';
  let charge;
  let stock;
  try {
    charge = await account('GET', `/internal/wallets/${o.employee_id}/charges/${o.id}`, { requestId });
    stock = await inventory('GET', `/internal/reservations/${o.id}`, { requestId });
  } catch {
    return; // a service is still down: try again next round
  }
  if (charge.charged && !charge.refunded && stock.status === 'HELD') {
    const paid = await transition(o.id, 'PENDING', 'PAID');
    if (paid) await afterPaid(paid, requestId);
    return;
  }
  if (charge.charged && !charge.refunded) await refund(o, 'Hoàn tiền: đơn không hoàn tất', requestId);
  await releaseStock(o, requestId);
  await transition(o.id, 'PENDING', 'FAILED', { code: 'ORDER_INTERRUPTED', message: 'The order could not be completed; nothing was charged' });
}

setInterval(async () => {
  try {
    const stuck = await pool.query(`SELECT * FROM orders WHERE status = 'PENDING' AND created_at < now() - make_interval(secs => $1) LIMIT 20`, [RECOVERY_AFTER_SECONDS]);
    for (const o of stuck.rows) await recover(o);
    const unsent = await pool.query(`SELECT * FROM orders WHERE status = 'PAID' AND NOT ticket_sent AND paid_at < now() - interval '10 seconds' LIMIT 20`);
    for (const o of unsent.rows) await afterPaid(o, 'ticket-retry', { sendEmail: false });
  } catch (err) {
    log(SERVICE, 'error', 'sweep failed', { error: err.message });
  }
}, Number(process.env.SWEEP_INTERVAL_MS || 30_000)).unref();

start(app, SERVICE, PORT);
