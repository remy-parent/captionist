// When Wikipedia has no page for a place or an artwork: looks it up in Wikidata (free, no key), which knows many more
// of them and links to other sites. Only names are sent; the photo's position is compared here.
// Nothing is linked unless it is the same thing: same name, and same artist or same spot.
import { normWords } from "../shared/lines.js";
import type { Lang } from "../shared/types.js";
import { USER_AGENT } from "./places.js";
import { createThrottle, fetchPatiently } from "./throttle.js";
import { kmBetween, pageUrl, type Position } from "./wikipedia.js";

const BASE_URL = process.env.CAPTIONIST_WIKIDATA_URL ?? "https://www.wikidata.org";
const TIMEOUT_MS = 5000;
const throttled = createThrottle(Number(process.env.CAPTIONIST_WIKIPEDIA_INTERVAL_MS ?? 500));
/** An item farther than this from the photo is another one with the same name. */
const MAX_KM = 5;

type Entity = {
  labels?: Record<string, { value: string }>;
  claims?: Record<string, { mainsnak?: { datavalue?: { value?: unknown } } }[]>;
  sitelinks?: Record<string, { title: string }>;
};
type Answer = { search?: { id: string; label?: string; match?: { text?: string } }[]; entities?: Record<string, Entity> };

/** Answers since the server started (errors are not kept). */
const cache = new Map<string, Answer>();

async function ask(params: Record<string, string>): Promise<Answer> {
  const url = new URL("/w/api.php", BASE_URL);
  url.search = new URLSearchParams({ format: "json", ...params }).toString();
  const known = cache.get(url.href);
  if (known) return known;
  const answer = await throttled(async () => {
    const res = await fetchPatiently(url, { "User-Agent": USER_AGENT }, TIMEOUT_MS);
    if (!res.ok) throw new Error(`Wikidata: HTTP ${res.status}`);
    return (await res.json()) as Answer;
  });
  cache.set(url.href, answer);
  return answer;
}

const entities = async (ids: string[], props: string): Promise<Record<string, Entity>> =>
  ids.length > 0 ? ((await ask({ action: "wbgetentities", ids: ids.join("|"), props, languages: "fr|en" })).entities ?? {}) : {};

const CREATOR = "P170";
const COORDINATES = "P625";
const value = (e: Entity, property: string): unknown => e.claims?.[property]?.[0]?.mainsnak?.datavalue?.value;
const text = (e: Entity, property: string): string => {
  const v = value(e, property);
  return typeof v === "string" ? v : "";
};

/** Where to read about it: Wikipedia under another title, France's heritage database, Wikimedia Commons, else Wikidata. */
function bestUrl(id: string, e: Entity, lang: Lang): string {
  for (const l of new Set<Lang>([lang, "en"])) {
    const title = e.sitelinks?.[`${l}wiki`]?.title;
    if (title) return pageUrl(l, title);
  }
  for (const [base, property] of [["merimee", "P380"], ["joconde", "P347"]] as const) {
    const notice = text(e, property);
    if (/^[A-Z0-9]+$/.test(notice)) return `https://pop.culture.gouv.fr/notice/${base}/${notice}`;
  }
  const commons = text(e, "P373");
  if (commons) return `https://commons.wikimedia.org/wiki/Category:${encodeURIComponent(commons.replace(/ /g, "_"))}`;
  return `https://www.wikidata.org/wiki/${id}`;
}

/** A page about this place or artwork; null if there is none it is sure of, or if Wikidata can't be reached. */
export async function findElsewhere(name: string, lang: Lang, known: { artist?: string; near?: Position | null }): Promise<string | null> {
  const wanted = normWords(name).split(" ").filter(Boolean);
  const artist = normWords(known.artist ?? "").split(" ").at(-1);
  if (wanted.length === 0 || (!artist && !known.near)) return null; // no way to tell it from another one
  try {
    const { search = [] } = await ask({ action: "wbsearchentities", search: name, language: lang, uselang: lang, type: "item", limit: "5" });
    const ids = search
      .filter((r) => /^Q\d+$/.test(r.id))
      .filter((r) => [r.label, r.match?.text].some((t) => wanted.every((w) => normWords(t ?? "").split(" ").includes(w))))
      .map((r) => r.id);
    const items = await entities(ids, "claims|sitelinks");
    const creatorOf = (id: string) => (value(items[id] ?? {}, CREATOR) as { id?: string } | undefined)?.id;
    const creators = artist ? await entities([...new Set(ids.map(creatorOf).filter((id) => id !== undefined))], "labels") : {};
    for (const id of ids) {
      const item = items[id];
      if (!item) continue;
      const creator = creatorOf(id);
      if (artist && creator) {
        const names = Object.values(creators[creator]?.labels ?? {}).map((l) => normWords(l.value).split(" "));
        if (names.some((n) => n.includes(artist))) return bestUrl(id, item, lang);
        continue; // someone else's work
      }
      const at = value(item, COORDINATES) as { latitude: number; longitude: number } | undefined;
      if (at && known.near && kmBetween({ lat: at.latitude, lon: at.longitude }, known.near) <= MAX_KM) return bestUrl(id, item, lang);
    }
  } catch {
    // offline, slow or refused: no link
  }
  return null;
}
