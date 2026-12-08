/**
 * Point the seeded accounts and suppliers at a real inbox, using plus-addressing:
 *   npm run email:use -- yourname@gmail.com
 * gives an -> yourname+an@gmail.com, quanly -> yourname+quanly@gmail.com,
 * supplier of ingredient 3 -> yourname+ncc3@gmail.com, ...
 * Gmail (and Outlook) deliver every "+tag" address to the same inbox, so order confirmations,
 * "ready to pick up" emails, low-stock alerts and purchase orders all arrive in yours.
 * `npm run db:reset` runs this automatically with DEMO_INBOX (or SMTP_USER) from .env.
 * Orders and kitchen tickets copy the employee's email when the order is placed, so only
 * account_db and inventory_db need updating.
 */
const { Client } = require('pg');

const address = process.argv[2];
if (!address || !/^[^@\s+]+@[^@\s]+\.[^@\s]+$/.test(address)) {
  console.error('Usage: npm run email:use -- yourname@gmail.com');
  process.exit(1);
}
const [local, domain] = address.split('@');
const base = (process.env.DB_BASE_URL || 'postgres://postgres:postgres@localhost:5432').replace(/\/$/, '');

(async () => {
  const acc = new Client({ connectionString: `${base}/account_db` });
  await acc.connect();
  const users = await acc.query(
    `UPDATE users SET email = $1 || '+' || username || '@' || $2 RETURNING username, email`,
    [local, domain],
  );
  await acc.end();

  const inv = new Client({ connectionString: `${base}/inventory_db` });
  await inv.connect();
  const suppliers = await inv.query(
    `UPDATE ingredients SET supplier_email = $1 || '+ncc' || id || '@' || $2 RETURNING name, supplier_email`,
    [local, domain],
  );
  await inv.end();

  for (const r of users.rows) console.log(`  ${r.username.padEnd(10)} -> ${r.email}`);
  for (const r of suppliers.rows) console.log(`  NCC ${r.name.padEnd(10)} -> ${r.supplier_email}`);
  console.log(`Updated ${users.rowCount} accounts and ${suppliers.rowCount} suppliers. Emails now go to ${address}.`);
})().catch((err) => {
  console.error('Could not update emails:', err.message);
  console.error('Is the stack running? (docker compose up -d)');
  process.exit(1);
});
