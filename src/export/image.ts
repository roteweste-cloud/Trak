// Diagramme als PNG: Das SVG bekommt seine Stile fest eingeschrieben und wird auf Weiß gezeichnet.

const STYLES = ['fill', 'fill-opacity', 'stroke', 'stroke-width', 'stroke-dasharray', 'stroke-linejoin', 'font-family', 'font-size', 'font-weight', 'font-style', 'paint-order', 'color'];

function solid(svg: SVGSVGElement): string {
  const copy = svg.cloneNode(true) as SVGSVGElement;
  const from = [svg, ...svg.querySelectorAll('*')];
  const to = [copy, ...copy.querySelectorAll('*')];
  from.forEach((el, i) => {
    const s = getComputedStyle(el);
    to[i]!.setAttribute('style', STYLES.map((k) => `${k}:${s.getPropertyValue(k)}`).join(';'));
  });
  for (const el of copy.querySelectorAll('.tk-cursor, .tk-mark')) el.remove();
  copy.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
  return new XMLSerializer().serializeToString(copy);
}

export async function chartsAsPng(svgs: SVGSVGElement[]): Promise<Blob> {
  const zoom = 2;
  const gap = 12;
  const w = Math.max(...svgs.map((s) => s.clientWidth));
  const h = svgs.reduce((sum, s) => sum + s.clientHeight + gap, gap);
  const c = document.createElement('canvas');
  c.width = (w + 2 * gap) * zoom;
  c.height = h * zoom;
  const ctx = c.getContext('2d')!;
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, c.width, c.height);
  let y = gap;
  for (const s of svgs) {
    const img = new Image();
    img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(solid(s))}`;
    await img.decode();
    ctx.drawImage(img, gap * zoom, y * zoom, s.clientWidth * zoom, s.clientHeight * zoom);
    y += s.clientHeight + gap;
  }
  return new Promise((ok, fail) => c.toBlob((b) => (b ? ok(b) : fail(new Error('Bild nicht erzeugt'))), 'image/png'));
}
