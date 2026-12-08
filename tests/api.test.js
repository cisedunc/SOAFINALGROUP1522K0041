/**
 * API tests through the gateway, against a freshly reset database:
 *   npm run db:reset && npm test
 * Each block follows one business rule end to end (order -> wallet -> stock -> kitchen -> report).
 */
const { test, describe, before } = require('node:test');
const assert = require('node:assert/strict');
const { api, login, placeOrder, emails, randomUUID } = require('./helpers');

const vnToday = () => new Date(Date.now() + 7 * 3600e3).toISOString().slice(0, 10);
const TODAY = vnToday();
const t = {};

async function ingredient(name) {
  const r = await api('GET', '/manager/inventory/ingredients', { token: t.quanly });
  return r.body.items.find((i) => i.name === name);
}
async function menuItem(dishId, token = t.an) {
  return (await api('GET', '/menu/today', { token })).body.items.find((d) => d.dishId === dishId);
}
async function balance(token) {
  return (await api('GET', '/users/me', { token })).body.balance;
}
const ticketsOf = async () => (await api('GET', '/kitchen/tickets', { token: t.bep })).body.items;

before(async () => {
  for (const u of ['an', 'binh', 'chau', 'dung', 'em', 'bep', 'quanly']) t[u] = await login(u);
  // Make today's menu open all day so the tests do not depend on the clock
  const r = await api('PUT', `/manager/menus/${TODAY}`, {
    token: t.quanly,
    body: { items: [1, 2, 3, 4].map((dishId) => ({ dishId, saleFrom: '00:00', saleUntil: '23:59' })) },
  });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  await api('POST', '/manager/inventory/jobs/run', { token: t.quanly });
});

describe('Authentication and roles', () => {
  test('wrong password is refused', async () => {
    const r = await api('POST', '/auth/login', { body: { username: 'an', password: 'sai' } });
    assert.equal(r.status, 401);
  });
  test('no token -> 401, bad token -> 401', async () => {
    assert.equal((await api('GET', '/menu/today')).status, 401);
    assert.equal((await api('GET', '/menu/today', { token: 'abc' })).status, 401);
  });
  test('employee cannot open manager or kitchen screens', async () => {
    assert.equal((await api('GET', '/manager/reports/daily', { token: t.an })).status, 403);
    assert.equal((await api('GET', '/kitchen/tickets', { token: t.an })).status, 403);
    assert.equal((await api('GET', '/manager/inventory/ingredients', { token: t.bep })).status, 403);
  });
  test('kitchen staff cannot order', async () => {
    assert.equal((await placeOrder(t.bep, [{ dishId: 1, quantity: 1 }])).status, 403);
  });
});

describe('Menu of the day is driven by the stock', () => {
  test('portions left = the scarcest ingredient of the recipe', async () => {
    const suon = await ingredient('Sườn heo');
    assert.equal(suon.available, 750); // 750 g left, recipe 150 g
    assert.equal((await menuItem(2)).portionsAvailable, 5);
    assert.ok(suon.low, 'below the reorder point');
  });
  test('a recipe with an unknown ingredient is refused', async () => {
    const r = await api('POST', '/manager/dishes', {
      token: t.quanly,
      body: { name: 'Món thử', price: 30000, recipe: [{ ingredientId: 999, quantity: 100 }] },
    });
    assert.equal(r.status, 422);
    assert.equal(r.body.code, 'UNKNOWN_INGREDIENT');
  });
  test('a past date cannot get a menu', async () => {
    const r = await api('PUT', '/manager/menus/2020-01-01', { token: t.quanly, body: { items: [{ dishId: 1 }] } });
    assert.equal(r.status, 422);
  });
});

describe('Ordering: validation', () => {
  test('Idempotency-Key is required', async () => {
    const r = await api('POST', '/orders', { token: t.an, body: { items: [{ dishId: 1, quantity: 1 }] } });
    assert.equal(r.status, 400);
  });
  test('empty order, 6 portions, long note -> 400', async () => {
    assert.equal((await placeOrder(t.an, [])).status, 400);
    assert.equal((await placeOrder(t.an, [{ dishId: 1, quantity: 6 }])).status, 400);
    assert.equal((await placeOrder(t.an, [{ dishId: 1, quantity: 1 }], { note: 'x'.repeat(151) })).status, 400);
  });
  test('a dish not on today\'s menu -> 422', async () => {
    const r = await placeOrder(t.an, [{ dishId: 99, quantity: 1 }]);
    assert.equal(r.status, 422);
    assert.equal(r.body.code, 'DISH_NOT_ON_MENU');
  });
  test('an invalid or unknown order id -> 404', async () => {
    assert.equal((await api('GET', '/orders/abc', { token: t.an })).status, 404);
    assert.equal((await api('GET', `/orders/${randomUUID()}`, { token: t.an })).status, 404);
  });
});

describe('Ordering: pay from the wallet and reserve the ingredients', () => {
  test('a paid order debits the wallet, reserves stock, reaches the kitchen and emails a pickup code', async () => {
    const before = await balance(t.an);
    const ga = await ingredient('Đùi gà');
    const r = await placeOrder(t.an, [{ dishId: 1, quantity: 2 }], { note: 'Thêm cơm' });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    const o = r.body.order;
    assert.equal(o.status, 'PAID');
    assert.equal(o.total, 70000);
    assert.match(o.pickupCode, /^[A-HJ-NP-Z2-9]{6}$/);
    t.order1 = o;

    assert.equal(await balance(t.an), before - 70000);
    const ga2 = await ingredient('Đùi gà');
    assert.equal(ga2.reserved - ga.reserved, 360); // 2 x 180 g held, not yet taken from the lots
    assert.equal(ga2.onHand, ga.onHand);
    const ticket = (await ticketsOf()).find((x) => x.orderId === o.id);
    assert.equal(ticket.status, 'QUEUED');
    assert.equal(ticket.note, 'Thêm cơm');
    const mail = await emails('an', o.pickupCode);
    assert.ok(mail.length, 'confirmation email with the pickup code');
  });

  test('the same Idempotency-Key twice -> one order, one payment', async () => {
    const key = randomUUID();
    const before = await balance(t.binh);
    const a = await placeOrder(t.binh, [{ dishId: 4, quantity: 1 }], { key });
    const b = await placeOrder(t.binh, [{ dishId: 4, quantity: 1 }], { key });
    assert.equal(a.status, 201);
    assert.equal(b.status, 200);
    assert.equal(b.body.replayed, true);
    assert.equal(b.body.order.id, a.body.order.id);
    assert.equal(await balance(t.binh), before - 30000);
  });

  test('not enough money -> 422, the reserved ingredients are given back', async () => {
    const bo = await ingredient('Thịt bò');
    const r = await placeOrder(t.chau, [{ dishId: 3, quantity: 2 }]); // 80,000 > 60,000
    assert.equal(r.status, 422);
    assert.equal(r.body.code, 'INSUFFICIENT_BALANCE');
    assert.equal(await balance(t.chau), 60000);
    assert.equal((await ingredient('Thịt bò')).reserved, bo.reserved);
    const mine = (await api('GET', '/orders/me', { token: t.chau })).body.items;
    assert.equal(mine[0].status, 'FAILED');
  });

  test('not enough ingredients -> 409 with what is missing, nobody is charged', async () => {
    const before = await balance(t.dung);
    const r = await placeOrder(t.dung, [{ dishId: 2, quantity: 5 }]); // 5 x 150 g = all 750 g of sườn: OK
    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.equal((await menuItem(2)).portionsAvailable, 0);
    const r2 = await placeOrder(t.em, [{ dishId: 2, quantity: 1 }]);
    assert.equal(r2.status, 409);
    assert.equal(r2.body.code, 'INSUFFICIENT_STOCK');
    assert.equal(r2.body.details.shortages[0].name, 'Sườn heo');
    assert.equal(await balance(t.em), 250000);
    assert.equal(await balance(t.dung), before - 190000);
    t.dungOrder = r.body.order;
  });
});

describe('Kitchen: prepare, call, hand over by pickup code', () => {
  test('serving before the dish is ready -> 409', async () => {
    const r = await api('POST', '/kitchen/serve', { token: t.bep, body: { pickupCode: t.order1.pickupCode } });
    assert.equal(r.status, 409);
    assert.equal(r.body.code, 'NOT_READY');
  });
  test('start twice -> second press refused', async () => {
    const a = await api('POST', `/kitchen/tickets/${t.order1.id}/start`, { token: t.bep });
    const b = await api('POST', `/kitchen/tickets/${t.order1.id}/start`, { token: t.bep });
    assert.equal(a.status, 200);
    assert.equal(b.status, 409);
  });
  test('ready -> the employee gets a "ready" email', async () => {
    const r = await api('POST', `/kitchen/tickets/${t.order1.id}/ready`, { token: t.bep });
    assert.equal(r.status, 200);
    assert.ok((await emails('an', 'sẵn sàng')).length);
    assert.equal((await api('GET', `/orders/${t.order1.id}`, { token: t.an })).body.status, 'READY');
  });
  test('wrong pickup code -> 404', async () => {
    const r = await api('POST', '/kitchen/serve', { token: t.bep, body: { pickupCode: 'ZZZZZZ' } });
    assert.equal(r.status, 404);
  });
  test('serve: ingredients leave the lots first-expiry-first (FEFO), the hold is cleared', async () => {
    const lotsBefore = (await api('GET', '/manager/inventory/ingredients/6/lots', { token: t.quanly })).body.items;
    const rau = await ingredient('Rau cải');
    const r = await api('POST', '/kitchen/serve', { token: t.bep, body: { pickupCode: t.order1.pickupCode.toLowerCase() } });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.status, 'SERVED');
    const lotsAfter = (await api('GET', '/manager/inventory/ingredients/6/lots', { token: t.quanly })).body.items;
    const expiringToday = (ls) => ls.find((l) => l.expiryDate === TODAY);
    assert.equal(expiringToday(lotsBefore).quantityRemaining - expiringToday(lotsAfter).quantityRemaining, 160); // 2 x 80 g from the oldest lot
    const rau2 = await ingredient('Rau cải');
    assert.equal(rau.onHand - rau2.onHand, 160);
    assert.equal(rau.reserved - rau2.reserved, 160);
    assert.equal((await api('GET', `/orders/${t.order1.id}`, { token: t.an })).body.status, 'SERVED');
  });
  test('the same code served again -> 409, stock is not taken twice', async () => {
    const before = await ingredient('Đùi gà');
    const r = await api('POST', '/kitchen/serve', { token: t.bep, body: { pickupCode: t.order1.pickupCode } });
    assert.equal(r.status, 409);
    assert.equal(r.body.code, 'ALREADY_SERVED');
    assert.equal((await ingredient('Đùi gà')).onHand, before.onHand);
  });
});

describe('Cancelling an order (sold out, wrong order)', () => {
  test('an employee cannot cancel', async () => {
    assert.equal((await api('POST', `/staff/orders/${t.dungOrder.id}/cancel`, { token: t.dung, body: { reason: 'đổi ý' } })).status, 403);
  });
  test('a reason is required', async () => {
    assert.equal((await api('POST', `/staff/orders/${t.dungOrder.id}/cancel`, { token: t.quanly, body: {} })).status, 400);
  });
  test('cancel a paid order: refund, ingredients back on sale, ticket removed, email', async () => {
    const before = await balance(t.dung);
    const r = await api('POST', `/staff/orders/${t.dungOrder.id}/cancel`, { token: t.quanly, body: { reason: 'Bếp hết than nướng' } });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.status, 'CANCELLED');
    assert.equal(await balance(t.dung), before + 190000);
    assert.equal((await menuItem(2)).portionsAvailable, 5);
    assert.equal((await ticketsOf()).find((x) => x.orderId === t.dungOrder.id).status, 'CANCELLED');
    assert.ok((await emails('dung', 'hoàn vào ví')).length);
  });
  test('cancel after the kitchen has started -> 409, nothing changes', async () => {
    const o = (await placeOrder(t.em, [{ dishId: 4, quantity: 1 }])).body.order;
    await api('POST', `/kitchen/tickets/${o.id}/start`, { token: t.bep });
    const before = await balance(t.em);
    const r = await api('POST', `/staff/orders/${o.id}/cancel`, { token: t.quanly, body: { reason: 'thử hủy' } });
    assert.equal(r.status, 409);
    assert.equal(await balance(t.em), before);
  });
});

describe('Stock: receiving, waste, expiry, purchase orders', () => {
  test('low stock produced one purchase order to the supplier', async () => {
    const pos = (await api('GET', '/manager/inventory/purchase-orders', { token: t.quanly })).body.items;
    const open = pos.filter((p) => p.ingredientName === 'Sườn heo' && p.status === 'SENT');
    assert.equal(open.length, 1);
    t.po = open[0];
    assert.ok((await emails('', `Đơn đặt hàng PO-${t.po.id}`)).length, 'purchase order emailed to the supplier');
    await api('POST', '/manager/inventory/jobs/run', { token: t.quanly });
    const again = (await api('GET', '/manager/inventory/purchase-orders', { token: t.quanly })).body.items;
    assert.equal(again.filter((p) => p.ingredientName === 'Sườn heo' && p.status === 'SENT').length, 1, 'no duplicate order');
  });
  test('an expiry date in the past is refused', async () => {
    const r = await api('POST', '/manager/inventory/receipts', { token: t.quanly, body: { ingredientId: 3, quantity: 1000, unitCost: 95, expiryDate: '2020-01-01' } });
    assert.equal(r.status, 422);
  });
  test('receiving the delivery adds a lot and closes the purchase order', async () => {
    const r = await api('POST', '/manager/inventory/receipts', { token: t.quanly, body: { ingredientId: 3, quantity: 8000, unitCost: 92, purchaseOrderId: t.po.id } });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.equal(r.body.quantityRemaining, 8000);
    assert.ok(r.body.expiryDate > TODAY, 'expiry from the shelf life');
    const po = (await api('GET', '/manager/inventory/purchase-orders', { token: t.quanly })).body.items.find((p) => p.id === t.po.id);
    assert.equal(po.status, 'RECEIVED');
    assert.equal((await menuItem(2)).portionsAvailable, Math.floor((750 + 8000) / 150));
    const twice = await api('POST', '/manager/inventory/receipts', { token: t.quanly, body: { ingredientId: 3, quantity: 10, unitCost: 92, purchaseOrderId: t.po.id } });
    assert.equal(twice.status, 409);
  });
  test('spoiled goods are written off as waste', async () => {
    const lots = (await api('GET', '/manager/inventory/ingredients/7/lots', { token: t.quanly })).body.items;
    const r = await api('POST', `/manager/inventory/lots/${lots[0].id}/waste`, { token: t.quanly, body: { quantity: 300, reason: 'Đậu hũ bị chua' } });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const tooMuch = await api('POST', `/manager/inventory/lots/${lots[0].id}/waste`, { token: t.quanly, body: { quantity: 1e6, reason: 'quá nhiều' } });
    assert.equal(tooMuch.status, 422);
  });
});

describe('Daily report: real food cost and margin per dish', () => {
  test('food cost comes from the lots actually used', async () => {
    const r = await api('GET', `/manager/reports/daily?date=${TODAY}`, { token: t.quanly });
    assert.equal(r.status, 200);
    const ga = r.body.perDish.find((d) => d.dishId === 1);
    // order1: 2 x (200 g gạo @16 + 180 g gà @58 + 80 g rau @20 from the lot expiring today) = 2 x 15,240
    assert.equal(ga.foodCost, 30480);
    assert.equal(ga.grossMargin, 70000 - 30480);
    assert.ok(r.body.waste.some((w) => w.reason === 'Hết hạn sử dụng' && w.ingredient === 'Đùi gà'), 'expired lot');
    assert.ok(r.body.waste.some((w) => w.reason === 'Đậu hũ bị chua'));
    assert.ok(r.body.refunded >= 190000);
  });
});

describe('Wallet top-up at the counter', () => {
  test('top-up once per Idempotency-Key', async () => {
    const key = randomUUID();
    const before = await balance(t.chau);
    const a = await api('POST', '/manager/wallets/3/topups', { token: t.quanly, body: { amount: 100000, note: 'Tiền mặt' }, headers: { 'idempotency-key': key } });
    const b = await api('POST', '/manager/wallets/3/topups', { token: t.quanly, body: { amount: 100000, note: 'Tiền mặt' }, headers: { 'idempotency-key': key } });
    assert.equal(a.status, 201);
    assert.equal(b.status, 200);
    assert.equal(await balance(t.chau), before + 100000);
  });
  test('below 10,000 VND -> 400', async () => {
    const r = await api('POST', '/manager/wallets/3/topups', { token: t.quanly, body: { amount: 5000 }, headers: { 'idempotency-key': randomUUID() } });
    assert.equal(r.status, 400);
  });
});

describe('Shelf-life groups: alerts and end of day', () => {
  test('each ingredient has a group; lots about to expire are listed and alerted once', async () => {
    const ings = (await api('GET', '/manager/inventory/ingredients', { token: t.quanly })).body.items;
    assert.equal(ings.find((i) => i.name === 'Bún tươi').shelfGroup, 'SAME_DAY');
    assert.equal(ings.find((i) => i.name === 'Rau cải').shelfGroup, 'SHORT');
    assert.equal(ings.find((i) => i.name === 'Gạo tẻ').shelfGroup, 'LONG');
    const r = await api('GET', '/manager/inventory/expiring', { token: t.quanly });
    assert.equal(r.status, 200);
    const rau = r.body.nearExpiry.find((l) => l.ingredientName === 'Rau cải' && l.expiryDate === TODAY);
    assert.ok(rau, 'the rau cải lot expiring today is listed');
    assert.equal(rau.daysLeft, 0);
    assert.ok(rau.alerted, 'already alerted by the daily check');
    assert.ok(!r.body.nearExpiry.some((l) => l.shelfGroup === 'SAME_DAY'), 'same-day goods are closed daily, not alerted');
    assert.ok((await emails('', 'Sắp hết hạn')).length, 'managers got the near-expiry email');
    const job = await api('POST', '/manager/inventory/jobs/run', { token: t.quanly });
    assert.equal(job.body.nearExpiryAlerts, 0, 'a lot is alerted only once');
  });
  test('the manager can change the group; anything else is refused', async () => {
    const bad = await api('PATCH', '/manager/inventory/ingredients/8', { token: t.quanly, body: { shelfGroup: 'WEEKLY' } });
    assert.equal(bad.status, 400);
    const emp = await api('PATCH', '/manager/inventory/ingredients/8', { token: t.an, body: { shelfGroup: 'SHORT' } });
    assert.equal(emp.status, 403);
    const ok = await api('PATCH', '/manager/inventory/ingredients/8', { token: t.quanly, body: { shelfGroup: 'SHORT' } });
    assert.equal(ok.status, 200);
    assert.equal(ok.body.shelfGroup, 'SHORT');
    await api('PATCH', '/manager/inventory/ingredients/8', { token: t.quanly, body: { shelfGroup: 'LONG' } });
  });
  test('closing the day writes off the same-day leftovers once, keeping what paid orders need', async () => {
    const before = (await api('GET', '/manager/inventory/expiring', { token: t.quanly })).body.sameDay.find((s) => s.ingredientName === 'Bún tươi');
    assert.equal(before.quantity, before.onHand - before.reserved);
    const emp = await api('POST', '/manager/inventory/close-day', { token: t.an });
    assert.equal(emp.status, 403);
    const r = await api('POST', '/manager/inventory/close-day', { token: t.quanly });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const bun = r.body.items.find((i) => i.ingredientName === 'Bún tươi');
    assert.equal(bun.quantity, before.quantity);
    const after = (await api('GET', '/manager/inventory/ingredients', { token: t.quanly })).body.items.find((i) => i.name === 'Bún tươi');
    assert.equal(after.onHand, before.reserved, 'only the reserved part is left');
    const twice = await api('POST', '/manager/inventory/close-day', { token: t.quanly });
    assert.equal(twice.body.items.length, 0, 'nothing left to close');
    const rep = await api('GET', `/manager/reports/daily?date=${TODAY}`, { token: t.quanly });
    assert.ok(rep.body.waste.some((w) => w.reason === 'Cuối ngày – hàng trong ngày' && w.ingredient === 'Bún tươi'), 'in the waste report');
  });
});
