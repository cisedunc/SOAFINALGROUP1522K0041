# Bếp Trưa — Lunch Ordering Integrated with Ingredient Inventory (CS504070 SOA Final Project)

Office workers order lunch from the restaurant that runs the company canteen. Each dish has a recipe, so the
system turns every order into ingredients:

- the menu only offers the portions the stock can still cook;
- a paid order **reserves** its ingredients;
- serving the tray **consumes** them from the lots that expire first (FEFO);
- low stock automatically emails a **purchase order** to the supplier;
- the manager sees the **real food cost and margin of every dish**, computed from the lots actually used;
- ingredients are watched by **shelf-life group**: same-day goods (bún tươi) are bought for the day and their
  leftovers written off in one "Chốt cuối ngày" action; short-life lots (meat, vegetables) send the managers one
  "sắp hết hạn" email the day before they expire; long-life goods (rice, eggs) only follow the reorder point.
  Expiry dates are set once at receipt and checked once per business day, so nobody has to watch every lot.

The requirements come from the real lunch-ordering process at a company canteen: an ordering app, several
vendors with a daily menu entered by hand, one serving per order, payment in the app, notes only (no changes),
trays in a shared canteen. Company, vendor and app names are deliberately left out.

| | |
|---|---|
| **Slides** | [docs/slides/BepTrua-SOA-Final-Slides.pdf](docs/slides/BepTrua-SOA-Final-Slides.pdf) |
| **Demo video** | *coming soon* |
| **API docs** | [docs/openapi.yaml](docs/openapi.yaml) (Swagger UI at http://localhost:8080/api/docs when running) |

## Problem → what the system does

| As-is (observed) | Consequence | This system |
|---|---|---|
| Orders and the kitchen's stock are separate; the daily menu is typed by hand | A dish is sold out after people have paid; the kitchen over- or under-cooks | **Menu from stock**: portions left = min over the recipe of ⌊available ÷ quantity per portion⌋ |
| Perishables (meat, vegetables, tofu, noodles) have no lot or expiry tracking | Old stock is forgotten and thrown away; quality drops on some days | **Lots with expiry, FEFO consumption, automatic write-off of expired lots** |
| Buying is by feel, by phone | Running out at 11:30, or over-buying | **Reorder point → purchase order emailed to the supplier**, one open order per ingredient |
| Nobody knows what a portion really costs | Prices and recipes are set by guess | **Real food cost and margin per dish** from the lots consumed |

## Core business functions

| # | Function | Who | Purpose → outcome |
|---|---|---|---|
| F1 | Menu & recipes | Manager | Each dish has a recipe (g / ml / piece per portion) and a daily menu with a sale window → the menu shows only what can be cooked |
| F2 | Order & pay | Employee | Choose dishes + note, pay from the wallet → ingredients reserved, kitchen ticket, pickup code by email |
| F3 | Kitchen & counter | Kitchen | Start → ready (email "ready") → serve by pickup code → stock consumed FEFO |
| F4 | Cancel & refund | Kitchen / Manager | Cancel a paid order the kitchen has not started → refund + ingredients back on sale + email |
| F5 | Ingredient stock | Manager | Receive goods as lots, write off spoiled goods, automatic expiry write-off, purchase orders to suppliers |
| F6 | Daily report | Manager | Revenue, refunds, real food cost and gross margin per dish, waste, low stock |
| F7 | Wallet | Manager | Cash top-up at the counter (once per Idempotency-Key) |

### Business rules

| ID | Rule |
|---|---|
| BR-01 | An order needs every ingredient of every portion; reservation is all-or-nothing (409 `INSUFFICIENT_STOCK`, nothing is charged) |
| BR-02 | Payment from the wallet; the balance can never go below 0 (422 `INSUFFICIENT_BALANCE`, the reservation is released) |
| BR-03 | Orders cannot be changed, only a note (≤ 150 characters); at most 5 portions per dish |
| BR-04 | Only today's menu, inside the dish's sale window |
| BR-05 | Cancel only while the order is PAID and the kitchen has not started; refund in full, ingredients back on sale |
| BR-06 | Ingredients leave the stock when the tray is served, from the lot that expires first (FEFO) |
| BR-07 | Expired lots are written off as waste automatically; expired stock is never available |
| BR-08 | Available below the reorder point → one purchase order to the supplier (never two open orders for one ingredient) |
| BR-09 | Each pickup code is served once (409 `ALREADY_SERVED`) |
| BR-10 | Food cost = cost of the lots actually consumed, split between the dishes of an order by recipe quantity |
| BR-11 | A repeated request with the same Idempotency-Key never orders or tops up twice |

## Architecture

```
Browser (React) ──► nginx ──► API gateway :8080  (JWT, roles, rate limit, request id, Swagger)
                                   │
   ┌──────────────┬──────────────┬─┴────────────┬──────────────┬──────────────┐
account :3001  menu :3002    order :3003    kitchen :3006  inventory :3005  report :3007
account_db     menu_db       order_db       kitchen_db     inventory_db     (no DB: combines)
 users, wallet  dishes,       orders,        tickets        ingredients, lots,
 entries        recipes,      order_items                   reservations, movements,
                daily menus                                 purchase orders
                                   └──────────► notification :3004 ──► Gmail SMTP (external)
Prometheus scrapes /metrics of every service → Grafana dashboard
```

- **Database per service** (5 PostgreSQL databases); services talk over REST only.
- **Order saga** (order-service): quote (menu) → reserve ingredients (inventory) → charge wallet (account) → PAID →
  kitchen ticket + email. Each failure runs its compensation (release, refund). A sweeper finishes or rolls back
  orders interrupted by a crash (`PENDING` > 60 s).
- **Concurrency**: ingredient rows locked `FOR UPDATE` in id order; atomic `UPDATE … WHERE status = <from>`
  transitions; `balance >= amount` checked in the same `UPDATE`; unique keys for idempotency.

## Run with Docker

```bash
cp .env.example .env          # set JWT secret, Gmail SMTP_USER + App Password, ngrok token
docker compose up --build -d
```

| What | URL |
|---|---|
| **Web app** | http://localhost:3000 |
| API gateway | http://localhost:8080 |
| API documentation (Swagger UI) | http://localhost:8080/api/docs (spec: `docs/openapi.yaml`) |
| Emails | your real Gmail inbox (see **Email** below) |
| Prometheus | http://localhost:9090 (Status → Targets: 8 services up) |
| **Grafana dashboard** | http://localhost:3001 (admin / admin) → "Bếp Trưa – services and business" |
| ngrok public URL | `docker compose --profile public up -d`, then http://localhost:4040 |

Reset all data: `npm run db:reset`. It re-seeds the 5 databases, points every seeded user and supplier at your inbox
(`you+an@gmail.com`, `you+ncc3@gmail.com`, …) and runs the stock job once.
The menu sells 08:00–20:00; to rehearse outside those hours use `npm run db:reset:rehearsal` (today's menu open all day).
The seed uses **today's date**, so after midnight run the reset again before a demo.

### Access from the Internet (ngrok)

1. Create a free account at https://dashboard.ngrok.com and copy your authtoken into `.env` as `NGROK_AUTHTOKEN=`.
2. `docker compose --profile public up -d`
3. Open http://localhost:4040 to see the public `https://….ngrok-free.app` URL (web app and `/api`).

## Run without Docker

Needs Node 22 and PostgreSQL 16 running locally.

```bash
npm install
PGHOST=localhost PGUSER=postgres PGPASSWORD=postgres npm run db:init:local   # create + seed the 5 DBs
MAIL_MODE=log npm run dev       # all 8 services; emails are printed to the console
cd frontend && npm install && npm run dev   # web app on http://localhost:5173 (proxies /api to :8080)
```

## Email (real Gmail)

notification-service sends every email through Gmail SMTP, a real external service; nothing is simulated.

1. Turn on 2-Step Verification, then create an App Password (Google Account → Security → App passwords).
2. In `.env`: `SMTP_USER=you@gmail.com`, `SMTP_PASS=<16-char app password>` (host `smtp.gmail.com:465` is the default).
3. `docker compose up -d`; `docker compose logs notification-service` must show `SMTP ready`.
4. `npm run db:reset`: every seeded account and supplier now uses a `+alias` of your address, so order confirmations,
   "ready to pick up", cancellations, low-stock alerts and purchase orders all arrive in your inbox.
   Set `DEMO_INBOX=` in `.env` to receive them somewhere other than `SMTP_USER`.

Seed placeholders on reserved domains (`@example.com`) are never sent. Delete the App Password when you no longer need it.

Offline testing without Internet only: `docker compose --profile test up -d` starts Mailpit (http://localhost:8025);
set `SMTP_HOST=mailpit`, `SMTP_PORT=1025`, `SMTP_SECURE=false` and leave `SMTP_USER` empty. Never used in the demo.

## Seeded data (password `123456` for everyone)

| User | Role | Notes |
|---|---|---|
| an, binh, dung, em, giang, hai, khanh | EMPLOYEE | wallets 150,000 – 500,000 đ |
| chau | EMPLOYEE | only 60,000 đ: enough for one dish, not two |
| bep, quay | KITCHEN | kitchen board and counter |
| quanly | MANAGER | menu, stock, purchase orders, reports, wallets |

Menu: Cơm gà xối mỡ 35k, Cơm sườn nướng 38k, Bún bò Huế 40k, Cơm chay đậu hũ 30k, each with a recipe. Stock
is set up to show the business rules at once:

- **Sườn heo** has 750 g left (5 portions) and is below its reorder point, so a purchase order is emailed at startup.
- One **đùi gà** lot expired yesterday and is written off automatically.
- One **rau cải** lot expires today, so FEFO uses it first.

## Automated tests

```bash
npm run db:reset && npm test                 # 32 API tests through the gateway
npm run db:reset && npm run test:concurrency # 5 lunch-rush race scenarios
npm run db:reset && npm run test:e2e         # browser test (Playwright), SCREENSHOTS=shots saves each step
npm run db:show                              # wallets, orders, tickets, stock, lots, movements, POs
```

Practice run or presentation day on Windows: `npm run rehearse` walks through the setup checks, the reset and the
10 demo steps in the terminal, with a timer (`npm run rehearse -- -SkipSetup` goes straight to the demo).

In the live demo use `npm run demo:rush` (reset, then the 5 scenarios). The scenarios need fresh data: after the demo
has served a Cơm sườn and received the sườn delivery, "7 people, last 5 portions" would find 57 portions and fail.

Concurrency scenarios (`scripts/demo-concurrency.js`):

1. Two orders at once from a wallet that covers only one → exactly one PAID, the other's ingredients are released.
2. Seven people order the last five portions → 5 PAID, 2 × 409, no overselling, nobody charged for nothing.
3. Five clicks with the same Idempotency-Key → one order, one payment.
4. Two counters scan the same pickup code → one tray handed over, stock consumed once.
5. Manager cancels while the kitchen presses "start" → exactly one wins, and order, ticket and wallet agree.

## Monitoring

Each service exposes `/metrics` (requests, latency, errors) and `business_events_total{event,outcome}` for orders,
tickets, stock movements, purchase orders, wallet and logins. Grafana shows both.

## Project layout

```
services/   account  menu  order  kitchen  inventory  report  notification  gateway
shared/     app, db (transactions), http client, errors, logger, metrics
db/init/    one SQL file per database (schema + seed)
frontend/   React app: employee menu & orders, kitchen board, manager screens
tests/      API tests;  scripts/  concurrency demo, browser test, db-state, reset, set-email
docs/       openapi.yaml, diagrams (draw.io + PNG)
monitoring/ Prometheus config, Grafana dashboard
```
