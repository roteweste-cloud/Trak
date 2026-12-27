export const USAGE_ENDPOINT_PROD: string;
export function isOptedOut(): boolean;
export function setUsageOptOut(off: boolean): boolean;
export function createUsage(o: { app: string; version: string; endpoint: string }): { start(): void; event(name: string, value?: string): void };
