-- Migration 002: the user ID Number (step 1 of 2: add the column)
--
-- BEFORE running this against the Aiven database: press "Backup Now" in the app and download the file.
-- ROLLBACK: database/migrations/rollback/002_rollback.sql
--
-- Every user gets a unique, random 6-digit ID Number (100000 to 999999).
-- The numbers are filled in by the migration runner (scripts/migrate.js), because a unique RANDOM number
-- needs a secure random generator and a uniqueness check, which plain SQL cannot do safely.
-- Migration 003 then makes the column required.

ALTER TABLE users ADD COLUMN id_number CHAR(6) NULL;
ALTER TABLE users ADD UNIQUE KEY uq_users_id_number (id_number);
