/**
 * Autosave in IndexedDB. Alles in try/catch: Private Fenster oder volle Speicher dürfen nie stören.
 * In der iPad-App liegen die Messungen in Dateien der App (über die Brücke), die Videos in ihrer Bibliothek.
 */

import { call, isNative } from '../native/bridge';

const DB = 'trak';
const VERSION = 1;

function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('projects')) db.createObjectStore('projects');
      if (!db.objectStoreNames.contains('videos')) db.createObjectStore('videos');
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function tx<T>(store: 'projects' | 'videos', mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T | null> {
  try {
    const db = await open();
    return await new Promise<T | null>((resolve) => {
      const t = db.transaction(store, mode);
      const req = fn(t.objectStore(store));
      req.onsuccess = () => resolve(req.result as T);
      req.onerror = () => resolve(null);
      t.oncomplete = () => db.close();
    });
  } catch {
    return null;
  }
}

export interface SavedProject {
  key: string;
  videoName: string;
  origin: 'file' | 'recording' | 'demo';
  demoId?: string;
  /** Video in der Bibliothek der iPad-App */
  nativeId?: string;
  frameCount: number;
  savedAt: number;
  data: unknown;
}

export function saveProject(p: SavedProject): Promise<unknown> {
  if (isNative()) return call('storeProject', { key: p.key, json: JSON.stringify(p) }).catch(() => null);
  return tx('projects', 'readwrite', (s) => s.put(p, p.key));
}

async function nativeJson(cmd: string, args: Record<string, unknown>): Promise<SavedProject | null> {
  try {
    const json = await call<string | null>(cmd, args);
    return json ? (JSON.parse(json) as SavedProject) : null;
  } catch {
    return null;
  }
}

export function loadProject(key: string): Promise<SavedProject | null> {
  if (isNative()) return nativeJson('loadProject', { key });
  return tx<SavedProject>('projects', 'readonly', (s) => s.get(key));
}

export async function lastProject(): Promise<SavedProject | null> {
  if (isNative()) return nativeJson('lastProject', {});
  const all = await tx<SavedProject[]>('projects', 'readonly', (s) => s.getAll());
  if (!all || all.length === 0) return null;
  return all.sort((a, b) => b.savedAt - a.savedAt)[0];
}

export function saveVideo(key: string, blob: Blob, name: string): Promise<unknown> {
  if (isNative()) return Promise.resolve(null);
  return tx('videos', 'readwrite', (s) => s.put({ blob, name }, key));
}

export function loadVideo(key: string): Promise<{ blob: Blob; name: string } | null> {
  if (isNative()) return Promise.resolve(null);
  return tx<{ blob: Blob; name: string }>('videos', 'readonly', (s) => s.get(key));
}

export function deleteVideo(key: string): Promise<unknown> {
  return tx('videos', 'readwrite', (s) => s.delete(key));
}
