const { Pool, types } = require('pg');

// BIGINT (int8) comes back from pg as a string by default. Money is stored as whole VND
// in BIGINT, which is far below Number.MAX_SAFE_INTEGER, so parse it as a number.
types.setTypeParser(20, (v) => Number(v));
// DATE comes back as the plain 'YYYY-MM-DD' string (a JS Date would shift it by the server's time zone).
types.setTypeParser(1082, (v) => v);
// NUMERIC (stock quantities, unit costs) as JS numbers; the values used here are far below 2^53.
types.setTypeParser(1700, (v) => Number(v));

function createPool(connectionString) {
  const pool = new Pool({
    connectionString,
    max: 10,
    connectionTimeoutMillis: 5000, // fail fast instead of hanging if the pool is exhausted
    idle_in_transaction_session_timeout: 10000, // Postgres kills transactions left open by a crash/bug
  });
  pool.on('error', (err) => console.error('pg pool error', err.message));
  return pool;
}

/** Run `fn(client)` inside BEGIN/COMMIT; ROLLBACK on any error. */
async function withTransaction(pool, fn) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

module.exports = { createPool, withTransaction };
