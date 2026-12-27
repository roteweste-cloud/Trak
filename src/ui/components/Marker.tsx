// Punktform eines Objekts: Kreis, Quadrat, Dreieck, Raute

const SHAPES = ['M8 2.5a5.5 5.5 0 1 0 0 11a5.5 5.5 0 1 0 0-11', 'M3 3h10v10H3z', 'M8 1.8 14.4 13.4H1.6z', 'M8 1 15 8 8 15 1 8z'];

export function Marker({ shape, label }: { shape: number; label?: string }) {
  return (
    <svg class="tk-marker" width="16" height="16" viewBox="0 0 16 16" {...(label ? { role: 'img', 'aria-label': label } : { 'aria-hidden': true })}>
      <path d={SHAPES[shape % 4]!} fill="currentColor" />
    </svg>
  );
}
