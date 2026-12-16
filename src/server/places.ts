// Place names from GPS coordinates (reverse geocoding) with OpenStreetMap Nominatim: free, no API key.
// Its usage policy (https://operations.osmfoundation.org/policies/nominatim/) asks for at most one
// request per second, an identifying User-Agent, caching, and the "© OpenStreetMap" attribution.
// Results are cached in ~/.captionist/places.json by coordinates rounded to ~10 m. Errors are not
// cached and never block a caption: the photo is simply captioned without a place.
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Lang } from "../shared/types.js";
import { DATA_DIR } from "./store.js";

const FILE = join(DATA_DIR, "places.json");
const BASE_URL = process.env.CAPTIONIST_GEOCODER_URL ?? "https://nominatim.openstreetmap.org";
const MIN_INTERVAL_MS = Number(process.env.CAPTIONIST_GEOCODER_INTERVAL_MS ?? 1100);
const TIMEOUT_MS = 5000;
// No personal data by default; CAPTIONIST_GEOCODER_CONTACT adds a contact, as the policy recommends.
const CONTACT = process.env.CAPTIONIST_GEOCODER_CONTACT?.trim();
export const USER_AGENT = `Captionist/0.1${CONTACT ? ` (${CONTACT})` : ""}`;

/** null = Nominatim found nothing there (cached too, so it isn't asked again). */
let cache: Record<string, string | null> | null = null;
let queue: Promise<unknown> = Promise.resolve();
let lastRequest = 0;

const keyOf = (lat: number, lon: number, lang: Lang) => `${lat.toFixed(4)},${lon.toFixed(4)},${lang}`;

async function loadCache(): Promise<Record<string, string | null>> {
  if (cache) return cache;
  try {
    cache = JSON.parse(await readFile(FILE, "utf8")) as Record<string, string | null>;
  } catch {
    cache = {};
  }
  return cache;
}

type NominatimAddress = Partial<
  Record<
    | "suburb" | "quarter" | "neighbourhood" | "city_district" | "city" | "town" | "village" | "municipality" | "state" | "country",
    string
  >
>;

/** "Place du Palais, Monaco-Ville, Monaco": nearest named feature, area, city, country (no repeats). */
export function formatPlace(result: { name?: string; address?: NominatimAddress }): string | null {
  const a = result.address ?? {};
  const parts = [
    result.name,
    a.suburb ?? a.quarter ?? a.neighbourhood ?? a.city_district,
    a.city ?? a.town ?? a.village ?? a.municipality ?? a.state,
    a.country,
  ];
  const out: string[] = [];
  for (const part of parts) {
    const p = part?.replace(/\s+/g, " ").trim();
    if (p && !out.some((o) => o.toLowerCase() === p.toLowerCase())) out.push(p);
  }
  return out.length > 0 ? out.join(", ") : null;
}

/** One request at a time, at least MIN_INTERVAL_MS apart (the policy allows 1 per second). */
function throttled<T>(task: () => Promise<T>): Promise<T> {
  const run = queue.then(async () => {
    const wait = lastRequest + MIN_INTERVAL_MS - Date.now();
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    lastRequest = Date.now();
    return task();
  });
  queue = run.catch(() => undefined);
  return run;
}

/** The place name for these coordinates, from the cache or Nominatim; null if none or on error. */
export async function placeFor(lat: number, lon: number, lang: Lang): Promise<string | null> {
  const store = await loadCache();
  const key = keyOf(lat, lon, lang);
  if (key in store) return store[key] ?? null;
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
      const body = (await res.json()) as { error?: string; name?: string; address?: NominatimAddress };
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
