import { test } from "node:test";
import assert from "node:assert/strict";
import { closeBatch, queueAchPayment, returnPayment, settleBatch } from "../src/rail/ach";
import { getBalance } from "../src/ledger/getBalance";
import { getPool } from "../src/db/pool";
import { createTenant, createAccount, fundAccount } from "./helpers/fixtures";

async function setup() {
  const tenantId = await createTenant();
  const debtor = await createAccount(tenantId);
  const clearing = await createAccount(tenantId);
  await fundAccount(tenantId, debtor, "100.00");
  const queue = (endToEndId: string, amount: string) =>
    queueAchPayment({
      tenantId,
      endToEndId,
      amount,
      debtorAccountId: debtor,
      clearingAccountId: clearing,
      creditorAccount: "BOB-001",
      currency: "USD",
    });
  const dbNow = async (): Promise<Date> =>
    (await getPool().query("SELECT clock_timestamp() AS now")).rows[0].now;
  return { tenantId, debtor, clearing, queue, dbNow };
}

const status = async (paymentId: string) =>
  (await getPool().query(`SELECT status FROM ach_payments WHERE payment_id = $1`, [paymentId]))
    .rows[0].status;

test("only payments queued before the cut-off join the batch", async () => {
  const { tenantId, queue, dbNow } = await setup();
  const early = await queue("A", "10.00");
  await new Promise((r) => setTimeout(r, 20));
  const cutoff = await dbNow();
  await new Promise((r) => setTimeout(r, 20));
  const late = await queue("B", "10.00");

  assert.ok(await closeBatch(tenantId, cutoff));
  assert.equal(await status(early.paymentId), "batched");
  assert.equal(await status(late.paymentId), "queued");
  assert.equal(await closeBatch(tenantId, cutoff), null);
});

test("money is held until settlement, and a batch settles once", async () => {
  const { tenantId, debtor, clearing, queue, dbNow } = await setup();
  await queue("A", "30.00");
  await queue("B", "20.00");
  const batchId = (await closeBatch(tenantId, await dbNow()))!;

  assert.equal((await getBalance(clearing)).posted, "0.0000");
  assert.equal((await getBalance(debtor)).held, "50.0000");

  const results = await Promise.all([settleBatch(batchId), settleBatch(batchId)]);
  assert.deepEqual(results.sort(), [0, 2]);
  assert.equal((await getBalance(clearing)).posted, "50.0000");
  assert.equal((await getBalance(debtor)).held, "0.0000");
  assert.equal((await getBalance(debtor)).available, "50.0000");
});

test("a return reverses a settled payment exactly once (I6)", async () => {
  const { tenantId, debtor, clearing, queue, dbNow } = await setup();
  const payment = await queue("A", "30.00");
  assert.equal(await returnPayment(payment.paymentId, "R02"), false, "not settled yet");
  await settleBatch((await closeBatch(tenantId, await dbNow()))!);

  const results = await Promise.all([
    returnPayment(payment.paymentId, "R02"),
    returnPayment(payment.paymentId, "R02"),
  ]);
  assert.deepEqual(results.sort(), [false, true]);
  assert.equal((await getBalance(debtor)).available, "100.0000");
  assert.equal((await getBalance(clearing)).posted, "0.0000");
  assert.equal((await queue("A", "30.00")).status, "returned");
});
