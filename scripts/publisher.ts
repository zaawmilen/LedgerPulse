import { publishBatch } from "../src/outbox/publishBatch";
import { ensureTopic, kafka, RAIL_REQUESTS, TOPIC } from "./kafka";

async function main(): Promise<void> {
  await ensureTopic();
  const producer = kafka.producer();
  await producer.connect();
  console.log("publisher running");

  for (;;) {
    try {
      const sent = await publishBatch(async (events) => {
        // Rail messages go to the rail; everything else is a ledger event.
        // Keyed by tenant: one tenant's events stay in order.
        const toMessage = (e: (typeof events)[number]) => ({
          key: e.tenantId,
          value: JSON.stringify(e),
        });
        const rail = events.filter((e) => e.eventType === "pacs.008");
        const ledger = events.filter((e) => e.eventType !== "pacs.008");
        await producer.sendBatch({
          topicMessages: [
            { topic: RAIL_REQUESTS, messages: rail.map(toMessage) },
            { topic: TOPIC, messages: ledger.map(toMessage) },
          ].filter((t) => t.messages.length > 0),
        });
      });
      if (sent > 0) console.log(`published ${sent}`);
    } catch (err) {
      console.error("publish failed, will retry:", (err as Error).message);
    }
    await new Promise((r) => setTimeout(r, 1000));
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
