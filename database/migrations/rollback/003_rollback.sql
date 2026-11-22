-- ROLLBACK for migration 003 only (makes the ID Number optional again; the numbers are kept)

ALTER TABLE users MODIFY id_number CHAR(6) NULL;
UPDATE app_settings
   SET setting_value = TRIM(BOTH ',' FROM REPLACE(CONCAT(',', setting_value, ','), ',003_user_id_required,', ','))
 WHERE setting_key = 'migrations_applied';
