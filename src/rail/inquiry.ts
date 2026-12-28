import { withTransaction } from "../db/pool";
import { Pacs008 } from "./messages";

/**
 * Asks Bank B about payments that were sent but never answered (the role of
 * ISO 20022 pacs.028). It never releases or posts money: a timeout means the
 * outcome is UNKNOWN, and only Bank B's answer can settle it.
 * Returns how many inquiries were queued.
 */
export async function inquireStuckPayments(
  tenantId: string,
  olderThanSeconds = 10
): Promise<number> {
  return withTransaction(async (client) => {
    const { rows } = await client.query(
      `SELECT o.payload FROM payments p
       JOIN outbox_events o
         ON o.event_type = 'pacs.008' AND o.payload->>'MsgId' = p.payment_id::text
       WHERE p.tenant_id = $1 AND p.status = 'pending'
         AND o.published_at <= now() - make_interval(secs => $2)`,
      [tenantId, olderThanSeconds]
    );
    for (const row of rows) {
      const original: Pacs008 = row.payload;
      await client.query(
        `INSERT INTO outbox_events (tenant_id, event_type, payload)
         VALUES ($1, 'pacs.028', $2)`,
        [tenantId, JSON.stringify(original)]
      );
    }
    return rows.length;
  });
}
