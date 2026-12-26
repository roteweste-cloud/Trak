/**
 * Zentraler Projektzustand (Preact Signals) für Trak v2.
 * Verbindet Aufnahme/Import -> Zuschnitt -> Single-Pass-Extraktion -> Vision Worker ->
 * Physik-Auswertung, Undo/Redo, Autosave und den dezenten Oberstufen-Schalter.
 */
import { batch, computed, effect, signal } from '@preact/signals';
import type {
  AppStep,
  Calibration,
  CameraShift,
  ChartPreset,
  ChartTool,
  ClipFrames,
  DataSeries,
  FitModelId,
  MotionProposal,
  Rect,
  Screen,
  SlopeTriangle,
  SmoothingLevel,
  Track,
  TrackPoint,
  Vec2,
} from '../core/types';
import { buildDemoClip, type DemoId } from '../demo/scenes';
import {
  extractClipFrames,
  FrameImageCache,
  inspectVideoBlob,
  type OpenedVideo,
} from '../media';
import {
  buildDataSeries,
  defaultCalibration,
  estimateTrackAxisAngle,
  firstTrackOrigin,
  hasValidScale,
} from '../physics';
import { VisionClient } from '../workers/vision-client';
import { loadLastSession, saveLastSession, type SavedSession } from './persist';

const TRACK_COLORS = ['#ff6b1a', '#0ea5e9'];
const MAX_TRACKS = 2;

interface UndoSnapshot {
  tracks: Track[];
  calibration: Calibration;
}

function cloneTracks(tracks: Track[]): Track[] {
  return tracks.map((t) => ({
    ...t,
    sizePx: t.sizePx ? { ...t.sizePx } : null,
    points: t.points.map((p) => (p ? { ...p } : null)),
  }));
}

function readOberstufePref(): boolean {
  try {
    return localStorage.getItem('trak2_oberstufe') === '1';
  } catch {
    return false;
  }
}

class TrakStore {
  screen = signal<Screen>('start');
  step = signal<AppStep>('clip');
  oberstufe = signal<boolean>(readOberstufePref());

  busy = signal<{ fraction: number; label: string } | null>(null);
  error = signal<string | null>(null);
  toast = signal<string | null>(null);

  /** Geöffnetes Originalvideo (Schritt 1: Zuschnitt). */
  opened = signal<OpenedVideo | null>(null);
  title = signal<string>('Videoanalyse');
  demoId = signal<DemoId | null>(null);
  trimStart = signal<number>(0);
  trimEnd = signal<number>(0);
  timeScale = signal<number>(1);

  /** Extrahierter Ausschnitt (Schritt 2 & 3). */
  clip = signal<ClipFrames | null>(null);
  shift = signal<CameraShift | null>(null);
  proposals = signal<MotionProposal[]>([]);
  frame = signal<number>(0);
  frameImage = signal<HTMLImageElement | null>(null);
  playing = signal<boolean>(false);

  /** Tracking-Zustand (Schritt 2). */
  tracks = signal<Track[]>([]);
  activeTrackId = signal<string | null>(null);
  trackingProgress = signal<{ done: number; total: number } | null>(null);
  manualMode = signal<boolean>(false);
  strobe = signal<boolean>(true);
  vectors = signal<boolean>(false);

  /** Auswertungs-Zustand (Schritt 3). */
  calibration = signal<Calibration>(defaultCalibration(640, 420));
  showScaleOverlay = signal<boolean>(false);
  smoothing = signal<SmoothingLevel>('normal');
  onlyConfident = signal<boolean>(false);
  chartPreset = signal<ChartPreset>('ts');
  chartTool = signal<ChartTool>('cursor');
  customXCol = signal<string>('t');
  customYCol = signal<string>('s');
  fitModel = signal<FitModelId>('line');
  customFormula = signal<string>('0,5*a*t^2');
  fitRange = signal<{ x0: number; x1: number } | null>(null);
  slopeTriangle = signal<SlopeTriangle | null>(null);
  chartsFullscreen = signal<boolean>(false);

  /** Undo/Redo & Autosave. */
  canUndo = signal<boolean>(false);
  canRedo = signal<boolean>(false);
  savedSession = signal<SavedSession | null>(null);

  private undoStack: UndoSnapshot[] = [];
  private redoStack: UndoSnapshot[] = [];
  private readonly imgCache = new FrameImageCache();
  private readonly vision = new VisionClient();
  private imgToken = 0;
  private playToken = 0;
  private saveTimer: ReturnType<typeof setTimeout> | null = null;
  private toastTimer: ReturnType<typeof setTimeout> | null = null;

  /** Reaktive physikalische Datenreihen für alle Tracks. */
  series = computed<DataSeries[]>(() => {
    const clip = this.clip.value;
    if (!clip) return [];
    const rawCal = this.calibration.value;
    const shift = this.shift.value;
    const tracks = this.tracks.value;

    // Auto-Ursprung auf ersten Track-Punkt setzen, falls Schüler ihn nicht manuell verschoben hat
    let effCal = rawCal;
    if (!rawCal.customOrigin && tracks.length > 0) {
      const autoO = firstTrackOrigin(tracks[0], shift);
      if (autoO) effCal = { ...rawCal, origin: autoO };
    }

    return tracks.map((t) =>
      buildDataSeries(t, clip, effCal, shift, this.smoothing.value, this.onlyConfident.value),
    );
  });

  hasTrackData = computed<boolean>(() =>
    this.tracks.value.some((t) => t.points.filter((p) => p && p.status !== 'lost').length >= 3),
  );

  scaleReady = computed<boolean>(() => hasValidScale(this.calibration.value));

  constructor() {
    effect(() => {
      try {
        localStorage.setItem('trak2_oberstufe', this.oberstufe.value ? '1' : '0');
      } catch {
        /* ignore */
      }
    });

    effect(() => {
      void this.tracks.value;
      void this.calibration.value;
      void this.smoothing.value;
      this.scheduleAutosave();
    });

    void this.refreshSaved();
  }

  notify(msg: string, ms = 3200): void {
    this.toast.value = msg;
    if (this.toastTimer) clearTimeout(this.toastTimer);
    this.toastTimer = setTimeout(() => {
      this.toast.value = null;
    }, ms);
  }

  async refreshSaved(): Promise<void> {
    this.savedSession.value = await loadLastSession();
  }

  // ---------------------------------------------------------------------------
  // Video öffnen / aufnehmen / Demo starten
  // ---------------------------------------------------------------------------

  async openVideoFile(blob: Blob, name: string, origin: 'camera' | 'file'): Promise<boolean> {
    this.error.value = null;
    this.busy.value = { fraction: 0.2, label: 'Video wird geöffnet …' };
    try {
      const opened = await inspectVideoBlob(blob, name, origin);
      this.resetWorkspace();
      const count = opened.info.timestamps.length;
      batch(() => {
        this.opened.value = opened;
        this.title.value = name.replace(/\.[^.]+$/, '') || 'Aufnahme';
        this.demoId.value = null;
        this.trimStart.value = 0;
        this.trimEnd.value = Math.max(1, count - 1);
        this.timeScale.value = 1;
        this.calibration.value = defaultCalibration(opened.info.width, opened.info.height);
        this.step.value = 'clip';
        this.screen.value = 'work';
      });
      return true;
    } catch {
      this.error.value =
        'Dieses Video konnte nicht geöffnet werden. Am besten funktionieren Direktaufnahmen oder MP4/MOV-Videos vom iPad.';
      return false;
    } finally {
      this.busy.value = null;
    }
  }

  async openDemo(id: DemoId): Promise<void> {
    this.error.value = null;
    this.busy.value = { fraction: 0.25, label: 'Beispiel wird vorbereitet …' };
    try {
      const { spec, clip } = await buildDemoClip(id);
      this.resetWorkspace();
      const cal = {
        ...defaultCalibration(spec.width, spec.height),
        ...(spec.demoCalibration ?? {}),
      };
      batch(() => {
        this.demoId.value = id;
        this.title.value = spec.title;
        this.clip.value = clip;
        this.calibration.value = cal;
        this.frame.value = 0;
        this.step.value = 'track';
        this.screen.value = 'work';
      });
      this.imgCache.attach(clip);
      await this.showFrame(0);
      this.busy.value = { fraction: 0.75, label: 'Bewegte Objekte werden erkannt …' };
      const loaded = await this.vision.loadClip(clip);
      batch(() => {
        this.shift.value = loaded.shift;
        this.proposals.value = loaded.proposals;
      });
      this.notify('Tippe auf das markierte Objekt, um es automatisch zu verfolgen!');
    } catch {
      this.error.value = 'Beispiel konnte nicht geladen werden.';
    } finally {
      this.busy.value = null;
    }
  }

  async resumeSaved(): Promise<void> {
    const s = this.savedSession.value;
    if (!s) return;
    if (s.origin === 'demo' && s.demoId) {
      await this.openDemo(s.demoId);
      batch(() => {
        this.calibration.value = s.calibration;
        this.tracks.value = s.tracks;
        this.activeTrackId.value = s.tracks[0]?.id ?? null;
        this.smoothing.value = s.smoothing;
        if (s.tracks.length > 0) this.step.value = 'analyze';
      });
      return;
    }
    if (s.videoBlob) {
      const ok = await this.openVideoFile(s.videoBlob, s.title, s.origin === 'camera' ? 'camera' : 'file');
      if (!ok) return;
      batch(() => {
        this.trimStart.value = s.startFrame;
        this.trimEnd.value = s.endFrame;
        this.timeScale.value = s.timeScale;
      });
      await this.confirmTrimAndExtract();
      batch(() => {
        this.calibration.value = s.calibration;
        this.tracks.value = s.tracks;
        this.activeTrackId.value = s.tracks[0]?.id ?? null;
        this.smoothing.value = s.smoothing;
        if (s.tracks.length > 0) this.step.value = 'analyze';
      });
    }
  }

  /** Schritt 1 -> Schritt 2: einmalige sequenzielle Frame-Extraktion + Kamera-Stabilisierung + Auto-Erkennung. */
  async confirmTrimAndExtract(): Promise<void> {
    const opened = this.opened.value;
    if (!opened) return;
    this.error.value = null;
    this.busy.value = { fraction: 0.05, label: 'Ausschnitt wird gelesen …' };
    try {
      const clip = await extractClipFrames(
        opened,
        this.trimStart.value,
        this.trimEnd.value,
        this.timeScale.value,
        (fraction, label) => {
          this.busy.value = { fraction: fraction * 0.8, label };
        },
      );
      this.imgCache.attach(clip);
      this.busy.value = { fraction: 0.86, label: 'Kamera wird stabilisiert & Bewegung gesucht …' };
      const loaded = await this.vision.loadClip(clip);

      batch(() => {
        this.clip.value = clip;
        this.shift.value = loaded.shift;
        this.proposals.value = loaded.proposals;
        this.tracks.value = [];
        this.activeTrackId.value = null;
        this.manualMode.value = false;
        this.frame.value = 0;
        this.step.value = 'track';
      });
      await this.showFrame(0);
      if (loaded.shift.panWarning) {
        this.notify('Hinweis: Die Kamera wurde stark geschwenkt – Messwerte können ungenau sein.', 5000);
      } else if (loaded.proposals.length > 0) {
        this.notify('Objekt gefunden! Tippe einfach darauf, um es zu verfolgen.');
      }
    } catch {
      this.error.value = 'Die Bilder konnten nicht gelesen werden. Versuche einen kürzeren Ausschnitt.';
    } finally {
      this.busy.value = null;
    }
  }

  goHome(): void {
    this.stopPlayback();
    this.vision.cancel();
    void this.saveNow();
    this.screen.value = 'start';
    void this.refreshSaved();
  }

  private resetWorkspace(): void {
    this.stopPlayback();
    this.vision.cancel();
    this.opened.value?.dispose();
    this.imgCache.clear();
    this.undoStack = [];
    this.redoStack = [];
    batch(() => {
      this.opened.value = null;
      this.clip.value = null;
      this.shift.value = null;
      this.proposals.value = [];
      this.frame.value = 0;
      this.frameImage.value = null;
      this.tracks.value = [];
      this.activeTrackId.value = null;
      this.trackingProgress.value = null;
      this.manualMode.value = false;
      this.showScaleOverlay.value = false;
      this.fitRange.value = null;
      this.slopeTriangle.value = null;
      this.chartsFullscreen.value = false;
      this.canUndo.value = false;
      this.canRedo.value = false;
    });
  }

  // ---------------------------------------------------------------------------
  // Frame-Navigation & Wiedergabe (0 ms Latenz aus ClipFrames!)
  // ---------------------------------------------------------------------------

  async showFrame(idx: number): Promise<void> {
    const clip = this.clip.value;
    if (!clip || clip.count === 0) return;
    const f = Math.max(0, Math.min(clip.count - 1, Math.round(idx)));
    this.frame.value = f;
    const tok = ++this.imgToken;
    const img = await this.imgCache.get(f);
    if (tok === this.imgToken && img) {
      this.frameImage.value = img;
    }
  }

  setFrame(idx: number): void {
    this.stopPlayback();
    void this.showFrame(idx);
  }

  stepFrame(delta: number): void {
    this.setFrame(this.frame.value + delta);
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
    const clip = this.clip.value;
    if (!clip || clip.count < 2) return;
    let start = this.frame.value;
    if (start >= clip.count - 1) start = 0;
    const tok = ++this.playToken;
    this.playing.value = true;
    const tStartReal = performance.now();
    const tStartClip = clip.timesSec[start];
    const tEndClip = clip.timesSec[clip.count - 1];
    const loop = () => {
      if (tok !== this.playToken) return;
      const elapsed = (performance.now() - tStartReal) / 1000;
      const targetT = tStartClip + elapsed;
      if (targetT >= tEndClip) {
        this.stopPlayback();
        void this.showFrame(clip.count - 1);
        return;
      }
      let lo = 0;
      let hi = clip.count - 1;
      while (lo < hi) {
        const mid = (lo + hi + 1) >> 1;
        if (clip.timesSec[mid] <= targetT) lo = mid;
        else hi = mid - 1;
      }
      if (lo !== this.frame.value) void this.showFrame(lo);
      requestAnimationFrame(loop);
    };
    requestAnimationFrame(loop);
  }

  // ---------------------------------------------------------------------------
  // Undo / Redo
  // ---------------------------------------------------------------------------

  checkpoint(): void {
    this.undoStack.push({
      tracks: cloneTracks(this.tracks.value),
      calibration: { ...this.calibration.value },
    });
    if (this.undoStack.length > 50) this.undoStack.shift();
    this.redoStack = [];
    this.canUndo.value = true;
    this.canRedo.value = false;
  }

  undo(): void {
    const snap = this.undoStack.pop();
    if (!snap) return;
    this.redoStack.push({
      tracks: cloneTracks(this.tracks.value),
      calibration: { ...this.calibration.value },
    });
    batch(() => {
      this.tracks.value = snap.tracks;
      this.calibration.value = snap.calibration;
      this.canUndo.value = this.undoStack.length > 0;
      this.canRedo.value = true;
    });
  }

  redo(): void {
    const snap = this.redoStack.pop();
    if (!snap) return;
    this.undoStack.push({
      tracks: cloneTracks(this.tracks.value),
      calibration: { ...this.calibration.value },
    });
    batch(() => {
      this.tracks.value = snap.tracks;
      this.calibration.value = snap.calibration;
      this.canUndo.value = true;
      this.canRedo.value = this.redoStack.length > 0;
    });
  }

  // ---------------------------------------------------------------------------
  // Tracking (Schritt 2)
  // ---------------------------------------------------------------------------

  addTrack(): Track | null {
    const clip = this.clip.value;
    if (!clip || this.tracks.value.length >= MAX_TRACKS) return null;
    this.checkpoint();
    const used = new Set(this.tracks.value.map((t) => t.color));
    const color = TRACK_COLORS.find((c) => !used.has(c)) ?? TRACK_COLORS[0];
    const tr: Track = {
      id: `tr_${Date.now().toString(36)}_${Math.floor(Math.random() * 999)}`,
      name: `Objekt ${this.tracks.value.length + 1}`,
      color,
      massKg: 0.1,
      sizePx: null,
      points: new Array(clip.count).fill(null),
    };
    batch(() => {
      this.tracks.value = [...this.tracks.value, tr];
      this.activeTrackId.value = tr.id;
    });
    return tr;
  }

  removeTrack(id: string): void {
    this.checkpoint();
    const next = this.tracks.value.filter((t) => t.id !== id);
    batch(() => {
      this.tracks.value = next;
      if (this.activeTrackId.value === id) this.activeTrackId.value = next[0]?.id ?? null;
    });
  }

  updateTrackMeta(id: string, patch: Partial<Pick<Track, 'name' | 'massKg'>>): void {
    this.tracks.value = this.tracks.value.map((t) => (t.id === id ? { ...t, ...patch } : t));
  }

  /** Ein-Tipp-Tracking (auf Auto-Vorschlag, beliebigen Punkt oder aufgezogenen Rahmen). */
  async trackFromTarget(target: { tap?: Vec2; box?: Rect }, startFrame?: number): Promise<void> {
    const clip = this.clip.value;
    if (!clip || this.trackingProgress.value) return;
    this.stopPlayback();

    const f0 = startFrame ?? this.frame.value;
    let track = this.tracks.value.find((t) => t.id === this.activeTrackId.value) ?? null;
    // Wenn aktiver Track schon verfolgt wurde, nur bei leerem Track wiederverwenden – sonst neuen anlegen (bis 2)
    if (!track) {
      track = this.addTrack();
    } else {
      this.checkpoint();
    }
    if (!track) return;

    const trackId = track.id;
    this.trackingProgress.value = { done: 0, total: clip.count };
    const livePoints: (TrackPoint | null)[] = new Array(clip.count).fill(null);

    try {
      const res = await this.vision.track(f0, target, 'both', (k, pt, done, total) => {
        livePoints[k] = pt;
        this.trackingProgress.value = { done, total };
        if (done % 4 === 0 || done === total) {
          this.tracks.value = this.tracks.value.map((t) =>
            t.id === trackId ? { ...t, points: livePoints.slice() } : t,
          );
          void this.showFrame(k);
        }
      });

      this.tracks.value = this.tracks.value.map((t) =>
        t.id === trackId
          ? { ...t, points: res.points, sizePx: { x: res.boxVideo.width, y: res.boxVideo.height } }
          : t,
      );
      this.proposals.value = [];

      const okCount = res.points.filter((p) => p && p.status !== 'lost').length;
      const uns = res.points.filter((p) => p && (p.status === 'uncertain' || p.status === 'predicted')).length;
      if (res.lostAt !== null) {
        void this.showFrame(res.lostAt);
        this.notify(
          `Objekt ab Bild ${res.lostAt + 1} verloren – tippe dort aufs Objekt zum Weiterverfolgen.`,
          4500,
        );
      } else if (uns > 0) {
        this.notify(`${okCount} Bilder verfolgt (${uns} orange Punkte zum kurzen Prüfen).`);
      } else {
        this.notify(`Perfekt! Alle ${okCount} Bilder sauber verfolgt.`);
      }
      if (res.lostAt === null) void this.showFrame(f0);
    } catch {
      this.notify('Verfolgen abgebrochen.');
    } finally {
      this.trackingProgress.value = null;
    }
  }

  /** Ab dem aktuellen Bild nach einer manuellen Korrektur neu vorwärts verfolgen. */
  async retrackForwardFrom(frameIdx: number): Promise<void> {
    const clip = this.clip.value;
    const track = this.tracks.value.find((t) => t.id === this.activeTrackId.value);
    if (!clip || !track || this.trackingProgress.value) return;
    const pt = track.points[frameIdx];
    if (!pt) return;
    this.checkpoint();
    const sz = track.sizePx ?? { x: clip.width * 0.08, y: clip.width * 0.08 };
    const box: Rect = {
      x: pt.x - sz.x * 0.5,
      y: pt.y - sz.y * 0.5,
      width: sz.x,
      height: sz.y,
    };
    const trackId = track.id;
    const merged = track.points.slice();
    this.trackingProgress.value = { done: 0, total: clip.count - frameIdx };

    try {
      const res = await this.vision.track(frameIdx, { box }, 'forward', (k, p, done, total) => {
        merged[k] = p;
        this.trackingProgress.value = { done, total };
      });
      for (let k = frameIdx; k < clip.count; k++) {
        merged[k] = res.points[k];
      }
      this.tracks.value = this.tracks.value.map((t) =>
        t.id === trackId ? { ...t, points: merged } : t,
      );
      this.notify('Ab diesem Bild neu verfolgt.');
    } finally {
      this.trackingProgress.value = null;
    }
  }

  cancelTracking(): void {
    this.vision.cancel();
    this.trackingProgress.value = null;
  }

  setPointManual(frameIdx: number, pos: Vec2, autoAdvance = false): void {
    const clip = this.clip.value;
    if (!clip) return;
    let track = this.tracks.value.find((t) => t.id === this.activeTrackId.value) ?? null;
    if (!track) track = this.addTrack();
    if (!track) return;
    this.checkpoint();
    const id = track.id;
    this.tracks.value = this.tracks.value.map((t) => {
      if (t.id !== id) return t;
      const pts = t.points.slice();
      pts[frameIdx] = { x: pos.x, y: pos.y, status: 'manual', confidence: 1 };
      return { ...t, points: pts };
    });
    if (autoAdvance && frameIdx < clip.count - 1) {
      void this.showFrame(frameIdx + 1);
    }
  }

  movePointLive(trackId: string, frameIdx: number, pos: Vec2): void {
    this.tracks.value = this.tracks.value.map((t) => {
      if (t.id !== trackId) return t;
      const pts = t.points.slice();
      pts[frameIdx] = { x: pos.x, y: pos.y, status: 'manual', confidence: 1 };
      return { ...t, points: pts };
    });
  }

  jumpToNextUncertain(): boolean {
    const track = this.tracks.value.find((t) => t.id === this.activeTrackId.value);
    if (!track) return false;
    const n = track.points.length;
    const cur = this.frame.value;
    for (let offset = 1; offset <= n; offset++) {
      const idx = (cur + offset) % n;
      const p = track.points[idx];
      if (p && (p.status === 'uncertain' || p.status === 'predicted')) {
        this.setFrame(idx);
        return true;
      }
    }
    return false;
  }

  // ---------------------------------------------------------------------------
  // Schritt 3: Maßstab & Diagramme
  // ---------------------------------------------------------------------------

  enterAnalyzeStep(): void {
    this.stopPlayback();
    // Intelligente Standard-Diagrammansicht je nach Bewegungsart (1D -> t-s & t-v, 2D -> x-y)
    const first = this.series.value[0];
    if (first) {
      if (first.motionKind === 'planar2d') {
        this.chartPreset.value = 'xy';
        this.customXCol.value = 'x';
        this.customYCol.value = 'y';
      } else {
        this.chartPreset.value = 'ts_tv';
        this.customXCol.value = 't';
        this.customYCol.value = 's';
      }
    }
    batch(() => {
      this.step.value = 'analyze';
      // Falls noch kein Maßstab gesetzt ist, direkt den schlanken 1-Schritt-Maßstab-Overlay zeigen
      this.showScaleOverlay.value = !this.calibration.value.isSet;
      this.slopeTriangle.value = null;
      this.fitRange.value = null;
    });
  }

  setCalibration(patch: Partial<Calibration>, withCheckpoint = false): void {
    if (withCheckpoint) this.checkpoint();
    this.calibration.value = { ...this.calibration.value, ...patch };
  }

  alignAxisToTrack(): void {
    const track = this.tracks.value.find((t) => t.id === this.activeTrackId.value) ?? this.tracks.value[0];
    if (!track) return;
    const ang = estimateTrackAxisAngle(track, this.shift.value);
    if (ang === null) return;
    this.setCalibration({ angleRad: ang }, true);
    this.notify('Achse entlang der Bewegungsbahn ausgerichtet!');
  }

  // ---------------------------------------------------------------------------
  // Autosave
  // ---------------------------------------------------------------------------

  private scheduleAutosave(): void {
    if (!this.clip.value) return;
    if (this.saveTimer) clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => void this.saveNow(), 1200);
  }

  async saveNow(): Promise<void> {
    if (!this.clip.value) return;
    const opened = this.opened.value;
    const blob = opened && opened.blob.size < 120 * 1024 * 1024 ? opened.blob : undefined;
    await saveLastSession({
      savedAt: Date.now(),
      title: this.title.value,
      origin: this.demoId.value ? 'demo' : opened?.info.origin === 'camera' ? 'camera' : 'file',
      demoId: this.demoId.value ?? undefined,
      videoBlob: blob,
      startFrame: this.trimStart.value,
      endFrame: this.trimEnd.value,
      timeScale: this.timeScale.value,
      calibration: this.calibration.value,
      tracks: this.tracks.value,
      smoothing: this.smoothing.value,
    });
  }
}

export const store = new TrakStore();
