import { withTransaction } from "../db/pool";

export interface OutboxEvent {
  eventId: string;
  tenantId: string;
  eventType: string;
  // Shape depends on eventType: a ledger event or a rail message.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  payload: any;
}

export type Send = (events: OutboxEvent[]) => Promise<void>;

/**
 * Sends unpublished events, oldest first, then marks them published.
 * Delivery is AT LEAST ONCE: if the process dies after send() but before
 * COMMIT, the same events are sent again, so consumers must deduplicate.
 * Run one publisher if ordering matters; SKIP LOCKED only stops two
 * publishers from taking the same rows.
 */
export async function publishBatch(send: Send, limit = 100): Promise<number> {
  return withTransaction(async (client) => {
    const { rows } = await client.query(
      `SELECT seq, event_id, tenant_id, event_type, payload
       FROM outbox_events
       WHERE published_at IS NULL
       ORDER BY seq
       LIMIT $1
       FOR UPDATE SKIP LOCKED`,
      [limit]
    );
    if (rows.length === 0) return 0;

    await send(
      rows.map((r) => ({
        eventId: r.event_id,
        tenantId: r.tenant_id,
        eventType: r.event_type,
        payload: r.payload,
      }))
    );

    await client.query(
      `UPDATE outbox_events SET published_at = now() WHERE seq = ANY($1::bigint[])`,
      [rows.map((r) => r.seq)]
    );
    return rows.length;
  });
}
