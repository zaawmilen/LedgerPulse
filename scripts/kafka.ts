import { Kafka, logLevel } from "kafkajs";

export const TOPIC = "ledger.transactions";

export const kafka = new Kafka({
  clientId: "ledgerpulse",
  brokers: [process.env.KAFKA_BROKER ?? "localhost:9092"],
  logLevel: logLevel.ERROR,
});

export async function ensureTopic(): Promise<void> {
  const admin = kafka.admin();
  await admin.connect();
  await admin.createTopics({ topics: [{ topic: TOPIC, numPartitions: 3 }] });
  await admin.disconnect();
}
