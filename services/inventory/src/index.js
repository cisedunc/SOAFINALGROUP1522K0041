/**
 * inventory-service — the restaurant's ingredient storage (core function 4)
 * DB: inventory_db
 *
 * Manager (gateway: role MANAGER):
 *   GET  /manager/inventory/ingredients              stock per ingredient: on hand, reserved, available, low?, next expiry
 *   GET  /manager/inventory/ingredients/:id/lots     lots (batches) of one ingredient
 *   GET  /manager/inventory/movements                receipts, consumption, waste (?type=&limit=)
 *   POST /manager/inventory/receipts                 goods received { ingredientId, quantity, unitCost, expiryDate?, purchaseOrderId? }
 *   POST /manager/inventory/lots/:id/waste           spoiled goods written off { quantity, reason }
 *   GET  /manager/inventory/purchase-orders          purchase orders emailed to suppliers
 *   POST /manager/inventory/purchase-orders/:id/cancel
 *   PATCH /manager/inventory/ingredients/:id         change the shelf-life group { shelfGroup: SAME_DAY | SHORT | LONG }
 *   GET  /manager/inventory/expiring                 lots close to expiry (by group) + same-day goods left for closing
 *   POST /manager/inventory/close-day                end of day: write off what is left of the SAME_DAY goods
 *   POST /manager/inventory/jobs/run                 run the daily expiry check + low-stock check now
 *                                                    (low stock is checked every minute, expiry once per business day)
 * Internal (Docker network only):
 *   GET  /internal/ingredients                       names, units, available (menu-service)
 *   POST /internal/reservations                      { orderId, items: [{ ingredientId, quantity }] }  reserve stock for an order
 *   POST /internal/reservations/:orderId/release     order failed or cancelled
 *   POST /internal/reservations/:orderId/consume     order served: take the stock from the lots, earliest expiry first
 *   GET  /internal/reservations/:orderId             status (saga recovery)
 *   GET  /internal/reports/day?date=                 food cost per order (and per ingredient), waste, receipts of one day
 *
 * Stock model:
 *   on hand   = sum(quantity_remaining) of ACTIVE lots that have not expired
 *   reserved  = stock promised to paid orders not served yet
 *   available = on hand - reserved      -> what the menu can still sell
 * Every operation that changes the stock of an ingredient first locks that ingredient row
 * (SELECT ... FOR UPDATE, always in id order), so reservations, consumption, receipts, waste and the
 * expiry job on the same ingredient run one after another and never see half-done work.
 *
 * Shelf-life groups (how closely an ingredient is watched, by how fast it spoils):
 *   SAME_DAY  bought for the day's orders; at closing the leftovers are written off in one action
 *   SHORT     tracked by lot; managers get one "sắp hết hạn" email the day before a lot expires
 *   LONG      dry goods; only the reorder point matters, alert a week before expiry
 * Expiry dates are set once, at receipt; the expiry check then runs once per business day.
 */
const { z } = require('zod');
const { createApp, start } = require('../../../shared/app');
const { createPool, withTransaction } = require('../../../shared/db');
const { createClient, requireRole } = require('../../../shared/http');
const { log } = require('../../../shared/logger');
const metrics = require('../../../shared/metrics');
const { validate, notFoundError, conflict, unprocessable } = require('../../../shared/errors');

const SERVICE = 'inventory-service';
const PORT = Number(process.env.PORT || 3005);
const JOB_INTERVAL_MS = Number(process.env.STOCK_JOB_INTERVAL_MS || 60_000);
const TODAY = `(now() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date`; // the restaurant's business day

const pool = createPool(process.env.DATABASE_URL || 'postgres://postgres:postgres@localhost:5432/inventory_db');
const account = createClient(process.env.ACCOUNT_URL || 'http://localhost:3001', 'account-service');
const notification = createClient(process.env.NOTIFICATION_URL || 'http://localhost:3004', 'notification-service');

const app = createApp(SERVICE);
metrics.declare('stock', ['RESERVED', 'REFUSED_INSUFFICIENT', 'RELEASED', 'CONSUMED', 'RECEIVED', 'WASTED', 'EXPIRED', 'END_OF_DAY']);
metrics.declare('purchase_order', ['SENT', 'RECEIVED', 'CANCELLED']);

const qty = (n) => Math.round(Number(n) * 100) / 100;
const fmt = (n, unit) => `${new Intl.NumberFormat('vi-VN').format(qty(n))} ${unit === 'piece' ? 'cái' : unit}`;
const vnd = (n) => `${new Intl.NumberFormat('vi-VN').format(Math.round(n))} VND`;

const SHELF_GROUPS = ['SAME_DAY', 'SHORT', 'LONG'];
const GROUP_LABEL = { SAME_DAY: 'hàng trong ngày', SHORT: 'ngắn ngày', LONG: 'dài ngày' };
const ALERT_DAYS = { SHORT: 1, LONG: 7 }; // alert when a lot expires within this many days (SAME_DAY: closed daily instead)
const END_OF_DAY_REASON = 'Cuối ngày – hàng trong ngày';

/** One row per ingredient with its live stock figures. */
const STOCK_SQL = `
  SELECT i.*,
         COALESCE((SELECT sum(l.quantity_remaining) FROM lots l
                    WHERE l.ingredient_id = i.id AND l.status = 'ACTIVE' AND l.expiry_date >= ${TODAY}), 0) AS on_hand,
         (SELECT min(l.expiry_date) FROM lots l
           WHERE l.ingredient_id = i.id AND l.status = 'ACTIVE' AND l.quantity_remaining > 0 AND l.expiry_date >= ${TODAY}) AS next_expiry,
         (SELECT row_to_json(po) FROM purchase_orders po WHERE po.ingredient_id = i.id AND po.status = 'SENT') AS open_po
    FROM ingredients i`;

const toIngredient = (r) => {
  const available = qty(r.on_hand - r.reserved);
  return {
    id: r.id,
    name: r.name,
    unit: r.unit,
    onHand: qty(r.on_hand),
    reserved: qty(r.reserved),
    available,
    reorderPoint: qty(r.reorder_point),
    reorderQty: qty(r.reorder_qty),
    shelfLifeDays: r.shelf_life_days,
    shelfGroup: r.shelf_group,
    low: available < r.reorder_point,
    nextExpiry: r.next_expiry,
    supplierName: r.supplier_name,
    supplierEmail: r.supplier_email,
    openPurchaseOrder: r.open_po ? { id: r.open_po.id, quantity: qty(r.open_po.quantity), createdAt: r.open_po.created_at } : null,
  };
};
const toLot = (l) => ({
  id: l.id,
  ingredientId: l.ingredient_id,
  lotCode: l.lot_code,
  quantityReceived: qty(l.quantity_received),
  quantityRemaining: qty(l.quantity_remaining),
  unitCost: qty(l.unit_cost),
  expiryDate: l.expiry_date,
  status: l.status,
  purchaseOrderId: l.purchase_order_id,
  receivedAt: l.received_at,
  expiryAlertedAt: l.expiry_alerted_at,
});
const toPo = (p) => ({
  id: p.id,
  ingredientId: p.ingredient_id,
  ingredientName: p.name,
  unit: p.unit,
  quantity: qty(p.quantity),
  supplierName: p.supplier_name,
  supplierEmail: p.supplier_email,
  status: p.status,
  reason: p.reason,
  createdAt: p.created_at,
  receivedAt: p.received_at,
});

async function stockOf(ids, db = pool) {
  const { rows } = await db.query(`${STOCK_SQL} WHERE i.id = ANY($1::int[]) ORDER BY i.id`, [ids]);
  return rows;
}

function email(to, subject, lines, requestId) {
  return notification('POST', '/internal/notifications/email', { requestId, body: { to, subject, text: lines.join('\n') } }).catch((err) =>
    log(SERVICE, 'error', 'email failed', { requestId, to, subject, error: err.message }),
  );
}

async function managerEmails(requestId) {
  try {
    return (await account('GET', '/internal/staff?role=MANAGER', { requestId })).items.map((m) => m.email);
  } catch {
    return [];
  }
}

/**
 * Low stock (BR-08): available < reorder point and no open purchase order -> create one and email it
 * to the supplier, plus an alert to the managers. The partial UNIQUE index allows one open order per
 * ingredient, so concurrent checks can never send two.
 */
async function checkLowStock(ingredientIds, requestId = 'stock-job') {
  for (const r of await stockOf(ingredientIds)) {
    const ing = toIngredient(r);
    if (!ing.low || ing.openPurchaseOrder) continue;
    const po = (
      await pool.query(
        `INSERT INTO purchase_orders (ingredient_id, quantity, supplier_email, reason)
         VALUES ($1, $2, $3, $4) ON CONFLICT (ingredient_id) WHERE status = 'SENT' DO NOTHING RETURNING *`,
        [ing.id, ing.reorderQty, ing.supplierEmail, `Available ${fmt(ing.available, ing.unit)} < reorder point ${fmt(ing.reorderPoint, ing.unit)}`],
      )
    ).rows[0];
    if (!po) continue;
    metrics.event('purchase_order', 'SENT');
    log(SERVICE, 'info', 'purchase order sent', { requestId, purchaseOrderId: po.id, ingredient: ing.name });
    await email(ing.supplierEmail, `Đơn đặt hàng PO-${po.id}: ${ing.name}`, [
      `Kính gửi ${ing.supplierName},`,
      '',
      `Nhà hàng xin đặt ${fmt(po.quantity, ing.unit)} ${ing.name}.`,
      `Mã đơn: PO-${po.id}. Vui lòng giao trong ngày làm việc tiếp theo và ghi mã đơn trên phiếu giao hàng.`,
      '',
      'Trân trọng.',
    ], requestId);
    for (const to of await managerEmails(requestId)) {
      await email(to, `Tồn thấp: ${ing.name}`, [
        `${ing.name}: còn dùng được ${fmt(ing.available, ing.unit)}, dưới mức đặt hàng ${fmt(ing.reorderPoint, ing.unit)}.`,
        `Đã gửi đơn PO-${po.id} (${fmt(po.quantity, ing.unit)}) cho ${ing.supplierName}.`,
      ], requestId);
    }
  }
}

/** Lots that expire soon, by group: SHORT within 1 day, LONG within 7 days (SAME_DAY goods are closed daily). */
async function nearExpiryLots(db = pool) {
  const { rows } = await db.query(
    `SELECT l.*, i.name, i.unit, i.shelf_group, (l.expiry_date - ${TODAY}) AS days_left
       FROM lots l JOIN ingredients i ON i.id = l.ingredient_id
      WHERE l.status = 'ACTIVE' AND l.quantity_remaining > 0 AND l.expiry_date >= ${TODAY}
        AND i.shelf_group <> 'SAME_DAY'
        AND l.expiry_date <= ${TODAY} + CASE i.shelf_group WHEN 'SHORT' THEN ${ALERT_DAYS.SHORT} ELSE ${ALERT_DAYS.LONG} END
      ORDER BY l.expiry_date, i.id, l.id`,
  );
  return rows;
}

const toExpiring = (l) => ({
  lotId: l.id,
  lotCode: l.lot_code,
  ingredientId: l.ingredient_id,
  ingredientName: l.name,
  unit: l.unit,
  shelfGroup: l.shelf_group,
  quantityRemaining: qty(l.quantity_remaining),
  value: Math.round(l.quantity_remaining * l.unit_cost),
  expiryDate: l.expiry_date,
  daysLeft: Number(l.days_left),
  alerted: Boolean(l.expiry_alerted_at),
});

/**
 * What closing the day would write off for each SAME_DAY ingredient: everything on hand except what is
 * still promised to paid orders not served yet (reserved). The reserved part stays in the lots that
 * expire first, because serving consumes those (FEFO); the leftovers are taken from the latest lots.
 */
async function endOfDayPlan(db = pool) {
  const ings = (await db.query(`${STOCK_SQL} WHERE i.shelf_group = 'SAME_DAY' ORDER BY i.id`)).rows;
  const plan = [];
  for (const r of ings) {
    let left = qty(r.on_hand - r.reserved);
    const item = { ingredientId: r.id, ingredientName: r.name, unit: r.unit, onHand: qty(r.on_hand), reserved: qty(r.reserved), quantity: 0, value: 0, lots: [] };
    if (left > 0) {
      const lots = (
        await db.query(
          `SELECT * FROM lots WHERE ingredient_id = $1 AND status = 'ACTIVE' AND quantity_remaining > 0 AND expiry_date >= ${TODAY}
            ORDER BY expiry_date DESC, id DESC`,
          [r.id],
        )
      ).rows;
      for (const l of lots) {
        if (left <= 0) break;
        const take = qty(Math.min(left, Number(l.quantity_remaining)));
        item.lots.push({ lotId: l.id, lotCode: l.lot_code, quantity: take, unitCost: qty(l.unit_cost) });
        item.quantity = qty(item.quantity + take);
        item.value += Math.round(take * l.unit_cost);
        left = qty(left - take);
      }
    }
    plan.push(item);
  }
  return plan;
}

/** One "sắp hết hạn" email to each manager, listing the lots not alerted yet; each lot is alerted once. */
async function sendExpiryAlerts(requestId) {
  const fresh = (await nearExpiryLots()).filter((l) => !l.expiry_alerted_at);
  if (!fresh.length) return 0;
  const claimed = (
    await pool.query(`UPDATE lots SET expiry_alerted_at = now() WHERE id = ANY($1::int[]) AND expiry_alerted_at IS NULL RETURNING id`, [fresh.map((l) => l.id)])
  ).rows.map((r) => r.id);
  const lots = fresh.filter((l) => claimed.includes(l.id));
  if (!lots.length) return 0;
  const when = (d) => (d === 0 ? 'hết hạn HÔM NAY' : d === 1 ? 'hết hạn ngày mai' : `hết hạn sau ${d} ngày`);
  const lines = lots.map((l) => `- ${l.name} (${GROUP_LABEL[l.shelf_group]}), lô ${l.lot_code}: còn ${fmt(l.quantity_remaining, l.unit)}, ${when(Number(l.days_left))} (giá trị ${vnd(l.quantity_remaining * l.unit_cost)}).`);
  for (const to of await managerEmails(requestId)) {
    await email(to, `Sắp hết hạn: ${lots.length} lô nguyên liệu`, [
      'Các lô sau sắp hết hạn. Hệ thống đã tự xuất lô hết hạn trước (FEFO); nên ưu tiên đưa các nguyên liệu này vào thực đơn:',
      '',
      ...lines,
    ], requestId);
  }
  log(SERVICE, 'info', 'expiry alerts sent', { requestId, lots: lots.length });
  return lots.length;
}

// =====================================================================================
// Manager
// =====================================================================================

app.get('/manager/inventory/ingredients', async (req, res) => {
  requireRole(req, 'MANAGER');
  const { rows } = await pool.query(`${STOCK_SQL} ORDER BY i.id`);
  res.json({ items: rows.map(toIngredient) });
});

app.get('/manager/inventory/ingredients/:id/lots', async (req, res) => {
  requireRole(req, 'MANAGER');
  const { rows } = await pool.query('SELECT * FROM lots WHERE ingredient_id = $1 ORDER BY (status = \'ACTIVE\') DESC, expiry_date, id', [Number(req.params.id)]);
  res.json({ items: rows.map(toLot) });
});

app.get('/manager/inventory/movements', async (req, res) => {
  requireRole(req, 'MANAGER');
  const type = ['RECEIPT', 'CONSUME', 'WASTE'].includes(req.query.type) ? req.query.type : null;
  const limit = Math.min(Math.max(Number(req.query.limit) || 50, 1), 200);
  const { rows } = await pool.query(
    `SELECT m.*, i.name, i.unit, l.lot_code FROM movements m JOIN ingredients i ON i.id = m.ingredient_id LEFT JOIN lots l ON l.id = m.lot_id
      WHERE ($1::text IS NULL OR m.type = $1) ORDER BY m.created_at DESC, m.id DESC LIMIT $2`,
    [type, limit],
  );
  res.json({
    items: rows.map((m) => ({
      id: m.id, ingredientName: m.name, unit: m.unit, lotCode: m.lot_code, type: m.type, quantity: qty(m.quantity),
      unitCost: qty(m.unit_cost), value: Math.round(m.quantity * m.unit_cost), reference: m.reference, createdAt: m.created_at,
    })),
  });
});

const receiptSchema = z.object({
  ingredientId: z.number().int().positive(),
  quantity: z.number().positive('quantity must be more than 0').max(1_000_000),
  unitCost: z.number().min(0).max(10_000_000),
  expiryDate: z.iso.date('expiryDate must be YYYY-MM-DD').optional(),
  purchaseOrderId: z.number().int().positive().optional(),
});

/** GOODS RECEIPT: a new lot with its own expiry and cost; closes the purchase order it answers. */
app.post('/manager/inventory/receipts', async (req, res) => {
  const managerId = requireRole(req, 'MANAGER');
  const body = validate(receiptSchema, req.body);
  const lot = await withTransaction(pool, async (db) => {
    const ing = (await db.query('SELECT * FROM ingredients WHERE id = $1 FOR UPDATE', [body.ingredientId])).rows[0];
    if (!ing) throw notFoundError('INGREDIENT_NOT_FOUND', 'Ingredient not found');
    const today = (await db.query(`SELECT ${TODAY} AS d`)).rows[0].d;
    const expiry = body.expiryDate || (await db.query(`SELECT (${TODAY} + $1::int)::date AS d`, [ing.shelf_life_days])).rows[0].d;
    if (expiry <= today) throw unprocessable('EXPIRY_IN_PAST', 'Goods that expire today or earlier cannot be received', { expiryDate: expiry, today });
    if (body.purchaseOrderId) {
      const po = (
        await db.query(`UPDATE purchase_orders SET status = 'RECEIVED', received_at = now() WHERE id = $1 AND ingredient_id = $2 AND status = 'SENT' RETURNING id`, [
          body.purchaseOrderId,
          ing.id,
        ])
      ).rows[0];
      if (!po) throw conflict('PURCHASE_ORDER_NOT_OPEN', 'This purchase order is not open for this ingredient');
    }
    const code = `${ing.name.normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/đ/gi, 'd').replace(/[^A-Za-z]/g, '').slice(0, 5).toUpperCase()}-${Date.now().toString(36).toUpperCase()}`;
    const l = (
      await db.query(
        `INSERT INTO lots (ingredient_id, lot_code, quantity_received, quantity_remaining, unit_cost, expiry_date, purchase_order_id, received_by)
         VALUES ($1, $2, $3, $3, $4, $5, $6, $7) RETURNING *`,
        [ing.id, code, body.quantity, body.unitCost, expiry, body.purchaseOrderId || null, managerId],
      )
    ).rows[0];
    await db.query(
      `INSERT INTO movements (ingredient_id, lot_id, type, quantity, unit_cost, reference, created_by) VALUES ($1, $2, 'RECEIPT', $3, $4, $5, $6)`,
      [ing.id, l.id, body.quantity, body.unitCost, body.purchaseOrderId ? `PO-${body.purchaseOrderId}` : 'Nhập kho', managerId],
    );
    return l;
  });
  metrics.event('stock', 'RECEIVED');
  if (body.purchaseOrderId) metrics.event('purchase_order', 'RECEIVED');
  res.status(201).json(toLot(lot));
});

/** WASTE: spoiled or damaged goods leave the stock, with a reason (they count in the waste report). */
app.post('/manager/inventory/lots/:id/waste', async (req, res) => {
  const managerId = requireRole(req, 'MANAGER');
  const { quantity, reason } = validate(z.object({ quantity: z.number().positive(), reason: z.string().trim().min(3, 'a reason is required').max(60) }), req.body);
  const lot = await withTransaction(pool, async (db) => {
    const l0 = (await db.query('SELECT ingredient_id FROM lots WHERE id = $1', [Number(req.params.id)])).rows[0];
    if (!l0) throw notFoundError('LOT_NOT_FOUND', 'Lot not found');
    await db.query('SELECT id FROM ingredients WHERE id = $1 FOR UPDATE', [l0.ingredient_id]);
    const l = (
      await db.query(
        `UPDATE lots SET quantity_remaining = quantity_remaining - $2,
                status = CASE WHEN quantity_remaining - $2 = 0 THEN 'DEPLETED' ELSE status END
          WHERE id = $1 AND status = 'ACTIVE' AND quantity_remaining >= $2 RETURNING *`,
        [Number(req.params.id), quantity],
      )
    ).rows[0];
    if (!l) throw unprocessable('NOT_ENOUGH_IN_LOT', 'The lot does not have that much left');
    await db.query(`INSERT INTO movements (ingredient_id, lot_id, type, quantity, unit_cost, reference, created_by) VALUES ($1, $2, 'WASTE', $3, $4, $5, $6)`, [
      l.ingredient_id, l.id, quantity, l.unit_cost, reason, managerId,
    ]);
    return l;
  });
  metrics.event('stock', 'WASTED');
  await checkLowStock([lot.ingredient_id], req.id);
  // Spoiled food is a fact, so the write-off is never refused; but if what is left no longer covers the
  // portions already paid for, the manager is told how much is missing (cancel or re-buy before lunch).
  const [after] = await stockOf([lot.ingredient_id]);
  const shortfall = Math.max(0, qty(after.reserved - after.on_hand));
  res.json({ ...toLot(lot), shortfall, unit: after.unit });
});

app.get('/manager/inventory/purchase-orders', async (req, res) => {
  requireRole(req, 'MANAGER');
  const { rows } = await pool.query(
    `SELECT po.*, i.name, i.unit, i.supplier_name FROM purchase_orders po JOIN ingredients i ON i.id = po.ingredient_id ORDER BY (po.status = 'SENT') DESC, po.created_at DESC LIMIT 100`,
  );
  res.json({ items: rows.map(toPo) });
});

app.post('/manager/inventory/purchase-orders/:id/cancel', async (req, res) => {
  requireRole(req, 'MANAGER');
  const { rows } = await pool.query(`UPDATE purchase_orders SET status = 'CANCELLED' WHERE id = $1 AND status = 'SENT' RETURNING *`, [Number(req.params.id)]);
  if (!rows[0]) throw conflict('PURCHASE_ORDER_NOT_OPEN', 'Only an open purchase order can be cancelled');
  metrics.event('purchase_order', 'CANCELLED');
  res.json(toPo(rows[0]));
});

app.patch('/manager/inventory/ingredients/:id', async (req, res) => {
  requireRole(req, 'MANAGER');
  const { shelfGroup } = validate(z.object({ shelfGroup: z.enum(SHELF_GROUPS) }), req.body);
  const { rows } = await pool.query('UPDATE ingredients SET shelf_group = $2, updated_at = now() WHERE id = $1 RETURNING id', [Number(req.params.id), shelfGroup]);
  if (!rows[0]) throw notFoundError('INGREDIENT_NOT_FOUND', 'Ingredient not found');
  const [r] = await stockOf([rows[0].id]);
  res.json(toIngredient(r));
});

/** What needs attention today: lots about to expire (SHORT/LONG) and same-day goods to close at the end of the day. */
app.get('/manager/inventory/expiring', async (req, res) => {
  requireRole(req, 'MANAGER');
  const [near, plan] = await Promise.all([nearExpiryLots(), endOfDayPlan()]);
  res.json({ nearExpiry: near.map(toExpiring), sameDay: plan, alertDays: ALERT_DAYS });
});

/**
 * END OF DAY: write off what is left of the SAME_DAY goods in one action (keeping what paid orders still
 * need). Each write-off is a WASTE movement, so it appears in the daily waste report with its value.
 */
app.post('/manager/inventory/close-day', async (req, res) => {
  const managerId = requireRole(req, 'MANAGER');
  const ids = (await pool.query(`SELECT id FROM ingredients WHERE shelf_group = 'SAME_DAY' ORDER BY id`)).rows.map((r) => r.id);
  const done = await withTransaction(pool, async (db) => {
    if (ids.length) await db.query('SELECT id FROM ingredients WHERE id = ANY($1::int[]) ORDER BY id FOR UPDATE', [ids]);
    const plan = await endOfDayPlan(db);
    for (const item of plan) {
      for (const l of item.lots) {
        await db.query(
          `UPDATE lots SET quantity_remaining = quantity_remaining - $2,
                  status = CASE WHEN quantity_remaining - $2 = 0 THEN 'DEPLETED' ELSE status END
            WHERE id = $1`,
          [l.lotId, l.quantity],
        );
        await db.query(`INSERT INTO movements (ingredient_id, lot_id, type, quantity, unit_cost, reference, created_by) VALUES ($1, $2, 'WASTE', $3, $4, $5, $6)`, [
          item.ingredientId, l.lotId, l.quantity, l.unitCost, END_OF_DAY_REASON, managerId,
        ]);
      }
    }
    return plan.filter((p) => p.quantity > 0);
  });
  const lots = done.reduce((n, p) => n + p.lots.length, 0);
  if (lots) metrics.event('stock', 'END_OF_DAY', lots);
  log(SERVICE, 'info', 'end of day closed', { requestId: req.id, ingredients: done.length, lots });
  await checkLowStock(ids, req.id);
  res.json({ items: done, totalValue: done.reduce((v, p) => v + p.value, 0) });
});

app.post('/manager/inventory/jobs/run', async (req, res) => {
  requireRole(req, 'MANAGER');
  res.json(await runJobs(req.id));
});

// =====================================================================================
// Internal
// =====================================================================================

app.get('/internal/ingredients', async (req, res) => {
  const { rows } = await pool.query(`${STOCK_SQL} ORDER BY i.id`);
  res.json({ items: rows.map(toIngredient) });
});

const reserveSchema = z.object({
  orderId: z.uuid(),
  items: z.array(z.object({ ingredientId: z.number().int().positive(), quantity: z.number().positive() })).min(1),
});

/**
 * RESERVE stock for one order, all ingredients or nothing. The ingredient rows are locked in id order,
 * so two orders that both want the last portions run one after another: the second sees the reduced
 * availability and gets 409 INSUFFICIENT_STOCK. Idempotent per order id.
 */
app.post('/internal/reservations', async (req, res) => {
  const { orderId, items } = validate(reserveSchema, req.body);
  const need = new Map();
  for (const it of items) need.set(it.ingredientId, qty((need.get(it.ingredientId) || 0) + it.quantity));
  const ids = [...need.keys()].sort((a, b) => a - b);

  const result = await withTransaction(pool, async (db) => {
    const existing = (await db.query('SELECT * FROM reservations WHERE order_id = $1', [orderId])).rows;
    if (existing.length) {
      if (existing.every((r) => r.status === 'RELEASED')) throw conflict('RESERVATION_RELEASED', 'The reservation of this order was released');
      return { replayed: true };
    }
    const locked = await db.query('SELECT id FROM ingredients WHERE id = ANY($1::int[]) ORDER BY id FOR UPDATE', [ids]);
    if (locked.rowCount !== ids.length) throw notFoundError('INGREDIENT_NOT_FOUND', 'An ingredient of this order does not exist');
    const shortages = [];
    for (const r of await stockOf(ids, db)) {
      const available = qty(r.on_hand - r.reserved);
      if (available < need.get(r.id)) shortages.push({ ingredientId: r.id, name: r.name, unit: r.unit, available, required: need.get(r.id) });
    }
    if (shortages.length) {
      metrics.event('stock', 'REFUSED_INSUFFICIENT');
      throw conflict('INSUFFICIENT_STOCK', 'Not enough ingredients left for this order', { shortages });
    }
    for (const id of ids) {
      await db.query('UPDATE ingredients SET reserved = reserved + $2, updated_at = now() WHERE id = $1', [id, need.get(id)]);
      await db.query('INSERT INTO reservations (order_id, ingredient_id, quantity) VALUES ($1, $2, $3)', [orderId, id, need.get(id)]);
    }
    return { replayed: false };
  });
  if (!result.replayed) metrics.event('stock', 'RESERVED');
  res.status(result.replayed ? 200 : 201).json({ orderId, status: 'HELD', replayed: result.replayed });
  if (!result.replayed) checkLowStock(ids, req.id).catch(() => {});
});

app.post('/internal/reservations/:orderId/release', async (req, res) => {
  const orderId = validate(z.uuid(), req.params.orderId);
  const released = await withTransaction(pool, async (db) => {
    const held = (await db.query(`SELECT * FROM reservations WHERE order_id = $1 AND status = 'HELD' ORDER BY ingredient_id`, [orderId])).rows;
    if (!held.length) return 0;
    await db.query('SELECT id FROM ingredients WHERE id = ANY($1::int[]) ORDER BY id FOR UPDATE', [held.map((r) => r.ingredient_id)]);
    let n = 0;
    for (const r of held) {
      const upd = await db.query(`UPDATE reservations SET status = 'RELEASED', updated_at = now() WHERE order_id = $1 AND ingredient_id = $2 AND status = 'HELD'`, [orderId, r.ingredient_id]);
      if (upd.rowCount) {
        await db.query('UPDATE ingredients SET reserved = reserved - $2, updated_at = now() WHERE id = $1', [r.ingredient_id, r.quantity]);
        n++;
      }
    }
    return n;
  });
  if (released) metrics.event('stock', 'RELEASED');
  res.json({ orderId, released: released > 0 });
});

/**
 * CONSUME when the meal is served: take each reserved quantity from the lots, the lot that expires
 * first going first (FEFO, BR-06), skipping expired lots. Records the real cost of the lots used.
 * Idempotent: a second call returns the first result.
 */
app.post('/internal/reservations/:orderId/consume', async (req, res) => {
  const orderId = validate(z.uuid(), req.params.orderId);
  const result = await withTransaction(pool, async (db) => {
    const all = (await db.query('SELECT * FROM reservations WHERE order_id = $1 ORDER BY ingredient_id', [orderId])).rows;
    if (!all.length) throw notFoundError('RESERVATION_NOT_FOUND', 'No stock was reserved for this order');
    if (all.some((r) => r.status === 'RELEASED')) throw conflict('RESERVATION_RELEASED', 'The reservation was released (order cancelled)');
    const held = all.filter((r) => r.status === 'HELD');
    if (!held.length) return { replayed: true, cost: all.reduce((s, r) => s + Number(r.cost), 0) };
    await db.query('SELECT id FROM ingredients WHERE id = ANY($1::int[]) ORDER BY id FOR UPDATE', [held.map((r) => r.ingredient_id)]);
    let total = 0;
    for (const r of held) {
      let left = qty(r.quantity);
      let cost = 0;
      const lots = (
        await db.query(
          `SELECT * FROM lots WHERE ingredient_id = $1 AND status = 'ACTIVE' AND quantity_remaining > 0 AND expiry_date >= ${TODAY}
            ORDER BY expiry_date, id FOR UPDATE`,
          [r.ingredient_id],
        )
      ).rows;
      for (const l of lots) {
        if (left <= 0) break;
        const take = Math.min(left, qty(l.quantity_remaining));
        await db.query(
          `UPDATE lots SET quantity_remaining = quantity_remaining - $2, status = CASE WHEN quantity_remaining - $2 = 0 THEN 'DEPLETED' ELSE status END WHERE id = $1`,
          [l.id, take],
        );
        await db.query(`INSERT INTO movements (ingredient_id, lot_id, type, quantity, unit_cost, reference) VALUES ($1, $2, 'CONSUME', $3, $4, $5)`, [
          r.ingredient_id, l.id, take, l.unit_cost, orderId,
        ]);
        cost += take * Number(l.unit_cost);
        left = qty(left - take);
      }
      if (left > 0) throw conflict('STOCK_SHORTAGE', 'Some reserved stock is no longer there (spoiled or expired): check the lots', { ingredientId: r.ingredient_id, missing: left });
      await db.query('UPDATE ingredients SET reserved = reserved - $2, updated_at = now() WHERE id = $1', [r.ingredient_id, r.quantity]);
      await db.query(`UPDATE reservations SET status = 'CONSUMED', cost = $3, updated_at = now() WHERE order_id = $1 AND ingredient_id = $2`, [orderId, r.ingredient_id, cost]);
      total += cost;
    }
    return { replayed: false, cost: total, ingredientIds: held.map((r) => r.ingredient_id) };
  });
  if (!result.replayed) {
    metrics.event('stock', 'CONSUMED');
    checkLowStock(result.ingredientIds, req.id).catch(() => {});
  }
  res.json({ orderId, status: 'CONSUMED', cost: Math.round(result.cost), replayed: result.replayed });
});

app.get('/internal/reservations/:orderId', async (req, res) => {
  const orderId = validate(z.uuid(), req.params.orderId);
  const { rows } = await pool.query('SELECT * FROM reservations WHERE order_id = $1', [orderId]);
  const statuses = [...new Set(rows.map((r) => r.status))];
  res.json({ orderId, status: rows.length ? (statuses.length === 1 ? statuses[0] : 'MIXED') : null, items: rows.map((r) => ({ ingredientId: r.ingredient_id, quantity: qty(r.quantity), status: r.status })) });
});

app.get('/internal/reports/day', async (req, res) => {
  const { date } = validate(z.object({ date: z.iso.date() }), req.query);
  const day = `(m.created_at AT TIME ZONE 'Asia/Ho_Chi_Minh')::date = $1`;
  const consumed = (
    await pool.query(
      `SELECT reference AS order_id, ingredient_id, sum(quantity) AS quantity, sum(quantity * unit_cost) AS cost
         FROM movements m WHERE type = 'CONSUME' AND ${day} AND reference ~ '^[0-9a-f-]{36}$'
        GROUP BY reference, ingredient_id ORDER BY reference, ingredient_id`,
      [date],
    )
  ).rows;
  const byOrder = new Map();
  for (const c of consumed) {
    const o = byOrder.get(c.order_id) || { orderId: c.order_id, cost: 0, byIngredient: [] };
    o.cost += Number(c.cost);
    o.byIngredient.push({ ingredientId: c.ingredient_id, quantity: qty(c.quantity), cost: Number(c.cost) });
    byOrder.set(c.order_id, o);
  }
  const waste = (
    await pool.query(
      `SELECT i.name, i.unit, m.reference AS reason, sum(m.quantity) AS quantity, sum(m.quantity * m.unit_cost) AS value
         FROM movements m JOIN ingredients i ON i.id = m.ingredient_id WHERE m.type = 'WASTE' AND ${day} GROUP BY i.name, i.unit, m.reference ORDER BY value DESC`,
      [date],
    )
  ).rows;
  const receipts = (await pool.query(`SELECT COALESCE(sum(quantity * unit_cost), 0) AS v FROM movements m WHERE type = 'RECEIPT' AND ${day}`, [date])).rows[0].v;
  res.json({
    date,
    foodCostByOrder: [...byOrder.values()].map((o) => ({ ...o, cost: Math.round(o.cost) })),
    waste: waste.map((w) => ({ ingredient: w.name, unit: w.unit, reason: w.reason, quantity: qty(w.quantity), value: Math.round(w.value) })),
    wasteValue: Math.round(waste.reduce((s, w) => s + Number(w.value), 0)),
    receiptsValue: Math.round(receipts),
  });
});

// =====================================================================================
// Jobs: expiry write-off (BR-07) and low-stock purchase orders (BR-08), every minute
// =====================================================================================

/**
 * The stock job. Low stock is checked on every run (stock changes all day long). The expiry part (write
 * off expired lots, send the "sắp hết hạn" alerts) only needs to run once per business day, because an
 * expiry date is fixed when the goods are received; a manual run (or a reset) forces it.
 */
let lastDailyRun = null;
async function runJobs(requestId = 'stock-job', { force = true } = {}) {
  const today = (await pool.query(`SELECT ${TODAY}::text AS d`)).rows[0].d;
  const daily = force || lastDailyRun !== today;
  let written = 0;
  let alerts = 0;
  if (daily) {
    written = await writeOffExpired(requestId);
    alerts = await sendExpiryAlerts(requestId);
    lastDailyRun = today;
  }
  const ids = (await pool.query('SELECT id FROM ingredients ORDER BY id')).rows.map((r) => r.id);
  const before = (await pool.query(`SELECT count(*)::int AS n FROM purchase_orders WHERE status = 'SENT'`)).rows[0].n;
  await checkLowStock(ids, requestId);
  const after = (await pool.query(`SELECT count(*)::int AS n FROM purchase_orders WHERE status = 'SENT'`)).rows[0].n;
  return { expiredLotsWrittenOff: written, purchaseOrdersSent: after - before, nearExpiryAlerts: alerts, dailyCheck: daily };
}

async function writeOffExpired(requestId) {
  const expired = (await pool.query(`SELECT id, ingredient_id FROM lots WHERE status = 'ACTIVE' AND expiry_date < ${TODAY} ORDER BY ingredient_id, id`)).rows;
  let written = 0;
  for (const e of expired) {
    await withTransaction(pool, async (db) => {
      await db.query('SELECT id FROM ingredients WHERE id = $1 FOR UPDATE', [e.ingredient_id]);
      const l = (await db.query(`SELECT * FROM lots WHERE id = $1 AND status = 'ACTIVE' FOR UPDATE`, [e.id])).rows[0];
      if (!l) return;
      await db.query(`UPDATE lots SET status = 'EXPIRED', quantity_remaining = 0 WHERE id = $1`, [l.id]);
      if (Number(l.quantity_remaining) > 0) {
        await db.query(`INSERT INTO movements (ingredient_id, lot_id, type, quantity, unit_cost, reference) VALUES ($1, $2, 'WASTE', $3, $4, 'Hết hạn sử dụng')`, [
          l.ingredient_id, l.id, l.quantity_remaining, l.unit_cost,
        ]);
        written++;
      }
    });
  }
  if (written) {
    metrics.event('stock', 'EXPIRED', written);
    log(SERVICE, 'info', 'expired lots written off', { requestId, lots: written });
  }
  return written;
}

const scheduled = () => runJobs('stock-job', { force: false }).catch((err) => log(SERVICE, 'error', 'stock job failed', { error: err.message }));
setTimeout(scheduled, 3000).unref();
setInterval(scheduled, JOB_INTERVAL_MS).unref();

start(app, SERVICE, PORT);
