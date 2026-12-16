/**
 * Where a photo was taken. `name`: the full place. `spot`: the nearest named place and the city, or the
 * neighbourhood and the city; never a street, which is in `road` (it may be where someone lives).
 * `city` completes a place typed by the user.
 */
export type Place = { name: string; spot: string; city?: string; road?: string };

/** Joins the parts that exist, without repeats. */
export function joinParts(parts: (string | null | undefined)[]): string {
  const out: string[] = [];
  for (const part of parts) {
    const p = part?.replace(/\s+/g, " ").trim();
    if (p && !out.some((o) => o.toLowerCase() === p.toLowerCase())) out.push(p);
  }
  return out.join(", ");
}
