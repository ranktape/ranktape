import { expect, test } from 'bun:test';
import { skyTurn } from './sky';

/** The files the sky is drawn from, read the way sky.ts reads them. */
const FILES = `${import.meta.dir}/../../../../apps/dashboard/public/assets/earth/v1/`;
const data = await Bun.file(`${FILES}stars.bin`).arrayBuffer();
const n = new Uint32Array(data, 0, 1)[0]!;
const lon = new Uint16Array(data, 4, n),
  lat = new Uint16Array(data, 4 + n * 2, n),
  mag = new Uint8Array(data, 4 + n * 4, n),
  hue = new Uint8Array(data, 4 + n * 5, n);
const star = (i: number) => ({
  l: (lon[i]! / 65535) * 360,
  b: (lat[i]! / 65535) * 180 - 90,
  mag: (mag[i]! / 255) * 10 - 1.5,
  bv: (hue[i]! / 255) * 2.4 - 0.4,
});
const at = (l: number, b: number) => {
  let best = -1,
    gap = 9;
  for (let i = 0; i < n; i++) {
    const s = star(i),
      d = Math.hypot((((s.l - l + 540) % 360) - 180) * Math.cos((b * Math.PI) / 180), s.b - b);
    if (d < gap) [best, gap] = [i, d];
  }
  return { ...star(best), gap };
};

test('every star is in the file once, brightest first', () => {
  expect(n).toBe(29_013);
  expect(data.byteLength).toBe(4 + n * 6);
  for (let i = 1; i < n; i++) expect(mag[i]!).toBeGreaterThanOrEqual(mag[i - 1]!);
});

test('famous stars are where they really are, as bright and as blue or red as they really are', () => {
  // Longitude and latitude along the Milky Way, brightness and B−V colour, as the Yale catalogue itself
  // prints them (the file is worked out from right ascension and declination, so this is a second opinion).
  const known: Array<[string, number, number, number, number]> = [
    ['Sirius', 227.22, -8.88, -1.46, 0.0],
    ['Vega', 67.44, 19.24, 0.03, 0.0],
    ['Betelgeuse', 199.79, -8.96, 0.5, 1.85],
    ['Rigel', 209.24, -25.25, 0.12, -0.03],
    ['Antares', 351.95, 15.06, 0.96, 1.83],
    ['Polaris', 123.28, 26.46, 2.02, 0.6],
  ];
  for (const [name, l, b, m, bv] of known) {
    const s = at(l, b);
    expect(s.gap, name).toBeLessThan(0.05);
    expect(Math.abs(s.mag - m), name).toBeLessThan(0.15);
    expect(Math.abs(s.bv - bv), name).toBeLessThan(0.1);
  }
});

test('the sky is turned, never mirrored: looking at the heart of the Milky Way, its longitude grows to the left', () => {
  for (const [la, lo] of [
    [0, 0],
    [40, -130],
    [-25, 700],
  ] as const) {
    const m = skyTurn(la, lo);
    const det =
      m[0] * (m[4] * m[8] - m[5] * m[7]) - m[1] * (m[3] * m[8] - m[5] * m[6]) + m[2] * (m[3] * m[7] - m[4] * m[6]);
    expect(det).toBeCloseTo(1, 10);
  }
  // The screen's directions of two stars either side of the place we look at.
  const m = skyTurn(0, 0);
  const on = (l: number, b: number) => {
    const [x, y, z] = [
      Math.cos((b * Math.PI) / 180) * Math.cos((l * Math.PI) / 180),
      Math.cos((b * Math.PI) / 180) * Math.sin((l * Math.PI) / 180),
      Math.sin((b * Math.PI) / 180),
    ];
    return { x: m[0] * x + m[1] * y + m[2] * z, y: m[3] * x + m[4] * y + m[5] * z, z: m[6] * x + m[7] * y + m[8] * z };
  };
  expect(on(30, 0).z).toBeLessThan(-0.98);
  expect(on(50, 0).x).toBeLessThan(on(10, 0).x);
  expect(on(30, 20).y).toBeGreaterThan(on(30, -20).y);
});
