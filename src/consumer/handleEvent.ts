import { withTransaction } from "../db/pool";
import { OutboxEvent } from "../outbox/publishBatch";

const CONSUMER = "notifications";

/**
 * Applies an event's effect exactly once. The "seen" marker and the effect
 * commit together, so a crash in between leaves neither.
 * Returns false for a duplicate.
 */
export async function handleEvent(event: OutboxEvent): Promise<boolean> {
  return withTransaction(async (client) => {
    const marker = await client.query(
      `INSERT INTO processed_events (consumer, event_id) VALUES ($1, $2)
       ON CONFLICT DO NOTHING`,
      [CONSUMER, event.eventId]
    );
    if (marker.rowCount === 0) return false;

    await client.query(
      `INSERT INTO notifications (transaction_id, message) VALUES ($1, $2)`,
      [event.payload.transactionId, `${event.eventType} in ${event.payload.currency}`]
    );
    return true;
  });
}
