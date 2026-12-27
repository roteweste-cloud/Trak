// Ablage auf dem Gerät (IndexedDB). Fällt sie aus, läuft Trak ohne Speichern weiter.

const DB = 'trak3';
const TABLE = 'ablage';

let db: Promise<IDBDatabase | null> | null = null;

function open(): Promise<IDBDatabase | null> {
  return (db ??= new Promise((resolve) => {
    try {
      const r = indexedDB.open(DB, 1);
      r.onupgradeneeded = () => r.result.createObjectStore(TABLE);
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => resolve(null);
      r.onblocked = () => resolve(null);
    } catch {
      resolve(null);
    }
  }));
}

async function run<T>(mode: IDBTransactionMode, job: (s: IDBObjectStore) => IDBRequest<T>): Promise<T | undefined> {
  const d = await open();
  if (!d) return undefined;
  return new Promise((resolve) => {
    try {
      const tx = d.transaction(TABLE, mode);
      const r = job(tx.objectStore(TABLE));
      tx.oncomplete = () => resolve(r.result);
      tx.onerror = tx.onabort = () => resolve(undefined);
    } catch {
      resolve(undefined);
    }
  });
}

export const load = <T>(key: string): Promise<T | undefined> => run<T>('readonly', (s) => s.get(key) as IDBRequest<T>);
export const save = (key: string, value: unknown): Promise<unknown> => run('readwrite', (s) => s.put(value, key));
export const drop = (key: string): Promise<unknown> => run('readwrite', (s) => s.delete(key));
