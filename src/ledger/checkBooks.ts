import { getPool } from "../db/pool";

/** Problems found in one tenant's books; an empty list means they balance. */
export async function checkBooks(tenantId: string): Promise<string[]> {
  const problems: string[] = [];
  const count = async (sql: string, message: string) => {
    const { rows } = await getPool().query(sql, [tenantId]);
    if (rows.length > 0) problems.push(`${rows.length} ${message}`);
  };

  await count(
    `SELECT e.transaction_id FROM ledger_entries e
     JOIN ledger_transactions t USING (transaction_id)
     WHERE t.tenant_id = $1
     GROUP BY e.transaction_id
     HAVING SUM(CASE WHEN direction = 'debit' THEN amount ELSE -amount END) <> 0`,
    "unbalanced transaction(s)"
  );
  // Money held on an account must equal what is still in flight from it.
  await count(
    `WITH held AS (
       SELECT h.account_id, SUM(h.amount) AS total FROM holds h
       JOIN accounts a USING (account_id)
       WHERE a.tenant_id = $1 AND h.status = 'active' GROUP BY h.account_id),
     flight AS (
       SELECT debtor_account_id AS account_id, SUM(amount) AS total FROM (
         SELECT debtor_account_id, amount FROM payments
           WHERE tenant_id = $1 AND status = 'pending'
         UNION ALL
         SELECT debtor_account_id, amount FROM ach_payments
           WHERE tenant_id = $1 AND status IN ('queued', 'batched')) x
       GROUP BY debtor_account_id)
     SELECT account_id FROM held FULL JOIN flight USING (account_id)
     WHERE held.total IS DISTINCT FROM flight.total`,
    "account(s) where held money does not match payments in flight"
  );
  return problems;
}
