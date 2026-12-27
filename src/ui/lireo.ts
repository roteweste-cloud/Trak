// Anschluss an Lireo: anonymer Zähler und Rückmeldung. Beides gibt es nur auf lireo.de, sonst wird nichts gesendet.

import { step, view } from '../state/app.ts';
import { FEEDBACK_ENDPOINT_PROD, flushFeedbackQueue, openFeedback } from './lireo-feedback.js';
import { createUsage, isOptedOut, setUsageOptOut, USAGE_ENDPOINT_PROD } from './lireo-usage.js';

export const onLireo = location.hostname === 'lireo.de' || location.hostname === 'www.lireo.de';

const usage = createUsage({ app: 'trak', version: __TRAK_VERSION__, endpoint: onLireo ? USAGE_ENDPOINT_PROD : '' });

const feedback = {
  app: 'trak',
  appName: 'Trak',
  version: __TRAK_VERSION__,
  endpoint: onLireo ? FEEDBACK_ENDPOINT_PROD : '',
  context: () => ({ modul: view.value === 'messung' ? ['', 'Video', 'Messen', 'Verfolgen', 'Auswerten'][step.value]! : view.value }),
};

export function connect(): void {
  usage.start();
  flushFeedbackQueue(feedback);
}

export const count = (event: 'export' | 'vollbild'): void => usage.event(event);
export const giveFeedback = (): void => openFeedback(feedback);
export { isOptedOut, setUsageOptOut };
