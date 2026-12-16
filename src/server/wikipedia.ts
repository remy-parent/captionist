// Finds a Wikipedia page and checks that it exists (MediaWiki API: free, no key) before linking to it.
// Only titles and landmark names are sent. Any error means "no page": the line is simply left out.
import { normWords } from "../shared/lines.js";
import type { Lang } from "../shared/types.js";
import { USER_AGENT } from "./places.js";
import { createThrottle } from "./throttle.js";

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
    const res = await fetch(url, { headers: { "User-Agent": USER_AGENT }, signal: AbortSignal.timeout(TIMEOUT_MS) });
    if (!res.ok) throw new Error(`Wikipedia: HTTP ${res.status}`);
    return ((await res.json()) as { query?: ApiQuery }).query ?? {};
  });
  cache.set(url.href, result);
  return result;
}

type Position = { lat: number; lon: number };
type Page = { title: string; translated?: string; position?: Position };

/** The article with this title (redirects followed) and its title in `other`; null if there is no such article. */
async function lookup(lang: Lang, title: string, other: Lang): Promise<Page | null> {
  if (!title || /[|#<>[\]{}]/.test(title)) return null; // not allowed in titles ("|" would ask for several pages)
  const { pages } = await query(lang, {
    redirects: "1",
    prop: "pageprops|langlinks|coordinates",
    ppprop: "disambiguation",
    lllang: other,
    titles: title,
  });
  const page = pages?.[0];
  if (!page?.title || page.ns !== 0 || page.missing || page.invalid || page.pageprops?.disambiguation !== undefined) return null;
  return { title: page.title, translated: page.langlinks?.[0]?.title, position: page.coordinates?.[0] };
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

const pageUrl = (lang: Lang, title: string) => `https://${lang}.wikipedia.org/wiki/${encodeURIComponent(title.replace(/ /g, "_"))}`;

/** Farther than this from the photo, a page is about another place with the same name. */
const MAX_KM = 50;

function isNear(page: Page, photo: Position | null | undefined, unknown: boolean): boolean {
  if (!photo) return true;
  if (!page.position) return unknown;
  const rad = Math.PI / 180;
  const north = (page.position.lat - photo.lat) * 111;
  const east = (page.position.lon - photo.lon) * 111 * Math.cos(photo.lat * rad);
  return Math.hypot(north, east) <= MAX_KM;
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

/** Same, but null too when Wikipedia is offline, slow or refuses. */
export async function wikipediaUrl(...args: Parameters<typeof findArticle>): Promise<string | null> {
  try {
    return await findArticle(...args);
  } catch {
    return null;
  }
}
