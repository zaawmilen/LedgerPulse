import { PoolClient } from "pg";
import { withTransaction } from "../db/pool";
import { sumScaled, toScaled, toScaledSigned } from "../domain/money";
import { PostTransactionInput, PostedTransaction } from "../domain/types";
import {
  AccountNotFoundError,
  CurrencyMismatchError,
  EmptyTransactionError,
  InsufficientFundsError,
  UnbalancedTransactionError,
} from "./errors";
import { getBalance } from "./getBalance";

/**
 * Atomically posts a balanced double-entry ledger transaction.
 *
 * Conceptual flow (docs/architecture/ledger-posting.md):
 *   1. Validate the entry set is non-empty and balanced (I1).
 *   2. Acquire row locks on every referenced account, in a deterministic
 *      (sorted) order, so two concurrent postings against overlapping
 *      accounts can never deadlock each other.
 *   3. Insert the transaction header, then each entry.
 *   4. Insert the outbox event in the same transaction.
 *   5. Commit. Posted entries are never updated (I2) — corrections are new
 *      reversal transactions.
 */
export async function postTransaction(
  input: PostTransactionInput
): Promise<PostedTransaction> {
  return withTransaction((client) => postTransactionWith(client, input));
}

/** postTransaction inside a transaction the caller already owns. */
export async function postTransactionWith(
  client: PoolClient,
  input: PostTransactionInput
): Promise<PostedTransaction> {
  if (input.entries.length < 2) {
    throw new EmptyTransactionError();
  }

  const debits = input.entries
    .filter((e) => e.direction === "debit")
    .map((e) => e.amount);
  const credits = input.entries
    .filter((e) => e.direction === "credit")
    .map((e) => e.amount);

  const debitTotal = sumScaled(debits);
  const creditTotal = sumScaled(credits);

  if (debitTotal !== creditTotal || debitTotal === 0n) {
    throw new UnbalancedTransactionError(
      debitTotal.toString(),
      creditTotal.toString()
    );
  }

  const accounts = await lockAccountsInOrder(
    client,
    input.entries.map((e) => e.accountId)
  );
  assertAccountsMatch(input, accounts);
  // Must run after the locks, so no concurrent posting or hold can change
  // the balance between this check and the commit (I3).
  await assertSufficientFunds(client, input.entries);

  const txResult = await client.query(
    `INSERT INTO ledger_transactions
       (tenant_id, type, reference, reverses_transaction_id, currency)
     VALUES ($1, $2, $3, $4, $5)
     RETURNING transaction_id, tenant_id, type, currency, posted_at`,
    [
      input.tenantId,
      input.type,
      input.reference ?? null,
      input.reversesTransactionId ?? null,
      input.currency,
    ]
  );
  const tx = txResult.rows[0];

  const entries = [];
  for (const entry of input.entries) {
    const entryResult = await client.query(
      `INSERT INTO ledger_entries
         (transaction_id, account_id, direction, amount, currency)
       VALUES ($1, $2, $3, $4, $5)
       RETURNING entry_id`,
      [
        tx.transaction_id,
        entry.accountId,
        entry.direction,
        entry.amount,
        entry.currency,
      ]
    );
    entries.push({ ...entry, entryId: entryResult.rows[0].entry_id });
  }

  // Same transaction as the entries: both commit or neither does.
  await client.query(
    `INSERT INTO outbox_events (tenant_id, event_type, payload)
     VALUES ($1, 'transaction.posted', $2)`,
    [
      tx.tenant_id,
      JSON.stringify({ transactionId: tx.transaction_id, currency: tx.currency }),
    ]
  );

  return {
    transactionId: tx.transaction_id,
    tenantId: tx.tenant_id,
    type: tx.type,
    currency: tx.currency,
    postedAt: tx.posted_at,
    entries,
  };
}

/**
 * Locks accounts in a stable, sorted order so that two transactions
 * touching the same set of accounts always request locks in the same
 * sequence — the standard way to make SELECT ... FOR UPDATE deadlock-free.
 */
async function lockAccountsInOrder(
  client: PoolClient,
  accountIds: string[]
): Promise<Map<string, LockedAccount>> {
  const uniqueSorted = [...new Set(accountIds)].sort();
  const { rows } = await client.query<LockedAccount>(
    `SELECT account_id, tenant_id, currency FROM accounts
     WHERE account_id = ANY($1::uuid[])
     ORDER BY account_id
     FOR UPDATE`,
    [uniqueSorted]
  );
  return new Map(rows.map((r) => [r.account_id, r]));
}

interface LockedAccount {
  account_id: string;
  tenant_id: string;
  currency: string;
}

/** Every entry must hit an account owned by this tenant, in the
 * transaction's currency. */
function assertAccountsMatch(
  input: PostTransactionInput,
  accounts: Map<string, LockedAccount>
): void {
  for (const entry of input.entries) {
    const account = accounts.get(entry.accountId.toLowerCase());
    if (!account || account.tenant_id !== input.tenantId.toLowerCase()) {
      throw new AccountNotFoundError(entry.accountId);
    }
    for (const currency of [entry.currency, account.currency]) {
      if (currency !== input.currency) {
        throw new CurrencyMismatchError(entry.accountId, input.currency, currency);
      }
    }
  }
}

/** Rejects the posting if it would take any account's available balance
 * (posted minus active holds) below zero, unless the account allows it. */
async function assertSufficientFunds(
  client: PoolClient,
  entries: PostTransactionInput["entries"]
): Promise<void> {
  const netDebits = new Map<string, bigint>();
  for (const e of entries) {
    const signed = e.direction === "debit" ? toScaled(e.amount) : -toScaled(e.amount);
    netDebits.set(e.accountId, (netDebits.get(e.accountId) ?? 0n) + signed);
  }

  for (const [accountId, netDebit] of netDebits) {
    if (netDebit <= 0n) continue;

    const { rows } = await client.query(
      `SELECT allow_negative FROM accounts WHERE account_id = $1`,
      [accountId]
    );
    if (rows[0]?.allow_negative) continue;

    const { available } = await getBalance(accountId, client);
    if (netDebit > toScaledSigned(available)) {
      throw new InsufficientFundsError(accountId);
    }
  }
}
