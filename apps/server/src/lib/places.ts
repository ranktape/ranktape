import { monthly } from './monthly';

export interface Place {
  country: string;
  region: string;
  city: string;
  lat: number;
  lon: number;
}

type Found = {
  country?: { iso_code?: string };
  city?: { names?: { en?: string } };
  subdivisions?: Array<{ names?: { en?: string } }>;
  location?: { latitude?: number; longitude?: number };
};

const places = monthly({
  file: 'dbip-city-lite',
  name: 'the list of places',
  tag: 'places',
  check: (list) => {
    const country = (ip: string) => (list.get(ip) as Found | null)?.country?.iso_code;
    if (country('8.8.8.8') !== 'US' || country('1.1.1.1') !== 'AU')
      throw new Error("the list of places doesn't know the addresses everybody knows");
  },
});

export const placesFrom = places.from;
export const startPlaces = places.start;

export function placeOf(ip: string): Place | null {
  const list = places.list();
  if (!list || !ip) return null;
  const f = list.get(ip) as Found | null;
  if (!f?.country?.iso_code) return null;
  return {
    country: f.country.iso_code,
    region: f.subdivisions?.[0]?.names?.en ?? '',
    city: (f.city?.names?.en ?? '').replace(/\s*\(.*\)\s*$/, ''),
    lat: Number(f.location?.latitude ?? 0),
    lon: Number(f.location?.longitude ?? 0),
  };
}
