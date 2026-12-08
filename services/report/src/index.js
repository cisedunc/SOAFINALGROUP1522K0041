/**
 * report-service — the manager's daily figures (no database: it combines what the other services own)
 *
 * Manager (gateway: role MANAGER):
 *   GET /manager/reports/daily?date=YYYY-MM-DD
 *     revenue, refunds, portions sold per dish, real food cost (from the lots consumed),
 *     gross margin per dish, waste (expired / spoiled), goods received, open purchase orders
 *
 * Food cost is the cost of the exact lots each served order used (inventory movements), not an estimate.
 * When one order holds several dishes, each ingredient's real cost is split between the dishes in
 * proportion to how much of that ingredient each dish's recipe needs (chicken goes only to the chicken
 * dish; rice is shared by the rice dishes), so the margin per dish is accurate, not a price-based guess.
 */
const { z } = require('zod');
const { createApp, start } = require('../../../shared/app');
const { createClient, requireRole } = require('../../../shared/http');
const { validate } = require('../../../shared/errors');

const SERVICE = 'report-service';
const PORT = Number(process.env.PORT || 3007);
const order = createClient(process.env.ORDER_URL || 'http://localhost:3003', 'order-service');
const menu = createClient(process.env.MENU_URL || 'http://localhost:3002', 'menu-service');
const inventory = createClient(process.env.INVENTORY_URL || 'http://localhost:3005', 'inventory-service');
const app = createApp(SERVICE);

const vnToday = () => new Date(Date.now() + 7 * 3600e3).toISOString().slice(0, 10);

app.get('/manager/reports/daily', async (req, res) => {
  requireRole(req, 'MANAGER');
  const date = req.query.date ? validate(z.iso.date(), req.query.date) : vnToday();
  const [sales, recipes, stock, ingredients] = await Promise.all([
    order('GET', `/internal/reports/day?date=${date}`, { requestId: req.id }),
    menu('GET', '/internal/recipes', { requestId: req.id }),
    inventory('GET', `/internal/reports/day?date=${date}`, { requestId: req.id }),
    inventory('GET', '/internal/ingredients', { requestId: req.id }),
  ]);
  const costOf = new Map(stock.foodCostByOrder.map((c) => [c.orderId, c]));
  const recipeOf = new Map(recipes.items.map((d) => [d.dishId, new Map(d.recipe.map((r) => [r.ingredientId, r.quantity]))]));

  // Split one served order's real cost between its dishes, ingredient by ingredient.
  function costPerLine(o, consumed) {
    const share = o.items.map(() => 0);
    for (const ing of consumed.byIngredient) {
      const need = o.items.map((i) => (recipeOf.get(i.dishId)?.get(ing.ingredientId) || 0) * i.quantity);
      const total = need.reduce((a, b) => a + b, 0);
      o.items.forEach((i, k) => {
        share[k] += total ? (ing.cost * need[k]) / total : (ing.cost * i.quantity * i.unitPrice) / o.total; // recipe changed since: fall back to price
      });
    }
    return share;
  }
  const sold = sales.orders.filter((o) => ['PAID', 'PREPARING', 'READY', 'SERVED'].includes(o.status));
  const byStatus = {};
  for (const o of sales.orders) byStatus[o.status] = (byStatus[o.status] || 0) + 1;

  const dishes = new Map();
  for (const o of sold) {
    const consumed = costOf.get(o.id); // only served orders have consumed stock
    const lineCost = consumed ? costPerLine(o, consumed) : null;
    for (const [k, i] of o.items.entries()) {
      const d = dishes.get(i.dishId) || { dishId: i.dishId, dishName: i.dishName, portions: 0, revenue: 0, servedRevenue: 0, foodCost: 0 };
      d.portions += i.quantity;
      d.revenue += i.quantity * i.unitPrice;
      if (lineCost) {
        d.servedRevenue += i.quantity * i.unitPrice;
        d.foodCost += lineCost[k];
      }
      dishes.set(i.dishId, d);
    }
  }
  const perDish = [...dishes.values()].map((d) => ({
    ...d,
    foodCost: Math.round(d.foodCost),
    grossMargin: d.servedRevenue - Math.round(d.foodCost),
    foodCostPct: d.servedRevenue ? Math.round((d.foodCost / d.servedRevenue) * 1000) / 10 : null,
  }));
  const revenue = sold.reduce((s, o) => s + o.total, 0);
  const foodCost = stock.foodCostByOrder.reduce((s, c) => s + c.cost, 0);
  res.json({
    date,
    orders: { total: sales.orders.length, byStatus },
    revenue,
    refunded: sales.orders.filter((o) => o.status === 'CANCELLED').reduce((s, o) => s + o.total, 0),
    servedRevenue: perDish.reduce((s, d) => s + d.servedRevenue, 0),
    foodCost,
    grossMargin: perDish.reduce((s, d) => s + d.servedRevenue, 0) - foodCost,
    perDish: perDish.sort((a, b) => b.portions - a.portions),
    waste: stock.waste,
    wasteValue: stock.wasteValue,
    receiptsValue: stock.receiptsValue,
    lowStock: ingredients.items.filter((i) => i.low).map((i) => ({ name: i.name, available: i.available, unit: i.unit, reorderPoint: i.reorderPoint, purchaseOrder: i.openPurchaseOrder })),
  });
});

start(app, SERVICE, PORT);
