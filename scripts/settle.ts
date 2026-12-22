import { applyStatusReport } from "../src/rail/instant";
import { ensureTopic, kafka, RAIL_RESPONSES } from "./kafka";

async function main(): Promise<void> {
  await ensureTopic();
  const consumer = kafka.consumer({ groupId: "settlement" });
  await consumer.connect();
  await consumer.subscribe({ topic: RAIL_RESPONSES, fromBeginning: true });
  console.log("settlement running");

  await consumer.run({
    eachMessage: async ({ message }) => {
      if (!message.value) return;
      const report = JSON.parse(message.value.toString());
      const applied = await applyStatusReport(report);
      console.log(`${applied ? "applied" : "ignored"} ${report.TxSts} ${report.OrgnlEndToEndId}`);
    },
  });
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
