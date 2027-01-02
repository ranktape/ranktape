/** Places on the Earth: where people came from, rounded to about 50 km by the server. */
export interface Place {
  lat: number;
  lon: number;
  country: string;
  city?: string;
  n: number;
  paid: number;
}

/**
 * Degrees between two places on the planet (good enough for "would these two faces sit on top of each
 * other").
 */
export function apart(a: { lat: number; lon: number }, b: { lat: number; lon: number }): number {
  const dLon = Math.abs(((a.lon - b.lon + 540) % 360) - 180) * Math.cos(((a.lat + b.lat) / 2) * (Math.PI / 180));
  return Math.hypot(a.lat - b.lat, dLon);
}

/**
 * The busiest places as faces: neighbours close enough to overlap join the bigger one, so faces never pile
 * up.
 */
export function gatherPlaces(places: Place[], max = 14, gap = 4.5): Place[] {
  const out: Place[] = [];
  for (const p of [...places].sort((a, b) => b.n - a.n)) {
    const near = out.find((s) => apart(s, p) < gap);
    if (near) {
      near.n += p.n;
      near.paid += p.paid;
      continue;
    }
    if (out.length < max) out.push({ ...p });
  }
  return out;
}

/** The middle of where people are (weighted by how many), so a picture of the planet faces them. */
export function middleOf(places: Place[]): { lat: number; lon: number } | null {
  let x = 0,
    y = 0,
    z = 0,
    w = 0;
  for (const p of places) {
    const la = (p.lat * Math.PI) / 180,
      lo = (p.lon * Math.PI) / 180;
    x += Math.cos(la) * Math.cos(lo) * p.n;
    y += Math.cos(la) * Math.sin(lo) * p.n;
    z += Math.sin(la) * p.n;
    w += p.n;
  }
  if (!w || Math.hypot(x, y, z) < 1e-6 * w) return null;
  return { lat: (Math.atan2(z, Math.hypot(x, y)) * 180) / Math.PI, lon: (Math.atan2(y, x) * 180) / Math.PI };
}
