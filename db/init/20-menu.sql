\connect menu_db
SET TIME ZONE 'Asia/Ho_Chi_Minh';  -- the seed's "today" is the restaurant's business day

-- Dishes the restaurant can cook. price in VND; one order line = one full meal portion.
CREATE TABLE dishes (
  id          SERIAL       PRIMARY KEY,
  name        VARCHAR(100) NOT NULL UNIQUE,
  description VARCHAR(300) NOT NULL DEFAULT '',
  price       BIGINT       NOT NULL CHECK (price > 0),
  active      BOOLEAN      NOT NULL DEFAULT true,
  created_at  TIMESTAMPTZ  NOT NULL DEFAULT now(),
  updated_at  TIMESTAMPTZ  NOT NULL DEFAULT now()
);

-- Recipe (định lượng): how much of each ingredient ONE portion uses, in the ingredient's unit.
-- This is what links an order to the stock: portions available = min over ingredients of
-- floor(available quantity / quantity per portion).
CREATE TABLE recipe_items (
  dish_id        INT     NOT NULL REFERENCES dishes(id) ON DELETE CASCADE,
  ingredient_id  INT     NOT NULL,                       -- inventory_db.ingredients.id (logical)
  quantity       NUMERIC(10, 2) NOT NULL CHECK (quantity > 0),
  PRIMARY KEY (dish_id, ingredient_id)
);

-- The menu of one day: which dishes are sold, and when ordering is open.
CREATE TABLE daily_menu_items (
  menu_date   DATE  NOT NULL,
  dish_id     INT   NOT NULL REFERENCES dishes(id),
  sale_from   TIME  NOT NULL DEFAULT '08:00',
  sale_until  TIME  NOT NULL DEFAULT '20:00',
  PRIMARY KEY (menu_date, dish_id),
  CHECK (sale_from < sale_until)
);

INSERT INTO dishes (name, description, price) VALUES
  ('Cơm gà xối mỡ',   'Đùi gà chiên giòn, cơm trắng, rau cải luộc', 35000),
  ('Cơm sườn nướng',  'Sườn heo nướng, trứng ốp la, cơm, dưa rau', 38000),
  ('Bún bò Huế',      'Bún, thịt bò, rau sống', 40000),
  ('Cơm chay đậu hũ', 'Đậu hũ sốt cà, cơm, rau xào', 30000);

-- Ingredient ids: 1 gạo, 2 đùi gà, 3 sườn heo, 4 thịt bò, 5 bún tươi, 6 rau, 7 đậu hũ, 8 trứng gà
INSERT INTO recipe_items (dish_id, ingredient_id, quantity) VALUES
  (1, 1, 200), (1, 2, 180), (1, 6, 80),
  (2, 1, 200), (2, 3, 150), (2, 8, 1), (2, 6, 60),
  (3, 5, 250), (3, 4, 80), (3, 6, 50),
  (4, 1, 200), (4, 7, 150), (4, 6, 100);

-- Today's menu: all four dishes
INSERT INTO daily_menu_items (menu_date, dish_id) SELECT current_date, id FROM dishes;
