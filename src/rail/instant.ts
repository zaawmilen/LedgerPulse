import { PoolClient } from "pg";
import { withTransaction } from "../db/pool";
import { toScaled } from "../domain/money";
import { createHoldWith } from "../ledger/createHold";
import { postTransactionWith } from "../ledger/postTransaction";
import {
  AccountNotFoundError,
  CurrencyMismatchError,
  IdempotencyConflictError,
} from "../ledger/errors";
import { failpoint } from "../failpoint";
import { Pacs002, Pacs008 } from "./messages";

export interface InstantPaymentInput {
  tenantId: string;
  endToEndId: string;
  debtorAccountId: string;
  clearingAccountId: string;
  creditorAccount: string;
  amount: string;
  currency: string;
}

export interface Payment {
  paymentId: string;
  status: "pending" | "completed" | "rejected";
  reasonCode: string | null;
}

/**
 * Reserves the money and queues the pacs.008, atomically. Nothing is posted
 * to the ledger until Bank B accepts. Repeating a request with the same
 * endToEndId returns the original payment (I7); changing it is refused (I8).
 */
export async function initiatePayment(input: InstantPaymentInput): Promise<Payment> {
  if (toScaled(input.amount) === 0n) throw new Error("Amount must be positive");
  return withTransaction((client) => initiatePaymentWith(client, input));
}

/** initiatePayment inside a transaction the caller already owns. */
export async function initiatePaymentWith(
  client: PoolClient,
  input: InstantPaymentInput
): Promise<Payment> {
  // Lock first. The payments insert below takes a shared lock on both
  // accounts, and upgrading it later would deadlock concurrent payments.
  await lockAccounts(client, [input.debtorAccountId, input.clearingAccountId]);
  await assertOwnAccounts(client, input);

  // A concurrent duplicate waits here until the first request commits.
  const inserted = await client.query(
    `INSERT INTO payments (tenant_id, end_to_end_id, debtor_account_id,
       clearing_account_id, creditor_account, amount, currency)
     VALUES ($1, $2, $3, $4, $5, $6, $7)
     ON CONFLICT (tenant_id, end_to_end_id) DO NOTHING
     RETURNING payment_id`,
    [
      input.tenantId, input.endToEndId, input.debtorAccountId,
      input.clearingAccountId, input.creditorAccount, input.amount, input.currency,
    ]
  );
  if (inserted.rowCount === 0) return existingPayment(client, input);

  const paymentId: string = inserted.rows[0].payment_id;
  const hold = await createHoldWith(client, {
    accountId: input.debtorAccountId,
    amount: input.amount,
    reference: paymentId,
  });
  await client.query(`UPDATE payments SET hold_id = $2 WHERE payment_id = $1`, [
    paymentId,
    hold.holdId,
  ]);

  const message: Pacs008 = {
    MsgId: paymentId,
    EndToEndId: input.endToEndId,
    IntrBkSttlmAmt: { Ccy: input.currency, value: input.amount },
    CdtrAcct: input.creditorAccount,
  };
  await client.query(
    `INSERT INTO outbox_events (tenant_id, event_type, payload)
     VALUES ($1, 'pacs.008', $2)`,
    [input.tenantId, JSON.stringify(message)]
  );
  return { paymentId, status: "pending", reasonCode: null };
}

/**
 * Applies Bank B's answer once. Returns false if the payment is unknown or
 * already final, so a redelivered pacs.002 has no effect (I5, I9).
 */
export async function applyStatusReport(report: Pacs002): Promise<boolean> {
  return withTransaction(async (client) => {
    const { rows } = await client.query(
      `SELECT * FROM payments WHERE payment_id = $1 FOR UPDATE`,
      [report.OrgnlMsgId]
    );
    const p = rows[0];
    if (!p || p.status !== "pending") return false;

    if (report.TxSts === "RJCT") {
      await client.query(`UPDATE holds SET status = 'released' WHERE hold_id = $1`, [p.hold_id]);
      await client.query(
        `UPDATE payments SET status = 'rejected', reason_code = $2, updated_at = now()
         WHERE payment_id = $1`,
        [p.payment_id, report.StsRsnCd ?? null]
      );
      return true;
    }

    // Lock the accounts before freeing the hold, so no one else can spend
    // the reserved money between the two steps.
    await lockAccounts(client, [p.debtor_account_id, p.clearing_account_id]);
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
    failpoint("after-posting");
    await client.query(
      `UPDATE payments SET status = 'completed', transaction_id = $2, updated_at = now()
       WHERE payment_id = $1`,
      [p.payment_id, tx.transactionId]
    );
    return true;
  });
}

/** Same sorted order as postTransaction, so the two cannot deadlock. */
export async function lockAccounts(client: PoolClient, ids: string[]): Promise<void> {
  await client.query(
    `SELECT account_id FROM accounts WHERE account_id = ANY($1::uuid[])
     ORDER BY account_id FOR UPDATE`,
    [ids]
  );
}

export async function assertOwnAccounts(
  client: PoolClient,
  input: InstantPaymentInput
): Promise<void> {
  for (const id of [input.debtorAccountId, input.clearingAccountId]) {
    const { rows } = await client.query(
      `SELECT currency FROM accounts WHERE account_id = $1 AND tenant_id = $2`,
      [id, input.tenantId]
    );
    if (!rows[0]) throw new AccountNotFoundError(id);
    if (rows[0].currency !== input.currency) {
      throw new CurrencyMismatchError(id, input.currency, rows[0].currency);
    }
  }
}

async function existingPayment(
  client: PoolClient,
  input: InstantPaymentInput
): Promise<Payment> {
  const { rows } = await client.query(
    `SELECT * FROM payments WHERE tenant_id = $1 AND end_to_end_id = $2`,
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
  return { paymentId: p.payment_id, status: p.status, reasonCode: p.reason_code };
}
