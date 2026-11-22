-- Migration 004: backup kinds (a "full" backup, or a date-range backup)
-- ROLLBACK: database/migrations/rollback/004_rollback.sql
--
-- kind 'full'  = the whole database (what every backup has been until now). Can be restored.
-- kind 'date'  = only the records from a From date to a To date. Download-only: the app never restores it.
--                The dates are written in the backup's file name (backup-date-<From>_to_<To>-<time>.sql),
--                so no date column is needed.

CREATE TABLE IF NOT EXISTS backups (
    id            INT AUTO_INCREMENT PRIMARY KEY,
    filename      VARCHAR(120) NOT NULL UNIQUE,
    triggered_by  VARCHAR(40)  NOT NULL,
    content       LONGTEXT     NOT NULL,
    size          BIGINT       NOT NULL DEFAULT 0,
    created_at    DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

ALTER TABLE backups ADD COLUMN kind VARCHAR(10) NOT NULL DEFAULT 'full';
