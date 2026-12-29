// What the assistant is allowed to see. Read-only, and deliberately small:
// no account ids, payee names, operator names or caller-chosen references
// leave this machine.
import { PoolClient } from "pg";
import { withTransaction } from "../db/pool";

export type Subject =
  | { type: "payment"; rail: "instant" | "batch"; endToEndId: string }
  | { type: "approval"; requestId: string }
  | { type: "break"; paymentId: string; breakType: string };

export type Facts = Record<string, string | number | boolean | null>;

export async function gatherFacts(tenantId: string, subject: Subject): Promise<Facts> {
  return withTransaction(async (client) => {
    // The database enforces that nothing below can change anything.
    await client.query("SET TRANSACTION READ ONLY");
    if (subject.type === "approval") return approvalFacts(client, tenantId, subject.requestId);
    if (subject.type === "break") return breakFacts(client, tenantId, subject);
    return subject.rail === "instant"
      ? instantFacts(client, tenantId, subject.endToEndId)
      : batchFacts(client, tenantId, subject.endToEndId);
  });
}

async function one(client: PoolClient, sql: string, params: unknown[]) {
  const { rows } = await client.query(sql, params);
  if (!rows[0]) throw new Error("Nothing found to explain");
  return rows[0];
}

async function instantFacts(client: PoolClient, tenantId: string, endToEndId: string): Promise<Facts> {
  const p = await one(
    client,
    `SELECT p.status, p.reason_code, p.amount, p.currency, h.status AS hold,
       extract(epoch FROM now() - p.created_at)::int AS age,
       p.transaction_id IS NOT NULL AS posted,
       EXISTS (SELECT 1 FROM outbox_events o WHERE o.event_type = 'pacs.008'
         AND o.payload->>'MsgId' = p.payment_id::text AND o.published_at IS NOT NULL) AS sent,
       (SELECT count(*)::int FROM outbox_events o WHERE o.event_type = 'pacs.028'
         AND o.payload->>'MsgId' = p.payment_id::text) AS inquiries
     FROM payments p LEFT JOIN holds h USING (hold_id)
     WHERE p.tenant_id = $1 AND p.end_to_end_id = $2`,
    [tenantId, endToEndId]
  );
  return {
    rail: "instant",
    paymentStatus: p.status,
    reasonCode: p.reason_code,
    amount: String(p.amount),
    currency: p.currency,
    ageSeconds: p.age,
    requestSentToBankB: p.sent,
    inquiriesSent: p.inquiries,
    holdStatus: p.hold,
    postedToLedger: p.posted,
  };
}

async function batchFacts(client: PoolClient, tenantId: string, endToEndId: string): Promise<Facts> {
  const p = await one(
    client,
    `SELECT p.status, p.return_code, p.amount, p.currency, h.status AS hold,
       extract(epoch FROM now() - p.created_at)::int AS age,
       p.transaction_id IS NOT NULL AS posted
     FROM ach_payments p LEFT JOIN holds h USING (hold_id)
     WHERE p.tenant_id = $1 AND p.end_to_end_id = $2`,
    [tenantId, endToEndId]
  );
  return {
    rail: "batch",
    paymentStatus: p.status,
    reasonCode: p.return_code,
    amount: String(p.amount),
    currency: p.currency,
    ageSeconds: p.age,
    holdStatus: p.hold,
    postedToLedger: p.posted,
  };
}

async function approvalFacts(client: PoolClient, tenantId: string, requestId: string): Promise<Facts> {
  const r = await one(
    client,
    `SELECT kind, status, reason, payload,
       extract(epoch FROM now() - created_at)::int AS age
     FROM approval_requests WHERE tenant_id = $1 AND request_id = $2`,
    [tenantId, requestId]
  );
  return {
    requestKind: r.kind,
    requestStatus: r.status,
    // A break note is typed by a person, so it is not passed on.
    heldBecause: r.kind === "payment" ? r.reason : "closing a break needs a second person",
    amount: r.kind === "payment" ? r.payload.input.amount : null,
    currency: r.kind === "payment" ? r.payload.input.currency : null,
    rail: r.kind === "payment" ? r.payload.rail : null,
    ageSeconds: r.age,
    moneyReserved: false,
  };
}

async function breakFacts(
  client: PoolClient,
  tenantId: string,
  subject: { paymentId: string; breakType: string }
): Promise<Facts> {
  const b = await one(
    client,
    `SELECT b.type, b.detail, p.status, p.amount, p.currency
     FROM recon_breaks b LEFT JOIN payments p USING (payment_id)
     WHERE b.payment_id = $2 AND b.type = $3 AND b.status = 'open'
       AND (p.tenant_id = $1 OR p.payment_id IS NULL)`,
    [tenantId, subject.paymentId, subject.breakType]
  );
  return {
    breakType: b.type,
    breakDetail: b.detail,
    ourPaymentStatus: b.status ?? "no such payment",
    ourAmount: b.amount === null ? null : String(b.amount),
    currency: b.currency,
  };
}
