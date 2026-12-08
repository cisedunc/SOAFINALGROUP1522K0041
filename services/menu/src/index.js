/**
 * menu-service — dishes, recipes and the menu of the day (core function 1)
 * DB: menu_db
 *
 * Everyone signed in:
 *   GET  /menu/today                   today's dishes, price, how many portions can still be sold, ordering open?
 * Manager (gateway: role MANAGER):
 *   GET  /manager/dishes               dishes with their recipe (ingredient, quantity per portion)
 *   POST /manager/dishes               { name, description, price, recipe: [{ ingredientId, quantity }] }
 *   PUT  /manager/dishes/:id           same body; replaces the recipe
 *   GET  /manager/menus/:date          the menu of one day
 *   PUT  /manager/menus/:date          { items: [{ dishId, saleFrom, saleUntil }] }  publish / change a day's menu
 * Internal:
 *   GET  /internal/recipes             every dish's recipe (report-service splits the real food cost per dish)
 *   POST /internal/quote               { items: [{ dishId, quantity }] }  -> priced lines + ingredients to reserve
 *
 * Portions available (F1) are NOT typed in: for each dish,
 *   portions = min over its recipe of floor(available stock of the ingredient / quantity per portion)
 * so the menu always matches what the kitchen can really cook.
 */
const { z } = require('zod');
const { createApp, start } = require('../../../shared/app');
const { createPool, withTransaction } = require('../../../shared/db');
const { createClient, currentUserId, requireRole } = require('../../../shared/http');
const metrics = require('../../../shared/metrics');
const { validate, notFoundError, conflict, unprocessable } = require('../../../shared/errors');

const SERVICE = 'menu-service';
const PORT = Number(process.env.PORT || 3002);
const TZ_NOW = `(now() AT TIME ZONE 'Asia/Ho_Chi_Minh')`;

const pool = createPool(process.env.DATABASE_URL || 'postgres://postgres:postgres@localhost:5432/menu_db');
const inventory = createClient(process.env.INVENTORY_URL || 'http://localhost:3005', 'inventory-service');
const app = createApp(SERVICE);
metrics.declare('quote', ['OK', 'NOT_ON_MENU', 'ORDERING_CLOSED']);

async function recipesOf(dishIds, db = pool) {
  const { rows } = await db.query('SELECT * FROM recipe_items WHERE dish_id = ANY($1::int[]) ORDER BY dish_id, ingredient_id', [dishIds]);
  const map = new Map();
  for (const r of rows) {
    if (!map.has(r.dish_id)) map.set(r.dish_id, []);
    map.get(r.dish_id).push({ ingredientId: r.ingredient_id, quantity: Number(r.quantity) });
  }
  return map;
}

async function ingredientsById(requestId) {
  const items = (await inventory('GET', '/internal/ingredients', { requestId })).items;
  return new Map(items.map((i) => [i.id, i]));
}

function portionsFor(recipe, ingredients) {
  if (!recipe?.length) return 0;
  return Math.max(0, Math.min(...recipe.map((r) => Math.floor((ingredients.get(r.ingredientId)?.available ?? 0) / r.quantity))));
}

const hhmm = (t) => String(t).slice(0, 5);

// =====================================================================================
// Menu of the day
// =====================================================================================

app.get('/menu/today', async (req, res) => {
  currentUserId(req);
  const { rows } = await pool.query(
    `SELECT d.*, m.sale_from, m.sale_until, ${TZ_NOW}::date AS today,
            (${TZ_NOW}::time BETWEEN m.sale_from AND m.sale_until) AS open
       FROM daily_menu_items m JOIN dishes d ON d.id = m.dish_id
      WHERE m.menu_date = ${TZ_NOW}::date AND d.active ORDER BY d.id`,
  );
  const recipes = await recipesOf(rows.map((r) => r.id));
  const ingredients = await ingredientsById(req.id);
  res.json({
    date: rows[0]?.today ?? (await pool.query(`SELECT ${TZ_NOW}::date AS d`)).rows[0].d,
    items: rows.map((d) => ({
      dishId: d.id,
      name: d.name,
      description: d.description,
      price: d.price,
      saleFrom: hhmm(d.sale_from),
      saleUntil: hhmm(d.sale_until),
      orderingOpen: d.open,
      portionsAvailable: portionsFor(recipes.get(d.id), ingredients),
    })),
  });
});

// =====================================================================================
// Manager: dishes, recipes, menus
// =====================================================================================

app.get('/manager/dishes', async (req, res) => {
  requireRole(req, 'MANAGER');
  const { rows } = await pool.query('SELECT * FROM dishes ORDER BY id');
  const recipes = await recipesOf(rows.map((r) => r.id));
  const ingredients = await ingredientsById(req.id);
  res.json({
    items: rows.map((d) => ({
      id: d.id,
      name: d.name,
      description: d.description,
      price: d.price,
      active: d.active,
      portionsAvailable: portionsFor(recipes.get(d.id), ingredients),
      recipe: (recipes.get(d.id) || []).map((r) => ({ ...r, ingredientName: ingredients.get(r.ingredientId)?.name, unit: ingredients.get(r.ingredientId)?.unit })),
    })),
    ingredients: [...ingredients.values()].map((i) => ({ id: i.id, name: i.name, unit: i.unit })),
  });
});

const dishSchema = z.object({
  name: z.string().trim().min(2).max(100),
  description: z.string().trim().max(300).default(''),
  price: z.number().int('price must be whole VND').min(5_000).max(500_000),
  active: z.boolean().default(true),
  recipe: z.array(z.object({ ingredientId: z.number().int().positive(), quantity: z.number().positive().max(100_000) })).min(1, 'a dish needs a recipe'),
});

async function checkIngredients(recipe, requestId) {
  const known = await ingredientsById(requestId);
  const unknown = recipe.filter((r) => !known.has(r.ingredientId)).map((r) => r.ingredientId);
  if (unknown.length) throw unprocessable('UNKNOWN_INGREDIENT', 'The recipe uses an ingredient that is not in stock management', { unknown });
  if (new Set(recipe.map((r) => r.ingredientId)).size !== recipe.length) throw unprocessable('DUPLICATE_INGREDIENT', 'An ingredient appears twice in the recipe');
}

async function saveDish(id, body, db) {
  const d = id
    ? (await db.query('UPDATE dishes SET name = $2, description = $3, price = $4, active = $5, updated_at = now() WHERE id = $1 RETURNING *', [id, body.name, body.description, body.price, body.active])).rows[0]
    : (await db.query('INSERT INTO dishes (name, description, price, active) VALUES ($1, $2, $3, $4) RETURNING *', [body.name, body.description, body.price, body.active])).rows[0];
  if (!d) throw notFoundError('DISH_NOT_FOUND', 'Dish not found');
  await db.query('DELETE FROM recipe_items WHERE dish_id = $1', [d.id]);
  for (const r of body.recipe) await db.query('INSERT INTO recipe_items (dish_id, ingredient_id, quantity) VALUES ($1, $2, $3)', [d.id, r.ingredientId, r.quantity]);
  return d;
}

app.post('/manager/dishes', async (req, res) => {
  requireRole(req, 'MANAGER');
  const body = validate(dishSchema, req.body);
  await checkIngredients(body.recipe, req.id);
  try {
    const d = await withTransaction(pool, (db) => saveDish(null, body, db));
    res.status(201).json({ id: d.id, name: d.name, price: d.price });
  } catch (err) {
    if (err.code === '23505') throw conflict('DISH_EXISTS', 'A dish with this name already exists');
    throw err;
  }
});

app.put('/manager/dishes/:id', async (req, res) => {
  requireRole(req, 'MANAGER');
  const body = validate(dishSchema, req.body);
  await checkIngredients(body.recipe, req.id);
  const d = await withTransaction(pool, (db) => saveDish(Number(req.params.id), body, db));
  res.json({ id: d.id, name: d.name, price: d.price, active: d.active });
});

app.get('/manager/menus/:date', async (req, res) => {
  requireRole(req, 'MANAGER');
  const date = validate(z.iso.date(), req.params.date);
  const { rows } = await pool.query('SELECT m.*, d.name, d.price FROM daily_menu_items m JOIN dishes d ON d.id = m.dish_id WHERE menu_date = $1 ORDER BY d.id', [date]);
  res.json({ date, items: rows.map((r) => ({ dishId: r.dish_id, name: r.name, price: r.price, saleFrom: hhmm(r.sale_from), saleUntil: hhmm(r.sale_until) })) });
});

const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'use HH:MM');
app.put('/manager/menus/:date', async (req, res) => {
  requireRole(req, 'MANAGER');
  const date = validate(z.iso.date(), req.params.date);
  const { items } = validate(
    z.object({ items: z.array(z.object({ dishId: z.number().int().positive(), saleFrom: time.default('08:00'), saleUntil: time.default('20:00') })).max(30) }),
    req.body,
  );
  if ((await pool.query(`SELECT $1::date < ${TZ_NOW}::date AS past`, [date])).rows[0].past) throw unprocessable('DATE_IN_PAST', 'A past menu cannot be changed');
  for (const it of items) if (it.saleFrom >= it.saleUntil) throw unprocessable('INVALID_SALE_WINDOW', 'saleFrom must be before saleUntil', it);
  await withTransaction(pool, async (db) => {
    const dishes = (await db.query('SELECT id FROM dishes WHERE id = ANY($1::int[]) AND active', [items.map((i) => i.dishId)])).rows;
    if (dishes.length !== new Set(items.map((i) => i.dishId)).size) throw unprocessable('UNKNOWN_DISH', 'The menu contains an unknown or inactive dish');
    await db.query('DELETE FROM daily_menu_items WHERE menu_date = $1', [date]);
    for (const it of items) await db.query('INSERT INTO daily_menu_items (menu_date, dish_id, sale_from, sale_until) VALUES ($1, $2, $3, $4)', [date, it.dishId, it.saleFrom, it.saleUntil]);
  });
  res.json({ date, items });
});

// =====================================================================================
// Internal: price an order and list the ingredients it needs
// =====================================================================================

app.get('/internal/recipes', async (req, res) => {
  const { rows } = await pool.query('SELECT dish_id, ingredient_id, quantity FROM recipe_items ORDER BY dish_id, ingredient_id');
  const items = new Map();
  for (const r of rows) {
    const d = items.get(r.dish_id) || { dishId: r.dish_id, recipe: [] };
    d.recipe.push({ ingredientId: r.ingredient_id, quantity: r.quantity });
    items.set(r.dish_id, d);
  }
  res.json({ items: [...items.values()] });
});

app.post('/internal/quote', async (req, res) => {
  const { items } = validate(
    z.object({ items: z.array(z.object({ dishId: z.number().int().positive(), quantity: z.number().int().min(1).max(5) })).min(1).max(5) }),
    req.body,
  );
  const ids = [...new Set(items.map((i) => i.dishId))];
  if (ids.length !== items.length) throw unprocessable('DUPLICATE_DISH', 'Put each dish once with a quantity');
  const { rows } = await pool.query(
    `SELECT d.*, m.sale_from, m.sale_until, ${TZ_NOW}::date AS today, (${TZ_NOW}::time BETWEEN m.sale_from AND m.sale_until) AS open
       FROM daily_menu_items m JOIN dishes d ON d.id = m.dish_id
      WHERE m.menu_date = ${TZ_NOW}::date AND d.active AND d.id = ANY($1::int[])`,
    [ids],
  );
  if (rows.length !== ids.length) {
    metrics.event('quote', 'NOT_ON_MENU');
    throw unprocessable('DISH_NOT_ON_MENU', "A dish of this order is not on today's menu", { missing: ids.filter((id) => !rows.some((r) => r.id === id)) });
  }
  const closed = rows.filter((r) => !r.open);
  if (closed.length) {
    metrics.event('quote', 'ORDERING_CLOSED');
    throw unprocessable('ORDERING_CLOSED', `Ordering for ${closed[0].name} is open ${hhmm(closed[0].sale_from)}–${hhmm(closed[0].sale_until)}`);
  }
  const recipes = await recipesOf(ids);
  const need = new Map();
  const lines = items.map((it) => {
    const d = rows.find((r) => r.id === it.dishId);
    for (const r of recipes.get(d.id) || []) need.set(r.ingredientId, (need.get(r.ingredientId) || 0) + r.quantity * it.quantity);
    return { dishId: d.id, dishName: d.name, unitPrice: d.price, quantity: it.quantity };
  });
  metrics.event('quote', 'OK');
  res.json({
    businessDate: rows[0].today,
    lines,
    total: lines.reduce((s, l) => s + l.unitPrice * l.quantity, 0),
    ingredients: [...need.entries()].map(([ingredientId, quantity]) => ({ ingredientId, quantity: Math.round(quantity * 100) / 100 })),
  });
});

start(app, SERVICE, PORT);
