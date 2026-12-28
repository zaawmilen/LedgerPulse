import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createOperator, decide, proposeResolution, submitPayment } from "../src/controls/service";
import { getPool } from "../src/db/pool";
import { getBalance } from "../src/ledger/getBalance";
import { createAccount, createTenant, fundAccount } from "./helpers/fixtures";

async function setup() {
  const tenantId = await createTenant();
  const debtor = await createAccount(tenantId);
  const clearing = await createAccount(tenantId);
  await fundAccount(tenantId, debtor, "1000.00");
  const alice = await createOperator(tenantId, "Alice", "approver");
  const bob = await createOperator(tenantId, "Bob", "approver");
  const carol = await createOperator(tenantId, "Carol", "operator");
  const pay = (amount: string, creditorAccount = "BOB-1", endToEndId: string = randomUUID()) => ({
    tenantId,
    debtorAccountId: debtor,
    clearingAccountId: clearing,
    creditorAccount,
    amount,
    currency: "USD",
    endToEndId,
  });
  const requestId = async () =>
    (
      await getPool().query(
        `SELECT request_id FROM approval_requests WHERE tenant_id = $1 ORDER BY created_at DESC`,
        [tenantId]
      )
    ).rows[0].request_id as string;
  const count = async (table: "payments" | "ach_payments") =>
    (await getPool().query(`SELECT count(*)::int AS n FROM ${table} WHERE tenant_id = $1`, [tenantId]))
      .rows[0].n as number;
  const audited = async () =>
    (
      await getPool().query(`SELECT action FROM audit_log WHERE tenant_id = $1 ORDER BY audit_id`, [tenantId])
    ).rows.map((r) => r.action as string);
  return { tenantId, debtor, alice, bob, carol, pay, requestId, count, audited };
}

test("the initiator cannot approve their own payment", async () => {
  const t = await setup();
  assert.equal(await submitPayment("instant", t.pay("150.00"), t.alice), "needs approval");
  assert.equal((await getBalance(t.debtor)).held, "0.0000");
  const id = await t.requestId();

  await assert.rejects(decide(t.tenantId, id, t.alice, "approved"), /cannot decide their own/);
  await assert.rejects(decide(t.tenantId, id, t.carol, "approved"), /not an approver/);
  assert.equal(await t.count("payments"), 0);

  assert.equal(await decide(t.tenantId, id, t.bob, "approved"), "approved");
  assert.equal(await decide(t.tenantId, id, t.bob, "approved"), "already decided");
  assert.equal(await t.count("payments"), 1);
  assert.equal((await getBalance(t.debtor)).held, "150.0000");
  assert.deepEqual(await t.audited(), ["sent for approval", "refused", "refused", "approved"]);
});

test("the database also refuses self-approval, and history is final", async () => {
  const t = await setup();
  await submitPayment("instant", t.pay("150.00"), t.alice);
  const id = await t.requestId();
  const approveAs = (who: string) =>
    getPool().query(
      `UPDATE approval_requests SET status = 'approved', checker_id = $2 WHERE request_id = $1`,
      [id, who]
    );
  await assert.rejects(approveAs(t.alice), /no_self_approval/);
  await approveAs(t.bob);
  await assert.rejects(approveAs(t.carol), /final/);
  await assert.rejects(getPool().query(`UPDATE audit_log SET action = 'x'`), /final/);
});

test("two approvals at once send the payment once", async () => {
  const t = await setup();
  await submitPayment("batch", t.pay("150.00"), t.carol);
  const id = await t.requestId();
  const results = await Promise.all([
    decide(t.tenantId, id, t.alice, "approved"),
    decide(t.tenantId, id, t.bob, "approved"),
  ]);
  assert.deepEqual(results.sort(), ["already decided", "approved"]);
  assert.equal(await t.count("ach_payments"), 1);
});

test("limits refuse payments, even when sent at the same time", async () => {
  const t = await setup();
  await assert.rejects(submitPayment("instant", t.pay("501.00"), t.alice), /payment limit/);

  // Nine of 99 would be 891: only six fit under 600, across both rails.
  const results = await Promise.allSettled(
    Array.from({ length: 9 }, (_, i) =>
      submitPayment(i % 2 ? "batch" : "instant", t.pay("99.00", `PAYEE-${i}`), t.alice)
    )
  );
  assert.equal(results.filter((r) => r.status === "fulfilled").length, 6);
  assert.equal((await getBalance(t.debtor)).held, "594.0000");
});

test("a resend is not screened or charged again", async () => {
  const t = await setup();
  const order = t.pay("25.00");
  for (let i = 0; i < 6; i++) assert.equal(await submitPayment("instant", order, t.alice), "sent");
  assert.equal(await t.count("payments"), 1);
  await assert.rejects(submitPayment("instant", { ...order, amount: "26.00" }, t.alice));
});

test("fraud rules send unusual payments for review", async () => {
  const t = await setup();
  assert.equal(await submitPayment("instant", t.pay("10.00", "WATCH-1"), t.alice), "needs approval");
  for (let i = 0; i < 4; i++) {
    assert.equal(await submitPayment("instant", t.pay("10.00"), t.alice), "sent");
  }
  assert.equal(await submitPayment("instant", t.pay("10.00"), t.alice), "needs approval");
});

test("closing a break needs a second person and moves no money", async () => {
  const t = await setup();
  const ghost = randomUUID();
  await getPool().query(
    `INSERT INTO recon_breaks (payment_id, type, detail) VALUES ($1, 'MISSING_IN_LEDGER', 'test')`,
    [ghost]
  );
  await proposeResolution(t.tenantId, ghost, "MISSING_IN_LEDGER", "Bank B sent it in error", t.carol);
  const id = await t.requestId();
  await assert.rejects(decide(t.tenantId, id, t.carol, "approved"), /their own/);
  assert.equal(await decide(t.tenantId, id, t.alice, "approved"), "approved");
  assert.equal((await getBalance(t.debtor)).posted, "1000.0000");
});
