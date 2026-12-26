/**
 * Schlankes lokales Autosave in IndexedDB (100 % auf dem iPad, kein Server).
 * Speichert die letzte Messung so, dass sie nach einem Safari-Reload sofort fortsetzbar ist.
 */
import type { Calibration, SmoothingLevel, Track } from '../core/types';
import type { DemoId } from '../demo/scenes';

const DB_NAME = 'trak-v2-db';
const STORE_NAME = 'session';
const KEY_LAST = 'last';

export interface SavedSession {
  savedAt: number;
  title: string;
  origin: 'camera' | 'file' | 'demo';
  demoId?: DemoId;
  videoBlob?: Blob;
  startFrame: number;
  endFrame: number;
  timeScale: number;
  calibration: Calibration;
  tracks: Track[];
  smoothing: SmoothingLevel;
}

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export async function saveLastSession(session: SavedSession): Promise<void> {
  try {
    const db = await openDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).put(session, KEY_LAST);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    db.close();
  } catch {
    /* Private-Browsing / Quota voll: still ignorieren */
  }
}

export async function loadLastSession(): Promise<SavedSession | null> {
  try {
    const db = await openDb();
    const res = await new Promise<SavedSession | null>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const req = tx.objectStore(STORE_NAME).get(KEY_LAST);
      req.onsuccess = () => resolve((req.result as SavedSession | undefined) ?? null);
      req.onerror = () => reject(req.error);
    });
    db.close();
    return res;
  } catch {
    return null;
  }
}
