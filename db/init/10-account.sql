\connect account_db

-- People who use the canteen system. No self-registration: the company provides the staff list.
--   EMPLOYEE = company employee who orders lunch and pays from a prepaid canteen wallet
--   KITCHEN  = restaurant kitchen / counter staff (prepare, serve)
--   MANAGER  = restaurant manager: menu, recipes, stock, purchase orders, reports, wallet top-up
CREATE TABLE users (
  id             BIGSERIAL    PRIMARY KEY,
  username       VARCHAR(50)  NOT NULL UNIQUE,
  password_hash  VARCHAR(100) NOT NULL,
  role           VARCHAR(10)  NOT NULL CHECK (role IN ('EMPLOYEE', 'KITCHEN', 'MANAGER')),
  employee_code  VARCHAR(10)  UNIQUE,
  full_name      VARCHAR(100) NOT NULL,
  department     VARCHAR(60),
  email          VARCHAR(120) NOT NULL UNIQUE CHECK (position('@' IN email) > 1),
  balance        BIGINT       NOT NULL DEFAULT 0 CHECK (balance >= 0),   -- prepaid wallet, whole VND, never negative
  created_at     TIMESTAMPTZ  NOT NULL DEFAULT now(),
  updated_at     TIMESTAMPTZ  NOT NULL DEFAULT now(),
  CHECK (role <> 'EMPLOYEE' OR employee_code IS NOT NULL)
);

-- Every wallet movement. UNIQUE (transaction_id, user_id, type): a retried charge, refund or
-- top-up is booked at most once (idempotent by the order id / top-up id).
CREATE TABLE wallet_entries (
  id             BIGSERIAL    PRIMARY KEY,
  user_id        BIGINT       NOT NULL REFERENCES users(id),
  transaction_id UUID         NOT NULL,
  type           VARCHAR(10)  NOT NULL CHECK (type IN ('TOPUP', 'PAYMENT', 'REFUND')),
  amount         BIGINT       NOT NULL CHECK (amount > 0),
  balance_after  BIGINT       NOT NULL CHECK (balance_after >= 0),
  description    VARCHAR(200) NOT NULL DEFAULT '',
  created_by     BIGINT,                                -- manager who recorded a top-up
  created_at     TIMESTAMPTZ  NOT NULL DEFAULT now(),
  UNIQUE (transaction_id, user_id, type)
);
CREATE INDEX idx_wallet_user ON wallet_entries (user_id, created_at DESC);

-- Seed. Password for every account: 123456
INSERT INTO users (username, password_hash, role, employee_code, full_name, department, email, balance) VALUES
  ('an',    '$2b$10$0Xp5OHUq6mUSIm9JWj7EzO1AJVQKguhcnmC5/ALJ7uXRgIgcUDMyq', 'EMPLOYEE', 'NV001', 'Nguyễn Văn An',   'Phát triển phần mềm', 'an@example.com',    500000),
  ('binh',  '$2b$10$0Xp5OHUq6mUSIm9JWj7EzO1AJVQKguhcnmC5/ALJ7uXRgIgcUDMyq', 'EMPLOYEE', 'NV002', 'Trần Thị Bình',   'Kiểm thử',            'binh@example.com',  300000),
  ('chau',  '$2b$10$0Xp5OHUq6mUSIm9JWj7EzO1AJVQKguhcnmC5/ALJ7uXRgIgcUDMyq', 'EMPLOYEE', 'NV003', 'Lê Minh Châu',    'Phân tích nghiệp vụ', 'chau@example.com',   60000),
  ('dung',  '$2b$10$0Xp5OHUq6mUSIm9JWj7EzO1AJVQKguhcnmC5/ALJ7uXRgIgcUDMyq', 'EMPLOYEE', 'NV004', 'Phạm Thị Dung',   'Nhân sự',             'dung@example.com',  400000),
  ('em',    '$2b$10$0Xp5OHUq6mUSIm9JWj7EzO1AJVQKguhcnmC5/ALJ7uXRgIgcUDMyq', 'EMPLOYEE', 'NV005', 'Hoàng Văn Em',    'Phát triển phần mềm', 'em@example.com',    250000),
  ('giang', '$2b$10$0Xp5OHUq6mUSIm9JWj7EzO1AJVQKguhcnmC5/ALJ7uXRgIgcUDMyq', 'EMPLOYEE', 'NV006', 'Đinh Thu Giang',  'Kế toán',             'giang@example.com', 200000),
  ('hai',   '$2b$10$0Xp5OHUq6mUSIm9JWj7EzO1AJVQKguhcnmC5/ALJ7uXRgIgcUDMyq', 'EMPLOYEE', 'NV007', 'Vũ Đức Hải',      'Hạ tầng',             'hai@example.com',   350000),
  ('khanh', '$2b$10$0Xp5OHUq6mUSIm9JWj7EzO1AJVQKguhcnmC5/ALJ7uXRgIgcUDMyq', 'EMPLOYEE', 'NV008', 'Lâm Bảo Khánh',   'Phát triển phần mềm', 'khanh@example.com', 150000),
  ('bep',   '$2b$10$0Xp5OHUq6mUSIm9JWj7EzO1AJVQKguhcnmC5/ALJ7uXRgIgcUDMyq', 'KITCHEN',  NULL,    'Phạm Văn Lộc', NULL, 'bep@example.com',   0),
  ('quay',  '$2b$10$0Xp5OHUq6mUSIm9JWj7EzO1AJVQKguhcnmC5/ALJ7uXRgIgcUDMyq', 'KITCHEN',  NULL,    'Ngô Thị Mai', NULL, 'quay@example.com',  0),
  ('quanly','$2b$10$0Xp5OHUq6mUSIm9JWj7EzO1AJVQKguhcnmC5/ALJ7uXRgIgcUDMyq', 'MANAGER',  NULL,    'Lê Thị Hạnh', NULL, 'quanly@example.com', 0);

-- Each wallet got its money through a top-up at the counter (recorded by the manager, id 11)
INSERT INTO wallet_entries (user_id, transaction_id, type, amount, balance_after, description, created_by, created_at)
SELECT id, gen_random_uuid(), 'TOPUP', balance, balance, 'Nạp tiền mặt tại quầy', 11, now() - interval '3 days'
  FROM users WHERE role = 'EMPLOYEE';
