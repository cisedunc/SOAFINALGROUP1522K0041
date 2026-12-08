/**
 * account-service — staff accounts, login and the prepaid canteen wallet
 * DB: account_db
 *
 * Public (through gateway):
 *   POST /auth/login                          -> JWT { sub, username, role }
 *   GET  /users/me                            -> profile + wallet balance
 *   GET  /wallet/me/entries                   -> my wallet history (top-ups, payments, refunds)
 * Manager (gateway: role MANAGER):
 *   GET  /manager/employees                   -> employees and their balances
 *   POST /manager/wallets/:userId/topups      { amount, note }  cash paid at the counter (Idempotency-Key)
 * Internal (Docker network only):
 *   GET  /internal/users/:id
 *   GET  /internal/staff?role=MANAGER
 *   POST /internal/wallets/:userId/charges    { transactionId, amount, description }  pay an order
 *   POST /internal/wallets/:userId/refunds    { transactionId, description }          give a charge back
 *   GET  /internal/wallets/:userId/charges/:txId                                       charged? refunded? (saga recovery)
 *
 * Wallet rules: the balance never goes below 0 (CHECK + conditional UPDATE), and every movement is
 * idempotent per transaction id (UNIQUE (transaction_id, user_id, type)): a retried charge or refund
 * is never booked twice.
 */
const { randomUUID } = require('crypto');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const { z } = require('zod');
const { createApp, start } = require('../../../shared/app');
const { createPool, withTransaction } = require('../../../shared/db');
const { currentUserId, requireRole } = require('../../../shared/http');
const { log } = require('../../../shared/logger');
const metrics = require('../../../shared/metrics');
const { validate, unauthorized, notFoundError, unprocessable } = require('../../../shared/errors');

const SERVICE = 'account-service';
const PORT = Number(process.env.PORT || 3001);
const JWT_SECRET = process.env.JWT_SECRET || 'dev-secret-change-me';
if (!process.env.JWT_SECRET || /change-me/.test(JWT_SECRET)) {
  log(SERVICE, 'warn', 'JWT_SECRET is not set or is the example value: set a long random secret in .env before deploying');
}
const JWT_EXPIRES_IN = process.env.JWT_EXPIRES_IN || '8h'; // one working day
const MAX_TOPUP = 5_000_000;

const pool = createPool(process.env.DATABASE_URL || 'postgres://postgres:postgres@localhost:5432/account_db');
const app = createApp(SERVICE);
metrics.declare('login', ['SUCCESS', 'FAILED']);
metrics.declare('wallet', ['TOPUP', 'PAYMENT', 'REFUSED_BALANCE', 'REFUND']);

const toProfile = (u) => ({
  id: u.id,
  username: u.username,
  role: u.role,
  employeeCode: u.employee_code,
  fullName: u.full_name,
  department: u.department,
  email: u.email,
  balance: u.balance,
});
const toEntry = (e) => ({
  id: e.id,
  transactionId: e.transaction_id,
  type: e.type,
  amount: e.amount,
  balanceAfter: e.balance_after,
  description: e.description,
  createdAt: e.created_at,
});

async function findUser(id, db = pool) {
  const { rows } = await db.query('SELECT * FROM users WHERE id = $1', [id]);
  if (!rows[0]) throw notFoundError('USER_NOT_FOUND', 'User not found');
  return rows[0];
}

// =====================================================================================
// Public
// =====================================================================================

const loginSchema = z.object({ username: z.string().trim().min(1).max(50), password: z.string().min(1).max(100) });

app.post('/auth/login', async (req, res) => {
  const { username, password } = validate(loginSchema, req.body);
  const user = (await pool.query('SELECT * FROM users WHERE username = $1', [username])).rows[0];
  if (!user || !(await bcrypt.compare(password, user.password_hash))) {
    metrics.event('login', 'FAILED');
    throw unauthorized('INVALID_CREDENTIALS', 'Username or password is incorrect');
  }
  metrics.event('login', 'SUCCESS');
  const accessToken = jwt.sign({ sub: String(user.id), username: user.username, role: user.role }, JWT_SECRET, { expiresIn: JWT_EXPIRES_IN });
  res.json({ accessToken, tokenType: 'Bearer', expiresIn: JWT_EXPIRES_IN, user: toProfile(user) });
});

app.get('/users/me', async (req, res) => res.json(toProfile(await findUser(currentUserId(req)))));

app.get('/wallet/me/entries', async (req, res) => {
  const limit = Math.min(Math.max(Number(req.query.limit) || 20, 1), 100);
  const { rows } = await pool.query('SELECT * FROM wallet_entries WHERE user_id = $1 ORDER BY created_at DESC, id DESC LIMIT $2', [currentUserId(req), limit]);
  res.json({ items: rows.map(toEntry) });
});

// =====================================================================================
// Manager
// =====================================================================================

app.get('/manager/employees', async (req, res) => {
  requireRole(req, 'MANAGER');
  const { rows } = await pool.query(`SELECT * FROM users WHERE role = 'EMPLOYEE' ORDER BY employee_code`);
  res.json({ items: rows.map(toProfile) });
});

/** Cash top-up at the counter. Idempotency-Key makes a double submit book the money once. */
app.post('/manager/wallets/:userId/topups', async (req, res) => {
  const managerId = requireRole(req, 'MANAGER');
  const userId = Number(req.params.userId);
  const { amount, note } = validate(
    z.object({
      amount: z.number().int('amount must be whole VND').min(10_000, 'at least 10,000 VND').max(MAX_TOPUP, `at most ${MAX_TOPUP} VND`),
      note: z.string().trim().max(100).default(''),
    }),
    req.body,
  );
  const key = req.get('idempotency-key');
  const txId = key && /^[0-9a-f-]{36}$/i.test(key) ? key : randomUUID();
  const result = await withTransaction(pool, async (db) => {
    const prev = (await db.query(`SELECT * FROM wallet_entries WHERE transaction_id = $1 AND user_id = $2 AND type = 'TOPUP'`, [txId, userId])).rows[0];
    if (prev) return { entry: prev, replayed: true };
    const u = (await db.query(`UPDATE users SET balance = balance + $2, updated_at = now() WHERE id = $1 AND role = 'EMPLOYEE' RETURNING balance`, [userId, amount])).rows[0];
    if (!u) throw notFoundError('EMPLOYEE_NOT_FOUND', 'Employee not found');
    const entry = (
      await db.query(
        `INSERT INTO wallet_entries (user_id, transaction_id, type, amount, balance_after, description, created_by)
         VALUES ($1, $2, 'TOPUP', $3, $4, $5, $6) RETURNING *`,
        [userId, txId, amount, u.balance, note || 'Nạp tiền mặt tại quầy', managerId],
      )
    ).rows[0];
    return { entry, replayed: false };
  });
  if (!result.replayed) metrics.event('wallet', 'TOPUP');
  res.status(result.replayed ? 200 : 201).json({ ...toEntry(result.entry), replayed: result.replayed });
});

// =====================================================================================
// Internal
// =====================================================================================

app.get('/internal/users/:id', async (req, res) => res.json(toProfile(await findUser(Number(req.params.id)))));

/** Staff of one role, e.g. the managers who receive low-stock alerts. */
app.get('/internal/staff', async (req, res) => {
  const role = validate(z.enum(['MANAGER', 'KITCHEN']), req.query.role);
  const { rows } = await pool.query('SELECT * FROM users WHERE role = $1 ORDER BY id', [role]);
  res.json({ items: rows.map(toProfile) });
});

/**
 * CHARGE an order. `UPDATE users SET balance = balance - amt WHERE balance >= amt` is one atomic
 * statement: two orders at once from one wallet run one after another, and the second is refused
 * if the money is no longer there. Idempotent per transaction (the order id).
 */
app.post('/internal/wallets/:userId/charges', async (req, res) => {
  const userId = Number(req.params.userId);
  const { transactionId, amount, description } = validate(
    z.object({ transactionId: z.uuid(), amount: z.number().int().positive(), description: z.string().max(200).default('') }),
    req.body,
  );
  const result = await withTransaction(pool, async (db) => {
    const prev = (await db.query(`SELECT * FROM wallet_entries WHERE transaction_id = $1 AND user_id = $2 AND type = 'PAYMENT'`, [transactionId, userId])).rows[0];
    if (prev) return { entry: prev, replayed: true };
    const u = (await db.query('UPDATE users SET balance = balance - $2, updated_at = now() WHERE id = $1 AND balance >= $2 RETURNING balance', [userId, amount])).rows[0];
    if (!u) {
      const cur = await findUser(userId, db);
      metrics.event('wallet', 'REFUSED_BALANCE');
      throw unprocessable('INSUFFICIENT_BALANCE', 'The wallet balance is not enough for this order', { balance: cur.balance, required: amount });
    }
    const entry = (
      await db.query(
        `INSERT INTO wallet_entries (user_id, transaction_id, type, amount, balance_after, description) VALUES ($1, $2, 'PAYMENT', $3, $4, $5) RETURNING *`,
        [userId, transactionId, amount, u.balance, description],
      )
    ).rows[0];
    return { entry, replayed: false };
  });
  if (!result.replayed) metrics.event('wallet', 'PAYMENT');
  res.status(result.replayed ? 200 : 201).json({ ...toEntry(result.entry), replayed: result.replayed });
});

/** REFUND exactly what was charged for this transaction, at most once. Nothing charged -> no-op. */
app.post('/internal/wallets/:userId/refunds', async (req, res) => {
  const userId = Number(req.params.userId);
  const { transactionId, description } = validate(z.object({ transactionId: z.uuid(), description: z.string().max(200).default('Refund') }), req.body);
  const result = await withTransaction(pool, async (db) => {
    const charge = (await db.query(`SELECT amount FROM wallet_entries WHERE transaction_id = $1 AND user_id = $2 AND type = 'PAYMENT'`, [transactionId, userId])).rows[0];
    if (!charge) return { refunded: false, reason: 'NOTHING_CHARGED' };
    const prev = (await db.query(`SELECT * FROM wallet_entries WHERE transaction_id = $1 AND user_id = $2 AND type = 'REFUND'`, [transactionId, userId])).rows[0];
    if (prev) return { refunded: true, replayed: true, entry: prev };
    const u = (await db.query('UPDATE users SET balance = balance + $2, updated_at = now() WHERE id = $1 RETURNING balance', [userId, charge.amount])).rows[0];
    const entry = (
      await db.query(
        `INSERT INTO wallet_entries (user_id, transaction_id, type, amount, balance_after, description) VALUES ($1, $2, 'REFUND', $3, $4, $5) RETURNING *`,
        [userId, transactionId, charge.amount, u.balance, description],
      )
    ).rows[0];
    return { refunded: true, replayed: false, entry };
  });
  if (result.refunded && !result.replayed) metrics.event('wallet', 'REFUND');
  res.json({ transactionId, refunded: result.refunded, replayed: !!result.replayed, reason: result.reason, entry: result.entry && toEntry(result.entry) });
});

app.get('/internal/wallets/:userId/charges/:txId', async (req, res) => {
  const txId = validate(z.uuid(), req.params.txId);
  const { rows } = await pool.query(`SELECT type FROM wallet_entries WHERE transaction_id = $1 AND user_id = $2`, [txId, Number(req.params.userId)]);
  res.json({ transactionId: txId, charged: rows.some((r) => r.type === 'PAYMENT'), refunded: rows.some((r) => r.type === 'REFUND') });
});

start(app, SERVICE, PORT);
