-- ROLLBACK for migrations 002 and 003 (the user ID Number)
-- WARNING: this DELETES every user's ID Number. After it, nobody can be approved by ID.
-- Run it BEFORE putting back an older version of the application.

ALTER TABLE users DROP INDEX uq_users_id_number;
ALTER TABLE users DROP COLUMN id_number;
UPDATE app_settings
   SET setting_value = TRIM(BOTH ',' FROM REPLACE(REPLACE(REPLACE(CONCAT(',', setting_value, ','),
       ',002_user_id_numbers,', ','), ',id_number_backfill,', ','), ',003_user_id_required,', ','))
 WHERE setting_key = 'migrations_applied';
