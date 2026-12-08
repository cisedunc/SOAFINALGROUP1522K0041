-- Database-per-service: each microservice owns its own database.
-- No foreign keys cross database boundaries; cross-service references are logical (by id).
CREATE DATABASE account_db;
CREATE DATABASE menu_db;
CREATE DATABASE order_db;
CREATE DATABASE kitchen_db;
CREATE DATABASE inventory_db;
