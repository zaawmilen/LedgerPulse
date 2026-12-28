import { test } from "node:test";
import assert from "node:assert/strict";
import { armFailpoint } from "../src/failpoint";
import { checkBooks } from "../src/ledger/checkBooks";
import { getBalance } from "../src/ledger/getBalance";
import { bankBReceive } from "../src/rail/bankB";
import { inquireStuckPayments } from "../src/rail/inquiry";
import { applyStatusReport, initiatePayment } from "../src/rail/instant";
import { getPool } from "../src/db/pool";
import { createTenant, createAccount, fundAccount } from "./helpers/fixtures";

async function setup(creditorAccount: string) {
  const tenantId = await createTenant();
  const debtor = await createAccount(tenantId);
  const clearing = await createAccount(tenantId);
  await fundAccount(tenantId, debtor, "100.00");
  const request = {
    tenantId,
    endToEndId: "DRILL-1",
    debtorAccountId: debtor,
    clearingAccountId: clearing,
    creditorAccount,
    amount: "40.00",
    currency: "USD",
  };
  const payment = await initiatePayment(request);
  const message = async (eventType: string) =>
    (
      await getPool().query(
        `SELECT payload FROM outbox_events
         WHERE event_type = $1 AND payload->>'MsgId' = $2`,
        [eventType, payment.paymentId]
      )
    ).rows[0]?.payload;
  // Stands in for the publisher.
  const publish = () =>
    getPool().query(`UPDATE outbox_events SET published_at = now() WHERE tenant_id = $1`, [tenantId]);
  return { tenantId, debtor, clearing, payment, message, publish };
}

test("drill: a lost reply keeps money held until an inquiry finds the outcome", async () => {
  const { tenantId, debtor, clearing, message, publish } = await setup("SILENT-1");
  assert.equal(bankBReceive("pacs.008", await message("pacs.008")), null);

  assert.equal(await inquireStuckPayments(tenantId, 0), 0, "not sent yet: nothing to ask");
  await publish();
  assert.equal(await inquireStuckPayments(tenantId, 60), 0, "too recent");
  assert.equal(await inquireStuckPayments(tenantId, 0), 1);

  assert.equal((await getBalance(debtor)).held, "40.0000", "an inquiry moves no money");
  assert.deepEqual(await checkBooks(tenantId), []);

  const reply = bankBReceive("pacs.028", await message("pacs.028"))!;
  assert.equal(await applyStatusReport(reply), true);
  assert.equal((await getBalance(clearing)).posted, "40.0000");
  assert.equal(await applyStatusReport(reply), false, "duplicate reply");
  assert.deepEqual(await checkBooks(tenantId), []);
});

test("drill: a crash during settlement leaves nothing half done", async () => {
  const { tenantId, debtor, clearing, message } = await setup("BOB-1");
  const reply = bankBReceive("pacs.008", await message("pacs.008"))!;

  armFailpoint("after-posting");
  await assert.rejects(() => applyStatusReport(reply), /simulated crash/);
  assert.equal((await getBalance(debtor)).held, "40.0000");
  assert.equal((await getBalance(clearing)).posted, "0.0000");
  assert.deepEqual(await checkBooks(tenantId), []);

  // Kafka redelivers the reply after the restart.
  assert.equal(await applyStatusReport(reply), true);
  assert.equal((await getBalance(debtor)).available, "60.0000");
  assert.deepEqual(await checkBooks(tenantId), []);
});

test("the books check catches a hold with no payment behind it", async () => {
  const { tenantId, debtor } = await setup("BOB-1");
  await getPool().query(`INSERT INTO holds (account_id, amount) VALUES ($1, 1)`, [debtor]);
  assert.equal((await checkBooks(tenantId)).length, 1);
});
