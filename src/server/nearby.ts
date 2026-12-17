// The landmarks around a photo (fountains, monuments, artworks, museums…), from OpenStreetMap through Photon
// (https://photon.komoot.io: free, no API key, fair use). Claude gets the closest ones and picks one only if the
// image shows it. The position sent is rounded to ~10 m; nothing is sent for a photo taken at home.
// Results are cached in ~/.captionist/landmarks.json. Errors are not cached and never block a caption.
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { NearbyKind, NearbyPlace, Place } from "../core/place.js";
import { normWords } from "../shared/lines.js";
import type { Lang } from "../shared/types.js";
import { USER_AGENT } from "./places.js";
import { DATA_DIR } from "./store.js";
import { createThrottle } from "./throttle.js";

const FILE = join(DATA_DIR, "landmarks.json");
const BASE_URL = process.env.CAPTIONIST_NEARBY_URL ?? "https://photon.komoot.io";
const throttled = createThrottle(Number(process.env.CAPTIONIST_NEARBY_INTERVAL_MS ?? 1100));
/** After an error, the service is left alone for a while: a whole selection must not wait for it photo by photo. */
const PAUSE_MS = Number(process.env.CAPTIONIST_NEARBY_PAUSE_MS ?? 60_000);
const TIMEOUT_MS = 5000;
const RADIUS_M = 100;
const MAX_PLACES = 5;
/** Bridges, castles, churches… are photographed from farther away. */
const BIG_RADIUS_M = 300;
const MAX_BIG_PLACES = 3;

/** The only OpenStreetMap tags used: no hotel, restaurant, shop or private building ("historic=building"…). */
const KIND_OF: Record<string, NearbyKind> = {
  "amenity:fountain": "fountain",
  "tourism:artwork": "artwork",
  "tourism:attraction": "attraction",
  "tourism:museum": "museum",
  "tourism:viewpoint": "viewpoint",
  "leisure:park": "park",
  "leisure:garden": "garden",
  "place:square": "square",
  "historic:monument": "monument",
  "historic:memorial": "monument",
  ...Object.fromEntries(
    ["archaeological_site", "city_gate", "citywalls", "monastery", "ruins", "ship"].map((v) => [`historic:${v}`, "historic" as const]),
  ),
};
const BIG_KIND_OF: Record<string, NearbyKind> = {
  "man_made:bridge": "bridge",
  "historic:bridge": "bridge",
  "historic:aqueduct": "historic",
  "historic:castle": "historic",
  "historic:fort": "historic",
  "man_made:tower": "tower",
  "historic:tower": "tower",
  "man_made:lighthouse": "tower",
  "historic:lighthouse": "tower",
  "amenity:place_of_worship": "worship",
  "historic:church": "worship",
  "historic:cathedral": "worship",
};

type Found = { name: string; kinds: NearbyKind[]; lat: number; lon: number; big?: true };
type Feature = {
  geometry?: { coordinates?: unknown[] };
  properties?: { name?: unknown; osm_key?: unknown; osm_value?: unknown };
};

/** An empty list is cached too: nothing there. */
let cache: Record<string, Found[]> | null = null;
let pausedUntil = 0;

async function loadCache(): Promise<Record<string, Found[]>> {
  if (cache) return cache;
  let saved: Record<string, Found[]> = {};
  try {
    saved = JSON.parse(await readFile(FILE, "utf8")) as Record<string, Found[]>;
  } catch {
    // first use
  }
  return (cache ??= saved);
}

/** The named landmarks of an answer; one tagged twice ("fountain" and "artwork") is listed once. */
function readFeatures(features: Feature[], kindOf: Record<string, NearbyKind>): Found[] {
  const byName = new Map<string, Found>();
  for (const { geometry, properties: p } of features) {
    const [lon, lat] = geometry?.coordinates ?? [];
    const kind = kindOf[`${p?.osm_key}:${p?.osm_value}`];
    const name = typeof p?.name === "string" ? p.name.replace(/\s+/g, " ").trim() : "";
    if (!kind || !name || name.length > 100 || typeof lat !== "number" || typeof lon !== "number") continue;
    const known = byName.get(normWords(name));
    if (!known) byName.set(normWords(name), { name, kinds: [kind], lat, lon });
    else if (!known.kinds.includes(kind)) known.kinds.push(kind);
  }
  return [...byName.values()];
}

type Position = { lat: number; lon: number };

/** Being asked now: photos taken at the same place wait for the same answer. */
const pending = new Map<string, Promise<Found[]>>();

async function ask(at: { lat: string; lon: string }, lang: Lang, radius: number, kindOf: Record<string, NearbyKind>): Promise<Found[]> {
  if (Date.now() < pausedUntil) throw new Error("Photon: paused");
  try {
    const url = new URL("/reverse", BASE_URL);
    url.search = new URLSearchParams([
      ["lat", at.lat],
      ["lon", at.lon],
      ["radius", String(radius / 1000)],
      ["limit", "30"],
      ["lang", lang],
      ...Object.keys(kindOf).map((tag) => ["osm_tag", tag]),
    ]).toString();
    const res = await fetch(url, { headers: { "User-Agent": USER_AGENT }, signal: AbortSignal.timeout(TIMEOUT_MS) });
    if (!res.ok) throw new Error(`Photon: HTTP ${res.status}`);
    const body = (await res.json()) as { features?: Feature[] };
    if (!Array.isArray(body.features)) throw new Error("Photon: unknown answer");
    return readFeatures(body.features, kindOf);
  } catch (err) {
    pausedUntil = Date.now() + PAUSE_MS;
    throw err;
  }
}

/** Throws if the service can't be reached. */
async function placesAround({ lat, lon }: Position, lang: Lang): Promise<Found[]> {
  const store = await loadCache();
  const at = { lat: lat.toFixed(4), lon: lon.toFixed(4) };
  const key = `${at.lat},${at.lon},${lang}`;
  const known = store[key] ?? pending.get(key);
  if (known) return known;
  const asking = (async () => {
    const small = await throttled(() => ask(at, lang, RADIUS_M, KIND_OF));
    return throttled(async () => {
      const names = new Set(small.map((p) => normWords(p.name)));
      const big = (await ask(at, lang, BIG_RADIUS_M, BIG_KIND_OF)).filter((p) => !names.has(normWords(p.name)));
      store[key] = [...small, ...big.map((p): Found => ({ ...p, big: true }))];
      await mkdir(DATA_DIR, { recursive: true });
      await writeFile(FILE, JSON.stringify(store, null, 2));
      return store[key];
    });
  })().finally(() => pending.delete(key));
  pending.set(key, asking);
  return asking;
}

function metersBetween(a: Position, b: Position): number {
  const north = (a.lat - b.lat) * 111_195;
  const east = (a.lon - b.lon) * 111_195 * Math.cos((a.lat * Math.PI) / 180);
  return Math.round(Math.hypot(north, east));
}

/** The closest landmarks around a photo, closest first. None at home, without a position, or on error. */
export async function findNearby(photo: { place: Place | null; location: Position | null }, lang: Lang): Promise<NearbyPlace[]> {
  const { location } = photo;
  if (!location || photo.place?.home) return [];
  const found = await placesAround(location, lang).catch(() => []);
  const closest = (big: boolean, radius: number, max: number): NearbyPlace[] =>
    found
      .filter((p) => Boolean(p.big) === big)
      .map(({ name, kinds, lat, lon }) => ({ name, kinds, meters: metersBetween(location, { lat, lon }) }))
      .filter((p) => p.meters <= radius)
      .sort((a, b) => a.meters - b.meters)
      .slice(0, max);
  return [...closest(false, RADIUS_M, MAX_PLACES), ...closest(true, BIG_RADIUS_M, MAX_BIG_PLACES)].sort((a, b) => a.meters - b.meters);
}
