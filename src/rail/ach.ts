// A simplified ACH-style credit rail. Unlike the instant rail, payments wait
// for a cut-off, settle together, and can be returned after settlement.
// Real ACH uses Nacha-format files and settlement windows.
import { PoolClient } from "pg";
import { withTransaction } from "../db/pool";
import { toScaled } from "../domain/money";
import { createHoldWith } from "../ledger/createHold";
import { postTransactionWith } from "../ledger/postTransaction";
import { IdempotencyConflictError } from "../ledger/errors";
import { assertOwnAccounts, InstantPaymentInput, lockAccounts } from "./instant";

export type AchPaymentInput = InstantPaymentInput;
export type ReturnCode = "R02" | "R03"; // account closed | no account found

export interface AchPayment {
  paymentId: string;
  status: "queued" | "batched" | "settled" | "returned";
}

/** Reserves the money and queues the payment for the next batch. */
export async function queueAchPayment(input: AchPaymentInput): Promise<AchPayment> {
  if (toScaled(input.amount) === 0n) throw new Error("Amount must be positive");
  return withTransaction((client) => queueAchPaymentWith(client, input));
}

/** queueAchPayment inside a transaction the caller already owns. */
export async function queueAchPaymentWith(
  client: PoolClient,
  input: AchPaymentInput
): Promise<AchPayment> {
  await lockAccounts(client, [input.debtorAccountId, input.clearingAccountId]);
  await assertOwnAccounts(client, input);

  const inserted = await client.query(
    `INSERT INTO ach_payments (tenant_id, end_to_end_id, debtor_account_id,
       clearing_account_id, creditor_account, amount, currency)
     VALUES ($1, $2, $3, $4, $5, $6, $7)
     ON CONFLICT (tenant_id, end_to_end_id) DO NOTHING
     RETURNING payment_id`,
    [
      input.tenantId, input.endToEndId, input.debtorAccountId,
      input.clearingAccountId, input.creditorAccount, input.amount, input.currency,
    ]
  );
  if (inserted.rowCount === 0) return existing(client, input);

  const paymentId: string = inserted.rows[0].payment_id;
  const hold = await createHoldWith(client, {
    accountId: input.debtorAccountId,
    amount: input.amount,
    reference: paymentId,
  });
  await client.query(`UPDATE ach_payments SET hold_id = $2 WHERE payment_id = $1`, [
    paymentId,
    hold.holdId,
  ]);
  return { paymentId, status: "queued" };
}

/** Puts every payment queued up to the cut-off into one batch. Later ones wait
 * for the next. Returns null if there is nothing to batch. */
export async function closeBatch(tenantId: string, cutoff: Date): Promise<string | null> {
  return withTransaction(async (client) => {
    const batch = await client.query(
      `INSERT INTO ach_batches (tenant_id, cutoff_at) VALUES ($1, $2) RETURNING batch_id`,
      [tenantId, cutoff]
    );
    const batchId: string = batch.rows[0].batch_id;
    const moved = await client.query(
      `UPDATE ach_payments SET status = 'batched', batch_id = $3
       WHERE tenant_id = $1 AND status = 'queued' AND created_at <= $2`,
      [tenantId, cutoff, batchId]
    );
    if (moved.rowCount === 0) {
      await client.query(`DELETE FROM ach_batches WHERE batch_id = $1`, [batchId]);
      return null;
    }
    return batchId;
  });
}

/** Posts every payment in the batch, all or nothing. Returns how many were
 * posted: 0 if the batch is already settled. */
export async function settleBatch(batchId: string): Promise<number> {
  return withTransaction(async (client) => {
    const batch = await client.query(
      `SELECT status FROM ach_batches WHERE batch_id = $1 FOR UPDATE`,
      [batchId]
    );
    if (batch.rows[0]?.status !== "closed") return 0;

    const { rows } = await client.query(
      `SELECT * FROM ach_payments WHERE batch_id = $1 ORDER BY payment_id FOR UPDATE`,
      [batchId]
    );
    // Lock every account up front, in one sorted pass, to avoid deadlocks.
    await lockAccounts(
      client,
      rows.flatMap((p) => [p.debtor_account_id, p.clearing_account_id])
    );

    for (const p of rows) {
      await client.query(`UPDATE holds SET status = 'captured' WHERE hold_id = $1`, [p.hold_id]);
      const leg = { amount: String(p.amount), currency: p.currency };
      const tx = await postTransactionWith(client, {
        tenantId: p.tenant_id,
        type: "payment",
        currency: p.currency,
        reference: p.end_to_end_id,
        entries: [
          { ...leg, accountId: p.debtor_account_id, direction: "debit" },
          { ...leg, accountId: p.clearing_account_id, direction: "credit" },
        ],
      });
      await client.query(
        `UPDATE ach_payments SET status = 'settled', transaction_id = $2 WHERE payment_id = $1`,
        [p.payment_id, tx.transactionId]
      );
    }
    await client.query(
      `UPDATE ach_batches SET status = 'settled', settled_at = now() WHERE batch_id = $1`,
      [batchId]
    );
    return rows.length;
  });
}

/** The receiving bank sends a settled payment back. The original entries stay;
 * a new reversal returns the money. Returns false unless the payment is
 * currently settled, so a repeated return has no effect. */
export async function returnPayment(paymentId: string, code: ReturnCode): Promise<boolean> {
  return withTransaction(async (client) => {
    const { rows } = await client.query(
      `SELECT * FROM ach_payments WHERE payment_id = $1 FOR UPDATE`,
      [paymentId]
    );
    const p = rows[0];
    if (!p || p.status !== "settled") return false;

    const leg = { amount: String(p.amount), currency: p.currency };
    const tx = await postTransactionWith(client, {
      tenantId: p.tenant_id,
      type: "reversal",
      currency: p.currency,
      reference: p.end_to_end_id,
      reversesTransactionId: p.transaction_id,
      entries: [
        { ...leg, accountId: p.clearing_account_id, direction: "debit" },
        { ...leg, accountId: p.debtor_account_id, direction: "credit" },
      ],
    });
    await client.query(
      `UPDATE ach_payments SET status = 'returned', return_code = $2,
         return_transaction_id = $3 WHERE payment_id = $1`,
      [paymentId, code, tx.transactionId]
    );
    return true;
  });
}

async function existing(client: PoolClient, input: AchPaymentInput): Promise<AchPayment> {
  const { rows } = await client.query(
    `SELECT * FROM ach_payments WHERE tenant_id = $1 AND end_to_end_id = $2`,
    [input.tenantId, input.endToEndId]
  );
  const p = rows[0];
  const same =
    p.debtor_account_id === input.debtorAccountId &&
    p.clearing_account_id === input.clearingAccountId &&
    p.creditor_account === input.creditorAccount &&
    p.currency === input.currency &&
    toScaled(String(p.amount)) === toScaled(input.amount);
  if (!same) throw new IdempotencyConflictError(input.endToEndId);
  return { paymentId: p.payment_id, status: p.status };
}
