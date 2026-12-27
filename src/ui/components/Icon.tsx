import { ICONS } from '../lireo-icons.js';

/** Symbole, die es nur in Trak gibt */
const OWN: Record<string, string> = {
  camera: 'M4 7h11v10H4zM15 11l5-3v8l-5-3',
  slomo: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18M12 7.5V12l3 2M12 3v1.6M12 19.4V21M3 12h1.6M19.4 12H21M5.6 5.6l1.2 1.2M17.2 17.2l1.2 1.2M5.6 18.4l1.2-1.2M17.2 6.8l1.2-1.2',
  gallery: 'M4 5h16v14H4zM4 16l4.5-4.5 3.5 3.5 3-3 5 5M15.5 9.2h.01',
  ruler: 'M3 8.5h18v7H3zM7 8.5v3M11 8.5v4M15 8.5v3M19 8.5v4',
  path: 'M4 19c1-9 5-14 9-14 4 0 6 5 7 9M4 19h.01M8 9.5h.01M13 5h.01M17.6 8.5h.01M20 14h.01',
  swap: 'M4 9a8 8 0 0 1 14-3l2 2M20 4v4h-4M20 15a8 8 0 0 1-14 3l-2-2M4 20v-4h4',
  slope: 'M4 20 20 6M8 16.5h10M18 16.5V7.8',
  curve: 'M4 20c5 0 8-4 10-9s3-6 6-6M5 16h.01M9 18h.01M12 12h.01M17 8h.01',
  check: 'M4.5 12.5 10 18 20 6.5',
  plus: 'M12 5v14M5 12h14',
  close: 'M6 6l12 12M18 6 6 18',
  energy: 'M13 2 4.5 13.5H11L10 22l8.5-11.5H12z',
  table: 'M4 5h16v14H4zM4 10h16M4 14.5h16M10 5v14',
  home: 'M12 3v11M8 6.5 12 3l4 3.5M7 10H5v11h14V10h-2',
};

export function Icon({ name, size = 24 }: { name: string; size?: number }) {
  return (
    <svg class="lr-icon" aria-hidden="true" width={size} height={size} viewBox="0 0 24 24" fill={name === 'play' ? 'currentColor' : 'none'}>
      <path d={OWN[name] ?? ICONS[name] ?? ''} />
    </svg>
  );
}
