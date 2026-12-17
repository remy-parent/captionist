/**
 * Where a photo was taken. `name`: the full place. `spot`: the nearest named place and the city, or the
 * neighbourhood and the city; never a street, which is in `road` (it may be where someone lives), unless it is
 * a public place (see `publicPlace`). `city` completes a place typed by the user. `home`: taken at the owner's home.
 */
export type Place = { name: string; spot: string; city?: string; road?: string; home?: true };

/** House number at the start of an address: "12 ", "12, ", "12-14 ", "1 bis ", "3 B ". */
const HOUSE_NUMBER = /^\d+[^\s,]*,?\s+(?:(?:bis|ter|quater|[a-z])\s+)?/i;
/** Street names that are places people go to, not just addresses. */
const PUBLIC_PLACE = /^(?:place|parc|jardins?|quai|pont|esplanade|square|promenade|parvis|cours|port|plage)\s/i;

/** "2 Place de la Canourgue" → "Place de la Canourgue". Undefined for an ordinary street. Never a house number. */
export function publicPlace(street: string | undefined): string | undefined {
  const name = street?.trim().replace(HOUSE_NUMBER, "").split(",")[0]?.trim();
  return name && PUBLIC_PLACE.test(name) ? name : undefined;
}

/** Joins the parts that exist, without repeats. */
export function joinParts(parts: (string | null | undefined)[]): string {
  const out: string[] = [];
  for (const part of parts) {
    const p = part?.replace(/\s+/g, " ").trim();
    if (p && !out.some((o) => o.toLowerCase() === p.toLowerCase())) out.push(p);
  }
  return out.join(", ");
}

export type NearbyKind =
  | "fountain" | "artwork" | "monument" | "attraction" | "museum" | "viewpoint" | "historic" | "bridge" | "tower" | "worship" | "park" | "garden" | "square";
/** A landmark around a photo. `meters`: distance to the photo. */
export type NearbyPlace = { name: string; kinds: NearbyKind[]; meters: number };
