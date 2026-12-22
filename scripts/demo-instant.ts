// Sends one payment Bank B accepts and one it rejects, then prints the result.
import { getPool } from "../src/db/pool";
import { getBalance } from "../src/ledger/getBalance";
import { initiatePayment } from "../src/rail/instant";
import { createAccount, createTenant, fundAccount } from "../test/helpers/fixtures";

async function main(): Promise<void> {
  const tenantId = await createTenant();
  const debtor = await createAccount(tenantId);
  const clearing = await createAccount(tenantId);
  await fundAccount(tenantId, debtor, "100.00");

  const run = Date.now();
  const base = { tenantId, debtorAccountId: debtor, clearingAccountId: clearing, currency: "USD" };
  const sent = [
    await initiatePayment({ ...base, endToEndId: `OK-${run}`, creditorAccount: "BOB-001", amount: "25.00" }),
    await initiatePayment({ ...base, endToEndId: `BAD-${run}`, creditorAccount: "CLOSED-002", amount: "10.00" }),
  ];
  console.log("pending:", await getBalance(debtor));

  for (let i = 0; i < 60; i++) {
    const { rows } = await getPool().query(
      `SELECT end_to_end_id, status, reason_code FROM payments
       WHERE payment_id = ANY($1::uuid[]) ORDER BY created_at`,
      [sent.map((p) => p.paymentId)]
    );
    if (rows.every((r) => r.status !== "pending")) {
      console.table(rows);
      console.log("final:", await getBalance(debtor));
      break;
    }
    if (i === 59) console.log("still pending: are publisher, bank-b and settle running?");
    await new Promise((r) => setTimeout(r, 1000));
  }
  await getPool().end();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
