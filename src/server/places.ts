// The place of a photo: the one Photos shows if it was read, otherwise the one OpenStreetMap Nominatim finds from
// its GPS coordinates (free, no API key).
// Its usage policy (https://operations.osmfoundation.org/policies/nominatim/) asks for at most one
// request per second, an identifying User-Agent, caching, and the "© OpenStreetMap" attribution.
// Results are cached in ~/.captionist/places.json by coordinates rounded to ~10 m. Errors are not
// cached and never block a caption: the photo is simply captioned without a place.
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { joinParts, publicPlace, type Place } from "../core/place.js";
import type { Lang } from "../shared/types.js";
import { DATA_DIR } from "./store.js";
import { createThrottle } from "./throttle.js";

const FILE = join(DATA_DIR, "places.json");
const BASE_URL = process.env.CAPTIONIST_GEOCODER_URL ?? "https://nominatim.openstreetmap.org";
// The policy allows one request per second
const throttled = createThrottle(Number(process.env.CAPTIONIST_GEOCODER_INTERVAL_MS ?? 1100));
const TIMEOUT_MS = 5000;
// No personal data by default; CAPTIONIST_GEOCODER_CONTACT adds a contact, as the policy recommends.
const CONTACT = process.env.CAPTIONIST_GEOCODER_CONTACT?.trim();
export const USER_AGENT = `Captionist/0.1${CONTACT ? ` (${CONTACT})` : ""}`;

/** null = Nominatim found nothing there (cached too, so it isn't asked again). Older entries (no `spot`, or a public place kept as a street) are asked again. */
let cache: Record<string, Partial<Place> | string | null> | null = null;

const keyOf = (lat: number, lon: number, lang: Lang) => `${lat.toFixed(4)},${lon.toFixed(4)},${lang}`;

async function loadCache(): Promise<Record<string, Partial<Place> | string | null>> {
  if (cache) return cache;
  try {
    cache = JSON.parse(await readFile(FILE, "utf8")) as Record<string, Partial<Place> | string | null>;
  } catch {
    cache = {};
  }
  return cache;
}

type NominatimAddress = Partial<
  Record<
    | "road" | "suburb" | "quarter" | "neighbourhood" | "city_district" | "city" | "town" | "village" | "municipality" | "state" | "country",
    string
  >
>;

/** name "Place du Palais, Monaco-Ville, Monaco" (nearest named feature, area, city, country), spot "Place du Palais, Monaco". */
export function formatPlace(result: { name?: string; category?: string; address?: NominatimAddress }): Place | null {
  const a = result.address ?? {};
  // "quarter" is the one people use ("Vieux Nice", whose suburb is "Carabacel")
  const district = a.quarter ?? a.suburb ?? a.neighbourhood ?? a.city_district;
  const city = a.city ?? a.town ?? a.village ?? a.municipality ?? a.state;
  // "Place de la Canourgue" is a place to name; "Rue Cachée" stays apart, in `road`
  const square = publicPlace(a.road);
  const name = joinParts([result.name, square, district, city, a.country]);
  if (!name) return null;
  const nearest = result.category === "highway" ? undefined : result.name;
  return {
    name,
    spot: joinParts([nearest || square || district, city]) || (a.country ?? ""),
    ...(city ? { city } : {}),
    ...(a.road && !square ? { road: a.road } : {}),
  };
}

/** The place for these coordinates, from the cache or Nominatim; null if none or on error. */
async function placeFor(lat: number, lon: number, lang: Lang): Promise<Place | null> {
  const store = await loadCache();
  const key = keyOf(lat, lon, lang);
  const known = store[key];
  if (known === null) return null;
  if (typeof known === "object" && known.name && known.spot !== undefined && !publicPlace(known.road)) return known as Place;
  try {
    const place = await throttled(async () => {
      const url = new URL("/reverse", BASE_URL);
      url.search = new URLSearchParams({
        format: "jsonv2",
        lat: lat.toFixed(6),
        lon: lon.toFixed(6),
        zoom: "18",
        addressdetails: "1",
        "accept-language": lang,
      }).toString();
      const res = await fetch(url, { headers: { "User-Agent": USER_AGENT }, signal: AbortSignal.timeout(TIMEOUT_MS) });
      if (!res.ok) throw new Error(`Nominatim: HTTP ${res.status}`);
      const body = (await res.json()) as { error?: string; name?: string; category?: string; address?: NominatimAddress };
      return body.error ? null : formatPlace(body);
    });
    store[key] = place;
    await mkdir(DATA_DIR, { recursive: true });
    await writeFile(FILE, JSON.stringify(store, null, 2));
    return place;
  } catch {
    return null; // offline, slow or refused: caption without a place, and try again next time
  }
}

export type FoundPlace = Place & { source: "photos" | "gps" };

/** The place Photos has for this photo; OpenStreetMap is only asked when there is none. */
export async function findPlace(
  photo: { place: Place | null; location: { lat: number; lon: number } | null },
  lang: Lang,
): Promise<FoundPlace | null> {
  if (!photo.location) return null;
  if (photo.place) return { ...photo.place, source: "photos" };
  const place = await placeFor(photo.location.lat, photo.location.lon, lang);
  return place && { ...place, source: "gps" };
}
