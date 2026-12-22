// Funds a new account and pays from it, producing two outbox events.
import { getPool } from "../src/db/pool";
import { createAccount, createTenant, fundAccount } from "../test/helpers/fixtures";
import { postTransaction } from "../src/ledger/postTransaction";

async function main(): Promise<void> {
  const tenantId = await createTenant();
  const from = await createAccount(tenantId);
  const to = await createAccount(tenantId);
  await fundAccount(tenantId, from, "100.00");
  const tx = await postTransaction({
    tenantId,
    type: "payment",
    currency: "USD",
    entries: [
      { accountId: from, direction: "debit", amount: "25.00", currency: "USD" },
      { accountId: to, direction: "credit", amount: "25.00", currency: "USD" },
    ],
  });
  console.log(`paid: ${tx.transactionId}`);
  await getPool().end();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
