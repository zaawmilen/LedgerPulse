import { publishBatch } from "../src/outbox/publishBatch";
import { ensureTopic, kafka, TOPIC } from "./kafka";

async function main(): Promise<void> {
  await ensureTopic();
  const producer = kafka.producer();
  await producer.connect();
  console.log("publisher running");

  for (;;) {
    try {
      const sent = await publishBatch(async (events) => {
        await producer.send({
          topic: TOPIC,
          // Keyed by tenant: one tenant's events stay in order.
          messages: events.map((e) => ({ key: e.tenantId, value: JSON.stringify(e) })),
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
