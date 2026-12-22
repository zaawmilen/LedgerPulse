-- Transactional outbox: the event is written in the same transaction as the
-- ledger entries, so a committed payment can never lose its event.
BEGIN;

CREATE TABLE outbox_events (
    seq          BIGSERIAL PRIMARY KEY,
    event_id     UUID NOT NULL UNIQUE DEFAULT gen_random_uuid(),
    tenant_id    UUID NOT NULL REFERENCES tenants(tenant_id),
    event_type   TEXT NOT NULL,
    payload      JSONB NOT NULL,
    created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
    published_at TIMESTAMPTZ
);

CREATE INDEX idx_outbox_unpublished ON outbox_events(seq) WHERE published_at IS NULL;

-- Which events each consumer has already handled (I9).
CREATE TABLE processed_events (
    consumer     TEXT NOT NULL,
    event_id     UUID NOT NULL,
    processed_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (consumer, event_id)
);

-- The consumer's side effect. Deliberately no unique constraint: duplicate
-- protection must come from processed_events.
CREATE TABLE notifications (
    notification_id BIGSERIAL PRIMARY KEY,
    transaction_id  UUID NOT NULL,
    message         TEXT NOT NULL,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

COMMIT;
