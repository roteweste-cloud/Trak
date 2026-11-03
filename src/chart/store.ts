/** Zustand der Diagramme und Auswertungswerkzeuge (nicht gespeichert, nur für die Sitzung). */
import { signal } from '@preact/signals';
import type { FitModelId, FitResult } from '../analysis';
import { defaultAxis, type AxisSetting, type Domain } from './scale';

export interface Curve {
  id: number;
  text: string;
  params: Record<string, { value: number; min: number; max: number }>;
  color: string;
  visible: boolean;
}

export interface ChartState {
  id: number;
  x: string;
  y: string;
  xAxis: AxisSetting;
  yAxis: AxisSetting;
  grid: boolean;
  lines: boolean;
  /** Ausschnitt durch Zoomen/Schieben; null = Grundbereich */
  view: Domain | null;
  mode: 'cursor' | 'range' | 'tangent';
  range: { x0: number; x1: number } | null;
  tangent: { x: number; y: number; slope: number } | null;
  curves: Curve[];
}

let nextId = 1;

export function newChart(x = 't', y = 'x'): ChartState {
  return {
    id: nextId++,
    x,
    y,
    xAxis: defaultAxis(),
    yAxis: defaultAxis(),
    grid: true,
    lines: false,
    view: null,
    mode: 'cursor',
    range: null,
    tangent: null,
    curves: [],
  };
}

export const charts = signal<ChartState[]>([newChart('t', 'x')]);
export const activeChartId = signal<number>(charts.value[0].id);

export interface FitState {
  chartId: number;
  trackId: string;
  model: FitModelId;
  formula: string;
  result: FitResult | null;
  error: string | null;
}
export const fitState = signal<FitState | null>(null);

export function activeChart(): ChartState {
  return charts.value.find((c) => c.id === activeChartId.value) ?? charts.value[0];
}

export function patchChart(id: number, patch: Partial<ChartState>): void {
  charts.value = charts.value.map((c) => (c.id === id ? { ...c, ...patch } : c));
}

export function addChart(): void {
  if (charts.value.length >= 3) return;
  const used = charts.value.map((c) => c.y);
  const choice = ['x', 'v', 'a', 'y', 'vx', 'vy'].find((c) => !used.includes(c)) ?? 'v';
  const c = newChart('t', choice);
  charts.value = [...charts.value, c];
  activeChartId.value = c.id;
}

export function removeChart(id: number): void {
  if (charts.value.length <= 1) return;
  charts.value = charts.value.filter((c) => c.id !== id);
  if (activeChartId.value === id) activeChartId.value = charts.value[0].id;
}
