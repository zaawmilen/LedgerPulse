// One batch from queue to settlement to return. Needs only Postgres.
import { getPool } from "../src/db/pool";
import { getBalance } from "../src/ledger/getBalance";
import { closeBatch, queueAchPayment, returnPayment, settleBatch } from "../src/rail/ach";
import { createAccount, createTenant, fundAccount } from "../test/helpers/fixtures";

async function main(): Promise<void> {
  const tenantId = await createTenant();
  const debtor = await createAccount(tenantId);
  const clearing = await createAccount(tenantId);
  await fundAccount(tenantId, debtor, "100.00");

  const base = { tenantId, debtorAccountId: debtor, clearingAccountId: clearing, currency: "USD" };
  const run = Date.now();
  await queueAchPayment({ ...base, endToEndId: `PAY-1-${run}`, creditorAccount: "BOB-001", amount: "30.00" });
  const closed = await queueAchPayment({ ...base, endToEndId: `PAY-2-${run}`, creditorAccount: "CLOSED-002", amount: "20.00" });

  const cutoff = (await getPool().query("SELECT clock_timestamp() AS now")).rows[0].now;
  await new Promise((r) => setTimeout(r, 20));
  await queueAchPayment({ ...base, endToEndId: `LATE-${run}`, creditorAccount: "BOB-001", amount: "10.00" });

  const show = async (title: string) => {
    const { rows } = await getPool().query(
      `SELECT left(end_to_end_id, 5) AS payment, amount, status, return_code
       FROM ach_payments WHERE tenant_id = $1 ORDER BY created_at`,
      [tenantId]
    );
    const b = await getBalance(debtor);
    console.log(`\n${title}: posted ${b.posted}, held ${b.held}, available ${b.available}`);
    console.table(rows);
  };

  await show("1. Queued");
  const batchId = await closeBatch(tenantId, cutoff);
  if (!batchId) throw new Error("nothing to batch");
  await show("2. Batch closed at cut-off (LATE missed it)");
  await settleBatch(batchId);
  await show("3. Batch settled");
  await returnPayment(closed.paymentId, "R02");
  await show("4. Bank B returned PAY-2: account closed");
  await getPool().end();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
