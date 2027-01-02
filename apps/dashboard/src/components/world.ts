import { NUMERIC_TO_ALPHA2 } from '../geo-codes';

/**
 * Country outlines (Natural Earth 1:110m via world-atlas, bundled, so maps work offline and send nothing to a
 * map server). Each feature carries its ISO alpha-2 code.
 */

type Ring = Array<[number, number]>;
interface CountryFeature {
  type: 'Feature';
  properties: { code: string; antarctica: boolean };
  geometry: { type: 'Polygon'; coordinates: Ring[] } | { type: 'MultiPolygon'; coordinates: Ring[][] };
}
export interface Countries {
  type: 'FeatureCollection';
  features: CountryFeature[];
}

/**
 * Rings that cross the date line (Russia, Fiji) jump from +180 to -180. Keep them continuous instead
 * (longitudes past ±180 are fine for maps and globes), so no line is drawn across the whole world.
 */
function unwrap(ring: Ring): Ring {
  let shift = 0;
  let prev: number | null = null;
  return ring.map(([lon0, lat]) => {
    let lon = lon0 + shift;
    if (prev !== null && lon - prev > 180) {
      shift -= 360;
      lon -= 360;
    } else if (prev !== null && prev - lon > 180) {
      shift += 360;
      lon += 360;
    }
    prev = lon;
    return [lon, lat];
  });
}

let cache: Promise<Countries> | null = null;

export function loadCountries(): Promise<Countries> {
  cache ??= Promise.all([import('topojson-client'), import('world-atlas/countries-110m.json')]).then(
    ([topo, atlas]) => {
      const topology = ((atlas as { default?: unknown }).default ?? atlas) as { objects: { countries: never } };
      const fc = topo.feature(topology as never, topology.objects.countries) as unknown as {
        features: Array<{ id?: string; geometry: { type: string; coordinates: unknown } | null }>;
      };
      const features: CountryFeature[] = [];
      for (const f of fc.features) {
        if (!f.geometry) continue;
        const code = (f.id && NUMERIC_TO_ALPHA2[f.id]) || '';
        const props = { code, antarctica: f.id === '010' };
        if (f.geometry.type === 'Polygon') {
          features.push({
            type: 'Feature',
            properties: props,
            geometry: { type: 'Polygon', coordinates: (f.geometry.coordinates as Ring[]).map(unwrap) },
          });
        } else if (f.geometry.type === 'MultiPolygon') {
          features.push({
            type: 'Feature',
            properties: props,
            geometry: {
              type: 'MultiPolygon',
              coordinates: (f.geometry.coordinates as Ring[][]).map((p) => p.map(unwrap)),
            },
          });
        }
      }
      return { type: 'FeatureCollection', features };
    },
  );
  return cache;
}
