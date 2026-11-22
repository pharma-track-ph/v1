-- Migration 003: the user ID Number (step 2 of 2: make it required)
-- Runs after the runner has given every existing user an ID Number.
-- ROLLBACK: database/migrations/rollback/003_rollback.sql

ALTER TABLE users MODIFY id_number CHAR(6) NOT NULL;
