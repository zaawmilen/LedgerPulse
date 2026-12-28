import { bankBReceive } from "../src/rail/bankB";
import { ensureTopic, kafka, RAIL_REQUESTS, RAIL_RESPONSES } from "./kafka";

async function main(): Promise<void> {
  await ensureTopic();
  const producer = kafka.producer();
  const consumer = kafka.consumer({ groupId: "bank-b" });
  await producer.connect();
  await consumer.connect();
  await consumer.subscribe({ topic: RAIL_REQUESTS, fromBeginning: true });
  console.log("Bank B running");

  await consumer.run({
    eachMessage: async ({ message }) => {
      if (!message.value) return;
      const event = JSON.parse(message.value.toString());
      const reply = bankBReceive(event.eventType, event.payload);
      if (!reply) {
        console.log(`no reply ${event.payload.EndToEndId}`);
        return;
      }
      await producer.send({
        topic: RAIL_RESPONSES,
        messages: [{ key: reply.OrgnlMsgId, value: JSON.stringify(reply) }],
      });
      console.log(`${reply.TxSts} ${reply.OrgnlEndToEndId} ${reply.StsRsnCd ?? ""}`);
    },
  });
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
