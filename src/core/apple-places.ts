// The place Photos shows for each photo ("Palace of the Popes, …, Avignon, France"), which Apple has already
// worked out from the GPS position. It is an archived object in the library database. The exact address is in
// there too: only the name of the place, the neighbourhood and the city are kept, never the street (except a
// public place: "Place de la Canourgue", without the number).
import type { DatabaseSync } from "node:sqlite";
import { unarchive } from "./bplist.js";
import { columnsOf, openPhotosDatabase, uuidOf } from "./photos-db.js";
import { joinParts, publicPlace, type Place } from "./place.js";

export type PlacesResult = { ok: true; byUuid: Record<string, Place> } | { ok: false; message: string };

const UNKNOWN = "This version of the Photos library isn't recognized: places can't be read from it. OpenStreetMap is used instead.";

/** Photos' placeType for a named place (monument, park, museum…) and for a neighbourhood. */
const POINT_OF_INTEREST = 8;
const NEIGHBOURHOOD = 6;

type Archived = {
  isHome?: unknown;
  mapItem?: { sortedPlaceInfos?: { name?: unknown; placeType?: unknown }[] | null } | null;
  postalAddress?: Record<string, unknown> | null;
};

const str = (v: unknown): string | undefined => (typeof v === "string" && v.trim() ? v.trim() : undefined);

/** "1 bis Place du Palais" → "bis place du palais": to recognize a street given as a place. */
const withoutNumber = (s: string | undefined) => s?.replace(/\d+\S*/g, "").replace(/\s+/g, " ").trim().toLowerCase();

/** "12 Rue Cachée", "5 Main Street": an address given as the name of a place. */
const ADDRESS = /^\d+\S*\s.*\b(?:rue|avenue|av|boulevard|bd|chemin|impasse|all[ée]e|place|street|st|road|rd|lane|drive|via|calle)(?![\p{L}\p{N}])/iu;

/** Null when Photos has no usable place (at sea, for example). Throws if the data isn't what we know. */
export function placeFromArchive(data: Uint8Array): Place | null {
  const info = unarchive(data) as Archived | null;
  const infos = info?.mapItem?.sortedPlaceInfos;
  const address = info?.postalAddress;
  if (!Array.isArray(infos) || !address || typeof address !== "object") throw new Error("unknown place data");
  const city = str(address._city);
  const country = str(address._country);
  // At home: the city only
  if (info?.isHome === true) return { name: joinParts([city, country]), spot: city ?? "", ...(city ? { city } : {}), home: true };
  // From the smallest area to the largest
  const named = (type: number) => str(infos.find((p) => p?.placeType === type && str(p.name))?.name);
  const street = withoutNumber(str(address._street));
  const poi = named(POINT_OF_INTEREST);
  const isAddress = poi !== undefined && (ADDRESS.test(poi) || withoutNumber(poi) === street);
  const nearest =
    (isAddress ? publicPlace(poi) : poi) ?? publicPlace(str(address._street)) ?? str(address._subLocality) ?? named(NEIGHBOURHOOD);
  const spot = joinParts([nearest, city]);
  return spot ? { name: joinParts([nearest, city, country]), spot, ...(city ? { city } : {}) } : null;
}

/** The places Photos has for these photos. A photo without one is simply missing from the result. */
export function readPlaces(photoIds: string[], dbPath?: string): PlacesResult {
  let db: DatabaseSync;
  try {
    db = openPhotosDatabase(dbPath);
  } catch {
    return { ok: false, message: "Can't read the Photos library to get places." };
  }
  try {
    const extra = columnsOf(db, "ZADDITIONALASSETATTRIBUTES");
    if (!columnsOf(db, "ZASSET").includes("ZUUID") || !extra.includes("ZASSET") || !extra.includes("ZREVERSELOCATIONDATA")) {
      return { ok: false, message: UNKNOWN };
    }
    // Not valid: the photo was moved on the map since
    const valid = extra.includes("ZREVERSELOCATIONDATAISVALID") ? "AND x.ZREVERSELOCATIONDATAISVALID = 1 " : "";
    const uuids = [...new Set(photoIds.map(uuidOf))];
    const rows = db
      .prepare(
        "SELECT a.ZUUID AS uuid, x.ZREVERSELOCATIONDATA AS data FROM ZADDITIONALASSETATTRIBUTES x JOIN ZASSET a ON x.ZASSET = a.Z_PK " +
          `WHERE x.ZREVERSELOCATIONDATA IS NOT NULL ${valid}AND a.ZUUID IN (${uuids.map(() => "?").join(", ")})`,
      )
      .all(...uuids) as { uuid: string; data: Uint8Array }[];
    const byUuid: Record<string, Place> = {};
    let unreadable = 0;
    for (const { uuid, data } of rows) {
      try {
        const place = placeFromArchive(data);
        if (place) byUuid[uuid] = place;
      } catch {
        unreadable++;
      }
    }
    // One damaged entry is skipped; if none can be read, the format has changed
    return rows.length > 0 && unreadable === rows.length ? { ok: false, message: UNKNOWN } : { ok: true, byUuid };
  } catch {
    return { ok: false, message: UNKNOWN };
  } finally {
    db.close();
  }
}
