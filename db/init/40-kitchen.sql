\connect kitchen_db

-- Kitchen tickets: what the kitchen and counter see on their screen.
--   QUEUED --start--> PREPARING --ready--> READY --pickup code--> SERVING --stock consumed--> SERVED
--   QUEUED --restaurant cancels--> CANCELLED
-- Every arrow is UPDATE ... WHERE status = <from>, so two staff can never act on one ticket twice.
CREATE TABLE tickets (
  order_id       UUID         PRIMARY KEY,           -- order_db.orders.id (logical)
  business_date  DATE         NOT NULL,
  pickup_code    CHAR(6)      NOT NULL,
  employee_name  VARCHAR(100) NOT NULL,
  employee_email VARCHAR(120) NOT NULL,
  items          JSONB        NOT NULL,              -- [{dishId, dishName, quantity}]
  note           VARCHAR(150) NOT NULL DEFAULT '',
  status         VARCHAR(10)  NOT NULL DEFAULT 'QUEUED'
                 CHECK (status IN ('QUEUED', 'PREPARING', 'READY', 'SERVING', 'SERVED', 'CANCELLED')),
  served_by      BIGINT,                              -- account_db.users.id of the staff (logical)
  created_at     TIMESTAMPTZ  NOT NULL DEFAULT now(),
  updated_at     TIMESTAMPTZ  NOT NULL DEFAULT now()
);
CREATE INDEX idx_tickets_board ON tickets (business_date, status, created_at);
CREATE UNIQUE INDEX uq_ticket_code_per_day ON tickets (business_date, pickup_code);
