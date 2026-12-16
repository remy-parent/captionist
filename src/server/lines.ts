// Builds the optional lines under a caption (place, fun fact, Wikipedia, recipe, extras). Claude only gives
// names and facts; every link is built or checked here.
import type { Details } from "../core/claude.js";
import { mapsUrl, recipeUrl } from "../shared/lines.js";
import type { InfoLine, Lang } from "../shared/types.js";
import type { FoundPlace } from "./places.js";
import { wikipediaUrl } from "./wikipedia.js";

const MAX_EXTRAS = 2;

export const sameWords = (a: string, b: string): boolean => {
  const norm = (s: string) => (s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).join(" ");
  return norm(a) === norm(b);
};

export type LinesContext = {
  lang: Lang;
  /** The place line edited by the owner: kept as is. */
  ownerLine?: InfoLine;
  /** Place typed by the owner, when there is no such line. */
  ownerPlace?: string;
  /** From Photos or GPS. */
  found?: FoundPlace | null;
};

/** A street by its name, for when the photo's own street isn't known. */
const STREET = /^(?:rue|avenue|av\.|boulevard|bd|chemin|impasse|all[ée]e|via|calle)\s|\s(?:street|st\.?|road|avenue|lane|boulevard)$/i;

function placeLine(d: Details, ctx: LinesContext, wiki: string | null): InfoLine | null {
  if (ctx.ownerLine) return ctx.ownerLine;
  const line = (text: string, query: string, on: boolean): InfoLine => ({ kind: "place", emoji: "📍", text, url: mapsUrl(query), on });
  if (ctx.ownerPlace) return line(ctx.ownerPlace, ctx.ownerPlace, true);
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

/** The lines proposed for one photo, most important first. All checked, except a place that isn't a landmark. */
export async function buildLines(d: Details, ctx: LinesContext): Promise<InfoLine[]> {
  const lines: InfoLine[] = [];
  const wiki = await wikipediaUrl(d.wikiTitle || d.landmarkName, d.wikiTitle ? d.wikiLang : ctx.lang, ctx.lang, {
    name: d.landmarkName,
    city: d.landmarkCity,
  });
  const place = placeLine(d, ctx, wiki);
  if (place) lines.push(place);
  if (d.funFact) lines.push({ kind: "fact", emoji: "🧐", text: d.funFact, on: true });
  if (wiki) lines.push({ kind: "wiki", emoji: "📜", text: "", url: wiki, on: true });
  if (d.foodName) lines.push({ kind: "recipe", emoji: "🍽️", text: d.foodName, url: recipeUrl(d.foodName, ctx.lang), on: true });
  for (const extra of d.extras.slice(0, MAX_EXTRAS)) lines.push({ kind: "extra", ...extra, on: true });
  return lines;
}

/** What a line proposes, in words: sent to Claude so that it finds something else. */
export function lineValue(line: InfoLine): string {
  if (line.kind !== "wiki") return line.text;
  try {
    return decodeURIComponent(line.url?.split("/wiki/")[1] ?? line.text).replace(/_/g, " ");
  } catch {
    return line.text;
  }
}
