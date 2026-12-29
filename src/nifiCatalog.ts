import type { Pma8tSignal } from "./pma8tSignals";
export type NifiCatalog = {
  projectId: string;
  name: string;
  sheet: string;
  signals: Pma8tSignal[];
};
let database: Promise<IDBDatabase> | undefined;
function db() {
  return (database ??= new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open("sendp-nifi-catalogs", 1);
    request.onupgradeneeded = () =>
      request.result.createObjectStore("catalogs", { keyPath: "projectId" });
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => {
      database = undefined;
      reject(request.error);
    };
  }));
}
export async function loadNifiCatalog(
  projectId: string,
): Promise<NifiCatalog | undefined> {
  const database = await db();
  return new Promise((resolve, reject) => {
    const request = database
      .transaction("catalogs")
      .objectStore("catalogs")
      .get(projectId);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}
export async function saveNifiCatalog(catalog: NifiCatalog): Promise<void> {
  const database = await db();
  return new Promise((resolve, reject) => {
    const tx = database.transaction("catalogs", "readwrite");
    tx.objectStore("catalogs").put(catalog);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error ?? new Error("保存已中断"));
  });
}
