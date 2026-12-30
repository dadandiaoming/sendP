import { expect, it, vi } from "vitest";
import { newConnection } from "./types";
const vault = vi.hoisted(() => new Map<string, string>());
vi.mock("@tauri-apps/api/core", () => ({
  isTauri: () => true,
  invoke: async (
    command: string,
    { id, value }: { id: string; value: string | null },
  ) => {
    if (command === "read_kafka_credential") return vault.get(id) ?? null;
    if (value === null) vault.delete(id);
    else vault.set(id, value);
  },
}));
it("restores a password after restart only for the matching connection, username and broker", async () => {
  const c = {
    ...newConnection(),
    kafkaUsername: "operator",
    kafkaBrokers: "localhost:9092",
  };
  let lib = await import("./kafkaCredentials");
  await lib.setKafkaPassword(c, "test-secret");
  vi.resetModules();
  lib = await import("./kafkaCredentials");
  await lib.loadKafkaPassword(c);
  expect(lib.kafkaPassword(c)).toBe("test-secret");
  expect(lib.kafkaPassword({ ...c, kafkaBrokers: "elsewhere:9092" })).toBe("");
  expect(lib.kafkaPassword({ ...c, kafkaUsername: "other" })).toBe("");
  expect(JSON.stringify(c)).not.toContain("test-secret");
  await lib.setKafkaPassword(c, "");
  expect(vault.has(c.id)).toBe(false);
});
