export const FEEDBACK_ENDPOINT_PROD: string;
interface Options {
  app: string;
  appName?: string;
  version: string;
  endpoint: string;
  page?: string;
  context?: () => { modul?: string };
}
export function openFeedback(o: Options): void;
export function flushFeedbackQueue(o: Options): void;
