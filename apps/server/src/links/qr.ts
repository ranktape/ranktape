import { encode } from 'uqr';

/**
 * A clean, print-ready QR code as SVG: round dots and rounded corner markers. Error correction "Q" (25%) so
 * it still scans when printed small or slightly damaged.
 */
export function qrSvg(text: string, opts: { color?: string; background?: string; size?: number } = {}): string {
  const color = /^#[0-9a-f]{3,8}$/i.test(opts.color ?? '') ? opts.color! : '#111827';
  const bg = /^#[0-9a-f]{3,8}$/i.test(opts.background ?? '') ? opts.background! : '#ffffff';
  const qr = encode(text, { ecc: 'Q', border: 0 });
  const n = qr.size;
  const margin = 2;
  const total = n + margin * 2;
  const inFinder = (x: number, y: number) => (x < 7 && y < 7) || (x >= n - 7 && y < 7) || (x < 7 && y >= n - 7);
  let dots = '';
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) {
      if (qr.data[y]![x] && !inFinder(x, y))
        dots += `M${x + margin + 0.5},${y + margin + 0.08}a0.42,0.42 0 1,0 0.001,0z`;
    }
  }
  const finder = (fx: number, fy: number) => {
    const x = fx + margin;
    const y = fy + margin;
    return `<rect x="${x + 0.5}" y="${y + 0.5}" width="6" height="6" rx="1.6" fill="none" stroke="${color}" stroke-width="1"/><rect x="${x + 2}" y="${y + 2}" width="3" height="3" rx="0.8" fill="${color}"/>`;
  };
  const px = opts.size && opts.size >= 64 && opts.size <= 2048 ? opts.size : 512;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${total} ${total}" width="${px}" height="${px}" shape-rendering="geometricPrecision"><rect width="${total}" height="${total}" fill="${bg}"/><path d="${dots}" fill="${color}"/>${finder(0, 0)}${finder(n - 7, 0)}${finder(0, n - 7)}</svg>`;
}
