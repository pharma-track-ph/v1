-- ROLLBACK for migration 004
-- WARNING: date-range backups are indistinguishable from full backups once the column is gone.
-- Delete the date backups in the app (Backup & Restore) BEFORE running this.

ALTER TABLE backups DROP COLUMN kind;
UPDATE app_settings
   SET setting_value = TRIM(BOTH ',' FROM REPLACE(CONCAT(',', setting_value, ','), ',004_backup_kinds,', ','))
 WHERE setting_key = 'migrations_applied';
