import { test } from "node:test";
import assert from "node:assert/strict";
import { postTransaction } from "../src/ledger/postTransaction";
import {
  AccountNotFoundError,
  CurrencyMismatchError,
  InsufficientFundsError,
  UnbalancedTransactionError,
} from "../src/ledger/errors";
import { createTenant, createAccount, fundAccount } from "./helpers/fixtures";
import { getPool } from "../src/db/pool";
import { createHold } from "../src/ledger/createHold";
import { getBalance } from "../src/ledger/getBalance";

// I1: Every POSTED transaction has sum(debits) = sum(credits).

test("a posted transaction is always balanced", async () => {
  const tenantId = await createTenant();
  const accountA = await createAccount(tenantId);
  await fundAccount(tenantId, accountA, "100.00");
  const accountB = await createAccount(tenantId);

  const posted = await postTransaction({
    tenantId,
    type: "payment",
    currency: "USD",
    entries: [
      { accountId: accountA, direction: "debit", amount: "100.00", currency: "USD" },
      { accountId: accountB, direction: "credit", amount: "100.00", currency: "USD" },
    ],
  });

  const sumResult = await getPool().query(
    `SELECT
       SUM(CASE WHEN direction = 'debit' THEN amount ELSE 0 END) AS debits,
       SUM(CASE WHEN direction = 'credit' THEN amount ELSE 0 END) AS credits
     FROM ledger_entries WHERE transaction_id = $1`,
    [posted.transactionId]
  );

  assert.equal(sumResult.rows[0].debits, sumResult.rows[0].credits);
});

test("an unbalanced transaction is rejected before it touches the database", async () => {
  const tenantId = await createTenant();
  const accountA = await createAccount(tenantId);
  const accountB = await createAccount(tenantId);

  await assert.rejects(
    () =>
      postTransaction({
        tenantId,
        type: "payment",
        currency: "USD",
        entries: [
          { accountId: accountA, direction: "debit", amount: "100.00", currency: "USD" },
          { accountId: accountB, direction: "credit", amount: "99.99", currency: "USD" },
        ],
      }),
    UnbalancedTransactionError
  );
});

test("posted ledger rows cannot be updated or deleted (I2)", async () => {
  const tenantId = await createTenant();
  const accountA = await createAccount(tenantId);
  const accountB = await createAccount(tenantId);
  await fundAccount(tenantId, accountA, "10.00");

  const posted = await pay(tenantId, accountA, accountB, "10.00");

  for (const sql of [
    "UPDATE ledger_entries SET amount = 1 WHERE transaction_id = $1",
    "DELETE FROM ledger_entries WHERE transaction_id = $1",
    "UPDATE ledger_transactions SET reference = 'x' WHERE transaction_id = $1",
    "DELETE FROM ledger_transactions WHERE transaction_id = $1",
  ]) {
    await assert.rejects(
      () => getPool().query(sql, [posted.transactionId]),
      /ledger is immutable/
    );
  }

  assert.equal((await getBalance(accountB)).posted, "10.0000");
});

// I3: available balance cannot become negative.

function pay(tenantId: string, from: string, to: string, amount: string) {
  return postTransaction({
    tenantId,
    type: "payment",
    currency: "USD",
    entries: [
      { accountId: from, direction: "debit", amount, currency: "USD" },
      { accountId: to, direction: "credit", amount, currency: "USD" },
    ],
  });
}

test("a posting cannot spend held or missing funds (I3)", async () => {
  const tenantId = await createTenant();
  const from = await createAccount(tenantId);
  const to = await createAccount(tenantId);
  await fundAccount(tenantId, from, "100.00");
  await createHold({ accountId: from, amount: "80.00" });

  await assert.rejects(() => pay(tenantId, from, to, "20.01"), InsufficientFundsError);
  await pay(tenantId, from, to, "20.00");

  assert.equal((await getBalance(from)).available, "0.0000");
});

test("two simultaneous payments cannot together overdraw an account (I3)", async () => {
  const tenantId = await createTenant();
  const from = await createAccount(tenantId);
  const to = await createAccount(tenantId);
  await fundAccount(tenantId, from, "100.00");

  const results = await Promise.allSettled([
    pay(tenantId, from, to, "70.00"),
    pay(tenantId, from, to, "70.00"),
  ]);

  assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
  assert.equal((await getBalance(from)).posted, "30.0000");
});

test("money cannot move between tenants", async () => {
  const tenantId = await createTenant();
  const otherTenantId = await createTenant();
  const from = await createAccount(tenantId);
  const outsider = await createAccount(otherTenantId);
  await fundAccount(tenantId, from, "100.00");

  await assert.rejects(() => pay(tenantId, from, outsider, "10.00"), AccountNotFoundError);
  assert.equal((await getBalance(outsider)).posted, "0.0000");
});

test("entries must use the account's and the transaction's currency", async () => {
  const tenantId = await createTenant();
  const usd = await createAccount(tenantId);
  const kes = await createAccount(tenantId, "KES");
  await fundAccount(tenantId, usd, "100.00");

  // USD transaction into a KES account
  await assert.rejects(() => pay(tenantId, usd, kes, "10.00"), CurrencyMismatchError);
  assert.equal((await getBalance(usd)).posted, "100.0000");
});
