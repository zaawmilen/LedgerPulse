import { handleEvent } from "../src/consumer/handleEvent";
import { ensureTopic, kafka, TOPIC } from "./kafka";

async function main(): Promise<void> {
  await ensureTopic();
  const consumer = kafka.consumer({ groupId: "notifications" });
  await consumer.connect();
  await consumer.subscribe({ topic: TOPIC, fromBeginning: true });
  console.log("consumer running");

  await consumer.run({
    eachMessage: async ({ message }) => {
      if (!message.value) return;
      const event = JSON.parse(message.value.toString());
      const applied = await handleEvent(event);
      console.log(`${applied ? "handled  " : "duplicate"} ${event.eventId}`);
    },
  });
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
