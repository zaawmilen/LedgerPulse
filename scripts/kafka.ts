import { Kafka, logLevel } from "kafkajs";

export const TOPIC = "ledger.transactions";
export const RAIL_REQUESTS = "rail.instant.requests";
export const RAIL_RESPONSES = "rail.instant.responses";
export const BANKB_STATEMENT = "bankb.statement";

export const kafka = new Kafka({
  clientId: "ledgerpulse",
  brokers: [process.env.KAFKA_BROKER ?? "localhost:9092"],
  logLevel: logLevel.ERROR,
});

export async function ensureTopic(): Promise<void> {
  const admin = kafka.admin();
  await admin.connect();
  const existing = new Set(await admin.listTopics());
  const missing = [TOPIC, RAIL_REQUESTS, RAIL_RESPONSES, BANKB_STATEMENT].filter((t) => !existing.has(t));
  if (missing.length > 0) {
    await admin.createTopics({ topics: missing.map((topic) => ({ topic, numPartitions: 3 })) });
  }
  await admin.disconnect();
}
