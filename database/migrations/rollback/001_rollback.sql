-- ROLLBACK for migration 001
-- WARNING: this DELETES the Transaction Numbers and the Senior/PWD flags on the items. Orders keep their order number,
-- totals, discounts and items. Restore from your backup instead if you need the new values back.

ALTER TABLE orders DROP INDEX uq_orders_transaction_number;
ALTER TABLE orders DROP COLUMN transaction_number;
ALTER TABLE order_items DROP COLUMN is_scpwd;
DELETE FROM app_settings WHERE setting_key = 'transaction_number_counter';
UPDATE app_settings
   SET setting_value = TRIM(BOTH ',' FROM REPLACE(CONCAT(',', setting_value, ','), ',001_receipt_columns_and_transaction_number,', ','))
 WHERE setting_key = 'migrations_applied';
