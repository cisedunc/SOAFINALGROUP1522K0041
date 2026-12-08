/**
 * kitchen-service — the kitchen and counter screen (core function 3)
 * DB: kitchen_db
 *
 * Kitchen / manager (gateway: KITCHEN or MANAGER):
 *   GET  /kitchen/tickets                today's tickets by status (the kitchen board)
 *   POST /kitchen/tickets/:orderId/start QUEUED -> PREPARING
 *   POST /kitchen/tickets/:orderId/ready PREPARING -> READY   (order-service emails the employee)
 *   POST /kitchen/serve                  { pickupCode }  READY -> SERVED: the tray is handed over and the
 *                                        ingredients leave the stock (inventory consume, FEFO)
 * Internal:
 *   POST /internal/tickets               a paid order arrives (idempotent per order id)
 *   POST /internal/tickets/:orderId/cancel   QUEUED -> CANCELLED, else 409 (kitchen already started)
 *
 * Every step is `UPDATE tickets ... WHERE status = <from>`: two staff pressing the same button, or the
 * same pickup code read at two counters, change the ticket exactly once.
 * Serving: READY -> SERVING (one winner) -> inventory consume -> SERVED. If inventory does not answer,
 * the ticket stays SERVING and the sweeper finishes it (consume is idempotent).
 */
const { z } = require('zod');
const { createApp, start } = require('../../../shared/app');
const { createPool } = require('../../../shared/db');
const { createClient, currentUserId, currentRole } = require('../../../shared/http');
const { log } = require('../../../shared/logger');
const metrics = require('../../../shared/metrics');
const { validate, notFoundError, conflict, forbidden } = require('../../../shared/errors');

const SERVICE = 'kitchen-service';
const PORT = Number(process.env.PORT || 3006);
const TODAY = `(now() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date`;

const pool = createPool(process.env.DATABASE_URL || 'postgres://postgres:postgres@localhost:5432/kitchen_db');
const order = createClient(process.env.ORDER_URL || 'http://localhost:3003', 'order-service');
const inventory = createClient(process.env.INVENTORY_URL || 'http://localhost:3005', 'inventory-service');

const app = createApp(SERVICE);
metrics.declare('ticket', ['QUEUED', 'PREPARING', 'READY', 'SERVED', 'CANCELLED', 'REFUSED_TWICE', 'SERVE_SHORTAGE']);

const toTicket = (t) => ({
  orderId: t.order_id,
  pickupCode: t.pickup_code,
  employeeName: t.employee_name,
  items: t.items,
  note: t.note,
  status: t.status,
  createdAt: t.created_at,
  updatedAt: t.updated_at,
});

function staff(req) {
  const id = currentUserId(req);
  if (!['KITCHEN', 'MANAGER'].includes(currentRole(req))) throw forbidden('STAFF_ONLY', 'Only restaurant staff can use the kitchen board');
  return id;
}

async function move(orderId, from, to, extra = '') {
  const { rows } = await pool.query(`UPDATE tickets SET status = $3, updated_at = now() ${extra} WHERE order_id = $1 AND status = $2 RETURNING *`, [orderId, from, to]);
  if (rows[0]) metrics.event('ticket', to);
  return rows[0] || null;
}

async function notifyOrder(orderId, status, requestId) {
  try {
    await order('POST', `/internal/orders/${orderId}/status`, { requestId, body: { status } });
  } catch (err) {
    log(SERVICE, 'error', 'order status not delivered', { requestId, orderId, status, error: err.message });
  }
}

app.get('/kitchen/tickets', async (req, res) => {
  staff(req);
  const { rows } = await pool.query(`SELECT * FROM tickets WHERE business_date = ${TODAY} ORDER BY created_at`);
  res.json({ items: rows.map(toTicket) });
});

async function step(req, res, from, to) {
  staff(req);
  const t = await move(req.params.orderId, from, to);
  if (!t) {
    const cur = (await pool.query('SELECT status FROM tickets WHERE order_id = $1', [req.params.orderId])).rows[0];
    if (!cur) throw notFoundError('TICKET_NOT_FOUND', 'Ticket not found');
    metrics.event('ticket', 'REFUSED_TWICE');
    throw conflict('TICKET_ALREADY_MOVED', `The ticket is already ${cur.status}`);
  }
  await notifyOrder(t.order_id, to, req.id);
  res.json(toTicket(t));
}
app.post('/kitchen/tickets/:orderId/start', (req, res) => step(req, res, 'QUEUED', 'PREPARING'));
app.post('/kitchen/tickets/:orderId/ready', (req, res) => step(req, res, 'PREPARING', 'READY'));

async function finishServe(t, requestId) {
  try {
    await inventory('POST', `/internal/reservations/${t.order_id}/consume`, { requestId });
  } catch (err) {
    if (err.status >= 500 || err.code === 'UPSTREAM_UNAVAILABLE') return null; // sweeper retries
    if (err.code === 'STOCK_SHORTAGE') {
      metrics.event('ticket', 'SERVE_SHORTAGE');
      await move(t.order_id, 'SERVING', 'READY');
    }
    throw err;
  }
  const done = await move(t.order_id, 'SERVING', 'SERVED');
  await notifyOrder(t.order_id, 'SERVED', requestId);
  return done;
}

/** Hand over the tray: the employee reads the pickup code at the counter. */
app.post('/kitchen/serve', async (req, res) => {
  const staffId = staff(req);
  const { pickupCode } = validate(z.object({ pickupCode: z.string().trim().toUpperCase().regex(/^[A-Z0-9]{6}$/, 'the pickup code has 6 characters') }), req.body);
  const { rows } = await pool.query(
    `UPDATE tickets SET status = 'SERVING', served_by = $2, updated_at = now()
      WHERE business_date = ${TODAY} AND pickup_code = $1 AND status = 'READY' RETURNING *`,
    [pickupCode, staffId],
  );
  const t = rows[0];
  if (!t) {
    const cur = (await pool.query(`SELECT status FROM tickets WHERE business_date = ${TODAY} AND pickup_code = $1`, [pickupCode])).rows[0];
    if (!cur) throw notFoundError('PICKUP_CODE_NOT_FOUND', 'No order today with this pickup code');
    if (['SERVING', 'SERVED'].includes(cur.status)) {
      metrics.event('ticket', 'REFUSED_TWICE');
      throw conflict('ALREADY_SERVED', 'This order has already been served');
    }
    throw conflict('NOT_READY', `The order is ${cur.status}, not ready yet`);
  }
  const done = await finishServe(t, req.id);
  if (!done) return res.status(202).json({ ...toTicket(t), pending: true, message: 'Served; the stock update is being completed' });
  res.json(toTicket(done));
});

// =====================================================================================
// Internal
// =====================================================================================

const ticketSchema = z.object({
  orderId: z.uuid(),
  businessDate: z.iso.date(),
  pickupCode: z.string().length(6),
  employeeName: z.string().max(100),
  employeeEmail: z.string().max(120),
  note: z.string().max(150).default(''),
  items: z.array(z.object({ dishId: z.number().int(), dishName: z.string(), quantity: z.number().int().positive() })).min(1),
});

app.post('/internal/tickets', async (req, res) => {
  const t = validate(ticketSchema, req.body);
  const { rows } = await pool.query(
    `INSERT INTO tickets (order_id, business_date, pickup_code, employee_name, employee_email, items, note)
     VALUES ($1, $2, $3, $4, $5, $6, $7) ON CONFLICT (order_id) DO NOTHING RETURNING *`,
    [t.orderId, t.businessDate, t.pickupCode, t.employeeName, t.employeeEmail, JSON.stringify(t.items), t.note],
  );
  if (rows[0]) metrics.event('ticket', 'QUEUED');
  res.status(rows[0] ? 201 : 200).json({ orderId: t.orderId, created: !!rows[0] });
});

app.post('/internal/tickets/:orderId/cancel', async (req, res) => {
  const t = await move(req.params.orderId, 'QUEUED', 'CANCELLED');
  if (!t) {
    const cur = (await pool.query('SELECT status FROM tickets WHERE order_id = $1', [req.params.orderId])).rows[0];
    if (!cur) return res.json({ orderId: req.params.orderId, cancelled: true, note: 'no ticket yet' });
    if (cur.status === 'CANCELLED') return res.json({ orderId: req.params.orderId, cancelled: true });
    throw conflict('KITCHEN_ALREADY_STARTED', `The kitchen has already ${cur.status === 'PREPARING' ? 'started cooking' : 'finished'} this order`);
  }
  res.json({ orderId: t.order_id, cancelled: true });
});

// Sweeper: finish servings whose stock update did not complete
setInterval(async () => {
  try {
    const { rows } = await pool.query(`SELECT * FROM tickets WHERE status = 'SERVING' AND updated_at < now() - interval '30 seconds' LIMIT 20`);
    for (const t of rows) await finishServe(t, 'recovery').catch((err) => log(SERVICE, 'error', 'serve recovery failed', { orderId: t.order_id, error: err.message }));
  } catch (err) {
    log(SERVICE, 'error', 'sweep failed', { error: err.message });
  }
}, Number(process.env.SWEEP_INTERVAL_MS || 30_000)).unref();

start(app, SERVICE, PORT);
