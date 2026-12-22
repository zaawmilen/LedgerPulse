-- Accounts may not go below zero unless explicitly flagged (e.g. an external
-- funding/clearing account that represents money outside this ledger).
BEGIN;

ALTER TABLE accounts
    ADD COLUMN allow_negative BOOLEAN NOT NULL DEFAULT false;

COMMIT;
