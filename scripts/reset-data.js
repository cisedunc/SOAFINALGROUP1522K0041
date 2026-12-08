/**
 * Reset all data to the seed state. Works the same in PowerShell, cmd and bash:  npm run db:reset
 *
 * 1. Re-creates the 5 databases from db/init/*.sql (inside the Docker postgres container if the stack is
 *    running, otherwise with a local `psql`).
 * 2. Points every seeded user and supplier at DEMO_INBOX (or SMTP_USER) from .env, e.g. you+an@gmail.com,
 *    so all emails reach your real inbox.
 * 3. Runs the stock job once (write off expired lots, send purchase orders) instead of waiting up to a minute.
 *
 * Rehearsing outside the sale window (08:00–20:00)?  npm run db:reset:rehearsal  opens today's menu all day.
 */
const { execFileSync, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

process.chdir(path.join(__dirname, '..'));

const DATABASES = ['account_db', 'menu_db', 'order_db', 'kitchen_db', 'inventory_db'];
const SEEDS = fs.readdirSync('db/init').filter((f) => f.endsWith('.sql')).sort();
const ALL_DAY = process.argv.includes('--all-day');
const nowHHMM = () =>
  new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Ho_Chi_Minh', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date());

function dockerStackRunning() {
  try {
    return execFileSync('docker', ['compose', 'ps', '-q', 'postgres'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim() !== '';
  } catch {
    return false;
  }
}

function run(cmd, args) {
  const r = spawnSync(cmd, args, { encoding: 'utf8', stdio: ['ignore', 'ignore', 'pipe'] });
  if (r.error) throw new Error(`Could not run ${cmd}: ${r.error.message}`);
  if (r.status !== 0) throw new Error(`${cmd} ${args.join(' ')} failed:\n${r.stderr}`);
}

/** Value of KEY in .env (last one wins), without quotes; '' if absent. */
function fromEnvFile(key) {
  if (!fs.existsSync('.env')) return '';
  const line = fs
    .readFileSync('.env', 'utf8')
    .split(/\r?\n/)
    .filter((l) => l.startsWith(`${key}=`))
    .pop();
  return line ? line.slice(key.length + 1).trim().replace(/^["']|["']$/g, '') : '';
}

async function runStockJob() {
  const api = process.env.API_URL || 'http://localhost:8080/api';
  try {
    const login = await fetch(`${api}/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ username: 'quanly', password: '123456' }),
    });
    const { accessToken } = await login.json();
    const res = await fetch(`${api}/manager/inventory/jobs/run`, { method: 'POST', headers: { authorization: `Bearer ${accessToken}` } });
    console.log('Stock job:', JSON.stringify(await res.json()));
  } catch {
    console.log('Services not running yet: the stock job will run on its own within a minute.');
  }
}

(async () => {
  const docker = dockerStackRunning();
  const psqlOn = (db, args) =>
    docker
      ? run('docker', ['compose', 'exec', '-T', 'postgres', 'psql', '-q', '-U', 'postgres', '-d', db, ...args])
      : run('psql', ['-q', '-d', db, ...args]);
  const psql = (args) => psqlOn('postgres', args);

  for (const db of DATABASES) psql(['-c', `DROP DATABASE IF EXISTS ${db} WITH (FORCE)`]);
  for (const file of SEEDS) {
    psql(['-v', 'ON_ERROR_STOP=1', '-f', docker ? `/docker-entrypoint-initdb.d/${file}` : path.join('db', 'init', file)]);
  }

  if (ALL_DAY) {
    psqlOn('menu_db', ['-c', "UPDATE daily_menu_items SET sale_from = '00:00', sale_until = '23:59:59' WHERE menu_date = (now() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date"]);
  }

  const inbox = process.env.DEMO_INBOX || fromEnvFile('DEMO_INBOX') || fromEnvFile('SMTP_USER');
  if (inbox) {
    const r = spawnSync(process.execPath, [path.join('scripts', 'set-email.js'), inbox], { stdio: 'inherit' });
    if (r.status !== 0) process.exit(r.status || 1);
  } else {
    console.log('WARNING: no SMTP_USER/DEMO_INBOX in .env, emails still go to the seed @example.com addresses (never sent).');
  }

  // The seed has no purchase orders and no expiry alerts. If the services' own stock job ran in the
  // second between the seed and the email switch above, it emailed the seed's @example.com addresses:
  // undo that, so the stock job below sends them again to the real inbox.
  psqlOn('inventory_db', ['-c', 'DELETE FROM purchase_orders; UPDATE lots SET expiry_alerted_at = NULL;']);

  await new Promise((r) => setTimeout(r, 1000)); // let the services' connection pools drop the old connections
  console.log('Data reset to seed.');
  await runStockJob();
  const now = nowHHMM();
  if (ALL_DAY) console.log("Rehearsal mode: today's menu is open all day (the real demo uses npm run db:reset, 08:00–20:00).");
  else if (now < '08:00' || now > '20:00') {
    console.log(`NOTE: it is ${now}, outside the 08:00–20:00 sale window, so ordering is closed. To rehearse now: npm run db:reset:rehearsal`);
  }
})().catch((err) => {
  console.error(err.message);
  console.error('Is the stack running? (docker compose up -d)');
  process.exit(1);
});
