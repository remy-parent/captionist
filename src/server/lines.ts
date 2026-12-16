// Builds the optional lines under a caption (place, fun fact, Wikipedia, recipe, extras). Claude only gives
// names and facts; every link is built or checked here.
import type { Details } from "../core/claude.js";
import { mapsUrl, normWords, recipeUrl, withCity } from "../shared/lines.js";
import type { InfoLine, Lang } from "../shared/types.js";
import type { FoundPlace } from "./places.js";
import { findArticle, wikipediaUrl } from "./wikipedia.js";

const MAX_EXTRAS = 2;

export const sameWords = (a: string, b: string): boolean => normWords(a) === normWords(b);

export type LinesContext = {
  lang: Lang;
  /** The place line edited by the owner: kept as is. */
  ownerLine?: InfoLine;
  /** Place typed by the owner, when there is no such line. */
  ownerPlace?: string;
  /** Where the photo was taken: city, and position if it may be used. */
  city?: string;
  location?: { lat: number; lon: number } | null;
  /** From Photos or GPS. */
  found?: FoundPlace | null;
};

/** A street by its name, for when the photo's own street isn't known. */
const STREET = /^(?:rue|avenue|av\.|boulevard|bd|chemin|impasse|all[ée]e|via|calle)\s|\s(?:street|st\.?|road|avenue|lane|boulevard)$/i;

function placeLine(d: Details, ctx: LinesContext, wiki: string | null): InfoLine | null {
  if (ctx.ownerLine) return ctx.ownerLine;
  const line = (text: string, query: string, on: boolean): InfoLine => ({ kind: "place", emoji: "📍", text, url: mapsUrl(query), on });
  if (ctx.ownerPlace) return line(ctx.ownerPlace, withCity(ctx.ownerPlace, ctx.city), true);
  // A street is only named when it is famous (Claude says so and it has a Wikipedia page), and never checked by itself
  const street = STREET.test(d.landmarkName) || Boolean(ctx.found?.road && sameWords(d.landmarkName, ctx.found.road));
  if (d.landmarkName && (!street || wiki)) {
    return line(d.landmarkName, [d.landmarkName, d.landmarkCity].filter(Boolean).join(", "), !street);
  }
  // Unchecked: the nearest place may be someone's home, and the caption may be shared
  if (ctx.found?.spot) {
    // Photos' names aren't always in the caption's language: Claude gives the well-known one, if any
    const name = (ctx.found.source === "photos" && d.placeName) || ctx.found.spot;
    return line(name, name, false);
  }
  return null;
}

const placeArgs = (name: string, ctx: Pick<LinesContext, "lang" | "city" | "location">): Parameters<typeof findArticle> => {
  const [title = "", town] = name.split(",").map((s) => s.trim());
  return [title, ctx.lang, ctx.lang, { name: title, city: town || ctx.city || "" }, ctx.location];
};
/** The Wikipedia page of a place typed by the user; null if there is none, or if Wikipedia can't be reached. */
const placeArticle = (name: string, ctx: LinesContext) => wikipediaUrl(...placeArgs(name, ctx));
/** Same, but throws if Wikipedia can't be reached. */
export const checkPlaceArticle = (name: string, ctx: Pick<LinesContext, "lang" | "city" | "location">) => findArticle(...placeArgs(name, ctx));

/** The lines proposed for one photo, most important first. All checked, except a place that isn't a landmark. */
export async function buildLines(d: Details, ctx: LinesContext): Promise<InfoLine[]> {
  const lines: InfoLine[] = [];
  // The page of the place typed by the owner, if there is one; otherwise the one Claude suggests
  const wiki =
    (ctx.ownerPlace && (await placeArticle(ctx.ownerPlace, ctx))) ||
    (await wikipediaUrl(d.wikiTitle || d.landmarkName, d.wikiTitle ? d.wikiLang : ctx.lang, ctx.lang, {
      name: d.landmarkName,
      city: d.landmarkCity,
    }));
  const place = placeLine(d, ctx, wiki);
  if (place) lines.push(place);
  if (d.funFact) lines.push({ kind: "fact", emoji: "🧐", text: d.funFact, on: true });
  if (wiki) lines.push({ kind: "wiki", emoji: "📜", text: "", url: wiki, on: true });
  if (d.foodName) lines.push({ kind: "recipe", emoji: "🍽️", text: d.foodName, url: recipeUrl(d.foodName, ctx.lang), on: true });
  for (const extra of d.extras.slice(0, MAX_EXTRAS)) lines.push({ kind: "extra", ...extra, on: true });
  return lines;
}
