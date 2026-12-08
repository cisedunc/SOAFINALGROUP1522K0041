\connect order_db

-- One lunch order of one employee. Paid from the wallet when it is placed (as in the current app);
-- the employee cannot change it afterwards, only add a note for the kitchen.
--   PENDING --stock reserved + paid--> PAID --kitchen--> PREPARING --> READY --pickup code--> SERVED
--   PENDING --out of stock / not enough money--> FAILED (everything reserved is given back)
--   PAID    --restaurant cancels before cooking--> CANCELLED (refund + stock released)
CREATE TABLE orders (
  id               UUID         PRIMARY KEY,
  employee_id      BIGINT       NOT NULL,             -- account_db.users.id (logical)
  employee_name    VARCHAR(100) NOT NULL,
  employee_email   VARCHAR(120) NOT NULL,
  business_date    DATE         NOT NULL,
  total            BIGINT       NOT NULL CHECK (total > 0),
  note             VARCHAR(150) NOT NULL DEFAULT '',  -- e.g. "thêm cơm, ít cay"
  pickup_code      CHAR(6)      NOT NULL,
  status           VARCHAR(10)  NOT NULL CHECK (status IN ('PENDING', 'PAID', 'PREPARING', 'READY', 'SERVED', 'CANCELLED', 'FAILED')),
  failure_code     VARCHAR(40),
  failure_message  VARCHAR(300),
  cancel_reason    VARCHAR(200),
  idempotency_key  VARCHAR(100),
  ticket_sent      BOOLEAN      NOT NULL DEFAULT false,  -- the kitchen has the ticket (retried until true)
  created_at       TIMESTAMPTZ  NOT NULL DEFAULT now(),
  paid_at          TIMESTAMPTZ,
  ready_at         TIMESTAMPTZ,
  served_at        TIMESTAMPTZ,
  updated_at       TIMESTAMPTZ  NOT NULL DEFAULT now(),
  UNIQUE (employee_id, idempotency_key)               -- a double click creates one order
);
-- A pickup code is unique among the orders of one day
CREATE UNIQUE INDEX uq_pickup_code_per_day ON orders (business_date, pickup_code);
CREATE INDEX idx_orders_employee ON orders (employee_id, created_at DESC);
CREATE INDEX idx_orders_status ON orders (status, updated_at);

CREATE TABLE order_items (
  order_id    UUID         NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  dish_id     INT          NOT NULL,                  -- menu_db.dishes.id (logical)
  dish_name   VARCHAR(100) NOT NULL,                  -- snapshot at order time
  unit_price  BIGINT       NOT NULL CHECK (unit_price > 0),
  quantity    SMALLINT     NOT NULL CHECK (quantity BETWEEN 1 AND 5),
  PRIMARY KEY (order_id, dish_id)
);
