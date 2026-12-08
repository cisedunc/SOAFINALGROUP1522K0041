\connect inventory_db
SET TIME ZONE 'Asia/Ho_Chi_Minh';  -- the seed's "today" is the restaurant's business day

-- Ingredients the restaurant stocks. Quantities are in the ingredient's unit (g, ml or piece).
--   reserved      = quantity promised to paid orders that are not served yet
--   available     = sum(remaining of usable lots) - reserved
--   reorder_point = when available falls below it, a purchase order is emailed to the supplier
--   shelf_group   = how closely the ingredient is tracked, by how fast it spoils:
--                   SAME_DAY  bought for the day's orders; what is left at closing is written off in one action
--                   SHORT     a few days: tracked by lot, the manager is alerted the day before a lot expires
--                   LONG      dry goods: only the reorder point matters; alerted a week before expiry
CREATE TABLE ingredients (
  id             SERIAL        PRIMARY KEY,
  name           VARCHAR(100)  NOT NULL UNIQUE,
  unit           VARCHAR(10)   NOT NULL CHECK (unit IN ('g', 'ml', 'piece')),
  reserved       NUMERIC(12,2) NOT NULL DEFAULT 0 CHECK (reserved >= 0),
  reorder_point  NUMERIC(12,2) NOT NULL CHECK (reorder_point >= 0),
  reorder_qty    NUMERIC(12,2) NOT NULL CHECK (reorder_qty > 0),
  shelf_life_days INT          NOT NULL CHECK (shelf_life_days > 0),   -- default expiry for a receipt
  shelf_group    VARCHAR(10)   NOT NULL DEFAULT 'SHORT' CHECK (shelf_group IN ('SAME_DAY', 'SHORT', 'LONG')),
  supplier_name  VARCHAR(100)  NOT NULL,
  supplier_email VARCHAR(120)  NOT NULL,
  updated_at     TIMESTAMPTZ   NOT NULL DEFAULT now()
);

-- Stock arrives in lots (lô) with their own expiry date and cost. Fresh food: always use the lot
-- that expires first (FEFO). An expired lot is never used: the expiry job writes it off as waste.
CREATE TABLE lots (
  id                 SERIAL        PRIMARY KEY,
  ingredient_id      INT           NOT NULL REFERENCES ingredients(id),
  lot_code           VARCHAR(30)   NOT NULL UNIQUE,
  quantity_received  NUMERIC(12,2) NOT NULL CHECK (quantity_received > 0),
  quantity_remaining NUMERIC(12,2) NOT NULL CHECK (quantity_remaining >= 0),
  unit_cost          NUMERIC(12,2) NOT NULL CHECK (unit_cost >= 0),          -- VND per unit
  expiry_date        DATE          NOT NULL,
  status             VARCHAR(10)   NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'DEPLETED', 'EXPIRED')),
  purchase_order_id  INT,
  received_by        BIGINT,
  received_at        TIMESTAMPTZ   NOT NULL DEFAULT now(),
  expiry_alerted_at  TIMESTAMPTZ,                         -- "sắp hết hạn" email sent to the managers (once per lot)
  CHECK (quantity_remaining <= quantity_received)
);
CREATE INDEX idx_lots_fefo ON lots (ingredient_id, status, expiry_date, id);

-- Stock promised to one order (reservation pattern): HELD when the order is paid,
-- CONSUMED when it is served (taken from lots, FEFO), RELEASED if the order fails or is cancelled.
CREATE TABLE reservations (
  order_id      UUID          NOT NULL,                 -- order_db.orders.id (logical)
  ingredient_id INT           NOT NULL REFERENCES ingredients(id),
  quantity      NUMERIC(12,2) NOT NULL CHECK (quantity > 0),
  status        VARCHAR(10)   NOT NULL DEFAULT 'HELD' CHECK (status IN ('HELD', 'CONSUMED', 'RELEASED')),
  cost          NUMERIC(14,2),                          -- real cost of the lots used, set on CONSUMED
  created_at    TIMESTAMPTZ   NOT NULL DEFAULT now(),
  updated_at    TIMESTAMPTZ   NOT NULL DEFAULT now(),
  PRIMARY KEY (order_id, ingredient_id)
);

-- Every stock movement, per lot: the audit trail and the source of food-cost and waste reports.
CREATE TABLE movements (
  id            BIGSERIAL     PRIMARY KEY,
  ingredient_id INT           NOT NULL REFERENCES ingredients(id),
  lot_id        INT           REFERENCES lots(id),
  type          VARCHAR(10)   NOT NULL CHECK (type IN ('RECEIPT', 'CONSUME', 'WASTE')),
  quantity      NUMERIC(12,2) NOT NULL CHECK (quantity > 0),
  unit_cost     NUMERIC(12,2) NOT NULL,
  reference     VARCHAR(60)   NOT NULL DEFAULT '',      -- order id, purchase order, or the waste reason
  created_by    BIGINT,
  created_at    TIMESTAMPTZ   NOT NULL DEFAULT now()
);
CREATE INDEX idx_movements_ingredient ON movements (ingredient_id, created_at DESC);
CREATE INDEX idx_movements_day ON movements (type, created_at);

-- Purchase orders emailed to suppliers when stock runs low (at most one open order per ingredient).
CREATE TABLE purchase_orders (
  id            SERIAL        PRIMARY KEY,
  ingredient_id INT           NOT NULL REFERENCES ingredients(id),
  quantity      NUMERIC(12,2) NOT NULL CHECK (quantity > 0),
  supplier_email VARCHAR(120) NOT NULL,
  status        VARCHAR(10)   NOT NULL DEFAULT 'SENT' CHECK (status IN ('SENT', 'RECEIVED', 'CANCELLED')),
  reason        VARCHAR(200)  NOT NULL DEFAULT '',
  created_at    TIMESTAMPTZ   NOT NULL DEFAULT now(),
  received_at   TIMESTAMPTZ
);
CREATE UNIQUE INDEX uq_one_open_po ON purchase_orders (ingredient_id) WHERE status = 'SENT';

-- ---------------------------------------------------------------- seed (dates relative to today)
INSERT INTO ingredients (name, unit, reorder_point, reorder_qty, shelf_life_days, shelf_group, supplier_name, supplier_email) VALUES
  ('Gạo tẻ',     'g',     20000, 50000, 180, 'LONG',     'Đại lý gạo Minh Phát',      'gao.minhphat@example.com'),
  ('Đùi gà',     'g',      3000, 10000,   3, 'SHORT',    'Trại gà Bình An',           'ga.binhan@example.com'),
  ('Sườn heo',   'g',      2000,  8000,   3, 'SHORT',    'Lò mổ Tân Thành',           'heo.tanthanh@example.com'),
  ('Thịt bò',    'g',      1500,  5000,   3, 'SHORT',    'Lò mổ Tân Thành',           'heo.tanthanh@example.com'),
  ('Bún tươi',   'g',      3000,  8000,   2, 'SAME_DAY', 'Cơ sở bún Hai Lúa',         'bun.hailua@example.com'),
  ('Rau cải',    'g',      2000,  6000,   2, 'SHORT',    'HTX rau sạch Củ Chi',       'rau.cuchi@example.com'),
  ('Đậu hũ',     'g',      1500,  4000,   3, 'SHORT',    'Cơ sở đậu hũ Phúc Lộc',     'dauhu.phucloc@example.com'),
  ('Trứng gà',   'piece',    30,   120,  20, 'LONG',     'Trại gà Bình An',           'ga.binhan@example.com');

INSERT INTO lots (ingredient_id, lot_code, quantity_received, quantity_remaining, unit_cost, expiry_date, received_at) VALUES
  (1, 'GAO-' || to_char(current_date - 20, 'YYMMDD'), 50000, 30000,  16, current_date + 160, current_date - 20),
  (2, 'GA-'  || to_char(current_date - 3, 'YYMMDD'),  6000,  2000,  55, current_date - 1,   current_date - 3),  -- expired yesterday: written off by the expiry job
  (2, 'GA-'  || to_char(current_date - 1, 'YYMMDD'), 10000,  5000,  58, current_date + 2,   current_date - 1),
  (3, 'SUON-'|| to_char(current_date - 1, 'YYMMDD'),  8000,   750,  95, current_date + 2,   current_date - 1),  -- only 5 portions left, below the reorder point
  (4, 'BO-'  || to_char(current_date - 1, 'YYMMDD'),  5000,  3000, 220, current_date + 2,   current_date - 1),
  (5, 'BUN-' || to_char(current_date, 'YYMMDD'),      8000,  6000,  15, current_date + 1,   current_date),
  (6, 'RAU-' || to_char(current_date - 1, 'YYMMDD'),  6000,  1500,  20, current_date,       current_date - 1), -- expires today: used first (FEFO)
  (6, 'RAU-' || to_char(current_date, 'YYMMDD'),      6000,  6000,  22, current_date + 2,   current_date),
  (7, 'DAUHU-'||to_char(current_date - 1, 'YYMMDD'),  4000,  3000,  30, current_date + 2,   current_date - 1),
  (8, 'TRUNG-'||to_char(current_date - 5, 'YYMMDD'),   120,    60, 3200, current_date + 15,  current_date - 5);

INSERT INTO movements (ingredient_id, lot_id, type, quantity, unit_cost, reference, created_at)
SELECT ingredient_id, id, 'RECEIPT', quantity_received, unit_cost, 'Nhập kho ban đầu', received_at FROM lots;
-- What was already used from those lots before today
INSERT INTO movements (ingredient_id, lot_id, type, quantity, unit_cost, reference, created_at)
SELECT ingredient_id, id, 'CONSUME', quantity_received - quantity_remaining, unit_cost, 'Đã dùng trước đó', received_at + interval '6 hours'
  FROM lots WHERE quantity_received > quantity_remaining;
