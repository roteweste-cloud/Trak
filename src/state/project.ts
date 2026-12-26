/**
 * Projektzustand (Signals): Video, Zeitbasis, Koordinatensystem, Messpunkte, Auswertungseinstellungen.
 * Alles, was der Nutzer ändert, ist rückgängig machbar und wird automatisch gespeichert.
 */
import { batch, computed, effect, signal } from '@preact/signals';
import { buildSeries, defaultCalibration, defaultSmoothing, hasScale } from '../analysis';
import type {
  Calibration,
  DataSeries,
  DisplayImage,
  FrameSource,
  ObjectKind,
  Rect,
  TimeBase,
  Track,
  TrackPoint,
  Vec2,
  VideoMeta,
} from '../core/types';
import { openVideo, SyntheticSource } from '../media';
import { call, type NativeVideoRef } from '../native/bridge';
import { NativeSource } from '../native/native-source';
import type { TrackingEngine } from '../core/types';
import { demoCart, demoThrow } from '../sim/scene';
import {
  Background,
  Tracker,
  detectObject,
  prepareFrame,
  reconcile,
  type Detection,
  type ObjectColor,
} from '../tracking';
import { loadProject, loadVideo, saveProject, saveVideo, lastProject, type SavedProject } from './persist';

export type Screen = 'start' | 'record' | 'work' | 'check';
export type StepId = 'video' | 'measure' | 'track' | 'analyze';

export const STEPS: { id: StepId; label: string; hint: string }[] = [
  { id: 'video', label: 'Video', hint: 'Bildrate prüfen und Ausschnitt wählen' },
  { id: 'measure', label: 'Messen', hint: 'Maßstab und Achsen festlegen' },
  { id: 'track', label: 'Verfolgen', hint: 'Objekt antippen und verfolgen' },
  { id: 'analyze', label: 'Auswerten', hint: 'Diagramme, Tabelle und Anpassung' },
];

export const TRACK_COLORS = ['#ff7a1a', '#1ca3ff', '#2fcf6b'];
const WORK_WIDTH = 960;
const MAX_TRACKS = 3;

interface Snapshot {
  tracks: Track[];
  calibration: Calibration | null;
  timeBase: TimeBase;
}

export interface PendingDetection {
  trackId: string;
  frame: number;
  box: Rect;
  kind: ObjectKind;
  color: ObjectColor | null;
  confidence: number;
  hint: string | null;
  /** gesetzt beim Weiterverfolgen nach einem Verlust: nur in diese Richtung laufen */
  resumeDir?: 1 | -1;
}

export interface TrackingRun {
  trackId: string;
  frame: number;
  from: number;
  to: number;
  label: string;
}

function cloneTracks(tracks: Track[]): Track[] {
  return tracks.map((t) => ({ ...t, points: t.points.slice(), size: t.size ? { ...t.size } : null }));
}

const STATUS_CODE: Record<string, number> = { ok: 0, uncertain: 1, predicted: 2, lost: 3, manual: 4 };
const CODE_STATUS = ['ok', 'uncertain', 'predicted', 'lost', 'manual'] as const;

class Project {
  screen = signal<Screen>('start');
  step = signal<StepId>('video');
  loading = signal<{ fraction: number; label: string } | null>(null);
  error = signal<string | null>(null);
  notice = signal<string | null>(null);

  source = signal<FrameSource | null>(null);
  meta = computed<VideoMeta | null>(() => this.source.value?.meta ?? null);
  sourceWarning = computed(() => this.source.value?.warning ?? null);

  frame = signal(0);
  image = signal<DisplayImage | null>(null);
  playing = signal(false);
  speed = signal(1);

  timeBase = signal<TimeBase>({ timeScale: 1, zeroFrame: 0, startFrame: 0, endFrame: 0 });
  calibration = signal<Calibration | null>(null);
  tracks = signal<Track[]>([]);
  activeTrackId = signal<string | null>(null);

  smoothingSec = signal(0.05);
  onlyConfident = signal(false);
  strobe = signal(true);
  vectors = signal(true);
  gridOverlay = signal(false);

  pending = signal<PendingDetection | null>(null);
  tracking = signal<TrackingRun | null>(null);
  lostPrompt = signal<{ trackId: string; frame: number; dir: 1 | -1 } | null>(null);
  manualMode = signal(false);
  trackMessage = signal<string | null>(null);

  canUndo = signal(false);
  canRedo = signal(false);
  savedMeasurement = signal<SavedProject | null>(null);

  private undoStack: Snapshot[] = [];
  private redoStack: Snapshot[] = [];
  private imageToken = 0;
  private playToken = 0;
  private cancelFlag = false;
  private projectKey: string | null = null;
  private background: { key: string; bg: Background | null } | null = null;
  private saveTimer: ReturnType<typeof setTimeout> | null = null;
  private demoId: string | undefined;
  private recordingBlob: Blob | null = null;

  series = computed<DataSeries[]>(() => {
    const meta = this.meta.value;
    if (!meta) return [];
    return this.tracks.value.map((t) =>
      buildSeries(t, meta, this.timeBase.value, this.calibration.value, {
        smoothingSec: this.smoothingSec.value,
        onlyConfident: this.onlyConfident.value,
      }),
    );
  });

  scaleSet = computed(() => hasScale(this.calibration.value));

  stepDone(id: StepId): boolean {
    switch (id) {
      case 'video':
        return !!this.meta.value;
      case 'measure':
        return this.scaleSet.value;
      case 'track':
        return this.tracks.value.some((t) => t.points.filter(Boolean).length >= 3);
      default:
        return false;
    }
  }

  constructor() {
    // Autosave bei jeder Änderung (verzögert)
    effect(() => {
      void this.tracks.value;
      void this.calibration.value;
      void this.timeBase.value;
      void this.smoothingSec.value;
      this.scheduleSave();
    });
    void this.refreshSaved();
  }

  // -------------------------------------------------------------------------------------
  // Video laden
  // -------------------------------------------------------------------------------------

  async refreshSaved(): Promise<void> {
    this.savedMeasurement.value = await lastProject();
  }

  async openFile(file: Blob, name: string, origin: 'file' | 'recording' = 'file'): Promise<boolean> {
    this.error.value = null;
    this.loading.value = { fraction: 0, label: 'Video wird geöffnet …' };
    try {
      const source = await openVideo(file, {
        name,
        origin,
        onProgress: (fraction, label) => (this.loading.value = { fraction, label }),
      });
      await this.attach(source, origin, origin === 'recording' || file.size < 400 * 1024 * 1024 ? file : null);
      return true;
    } catch (err) {
      const kind = (err as Error).message;
      this.error.value =
        kind === 'timeline'
          ? 'Von diesem Video kann ich die Zeiten der Bilder nicht lesen. Nimm es am besten mit der Kamera-App des iPads auf (Zeitlupe) und wähle es hier noch einmal.'
          : 'Dieses Video lässt sich nicht öffnen. Am besten klappen MP4 und MOV (H.264). Versuche es mit einem anderen Video.';
      return false;
    } finally {
      this.loading.value = null;
    }
  }

  async openDemo(id: 'wurf' | 'wagen'): Promise<void> {
    this.error.value = null;
    const scene = id === 'wurf' ? demoThrow() : demoCart();
    const source = new SyntheticSource(scene);
    this.demoId = id;
    await this.attach(source, 'demo', null);
    // Vorbelegt, damit das Beispiel sofort auswertbar ist; die Schritte bleiben begehbar.
    const m = source.meta;
    const o = id === 'wurf' ? { x: 90, y: 430 } : { x: 120, y: 360 };
    this.calibration.value = {
      ...defaultCalibration(m.width, m.height),
      p1: { x: 60, y: 520 },
      p2: { x: 60 + scene.pxPerMeter, y: 520 },
      lengthM: 1,
      origin: o,
    };
    this.notice.value =
      'Beispiel: Der Maßstab (1 m) ist schon eingestellt. Du kannst alle Schritte selbst ausprobieren.';
  }

  /** iPad-App: Video aus der Bibliothek der App öffnen (Zeiten, Bilder und Verfolgen kommen nativ). */
  async openNative(id: string): Promise<boolean> {
    this.error.value = null;
    this.loading.value = { fraction: 0.3, label: 'Video wird geöffnet …' };
    try {
      const source = await NativeSource.open(id);
      await this.attach(source, source.meta.origin, null);
      return true;
    } catch {
      this.error.value =
        'Dieses Video lässt sich nicht öffnen. Am besten klappen Videos aus „Fotos“ und Aufnahmen aus Trak. Versuche es mit einem anderen Video.';
      return false;
    } finally {
      this.loading.value = null;
    }
  }

  /** iPad-App: aufnehmen (Kamera der App, volle Bildrate), auswählen aus „Fotos“ oder aus der Dateien-App. */
  async nativeGet(how: 'record' | 'pickVideo' | 'pickFile'): Promise<void> {
    this.error.value = null;
    try {
      const ref = await call<NativeVideoRef | null>(how);
      if (ref) await this.openNative(ref.id);
    } catch (err) {
      this.error.value = (err as Error)?.message || 'Das hat nicht geklappt. Versuche es noch einmal.';
    }
  }

  async openSaved(saved: SavedProject): Promise<void> {
    if (saved.nativeId) {
      await this.openNative(saved.nativeId);
      return;
    }
    if (saved.origin === 'demo') {
      await this.openDemo((saved.demoId as 'wurf' | 'wagen') ?? 'wurf');
      this.restore(saved.data);
      return;
    }
    const v = await loadVideo(saved.key);
    if (!v) {
      this.error.value = `Das Video „${saved.videoName}“ ist nicht mehr auf diesem Gerät gespeichert. Wähle es bitte noch einmal aus, dann wird deine Messung wieder geladen.`;
      return;
    }
    await this.openFile(v.blob, v.name, saved.origin === 'recording' ? 'recording' : 'file');
  }

  private async attach(source: FrameSource, origin: 'file' | 'recording' | 'demo', store: Blob | null): Promise<void> {
    this.stopPlayback();
    this.cancelFlag = true;
    this.source.value?.close();
    const meta = source.meta;
    this.projectKey = `${origin === 'demo' ? 'demo-' + this.demoId : meta.name}|${meta.frameCount}|${meta.width}x${meta.height}`;
    this.background = null;
    this.recordingBlob = store;
    this.undoStack = [];
    this.redoStack = [];
    this.canUndo.value = false;
    this.canRedo.value = false;
    batch(() => {
      this.source.value = source;
      this.timeBase.value = { timeScale: 1, zeroFrame: 0, startFrame: 0, endFrame: meta.frameCount - 1 };
      this.calibration.value = defaultCalibration(meta.width, meta.height);
      this.tracks.value = [];
      this.activeTrackId.value = null;
      this.pending.value = null;
      this.tracking.value = null;
      this.lostPrompt.value = null;
      this.manualMode.value = false;
      this.smoothingSec.value = defaultSmoothing(meta, this.timeBase.value);
      this.step.value = 'video';
      this.screen.value = 'work';
      this.notice.value = null;
      this.frame.value = 0;
    });
    await this.showFrame(0);
    if (store) void saveVideo(this.projectKey, store, meta.name);
    const saved = await loadProject(this.projectKey);
    if (saved && origin !== 'demo') {
      this.restore(saved.data);
      this.notice.value = 'Deine gespeicherte Messung zu diesem Video wurde geladen.';
    }
  }

  private restore(data: unknown): void {
    try {
      const d = data as {
        tracks: { id: string; name: string; color: string; kind: ObjectKind; massKg: number; size: Vec2 | null; pts: number[] }[];
        calibration: Calibration | null;
        timeBase: TimeBase;
        smoothingSec: number;
      };
      const meta = this.meta.value;
      if (!meta) return;
      batch(() => {
        this.tracks.value = d.tracks.map((t) => {
          const points: (TrackPoint | null)[] = new Array(meta.frameCount).fill(null);
          for (let i = 0; i + 4 < t.pts.length + 1 && i < t.pts.length; i += 5) {
            const f = t.pts[i];
            points[f] = { x: t.pts[i + 1], y: t.pts[i + 2], status: CODE_STATUS[t.pts[i + 3]] ?? 'ok', confidence: t.pts[i + 4] };
          }
          return { id: t.id, name: t.name, color: t.color, kind: t.kind, massKg: t.massKg, size: t.size, points };
        });
        if (d.calibration) this.calibration.value = d.calibration;
        if (d.timeBase) this.timeBase.value = d.timeBase;
        if (d.smoothingSec > 0) this.smoothingSec.value = d.smoothingSec;
        this.activeTrackId.value = this.tracks.value[0]?.id ?? null;
      });
    } catch {
      /* beschädigter Speicher: ignorieren */
    }
  }

  private scheduleSave(): void {
    if (!this.projectKey || !this.meta.value) return;
    if (this.saveTimer) clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => void this.saveNow(), 900);
  }

  async saveNow(): Promise<void> {
    const meta = this.meta.value;
    if (!this.projectKey || !meta) return;
    const tracks = this.tracks.value.map((t) => {
      const pts: number[] = [];
      t.points.forEach((p, f) => {
        if (p) pts.push(f, +p.x.toFixed(3), +p.y.toFixed(3), STATUS_CODE[p.status] ?? 0, +p.confidence.toFixed(2));
      });
      return { id: t.id, name: t.name, color: t.color, kind: t.kind, massKg: t.massKg, size: t.size, pts };
    });
    await saveProject({
      key: this.projectKey,
      videoName: meta.name,
      origin: meta.origin,
      demoId: this.demoId,
      nativeId: this.source.value?.nativeId,
      frameCount: meta.frameCount,
      savedAt: Date.now(),
      data: { tracks, calibration: this.calibration.value, timeBase: this.timeBase.value, smoothingSec: this.smoothingSec.value },
    });
    void this.refreshSaved();
  }

  goHome(): void {
    this.stopPlayback();
    this.cancelFlag = true;
    void this.saveNow();
    this.screen.value = 'start';
    void this.refreshSaved();
  }

  // -------------------------------------------------------------------------------------
  // Bild und Wiedergabe
  // -------------------------------------------------------------------------------------

  async showFrame(n: number): Promise<void> {
    const src = this.source.value;
    if (!src) return;
    const f = Math.max(0, Math.min(src.meta.frameCount - 1, Math.round(n)));
    this.frame.value = f;
    const token = ++this.imageToken;
    try {
      const img = await src.getImage(f);
      if (token === this.imageToken) this.image.value = img;
    } catch {
      /* Bild nicht lesbar: altes Bild bleibt */
    }
  }

  setFrame(n: number): void {
    this.stopPlayback();
    void this.showFrame(n);
  }

  stepFrame(d: number): void {
    this.setFrame(this.frame.value + d);
  }

  stopPlayback(): void {
    this.playing.value = false;
    this.playToken++;
  }

  togglePlay(): void {
    if (this.playing.value) {
      this.stopPlayback();
      return;
    }
    const meta = this.meta.value;
    if (!meta) return;
    const tb = this.timeBase.value;
    let start = this.frame.value;
    if (start >= tb.endFrame || start < tb.startFrame) start = tb.startFrame;
    const token = ++this.playToken;
    this.playing.value = true;
    const ts = meta.timestamps;
    const t0 = performance.now();
    const v0 = ts[start];
    let busy = false;
    const loop = (): void => {
      if (token !== this.playToken) return;
      const elapsed = ((performance.now() - t0) / 1000) * this.speed.value;
      const vt = v0 + elapsed;
      const endT = ts[tb.endFrame];
      if (vt > endT) {
        this.stopPlayback();
        void this.showFrame(tb.endFrame);
        return;
      }
      // Bild mit größter Zeit ≤ vt
      let lo = tb.startFrame;
      let hi = tb.endFrame;
      while (lo < hi) {
        const mid = (lo + hi + 1) >> 1;
        if (ts[mid] <= vt) lo = mid;
        else hi = mid - 1;
      }
      if (lo !== this.frame.value && !busy) {
        busy = true;
        void this.showFrame(lo).finally(() => (busy = false));
      }
      requestAnimationFrame(loop);
    };
    requestAnimationFrame(loop);
  }

  // -------------------------------------------------------------------------------------
  // Zeitbasis, Bereich, Maßstab
  // -------------------------------------------------------------------------------------

  checkpoint(): void {
    this.undoStack.push({
      tracks: cloneTracks(this.tracks.value),
      calibration: this.calibration.value ? { ...this.calibration.value } : null,
      timeBase: { ...this.timeBase.value },
    });
    if (this.undoStack.length > 60) this.undoStack.shift();
    this.redoStack = [];
    this.canUndo.value = true;
    this.canRedo.value = false;
  }

  private snapshot(): Snapshot {
    return {
      tracks: cloneTracks(this.tracks.value),
      calibration: this.calibration.value ? { ...this.calibration.value } : null,
      timeBase: { ...this.timeBase.value },
    };
  }

  private apply(s: Snapshot): void {
    batch(() => {
      this.tracks.value = s.tracks;
      this.calibration.value = s.calibration;
      this.timeBase.value = s.timeBase;
    });
  }

  undo(): void {
    const s = this.undoStack.pop();
    if (!s) return;
    this.redoStack.push(this.snapshot());
    this.apply(s);
    this.canUndo.value = this.undoStack.length > 0;
    this.canRedo.value = true;
  }

  redo(): void {
    const s = this.redoStack.pop();
    if (!s) return;
    this.undoStack.push(this.snapshot());
    this.apply(s);
    this.canUndo.value = true;
    this.canRedo.value = this.redoStack.length > 0;
  }

  setTimeScale(scale: number): void {
    if (!(scale > 0)) return;
    this.checkpoint();
    const tb = this.timeBase.value;
    this.timeBase.value = { ...tb, timeScale: scale };
    const meta = this.meta.value;
    if (meta) this.smoothingSec.value = defaultSmoothing(meta, this.timeBase.value);
  }

  setRangeStart(f: number): void {
    const tb = this.timeBase.value;
    this.checkpoint();
    const start = Math.min(f, tb.endFrame - 2);
    this.timeBase.value = { ...tb, startFrame: Math.max(0, start), zeroFrame: Math.max(0, start) };
  }

  setRangeEnd(f: number): void {
    const tb = this.timeBase.value;
    this.checkpoint();
    this.timeBase.value = { ...tb, endFrame: Math.max(tb.startFrame + 2, Math.min(f, (this.meta.value?.frameCount ?? 1) - 1)) };
  }

  setRange(startFrame: number, endFrame: number): void {
    const max = Math.max(0, (this.meta.value?.frameCount ?? 1) - 1);
    const start = Math.max(0, Math.min(startFrame, max - 2));
    const end = Math.max(start + 2, Math.min(endFrame, max));
    this.checkpoint();
    this.timeBase.value = { ...this.timeBase.value, startFrame: start, zeroFrame: start, endFrame: end };
    void this.showFrame(start);
  }

  setZeroFrame(f: number): void {
    this.checkpoint();
    this.timeBase.value = { ...this.timeBase.value, zeroFrame: f };
  }

  setCalibration(c: Calibration): void {
    this.calibration.value = c;
  }

  // -------------------------------------------------------------------------------------
  // Objekte
  // -------------------------------------------------------------------------------------

  addTrack(kind: ObjectKind = 'ball'): Track | null {
    const meta = this.meta.value;
    if (!meta || this.tracks.value.length >= MAX_TRACKS) return null;
    this.checkpoint();
    const used = new Set(this.tracks.value.map((t) => t.color));
    const color = TRACK_COLORS.find((c) => !used.has(c)) ?? TRACK_COLORS[0];
    const track: Track = {
      id: `t${Date.now().toString(36)}${Math.floor(Math.random() * 1000)}`,
      name: `Objekt ${this.tracks.value.length + 1}`,
      color,
      kind,
      massKg: kind === 'cart' ? 0.5 : 0.1,
      points: new Array(meta.frameCount).fill(null),
      size: null,
    };
    this.tracks.value = [...this.tracks.value, track];
    this.activeTrackId.value = track.id;
    return track;
  }

  updateTrack(id: string, patch: Partial<Pick<Track, 'name' | 'massKg' | 'color'>>): void {
    this.tracks.value = this.tracks.value.map((t) => (t.id === id ? { ...t, ...patch } : t));
  }

  removeTrack(id: string): void {
    this.checkpoint();
    this.tracks.value = this.tracks.value.filter((t) => t.id !== id);
    if (this.activeTrackId.value === id) this.activeTrackId.value = this.tracks.value[0]?.id ?? null;
    if (this.pending.value?.trackId === id) this.pending.value = null;
  }

  clearTrack(id: string): void {
    this.checkpoint();
    this.tracks.value = this.tracks.value.map((t) => (t.id === id ? { ...t, points: t.points.map(() => null) } : t));
    this.lostPrompt.value = null;
  }

  clearFrom(id: string, frame: number): void {
    this.checkpoint();
    this.tracks.value = this.tracks.value.map((t) =>
      t.id === id ? { ...t, points: t.points.map((p, i) => (i >= frame ? null : p)) } : t,
    );
  }

  activeTrack(): Track | null {
    return this.tracks.value.find((t) => t.id === this.activeTrackId.value) ?? null;
  }

  setManualPoint(trackId: string, frame: number, pos: Vec2): void {
    this.checkpoint();
    this.tracks.value = this.tracks.value.map((t) => {
      if (t.id !== trackId) return t;
      const points = t.points.slice();
      points[frame] = { x: pos.x, y: pos.y, status: 'manual', confidence: 1 };
      return { ...t, points };
    });
  }

  movePoint(trackId: string, frame: number, pos: Vec2): void {
    this.tracks.value = this.tracks.value.map((t) => {
      if (t.id !== trackId) return t;
      const points = t.points.slice();
      points[frame] = { x: pos.x, y: pos.y, status: 'manual', confidence: 1 };
      return { ...t, points };
    });
  }

  deletePoint(trackId: string, frame: number): void {
    this.checkpoint();
    this.tracks.value = this.tracks.value.map((t) => {
      if (t.id !== trackId) return t;
      const points = t.points.slice();
      points[frame] = null;
      return { ...t, points };
    });
  }

  // -------------------------------------------------------------------------------------
  // Erkennen und Verfolgen
  // -------------------------------------------------------------------------------------

  private async workPixels(frame: number) {
    const src = this.source.value!;
    const px = await src.getPixels(frame, Math.min(WORK_WIDTH, src.meta.width));
    return { px, prep: prepareFrame(px) };
  }

  private async getBackground(): Promise<Background | null> {
    const src = this.source.value;
    if (!src) return null;
    const tb = this.timeBase.value;
    const key = `${tb.startFrame}-${tb.endFrame}`;
    if (this.background?.key === key) return this.background.bg;
    const preps = [];
    const n = 9;
    for (let k = 0; k < n; k++) {
      const f = Math.round(tb.startFrame + ((tb.endFrame - tb.startFrame) * k) / (n - 1));
      preps.push((await this.workPixels(f)).prep);
    }
    const bg = Background.build(preps);
    this.background = { key, bg };
    return bg;
  }

  /** Objekt unter dem Tipp erkennen. Ergebnis in Video-Pixeln. */
  async detectAt(frame: number, tapVideo: Vec2): Promise<boolean> {
    const meta = this.meta.value;
    if (!meta) return false;
    this.trackMessage.value = 'Ich suche das Objekt …';
    try {
      const engine = this.source.value?.engine;
      let det: Pick<Detection, 'kind' | 'confidence' | 'hint' | 'color'> | null;
      /** Rahmen in Video-Pixeln */
      let box: Rect | null = null;
      if (engine) {
        const tb = this.timeBase.value;
        const r = await engine.detect(frame, tapVideo, { start: tb.startFrame, end: tb.endFrame });
        det = r;
        box = r ? r.box : null;
      } else {
        const bg = await this.getBackground();
        const { prep } = await this.workPixels(frame);
        const s = prep.scale;
        const d: Detection | null = detectObject(prep, { x: tapVideo.x / s, y: tapVideo.y / s }, bg);
        det = d;
        box = d ? { x: d.box.x * s, y: d.box.y * s, width: d.box.width * s, height: d.box.height * s } : null;
      }
      if (!det || !box) {
        this.trackMessage.value =
          'Hier habe ich kein Objekt gefunden. Tippe genau auf die Mitte des Objekts oder setze die Punkte von Hand.';
        return false;
      }
      const lost = this.lostPrompt.value;
      let track: Track | null = null;
      if (lost) track = this.tracks.value.find((t) => t.id === lost.trackId) ?? null;
      else {
        const active = this.activeTrack();
        track = active && !active.points.some(Boolean) ? active : this.addTrack(det.kind);
      }
      if (!track) {
        this.trackMessage.value = 'Mehr als drei Objekte gleichzeitig gehen nicht. Lösche zuerst ein Objekt.';
        return false;
      }
      this.updateTrackKind(track.id, det.kind);
      this.pending.value = {
        trackId: track.id,
        frame,
        box,
        kind: det.kind,
        color: det.color,
        confidence: det.confidence,
        hint: det.hint,
      };
      this.trackMessage.value = det.hint;
      return true;
    } catch {
      this.trackMessage.value = 'Das Bild konnte nicht gelesen werden. Versuche es noch einmal.';
      return false;
    }
  }

  private updateTrackKind(id: string, kind: ObjectKind): void {
    this.tracks.value = this.tracks.value.map((t) => (t.id === id ? { ...t, kind } : t));
  }

  setPendingBox(box: Rect): void {
    const p = this.pending.value;
    if (p) this.pending.value = { ...p, box };
  }

  cancelPending(): void {
    this.pending.value = null;
    this.trackMessage.value = null;
  }

  stopTracking(): void {
    this.cancelFlag = true;
    this.source.value?.engine?.cancel();
  }

  private writePoint(trackId: string, frame: number, p: TrackPoint | null): void {
    const t = this.tracks.value.find((x) => x.id === trackId);
    if (t) t.points[frame] = p;
  }

  private bump(): void {
    this.tracks.value = this.tracks.value.slice();
  }

  /**
   * Verfolgt von der gewählten Stelle aus vorwärts bis zum Ende und dann rückwärts bis zum Anfang.
   * Hält an, sobald das Objekt verloren ist, und fragt nach.
   */
  async startTracking(): Promise<void> {
    const pend = this.pending.value;
    const meta = this.meta.value;
    if (!pend || !meta || this.tracking.value) return;
    const tb = this.timeBase.value;
    this.checkpoint();
    this.cancelFlag = false;
    this.pending.value = null;
    this.lostPrompt.value = null;
    this.trackMessage.value = null;
    const { trackId, frame: f0 } = pend;
    const engine = this.source.value?.engine;
    // Ohne App-Engine rechnet die Seite selbst: Arbeitsbild, Rahmen in Arbeits-Pixeln, Hintergrund.
    const first = engine ? null : await this.workPixels(f0);
    const s = first ? first.prep.scale : 1;
    const box: Rect = { x: pend.box.x / s, y: pend.box.y / s, width: pend.box.width / s, height: pend.box.height / s };
    const bg = engine ? null : await this.getBackground();
    this.tracks.value = this.tracks.value.map((t) =>
      t.id === trackId ? { ...t, size: { x: pend.box.width, y: pend.box.height }, kind: pend.kind } : t,
    );
    this.writePoint(trackId, f0, {
      x: (box.x + box.width / 2) * s,
      y: (box.y + box.height / 2) * s,
      status: 'manual',
      confidence: 1,
    });

    const dirs: (1 | -1)[] = pend.resumeDir ? [pend.resumeDir] : f0 > tb.startFrame ? [1, -1] : [1];
    let lostAt: number | null = null;
    let lostDir: 1 | -1 = 1;
    for (const dir of dirs) {
      if (dir === 1 && f0 >= tb.endFrame) continue;
      const lost = engine
        ? await this.trackSegmentNative(engine, trackId, f0, dir, pend)
        : await this.trackSegment(trackId, f0, dir, first!.prep, box, pend, bg);
      if (lost !== null) {
        lostAt = lost;
        lostDir = dir;
        break;
      }
      if (this.cancelFlag) break;
    }
    this.bump();
    this.tracking.value = null;
    if (lostAt !== null) {
      this.lostPrompt.value = { trackId, frame: lostAt, dir: lostDir };
      void this.showFrame(lostAt);
      this.trackMessage.value = 'Hier habe ich das Objekt verloren. Tippe im Bild auf das Objekt, dann geht es weiter.';
    } else if (!this.cancelFlag) {
      this.summarize(trackId);
    }
    void this.showFrame(f0);
  }

  /** Wie trackSegment, aber in der iPad-App: Dekodieren und Verfolgen laufen dort, die Punkte kommen gebündelt. */
  private async trackSegmentNative(
    engine: TrackingEngine,
    trackId: string,
    f0: number,
    dir: 1 | -1,
    pend: PendingDetection,
  ): Promise<number | null> {
    const tb = this.timeBase.value;
    const label = dir === 1 ? 'Ich verfolge das Objekt …' : 'Ich verfolge rückwärts …';
    let showing = false;
    const res = await engine.track(
      {
        startFrame: f0,
        direction: dir,
        endFrame: dir === 1 ? tb.endFrame : tb.startFrame,
        box: pend.box,
        kind: pend.kind,
        color: pend.color,
        rangeStart: tb.startFrame,
        rangeEnd: tb.endFrame,
      },
      (points) => {
        for (const p of points) this.writePoint(trackId, p.frame, { x: p.x, y: p.y, status: p.status, confidence: p.confidence });
        const last = points[points.length - 1];
        this.tracking.value = { trackId, frame: last.frame, from: tb.startFrame, to: tb.endFrame, label };
        this.bump();
        // Anzeige nur nachführen, wenn das letzte Bild fertig ist (sonst steht das Dekodieren im Weg).
        if (!showing) {
          showing = true;
          void this.showFrame(last.frame).finally(() => (showing = false));
        }
      },
    );
    return res.end === 'lost' ? res.lostFrame : null;
  }

  /**
   * Ein Lauf in eine Richtung ab Bild f0. Rückwärts wird die Zeit gespiegelt, damit sie steigt.
   * Gibt das Bild zurück, in dem das Objekt verloren ging (oder null).
   */
  private async trackSegment(
    trackId: string,
    f0: number,
    dir: 1 | -1,
    firstPrep: ReturnType<typeof prepareFrame>,
    box: Rect,
    pend: PendingDetection,
    bg: Background | null,
  ): Promise<number | null> {
    const meta = this.meta.value!;
    const tb = this.timeBase.value;
    const end = dir === 1 ? tb.endFrame : tb.startFrame;
    const tracker = new Tracker(firstPrep, { box, kind: pend.kind, color: pend.color }, 0, bg);
    const t0 = meta.timestamps[f0];
    for (let i = f0 + dir; dir === 1 ? i <= end : i >= end; i += dir) {
      if (this.cancelFlag) return null;
      this.tracking.value = {
        trackId,
        frame: i,
        from: tb.startFrame,
        to: tb.endFrame,
        label: dir === 1 ? 'Ich verfolge das Objekt …' : 'Ich verfolge rückwärts …',
      };
      const { prep } = await this.workPixels(i);
      const r = tracker.step(prep, dir === 1 ? meta.timestamps[i] - t0 : t0 - meta.timestamps[i]);
      this.writePoint(trackId, i, { x: r.x * prep.scale, y: r.y * prep.scale, status: r.status, confidence: r.confidence });
      if (i % 3 === 0) {
        this.bump();
        void this.showFrame(i);
        await new Promise((res) => setTimeout(res, 0));
      }
      if (r.lost) return i;
    }
    return null;
  }

  /** Ab einer Stelle (nach Verlust oder Korrektur) mit neuer Markierung weiterverfolgen. */
  async continueFrom(frame: number, tapVideo: Vec2): Promise<void> {
    const lost = this.lostPrompt.value;
    if (!lost) return;
    const ok = await this.detectAt(frame, tapVideo);
    if (!ok || !this.pending.value) return;
    this.activeTrackId.value = lost.trackId;
    // Vorhergesagte und verlorene Punkte kurz vor dem Verlust sind unbrauchbar
    const from = Math.min(frame, lost.frame) - 80;
    const dir = lost.dir;
    this.tracks.value = this.tracks.value.map((t) =>
      t.id === lost.trackId
        ? { ...t, points: t.points.map((p, i) => (i >= from && p && (p.status === 'lost' || p.status === 'predicted') ? null : p)) }
        : t,
    );
    this.pending.value = { ...this.pending.value, resumeDir: dir };
  }

  /** Ab einem (korrigierten) Punkt noch einmal vorwärts verfolgen; spätere Punkte werden ersetzt. */
  async retrackFrom(trackId: string, frame: number): Promise<void> {
    const t = this.tracks.value.find((x) => x.id === trackId);
    const p = t?.points[frame];
    if (!t || !p || !t.size || this.tracking.value) return;
    this.tracks.value = this.tracks.value.map((x) =>
      x.id === trackId ? { ...x, points: x.points.map((q, i) => (i > frame ? null : q)) } : x,
    );
    this.pending.value = {
      trackId,
      frame,
      box: { x: p.x - t.size.x / 2, y: p.y - t.size.y / 2, width: t.size.x, height: t.size.y },
      kind: t.kind,
      color: null,
      confidence: 1,
      hint: null,
      resumeDir: 1,
    };
    await this.startTracking();
  }

  /** Rückwärtslauf über die ganze Spur: markiert Stellen, an denen Hin- und Rückweg nicht übereinstimmen. */
  async verifyTrack(trackId: string): Promise<void> {
    const meta = this.meta.value;
    const track = this.tracks.value.find((t) => t.id === trackId);
    if (!meta || !track || this.tracking.value) return;
    const tb = this.timeBase.value;
    let lastOk = -1;
    for (let f = tb.endFrame; f >= tb.startFrame; f--) {
      const p = track.points[f];
      if (p && (p.status === 'ok' || p.status === 'manual')) {
        lastOk = f;
        break;
      }
    }
    if (lastOk < 0 || !track.size) return;
    this.checkpoint();
    this.cancelFlag = false;
    const p = track.points[lastOk]!;
    const size = track.size;
    const bwd: (TrackPoint | null)[] = new Array(meta.frameCount).fill(null);
    const label = 'Ich prüfe die Spur rückwärts …';
    const engine = this.source.value?.engine;
    if (engine) {
      if (lastOk > tb.startFrame) {
        const r = await engine.track(
          {
            startFrame: lastOk,
            direction: -1,
            endFrame: tb.startFrame,
            box: { x: p.x - size.x / 2, y: p.y - size.y / 2, width: size.x, height: size.y },
            kind: track.kind,
            color: null,
            rangeStart: tb.startFrame,
            rangeEnd: tb.endFrame,
          },
          (points) => {
            for (const q of points) bwd[q.frame] = { x: q.x, y: q.y, status: q.status, confidence: q.confidence };
            this.tracking.value = { trackId, frame: points[points.length - 1].frame, from: tb.startFrame, to: lastOk, label };
          },
        );
        if (r.end === 'cancelled') {
          this.tracking.value = null;
          return;
        }
      }
    } else {
      const { prep } = await this.workPixels(lastOk);
      const s = prep.scale;
      const box: Rect = { x: (p.x - size.x / 2) / s, y: (p.y - size.y / 2) / s, width: size.x / s, height: size.y / s };
      const bg = await this.getBackground();
      const tracker = new Tracker(prep, { box, kind: track.kind, color: null }, 0, bg);
      const tEnd = meta.timestamps[lastOk];
      for (let i = lastOk - 1; i >= tb.startFrame; i--) {
        if (this.cancelFlag) {
          this.tracking.value = null;
          return;
        }
        this.tracking.value = { trackId, frame: i, from: tb.startFrame, to: lastOk, label };
        const w = await this.workPixels(i);
        const r = tracker.step(w.prep, tEnd - meta.timestamps[i]);
        bwd[i] = { x: r.x * w.prep.scale, y: r.y * w.prep.scale, status: r.status, confidence: r.confidence };
        if (i % 4 === 0) await new Promise((res) => setTimeout(res, 0));
        if (r.lost) break;
      }
    }
    const res = reconcile(track.points, bwd, Math.max(size.x, size.y));
    this.tracks.value = this.tracks.value.map((t) => (t.id === trackId ? { ...t, points: res.points } : t));
    this.tracking.value = null;
    this.trackMessage.value =
      res.disagreements + res.filled === 0
        ? 'Geprüft: Hin- und Rückweg stimmen überall überein.'
        : `Geprüft: ${res.disagreements} Stellen weichen ab, ${res.filled} Lücken wurden aus dem Rückweg gefüllt. Sie sind rot markiert.`;
  }

  private summarize(trackId: string): void {
    const t = this.tracks.value.find((x) => x.id === trackId);
    if (!t) return;
    const pts = t.points.filter(Boolean) as TrackPoint[];
    const unsure = pts.filter((p) => p.status === 'uncertain' || p.status === 'predicted').length;
    this.trackMessage.value =
      unsure === 0
        ? `Fertig: ${pts.length} Messpunkte, alle sicher.`
        : `Fertig: ${pts.length} Messpunkte, davon ${unsure} unsicher (rot). Springe mit dem Regler zu so einem Bild und ziehe den Punkt an die richtige Stelle.`;
  }

  // -------------------------------------------------------------------------------------
  // Aufnahme
  // -------------------------------------------------------------------------------------

  async useRecording(blob: Blob): Promise<boolean> {
    const stamp = new Date().toLocaleString('de-DE').replace(/[^0-9]+/g, '-').replace(/-$/, '');
    const ext = blob.type.includes('mp4') ? 'mp4' : 'webm';
    return this.openFile(blob, `Aufnahme-${stamp}.${ext}`, 'recording');
  }

  hasRecording(): boolean {
    return !!this.recordingBlob;
  }
}

export const project = new Project();

export function formatSeconds(s: number, digits = 3): string {
  return s.toFixed(digits).replace('.', ',');
}
