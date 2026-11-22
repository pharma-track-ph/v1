-- Migration 001: the Transaction Number
--
-- BEFORE running this against the Aiven database: press "Backup Now" in the app and download the file.
-- ROLLBACK: database/migrations/rollback/001_rollback.sql
--
-- What it does
--   * app_settings (a table the application already uses for its settings; created here only if it is missing)
--     gets ONE new row, 'transaction_number_counter'. The Transaction Number is taken from it inside the checkout
--     transaction, so numbers never repeat and a failed sale never uses one up.
--   * orders: transaction_number (unique). Every existing order gets one, numbered in the order it was created.
--     The order number (ORD-YYYYMMDD-NNNN) is NOT touched: an order keeps BOTH numbers.
--   * order_items: is_scpwd, the per-item Senior/PWD flag. It is empty on old items, and that is how an OLD order is
--     recognised: it keeps its old receipt layout and is never recalculated. Newer orders are recalculated from their
--     items (price, quantity, VAT-exempt flag and this flag are all saved at the time of the sale), so no receipt
--     values need to be stored on the order.

CREATE TABLE IF NOT EXISTS app_settings (
    setting_key    VARCHAR(100) NOT NULL PRIMARY KEY,
    setting_value  TEXT NULL
);

ALTER TABLE orders ADD COLUMN transaction_number VARCHAR(10) NULL AFTER order_number;

ALTER TABLE order_items ADD COLUMN is_scpwd TINYINT(1) NULL;

-- Backfill: chronological, oldest order = 0000000001
UPDATE orders o
JOIN (SELECT id, ROW_NUMBER() OVER (ORDER BY created_at, id) AS rn FROM orders) t ON t.id = o.id
SET o.transaction_number = LPAD(t.rn, 10, '0')
WHERE o.transaction_number IS NULL;

-- The counter continues from the number of orders that exist now (and never goes down if it is already higher)
INSERT INTO app_settings (setting_key, setting_value) VALUES ('transaction_number_counter', (SELECT COUNT(*) FROM orders))
ON DUPLICATE KEY UPDATE setting_value = CAST(GREATEST(CAST(setting_value AS UNSIGNED), CAST(VALUES(setting_value) AS UNSIGNED)) AS CHAR);

ALTER TABLE orders MODIFY transaction_number VARCHAR(10) NOT NULL;
ALTER TABLE orders ADD UNIQUE KEY uq_orders_transaction_number (transaction_number);
