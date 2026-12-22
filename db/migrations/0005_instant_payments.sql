BEGIN;

CREATE TABLE payments (
    payment_id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id           UUID NOT NULL REFERENCES tenants(tenant_id),
    end_to_end_id       TEXT NOT NULL,
    debtor_account_id   UUID NOT NULL REFERENCES accounts(account_id),
    clearing_account_id UUID NOT NULL REFERENCES accounts(account_id),
    creditor_account    TEXT NOT NULL,  -- account number at Bank B
    amount              NUMERIC(20, 4) NOT NULL CHECK (amount > 0),
    currency            CHAR(3) NOT NULL,
    status              TEXT NOT NULL DEFAULT 'pending'
                        CHECK (status IN ('pending', 'completed', 'rejected')),
    reason_code         TEXT,
    hold_id             UUID REFERENCES holds(hold_id),
    transaction_id      UUID REFERENCES ledger_transactions(transaction_id),
    created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
    -- The idempotency key (I7, I8).
    UNIQUE (tenant_id, end_to_end_id)
);

COMMIT;
