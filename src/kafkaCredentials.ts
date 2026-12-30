import type { Connection } from "./types";

// Passwords live only in the running app, outside workspace snapshots and exports.
const passwords = new Map<string, { authority: string; password: string }>();
function authority(c: Connection) {
  return JSON.stringify([
    c.kafkaBrokers?.trim() || [c.host, c.port],
    c.kafkaUsername,
  ]);
}
export function kafkaPassword(c: Connection) {
  const entry = passwords.get(c.id);
  return entry?.authority === authority(c) ? entry.password : "";
}
export function setKafkaPassword(c: Connection, password: string) {
  if (password) passwords.set(c.id, { authority: authority(c), password });
  else passwords.delete(c.id);
}
