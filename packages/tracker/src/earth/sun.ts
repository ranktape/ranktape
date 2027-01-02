const DEG = Math.PI / 180;

/**
 * Where the sun is straight overhead at a moment (the "subsolar point"), from the Astronomical Almanac's
 * low-precision formulas: within about 0.01° for the years around 2000-2050, far finer than a pixel on any
 * globe.
 */
export function subsolar(t: number): { lat: number; lon: number } {
  const n = t / 86_400_000 + 2440587.5 - 2451545.0;
  const L = 280.46 + 0.9856474 * n;
  const g = (357.528 + 0.9856003 * n) * DEG;
  const lambda = (L + 1.915 * Math.sin(g) + 0.02 * Math.sin(2 * g)) * DEG;
  const eps = (23.439 - 0.0000004 * n) * DEG;
  const ra = Math.atan2(Math.cos(eps) * Math.sin(lambda), Math.cos(lambda));
  const dec = Math.asin(Math.sin(eps) * Math.sin(lambda));
  const gmst = 18.697374558 + 24.06570982441908 * n;
  const lon = ra / DEG - gmst * 15;
  return { lat: dec / DEG, lon: ((((lon + 180) % 360) + 360) % 360) - 180 };
}
