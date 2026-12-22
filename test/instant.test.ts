import { test } from "node:test";
import assert from "node:assert/strict";
import { bankBRespond } from "../src/rail/bankB";
import { applyStatusReport, initiatePayment } from "../src/rail/instant";
import { IdempotencyConflictError, InsufficientFundsError } from "../src/ledger/errors";
import { getBalance } from "../src/ledger/getBalance";
import { getPool } from "../src/db/pool";
import { createTenant, createAccount, fundAccount } from "./helpers/fixtures";

async function setup(creditorAccount = "BOB-001") {
  const tenantId = await createTenant();
  const debtor = await createAccount(tenantId);
  const clearing = await createAccount(tenantId);
  await fundAccount(tenantId, debtor, "100.00");
  const request = {
    tenantId,
    endToEndId: "E2E-1",
    debtorAccountId: debtor,
    clearingAccountId: clearing,
    creditorAccount,
    amount: "60.00",
    currency: "USD",
  };
  return { debtor, clearing, request };
}

async function answer(paymentId: string) {
  const { rows } = await getPool().query(
    `SELECT payload FROM outbox_events
     WHERE event_type = 'pacs.008' AND payload->>'MsgId' = $1`,
    [paymentId]
  );
  assert.equal(rows.length, 1, "exactly one pacs.008 per payment");
  return bankBRespond(rows[0].payload);
}

test("a pending payment reserves funds; acceptance posts them once", async () => {
  const { debtor, clearing, request } = await setup();
  const payment = await initiatePayment(request);

  assert.deepEqual(
    { ...(await getBalance(debtor)), accountId: "" },
    { accountId: "", posted: "100.0000", held: "60.0000", available: "40.0000" }
  );

  const report = await answer(payment.paymentId);
  const results = await Promise.all([applyStatusReport(report), applyStatusReport(report)]);
  assert.deepEqual(results.sort(), [false, true]);

  assert.equal((await getBalance(debtor)).available, "40.0000");
  assert.equal((await getBalance(debtor)).held, "0.0000");
  assert.equal((await getBalance(clearing)).posted, "60.0000");
  assert.equal((await initiatePayment(request)).status, "completed");
});

test("rejection releases the funds and records the reason", async () => {
  const { debtor, clearing, request } = await setup("CLOSED-9");
  const payment = await initiatePayment(request);
  await applyStatusReport(await answer(payment.paymentId));

  assert.equal((await getBalance(debtor)).available, "100.0000");
  assert.equal((await getBalance(clearing)).posted, "0.0000");
  const again = await initiatePayment(request);
  assert.equal(again.status, "rejected");
  assert.equal(again.reasonCode, "AC04");
});

test("sending the same request twice makes one payment (I7)", async () => {
  const { debtor, request } = await setup();
  const [a, b] = await Promise.all([initiatePayment(request), initiatePayment(request)]);

  assert.equal(a.paymentId, b.paymentId);
  assert.equal((await getBalance(debtor)).held, "60.0000");
  await answer(a.paymentId);
});

test("reusing the key with a different amount is refused (I8)", async () => {
  const { request } = await setup();
  await initiatePayment(request);
  await assert.rejects(
    () => initiatePayment({ ...request, amount: "1.00" }),
    IdempotencyConflictError
  );
});

test("a payment over the available balance leaves nothing behind", async () => {
  const { debtor, request } = await setup();
  await assert.rejects(
    () => initiatePayment({ ...request, amount: "100.01" }),
    InsufficientFundsError
  );
  assert.equal((await getBalance(debtor)).held, "0.0000");
  // The key is still free for a corrected request.
  assert.equal((await initiatePayment(request)).status, "pending");
});

test("concurrent payments from one account all resolve without deadlock", async () => {
  const { debtor, request } = await setup();
  const results = await Promise.allSettled(
    Array.from({ length: 8 }, (_, i) =>
      initiatePayment({ ...request, endToEndId: `C-${i}`, amount: "20.00" })
    )
  );

  // 100.00 funds exactly five; the rest fail for lack of funds, nothing else.
  assert.equal(results.filter((r) => r.status === "fulfilled").length, 5);
  for (const r of results) {
    if (r.status === "rejected") assert.ok(r.reason instanceof InsufficientFundsError, r.reason);
  }
  assert.equal((await getBalance(debtor)).available, "0.0000");
});
