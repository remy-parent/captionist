// Finds a Wikipedia page and checks that it exists (MediaWiki API: free, no key) before linking to it.
// Only titles and landmark names are sent. Any error means "no page": the line is simply left out.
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

type Page = { title: string; translated?: string };

/** The article with this title (redirects followed) and its title in `other`; null if there is no such article. */
async function lookup(lang: Lang, title: string, other: Lang): Promise<Page | null> {
  if (!title || /[|#<>[\]{}]/.test(title)) return null; // not allowed in titles ("|" would ask for several pages)
  const { pages } = await query(lang, {
    redirects: "1",
    prop: "pageprops|langlinks",
    ppprop: "disambiguation",
    lllang: other,
    titles: title,
  });
  const page = pages?.[0];
  if (!page?.title || page.ns !== 0 || page.missing || page.invalid || page.pageprops?.disambiguation !== undefined) return null;
  return { title: page.title, translated: page.langlinks?.[0]?.title };
}

const words = (s: string): string[] => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];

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

/**
 * The address of the article, in the caption's language if it exists there, else in English; null if neither.
 * `titleLang` is the language the title is written in.
 */
export async function wikipediaUrl(title: string, titleLang: Lang, lang: Lang, landmark: Landmark): Promise<string | null> {
  try {
    for (const l of new Set<Lang>([titleLang, lang, "en"])) {
      const page = (await lookup(l, title, lang)) ?? (await search(l, landmark, lang));
      if (!page) continue;
      if (l === lang) return pageUrl(l, page.title);
      if (page.translated) return pageUrl(lang, page.translated);
      if (l === "en") return pageUrl(l, page.title);
    }
  } catch {
    // offline, slow or refused
  }
  return null;
}
