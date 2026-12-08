-- Shows the rows the demo and the concurrency script change. Run before and after: npm run db:show
\pset pager off
\pset footer off
\connect account_db
\echo
\echo '=== account_db.users: ví nhân viên (VND) ==='
SELECT id, username, employee_code AS code, full_name, balance FROM users WHERE role = 'EMPLOYEE' ORDER BY id;
\echo '=== account_db.wallet_entries: sổ ví (mới nhất trước) ==='
SELECT u.username, w.type, w.amount, w.balance_after, left(w.transaction_id::text, 8) AS tx, w.description
  FROM wallet_entries w JOIN users u ON u.id = w.user_id ORDER BY w.id DESC LIMIT 15;
\connect order_db
\echo '=== order_db.orders hôm nay ==='
SELECT left(o.id::text, 8) AS id, o.employee_name, o.pickup_code AS code, o.total, o.status, o.failure_code,
       string_agg(i.quantity || 'x ' || i.dish_name, ', ') AS items, o.note
  FROM orders o LEFT JOIN order_items i ON i.order_id = o.id
 WHERE o.business_date = (now() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date
 GROUP BY o.id ORDER BY o.created_at;
\connect kitchen_db
\echo '=== kitchen_db.tickets hôm nay ==='
SELECT pickup_code AS code, employee_name, status, served_by, left(order_id::text, 8) AS order_id
  FROM tickets WHERE business_date = (now() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date ORDER BY created_at;
\connect inventory_db
\echo '=== inventory_db: tồn kho (on hand = lô còn hạn; available = on hand - đang giữ) ==='
SELECT i.id, i.name, i.unit,
       COALESCE(sum(l.quantity_remaining) FILTER (WHERE l.status = 'ACTIVE' AND l.expiry_date >= (now() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date), 0) AS on_hand,
       i.reserved,
       COALESCE(sum(l.quantity_remaining) FILTER (WHERE l.status = 'ACTIVE' AND l.expiry_date >= (now() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date), 0) - i.reserved AS available,
       i.reorder_point
  FROM ingredients i LEFT JOIN lots l ON l.ingredient_id = i.id GROUP BY i.id ORDER BY i.id;
\echo '=== inventory_db.lots (FEFO: hạn gần nhất dùng trước) ==='
SELECT l.id, i.name, l.lot_code, l.quantity_remaining AS remaining, l.unit_cost, l.expiry_date, l.status
  FROM lots l JOIN ingredients i ON i.id = l.ingredient_id ORDER BY i.id, l.expiry_date, l.id;
\echo '=== inventory_db.reservations: nguyên liệu giữ cho đơn ==='
SELECT left(r.order_id::text, 8) AS order_id, i.name, r.quantity, r.status, round(r.cost) AS cost
  FROM reservations r JOIN ingredients i ON i.id = r.ingredient_id ORDER BY r.created_at DESC, i.id LIMIT 20;
\echo '=== inventory_db.movements hôm nay ==='
SELECT m.type, i.name, m.quantity, m.unit_cost, l.lot_code, left(m.reference, 30) AS reference
  FROM movements m JOIN ingredients i ON i.id = m.ingredient_id LEFT JOIN lots l ON l.id = m.lot_id
 WHERE (m.created_at AT TIME ZONE 'Asia/Ho_Chi_Minh')::date = (now() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date
 ORDER BY m.id;
\echo '=== inventory_db.purchase_orders ==='
SELECT p.id, i.name, p.quantity, p.supplier_email, p.status, p.created_at::timestamp(0) FROM purchase_orders p JOIN ingredients i ON i.id = p.ingredient_id ORDER BY p.id;
