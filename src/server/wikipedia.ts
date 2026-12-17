// Finds a Wikipedia page and checks that it exists (MediaWiki API: free, no key) before linking to it.
// Only titles and landmark names are sent. Any error means "no page": the line is simply left out.
import { normWords } from "../shared/lines.js";
import type { Lang } from "../shared/types.js";
import { USER_AGENT } from "./places.js";
import { createThrottle, fetchPatiently } from "./throttle.js";

/** "{lang}" is replaced by fr or en. */
const BASE_URL = process.env.CAPTIONIST_WIKIPEDIA_URL ?? "https://{lang}.wikipedia.org";
const TIMEOUT_MS = 5000;
// Wikipedia refuses bursts of requests (HTTP 429)
const throttled = createThrottle(Number(process.env.CAPTIONIST_WIKIPEDIA_INTERVAL_MS ?? 500));

type ApiQuery = {
  pages?: {
    ns?: number;
    title?: string;
    missing?: boolean;
    invalid?: boolean;
    pageprops?: { disambiguation?: string };
    langlinks?: { title?: string }[];
    coordinates?: { lat: number; lon: number }[];
    extract?: string;
    /** Rank in a search. */
    index?: number;
  }[];
  search?: { title: string }[];
};

/** Answers since the server started (errors are not kept). */
const cache = new Map<string, ApiQuery>();

async function query(lang: Lang, params: Record<string, string>): Promise<ApiQuery> {
  const url = new URL(`${BASE_URL.replace("{lang}", lang)}/w/api.php`);
  url.search = new URLSearchParams({ action: "query", format: "json", formatversion: "2", ...params }).toString();
  const known = cache.get(url.href);
  if (known) return known;
  const result = await throttled(async () => {
    const res = await fetchPatiently(url, { "User-Agent": USER_AGENT }, TIMEOUT_MS);
    if (!res.ok) throw new Error(`Wikipedia: HTTP ${res.status}`);
    return ((await res.json()) as { query?: ApiQuery }).query ?? {};
  });
  cache.set(url.href, result);
  return result;
}

export type Position = { lat: number; lon: number };
type Page = { title: string; translated?: string; position?: Position; intro?: string };

type ApiPage = NonNullable<ApiQuery["pages"]>[number];

/** Null if it isn't an article. */
function readPage(page: ApiPage | undefined): Page | null {
  if (!page?.title || page.ns !== 0 || page.missing || page.invalid || page.pageprops?.disambiguation !== undefined) return null;
  return { title: page.title, translated: page.langlinks?.[0]?.title, position: page.coordinates?.[0], intro: page.extract };
}

/** "|" separates titles; the others are not allowed in them. */
const isTitle = (title: string): boolean => title !== "" && !/[|#<>[\]{}]/.test(title);

/** The article with this title (redirects followed) and its title in `other`; null if there is no such article. */
async function lookup(lang: Lang, title: string, other: Lang): Promise<Page | null> {
  if (!isTitle(title)) return null;
  const { pages } = await query(lang, {
    redirects: "1",
    prop: "pageprops|langlinks|coordinates",
    ppprop: "disambiguation",
    lllang: other,
    titles: title,
  });
  return readPage(pages?.[0]);
}

/** The articles with these titles, or found by this search (best first), with their introduction. One request. */
async function lookupAll(lang: Lang, wanted: { titles: string[] } | { search: string }, other: Lang): Promise<Page[]> {
  const titles = "titles" in wanted ? [...new Set(wanted.titles.filter(isTitle))] : [];
  if ("titles" in wanted && titles.length === 0) return [];
  const { pages = [] } = await query(lang, {
    redirects: "1",
    prop: "pageprops|langlinks|extracts",
    ppprop: "disambiguation",
    lllang: other,
    exintro: "1",
    explaintext: "1",
    ...("search" in wanted ? { generator: "search", gsrsearch: wanted.search, gsrlimit: "5" } : { titles: titles.join("|") }),
  });
  return [...pages].sort((a, b) => (a.index ?? 0) - (b.index ?? 0)).map(readPage).filter((p) => p !== null);
}

const words = (s: string): string[] => normWords(s).split(" ");

export type Landmark = { name: string; city: string };

/**
 * For a landmark whose exact title is unknown: the first result whose title has every word of its name and city
 * ("Palais des Festivals", "Cannes" → "Palais des festivals et des congrès de Cannes"). Strict, so as not to link
 * to a similar place elsewhere.
 */
async function search(lang: Lang, { name, city }: Landmark, other: Lang): Promise<Page | null> {
  if (!name || !city) return null;
  const { search: results } = await query(lang, { list: "search", srsearch: `${name} ${city}`, srlimit: "5", srprop: "" });
  const wanted = words(`${name} ${city}`);
  const match = results?.find((r) => {
    const title = words(r.title);
    return wanted.every((w) => title.includes(w));
  });
  return match ? lookup(lang, match.title, other) : null;
}

export const pageUrl = (lang: Lang, title: string) => `https://${lang}.wikipedia.org/wiki/${encodeURIComponent(title.replace(/ /g, "_"))}`;

/** Farther than this from the photo, a page is about another place with the same name. */
const MAX_KM = 50;

export function kmBetween(a: Position, b: Position): number {
  const north = (a.lat - b.lat) * 111;
  const east = (a.lon - b.lon) * 111 * Math.cos((b.lat * Math.PI) / 180);
  return Math.hypot(north, east);
}

function isNear(page: Page, photo: Position | null | undefined, unknown: boolean): boolean {
  if (!photo) return true;
  if (!page.position) return unknown;
  return kmBetween(page.position, photo) <= MAX_KM;
}

/**
 * The address of the article, in the caption's language if it exists there, else in English; null if neither.
 * `titleLang` is the language the title is written in. `near`: where the photo was taken, when the article must be
 * about a place there (compared here, not sent). Throws if Wikipedia can't be reached.
 */
export async function findArticle(title: string, titleLang: Lang, lang: Lang, landmark: Landmark, near?: Position | null): Promise<string | null> {
  for (const l of new Set<Lang>([titleLang, lang, "en"])) {
    const exact = await lookup(l, title, lang);
    // A page without a position may not be about a place at all (a film, a brand…), unless its title has the city
    const found = exact && isNear(exact, near, false) ? exact : await search(l, landmark, lang);
    if (!found || !isNear(found, near, true)) continue;
    if (l === lang) return pageUrl(l, found.title);
    if (found.translated) return pageUrl(lang, found.translated);
    if (l === "en") return pageUrl(l, found.title);
  }
  return null;
}

/** The words that say a page is about an artwork or an artist, at the start of its introduction (no accents). */
const ART =
  /(?:^| )(?:peint|paint|tableau|portrait|sculpt|statue|buste?\b|fresque|fresco|mural|mosai|dessin|drawing|graveu|gravure|engrav|artist|plasticien|street art|graffiti|photograph|illustrat|ceram|tapisserie|tapestry|\u0153uvre|artwork|installation|fontaine|fountain)/;
const isArt = (page: Page): boolean => ART.test(normWords((page.intro ?? "").slice(0, 300)));

/** `artist`: "" if unknown. `wikiTitle`: the title the article should have. */
export type Artwork = { title: string; artist: string; wikiTitle?: string };

const address = (l: Lang, page: Page, lang: Lang) => (l !== lang && page.translated ? pageUrl(lang, page.translated) : pageUrl(l, page.title));

/**
 * The address of the artwork's article, in the caption's language if it exists there, else in English; null if neither.
 * The page must be about art and name the artist ("Guernica" is also a town). Throws if Wikipedia can't be reached.
 */
export async function findArtwork({ title, artist, wikiTitle }: Artwork, lang: Lang): Promise<string | null> {
  const name = words(artist).at(-1);
  const isWork = (page: Page) => isArt(page) && (!name || words(`${page.title} ${page.intro}`).includes(name));
  for (const l of new Set<Lang>([lang, "en"])) {
    const exact = (await lookupAll(l, { titles: [wikiTitle ?? "", title] }, lang)).find(isWork);
    if (exact) return address(l, exact, lang);
    if (!title || !name) continue;
    // "Guernica" → "Guernica (Picasso)"
    const found = (await lookupAll(l, { search: `${title} ${artist}` }, lang)).find((p) => isWork(p) && words(title).every((w) => words(p.title).includes(w)));
    if (found) return address(l, found, lang);
  }
  return null;
}

/** Same, for the artist's own article. */
export async function findArtist(artist: string, lang: Lang): Promise<string | null> {
  for (const l of new Set<Lang>([lang, "en"])) {
    const page = (await lookupAll(l, { titles: [artist] }, lang)).find(isArt);
    if (page) return address(l, page, lang);
  }
  return null;
}

/** Same as findArticle, but null too when Wikipedia is offline, slow or refuses. */
export async function wikipediaUrl(...args: Parameters<typeof findArticle>): Promise<string | null> {
  try {
    return await findArticle(...args);
  } catch {
    return null;
  }
}
