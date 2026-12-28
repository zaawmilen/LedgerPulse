BEGIN;

CREATE TABLE ach_batches (
    batch_id   UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id  UUID NOT NULL REFERENCES tenants(tenant_id),
    status     TEXT NOT NULL DEFAULT 'closed' CHECK (status IN ('closed', 'settled')),
    cutoff_at  TIMESTAMPTZ NOT NULL,
    settled_at TIMESTAMPTZ
);

CREATE TABLE ach_payments (
    payment_id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id             UUID NOT NULL REFERENCES tenants(tenant_id),
    end_to_end_id         TEXT NOT NULL,
    debtor_account_id     UUID NOT NULL REFERENCES accounts(account_id),
    clearing_account_id   UUID NOT NULL REFERENCES accounts(account_id),
    creditor_account      TEXT NOT NULL,
    amount                NUMERIC(20, 4) NOT NULL CHECK (amount > 0),
    currency              CHAR(3) NOT NULL,
    status                TEXT NOT NULL DEFAULT 'queued'
                          CHECK (status IN ('queued', 'batched', 'settled', 'returned')),
    return_code           TEXT,
    hold_id               UUID REFERENCES holds(hold_id),
    batch_id              UUID REFERENCES ach_batches(batch_id),
    transaction_id        UUID REFERENCES ledger_transactions(transaction_id),
    return_transaction_id UUID REFERENCES ledger_transactions(transaction_id),
    created_at            TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (tenant_id, end_to_end_id)
);

-- A posted transaction can be reversed at most once (I6).
CREATE UNIQUE INDEX uq_one_reversal ON ledger_transactions(reverses_transaction_id)
    WHERE reverses_transaction_id IS NOT NULL;

COMMIT;
