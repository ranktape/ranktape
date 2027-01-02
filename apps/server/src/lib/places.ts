import { monthly } from './monthly';
import type { Mmdb } from './mmdb';

/**
 * Where an address is: country, region, town. Now this server looks it up itself, in DB-IP's free monthly
 * list ("IP to City Lite", https://db-ip.com/db/download/ip-to-city-lite; monthly.ts keeps it). Without it a
 * visit still counts; its place is unknown, never guessed.
 */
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
  // A list is used only when it opens and knows two addresses everybody knows.
  check: (list) => {
    const country = (ip: string) => (list.get(ip) as Found | null)?.country?.iso_code;
    if (country('8.8.8.8') !== 'US' || country('1.1.1.1') !== 'AU')
      throw new Error("the list of places doesn't know the addresses everybody knows");
  },
});

/** Which month's list is open, or null when there is none. Health says it. */
export const placesFrom = places.from;
export const freshenPlaces = places.freshen;
export const startPlaces = places.start;
/** Tests bring their own list, or none. */
export const placesForTests = (made: Mmdb | null, m = ''): void => places.forTests(made, m);

/** Where an address is, or null: not in the list, private, or no list yet. */
export function placeOf(ip: string): Place | null {
  const list = places.list();
  if (!list || !ip) return null;
  const f = list.get(ip) as Found | null;
  if (!f?.country?.iso_code) return null;
  return {
    country: f.country.iso_code,
    region: f.subdivisions?.[0]?.names?.en ?? '',
    // "Navi Mumbai (Ghansoli)": the part of town is more than a free list can really know.
    city: (f.city?.names?.en ?? '').replace(/\s*\(.*\)\s*$/, ''),
    lat: Number(f.location?.latitude ?? 0),
    lon: Number(f.location?.longitude ?? 0),
  };
}
