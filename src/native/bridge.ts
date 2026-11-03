/**
 * Brücke zur iPad-App (ios/Trak). Im Browser gibt es sie nicht: `isNative()` ist dann false und
 * die Web-App verhält sich wie bisher.
 */
interface WebKitHandler {
  postMessage(msg: unknown): Promise<unknown>;
}

type Listener = (payload: unknown) => void;

const listeners = new Map<string, Set<Listener>>();

function handler(): WebKitHandler | null {
  const w = window as unknown as { webkit?: { messageHandlers?: { trak?: WebKitHandler } } };
  return w.webkit?.messageHandlers?.trak ?? null;
}

export function isNative(): boolean {
  return handler() !== null;
}

/** Ruft einen Befehl der App auf. Fehler der App kommen als Error mit deutscher Meldung. */
export async function call<T = unknown>(cmd: string, args: Record<string, unknown> = {}): Promise<T> {
  const h = handler();
  if (!h) throw new Error('Nur in der iPad-App verfügbar.');
  return (await h.postMessage({ cmd, ...args })) as T;
}

export function onEvent(name: string, fn: Listener): () => void {
  let set = listeners.get(name);
  if (!set) listeners.set(name, (set = new Set()));
  set.add(fn);
  return () => set!.delete(fn);
}

(window as unknown as { __trakEmit: (name: string, payload: unknown) => void }).__trakEmit = (name, payload) => {
  listeners.get(name)?.forEach((fn) => fn(payload));
};

export interface NativeCapabilities {
  native: true;
  camera: boolean;
  maxFps?: number;
  bestMode?: { width: number; height: number; fps: number } | null;
  modes?: { width: number; height: number; fps: number }[];
}

export interface NativeVideoRef {
  id: string;
  name: string;
}
