// The operator entry point. Limits, fraud rules and maker-checker are applied
// here; the rails below only move money.
import { PoolClient } from "pg";
import { getPool, withTransaction } from "../db/pool";
import { toScaled, toScaledSigned } from "../domain/money";
import { IdempotencyConflictError, InsufficientFundsError } from "../ledger/errors";
import { queueAchPaymentWith } from "../rail/ach";
import {
  assertOwnAccounts,
  initiatePaymentWith,
  InstantPaymentInput,
  lockAccounts,
} from "../rail/instant";
import { History, limitBreach, reviewReasons } from "./rules";

export type Rail = "instant" | "batch";
export type Outcome = "sent" | "needs approval" | "approved" | "rejected" | "already decided";

/** A control said no. */
export class ControlError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ControlError";
  }
}

export async function createOperator(
  tenantId: string,
  name: string,
  role: "operator" | "approver"
): Promise<string> {
  const { rows } = await getPool().query(
    `INSERT INTO operators (tenant_id, name, role) VALUES ($1, $2, $3) RETURNING operator_id`,
    [tenantId, name, role]
  );
  return rows[0].operator_id;
}

export async function submitPayment(
  rail: Rail,
  input: InstantPaymentInput,
  makerId: string
): Promise<Outcome> {
  if (toScaled(input.amount) === 0n) throw new Error("Amount must be positive");
  const subject = `payment:${input.endToEndId}`;

  return auditingRefusals(input.tenantId, makerId, subject, () =>
    withTransaction(async (client) => {
      await operator(client, input.tenantId, makerId);
      // Locking the debtor first means two requests cannot both fit under
      // the same daily limit.
      await lockAccounts(client, [input.debtorAccountId, input.clearingAccountId]);
      await assertOwnAccounts(client, input);

      const earlier = await client.query(
        `SELECT payload, status FROM approval_requests WHERE tenant_id = $1 AND subject = $2`,
        [input.tenantId, subject]
      );
      if (earlier.rows[0]) {
        const { payload, status } = earlier.rows[0];
        if (!samePayment(payload, rail, input)) throw new IdempotencyConflictError(input.endToEndId);
        return status === "pending" ? "needs approval" : status;
      }

      // A resend of an accepted payment goes to the rail, which returns the
      // original. It is not screened again.
      const table = rail === "instant" ? "payments" : "ach_payments";
      const sent = await client.query(
        `SELECT 1 FROM ${table} WHERE tenant_id = $1 AND end_to_end_id = $2`,
        [input.tenantId, input.endToEndId]
      );
      if (sent.rows[0]) {
        await send(client, rail, input);
        return "sent";
      }

      const history = await historyFor(client, input);
      const breach = limitBreach(input.amount, history);
      if (breach) throw new ControlError(`Blocked: ${breach}`);

      const reasons = reviewReasons(input.amount, input.creditorAccount, history);
      if (reasons.length > 0) {
        await client.query(
          `INSERT INTO approval_requests (tenant_id, kind, subject, payload, reason, maker_id)
           VALUES ($1, 'payment', $2, $3, $4, $5)`,
          [input.tenantId, subject, JSON.stringify({ rail, input }), reasons.join(", "), makerId]
        );
        await audit(client, input.tenantId, makerId, "sent for approval", subject, reasons.join(", "));
        return "needs approval";
      }

      await send(client, rail, input);
      await audit(client, input.tenantId, makerId, "payment sent", subject, `${input.amount} ${input.currency}`);
      return "sent";
    })
  );
}

/** Asks to close a reconciliation break as explained. No money moves. */
export async function proposeResolution(
  tenantId: string,
  paymentId: string,
  type: string,
  note: string,
  makerId: string
): Promise<void> {
  const subject = `break:${paymentId}:${type}`;
  await auditingRefusals(tenantId, makerId, subject, () =>
    withTransaction(async (client) => {
      await operator(client, tenantId, makerId);
      const found = await client.query(
        `SELECT 1 FROM recon_breaks b LEFT JOIN payments p USING (payment_id)
         WHERE b.payment_id = $1 AND b.type = $2 AND b.status = 'open'
           AND (p.tenant_id = $3 OR p.payment_id IS NULL)`,
        [paymentId, type, tenantId]
      );
      if (!found.rows[0]) throw new ControlError("No open break to resolve");

      const inserted = await client.query(
        `INSERT INTO approval_requests (tenant_id, kind, subject, payload, reason, maker_id)
         VALUES ($1, 'break', $2, $3, $4, $5)
         ON CONFLICT DO NOTHING`,
        [tenantId, subject, JSON.stringify({ paymentId, type }), note, makerId]
      );
      if (inserted.rowCount) {
        await audit(client, tenantId, makerId, "resolution proposed", subject, note);
      }
    })
  );
}

/**
 * Approves or rejects a request. Approving a payment sends it in the same
 * transaction, so a crash or a second click cannot send it twice.
 */
export async function decide(
  tenantId: string,
  requestId: string,
  checkerId: string,
  decision: "approved" | "rejected"
): Promise<Outcome> {
  return auditingRefusals(tenantId, checkerId, `request:${requestId}`, () =>
    withTransaction(async (client) => {
      const checker = await operator(client, tenantId, checkerId);
      const { rows } = await client.query(
        `SELECT * FROM approval_requests WHERE request_id = $1 AND tenant_id = $2 FOR UPDATE`,
        [requestId, tenantId]
      );
      const request = rows[0];
      if (!request) throw new ControlError("No such request");
      if (request.status !== "pending") return "already decided";
      if (request.maker_id === checkerId) {
        throw new ControlError(`${checker.name} cannot decide their own request`);
      }
      if (checker.role !== "approver") throw new ControlError(`${checker.name} is not an approver`);

      if (decision === "approved" && request.kind === "payment") {
        const { rail, input } = request.payload as { rail: Rail; input: InstantPaymentInput };
        await lockAccounts(client, [input.debtorAccountId, input.clearingAccountId]);
        // Other payments may have gone out while this one waited.
        const breach = limitBreach(input.amount, await historyFor(client, input));
        if (breach) throw new ControlError(`Blocked: ${breach}`);
        await send(client, rail, input);
      }

      await client.query(
        `UPDATE approval_requests SET status = $2, checker_id = $3, decided_at = now()
         WHERE request_id = $1`,
        [requestId, decision, checkerId]
      );
      await audit(client, tenantId, checkerId, decision, request.subject, request.reason);
      return decision;
    })
  );
}

async function operator(
  client: PoolClient,
  tenantId: string,
  operatorId: string
): Promise<{ name: string; role: string }> {
  const { rows } = await client.query(
    `SELECT name, role FROM operators WHERE operator_id = $1 AND tenant_id = $2`,
    [operatorId, tenantId]
  );
  if (!rows[0]) throw new ControlError("Unknown operator for this tenant");
  return rows[0];
}

async function send(client: PoolClient, rail: Rail, input: InstantPaymentInput): Promise<void> {
  if (rail === "instant") await initiatePaymentWith(client, input);
  else await queueAchPaymentWith(client, input);
}

/** Both rails count, so one cannot be used to get around the other's limits. */
async function historyFor(client: PoolClient, input: InstantPaymentInput): Promise<History> {
  const { rows } = await client.query(
    `SELECT
       coalesce(sum(amount) FILTER (WHERE status NOT IN ('rejected', 'returned')
         AND created_at >= date_trunc('day', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC'), 0) AS today,
       count(*) FILTER (WHERE creditor_account = $2
         AND created_at > now() - interval '1 minute')::int AS recent
     FROM (
       SELECT amount, status, creditor_account, created_at FROM payments WHERE debtor_account_id = $1
       UNION ALL
       SELECT amount, status, creditor_account, created_at FROM ach_payments WHERE debtor_account_id = $1
     ) sent`,
    [input.debtorAccountId, input.creditorAccount]
  );
  return { sentToday: toScaledSigned(String(rows[0].today)), sentToPayeeLastMinute: rows[0].recent };
}

function samePayment(
  payload: { rail: Rail; input: InstantPaymentInput },
  rail: Rail,
  input: InstantPaymentInput
): boolean {
  const a = payload.input;
  return (
    payload.rail === rail &&
    a.debtorAccountId === input.debtorAccountId &&
    a.clearingAccountId === input.clearingAccountId &&
    a.creditorAccount === input.creditorAccount &&
    a.currency === input.currency &&
    toScaled(a.amount) === toScaled(input.amount)
  );
}

export async function audit(
  db: PoolClient | ReturnType<typeof getPool>,
  tenantId: string,
  actorId: string,
  action: string,
  subject: string,
  detail: string
): Promise<void> {
  await db.query(
    `INSERT INTO audit_log (tenant_id, actor_id, action, subject, detail)
     VALUES ($1, $2, $3, $4, $5)`,
    [tenantId, actorId, action, subject, detail]
  );
}

/** A refused attempt rolls back, so it is recorded afterwards, on its own. */
async function auditingRefusals<T>(
  tenantId: string,
  actorId: string,
  subject: string,
  fn: () => Promise<T>
): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    if (err instanceof ControlError || err instanceof InsufficientFundsError) {
      // An unknown actor cannot be recorded; still report the refusal.
      await audit(getPool(), tenantId, actorId, "refused", subject, err.message).catch((e) =>
        console.error("audit failed", e)
      );
    }
    throw err;
  }
}
