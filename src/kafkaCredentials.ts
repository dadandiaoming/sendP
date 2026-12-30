import { invoke, isTauri } from "@tauri-apps/api/core";
import type { Connection } from "./types";

type Stored = { authority: string; password: string };
const passwords = new Map<string, Stored>();
const touched = new Set<string>();
const loaded = new Map<string, Promise<void>>();
const pending = new Map<string, Promise<void>>();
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
export function loadKafkaPassword(c: Connection) {
  if (!isTauri() || touched.has(c.id)) return Promise.resolve();
  let task = loaded.get(c.id);
  if (!task) {
    task = invoke<string | null>("read_kafka_credential", { id: c.id })
      .then((raw) => {
        if (!raw || touched.has(c.id)) return;
        const data: Stored = JSON.parse(raw);
        if (
          typeof data.authority === "string" &&
          typeof data.password === "string"
        )
          passwords.set(c.id, data);
      })
      .catch((e) => {
        loaded.delete(c.id);
        throw e;
      });
    loaded.set(c.id, task);
  }
  return task;
}
export function setKafkaPassword(c: Connection, password: string) {
  touched.add(c.id);
  const entry = { authority: authority(c), password };
  if (password) passwords.set(c.id, entry);
  else passwords.delete(c.id);
  if (!isTauri()) return Promise.resolve();
  const task = (pending.get(c.id) ?? Promise.resolve())
    .catch(() => {})
    .then(() => {
      // Superseded keystrokes need not be written to the credential store.
      if (passwords.get(c.id) !== (password ? entry : undefined)) return;
      return invoke<void>("store_kafka_credential", {
        id: c.id,
        value: password ? JSON.stringify(entry) : null,
      });
    });
  pending.set(c.id, task);
  return task;
}
