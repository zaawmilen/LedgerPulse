BEGIN;

-- People who use the console. Identity is simulated: there is no login.
CREATE TABLE operators (
    operator_id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id   UUID NOT NULL REFERENCES tenants(tenant_id),
    name        TEXT NOT NULL,
    role        TEXT NOT NULL CHECK (role IN ('operator', 'approver')),
    UNIQUE (tenant_id, name)
);

-- Maker-checker: one person asks, a different person decides.
CREATE TABLE approval_requests (
    request_id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id  UUID NOT NULL REFERENCES tenants(tenant_id),
    kind       TEXT NOT NULL CHECK (kind IN ('payment', 'break')),
    subject    TEXT NOT NULL,
    payload    JSONB NOT NULL,
    reason     TEXT NOT NULL,
    maker_id   UUID NOT NULL REFERENCES operators(operator_id),
    checker_id UUID REFERENCES operators(operator_id),
    status     TEXT NOT NULL DEFAULT 'pending'
               CHECK (status IN ('pending', 'approved', 'rejected')),
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    decided_at TIMESTAMPTZ,
    CONSTRAINT no_self_approval CHECK (checker_id IS DISTINCT FROM maker_id),
    CONSTRAINT decided_has_checker CHECK ((status = 'pending') = (checker_id IS NULL))
);

-- A rejected payment stays rejected; a rejected break proposal can be redone.
CREATE UNIQUE INDEX uq_live_request ON approval_requests (tenant_id, subject)
    WHERE kind = 'payment' OR status <> 'rejected';

CREATE TABLE audit_log (
    audit_id  BIGSERIAL PRIMARY KEY,
    tenant_id UUID NOT NULL REFERENCES tenants(tenant_id),
    actor_id  UUID NOT NULL REFERENCES operators(operator_id),
    action    TEXT NOT NULL,
    subject   TEXT NOT NULL,
    detail    TEXT NOT NULL DEFAULT '',
    at        TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE FUNCTION reject_control_change() RETURNS trigger AS $$
BEGIN
    RAISE EXCEPTION '% on % is not allowed: the record is final', TG_OP, TG_TABLE_NAME;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER audit_log_append_only
    BEFORE UPDATE OR DELETE OR TRUNCATE ON audit_log
    FOR EACH STATEMENT EXECUTE FUNCTION reject_control_change();

CREATE TRIGGER decided_requests_final
    BEFORE UPDATE ON approval_requests
    FOR EACH ROW WHEN (OLD.status <> 'pending')
    EXECUTE FUNCTION reject_control_change();

COMMIT;
