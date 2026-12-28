BEGIN;

-- What Bank B says it settled. No foreign key: the point is to catch lines
-- that match nothing on our side.
CREATE TABLE bankb_statement_lines (
    payment_id    UUID PRIMARY KEY,
    end_to_end_id TEXT NOT NULL,
    amount        NUMERIC(20, 4) NOT NULL,
    currency      CHAR(3) NOT NULL,
    received_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE recon_breaks (
    break_id    BIGSERIAL PRIMARY KEY,
    payment_id  UUID NOT NULL,
    type        TEXT NOT NULL CHECK (type IN
                ('AMOUNT_MISMATCH', 'MISSING_AT_BANK_B', 'MISSING_IN_LEDGER')),
    detail      TEXT NOT NULL,
    status      TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'cleared')),
    detected_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (payment_id, type)
);

COMMIT;
