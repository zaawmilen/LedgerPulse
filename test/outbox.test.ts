import { test } from "node:test";
import assert from "node:assert/strict";
import { postTransaction } from "../src/ledger/postTransaction";
import { InsufficientFundsError } from "../src/ledger/errors";
import { OutboxEvent, publishBatch } from "../src/outbox/publishBatch";
import { handleEvent } from "../src/consumer/handleEvent";
import { getPool } from "../src/db/pool";
import { createTenant, createAccount, fundAccount } from "./helpers/fixtures";

async function setup() {
  const tenantId = await createTenant();
  const from = await createAccount(tenantId);
  const to = await createAccount(tenantId);
  await fundAccount(tenantId, from, "100.00"); // one event
  const pay = (amount: string) =>
    postTransaction({
      tenantId,
      type: "payment",
      currency: "USD",
      entries: [
        { accountId: from, direction: "debit", amount, currency: "USD" },
        { accountId: to, direction: "credit", amount, currency: "USD" },
      ],
    });
  return { tenantId, pay };
}

const pending = async (tenantId: string) =>
  (
    await getPool().query(
      `SELECT count(*)::int AS n FROM outbox_events
       WHERE tenant_id = $1 AND published_at IS NULL`,
      [tenantId]
    )
  ).rows[0].n;

test("a posting and its event commit together; a rejected posting leaves none", async () => {
  const { tenantId, pay } = await setup();
  await pay("10.00");
  await assert.rejects(() => pay("500.00"), InsufficientFundsError);
  assert.equal(await pending(tenantId), 2);
});

test("events survive a failed send and are published on retry", async () => {
  const { tenantId, pay } = await setup();
  await pay("10.00");

  await assert.rejects(() =>
    publishBatch(async () => {
      throw new Error("broker down");
    }, 10_000)
  );
  assert.equal(await pending(tenantId), 2);

  const sent: OutboxEvent[] = [];
  while ((await publishBatch(async (events) => void sent.push(...events))) > 0);

  assert.equal(sent.filter((e) => e.tenantId === tenantId).length, 2);
  assert.equal(await pending(tenantId), 0);
});

test("a redelivered event has one effect (I9)", async () => {
  const { tenantId, pay } = await setup();
  const tx = await pay("10.00");
  const { rows } = await getPool().query(
    `SELECT event_id FROM outbox_events
     WHERE tenant_id = $1 AND payload->>'transactionId' = $2`,
    [tenantId, tx.transactionId]
  );
  const event: OutboxEvent = {
    eventId: rows[0].event_id,
    tenantId,
    eventType: "transaction.posted",
    payload: { transactionId: tx.transactionId, currency: "USD" },
  };

  const results = await Promise.all([handleEvent(event), handleEvent(event)]);
  assert.deepEqual(results.sort(), [false, true]);

  const count = await getPool().query(
    `SELECT count(*)::int AS n FROM notifications WHERE transaction_id = $1`,
    [tx.transactionId]
  );
  assert.equal(count.rows[0].n, 1);
});
