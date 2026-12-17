import Anthropic from "@anthropic-ai/sdk";
import { readFile } from "node:fs/promises";
import { Hono } from "hono";
import { proposeLine } from "../../core/claude.js";
import { isEmptyLine, lineName, linkFor, mapsUrl, replaceLine, toggleLine, withCity, type TextAndLines } from "../../shared/lines.js";
import { cleanPlace, type DraftDto, type EditLineRequest, type InfoLine, type LineResponse, type RefreshLineRequest } from "../../shared/types.js";
import { MODEL } from "../config.js";
import { buildLines, checkPlaceArticle, pageElsewhere, sameWords, typedArtworkUrl } from "../lines.js";
import { findNearby } from "../nearby.js";
import { findPlace } from "../places.js";
import { currentSession, type SessionPhoto } from "../session.js";
import { getDraft, patchDraft } from "../store.js";
import { findArticle, type Position } from "../wikipedia.js";

export const lineRoutes = new Hono();

const MAX_TRIED = 20;
let anthropic: Anthropic | null = null;

/** "Cascade du château" and "Cascade du château, Nice" are the same place. */
const samePlace = (a: string, b: string) => sameWords(a, b) || sameWords(a.split(",")[0] ?? "", b.split(",")[0] ?? "");

const CHANGED = "This line changed in the meantime.";
const unchanged = (before: InfoLine, id: string, index: number): DraftDto | null => {
  const current = getDraft(id);
  return current && JSON.stringify(current.lines?.[index]) === JSON.stringify(before) ? current : null;
};

/** Saves a draft whose lines changed. Already in Photos: to be written again if its text changed. */
const saveLines = (current: DraftDto, id: string, { text, lines }: TextAndLines, patch: Partial<DraftDto> = {}): Promise<DraftDto> =>
  patchDraft(id, {
    caption: text,
    lines,
    ...patch,
    ...(current.status === "written" && text !== current.caption ? { status: "approved" as const } : {}),
  });

/** Where the photo was taken, for a draft that doesn't say: from the photo, else from the link of the place line. */
async function cityFor(draft: DraftDto, photo: SessionPhoto, includeMeta: boolean): Promise<string | undefined> {
  if (draft.city) return draft.city;
  const found = includeMeta ? await findPlace(photo, draft.lang ?? "fr") : null;
  // Places cached before `city`: it ends their name
  if (found) return found.city ?? found.spot.split(",").at(-1)?.trim();
  const url = draft.lines?.find((l) => l.kind === "place")?.url;
  const query = url?.startsWith(mapsUrl("")) ? new URL(url).searchParams.get("query") : null;
  return query?.includes(",") ? query.split(",").at(-1)?.trim() : undefined;
}

/** The 📍 line from the user's own name, and the 📜 line of that place. Claude isn't asked. */
async function setPlace(photo: SessionPhoto, index: number, line: InfoLine, name: string, includeMeta: boolean): Promise<LineResponse | null> {
  const before = getDraft(photo.id);
  if (!before) return null;
  const lang = before.lang ?? "fr";
  const city = await cityFor(before, photo, includeMeta);
  let article: Pick<InfoLine, "text" | "url"> | null = null;
  let message: string | undefined;
  let checked = true;
  try {
    const location = includeMeta ? photo.location : null;
    const url = await checkPlaceArticle(name, { lang, city, location });
    article = url ? { text: "", url } : await pageElsewhere(name, lang, location);
  } catch {
    checked = false;
    message = "Wikipedia couldn't be reached: the 📜 line was not checked.";
  }
  const current = unchanged(line, photo.id, index);
  if (!current) return null;
  const { paused: _, ...rest } = line;
  let next = replaceLine(current.caption, current.lines ?? [], index, { ...rest, text: name, url: mapsUrl(withCity(name, city)) });
  if (checked) {
    const at = next.lines.findIndex((l) => l.kind === "wiki");
    const old = next.lines[at];
    if (old?.on && old.text && !old.url) {
      // The user's own title, just typed: theirs stays
      message = "Your 📜 title has no link yet: click its ↻.";
    } else if (article && old) {
      const { paused, ...wiki } = old;
      next = replaceLine(next.text, next.lines, at, { ...wiki, ...article });
      if (paused || isEmptyLine(old)) next = toggleLine(next.text, next.lines, at, true);
    } else {
      message = "No Wikipedia page found for this place.";
      if (old?.on) {
        // Not deleted: it may be about something else in the photo
        const off = toggleLine(next.text, next.lines, at, false);
        next = { text: off.text, lines: off.lines.map((l, i) => (i === at ? { ...l, paused: true } : l)) };
        message += " The 📜 line was unchecked.";
      }
    }
  }
  return { draft: await saveLines(current, photo.id, next, { place: cleanPlace(name), placeSource: "owner", city }), message };
}

/** Any other line from the user's own text, with its link: built here, or a page that exists. Claude isn't asked. */
async function setText(id: string, draft: DraftDto, index: number, line: InfoLine, text: string, near: Position | null): Promise<LineResponse | null> {
  const lang = draft.lang ?? "fr";
  const edited: InfoLine = { ...line, text, url: linkFor(line, text, lang) };
  let message: string | undefined;
  // A title, or the address of a page
  const title = /^https?:\/\/\S+\/wiki\/\S+$/.test(text) ? lineName({ ...line, text: "", url: text }) : text;
  if (line.kind === "art") {
    // Kept as typed, with a link only if there is a page about it
    edited.text = title;
    try {
      edited.url = (await typedArtworkUrl(title, lang, near)) ?? undefined;
      if (!edited.url) message = "No page found for this artwork: no link.";
    } catch {
      message = "Wikipedia couldn't be reached: no link. Click ↻ to try again.";
    }
  }
  if (line.kind === "wiki") {
    // Only a page that exists
    const titleLang = text.startsWith("https://en.") ? "en" : lang;
    let page: Pick<InfoLine, "text" | "url"> | null;
    try {
      const url = await findArticle(title, titleLang, lang, { name: "", city: "" });
      page = url ? { text: "", url } : await pageElsewhere(title, lang, near);
    } catch {
      return { draft, message: "Wikipedia couldn't be reached. Try again." };
    }
    if (!page) return { draft, message: `No Wikipedia page called “${title}”.` };
    Object.assign(edited, page, { paused: undefined });
  }
  const current = unchanged(line, id, index);
  if (!current) return null;
  const old = lineName(line);
  if (old && !sameWords(old, lineName(edited))) edited.tried = [...(line.tried ?? []), old].slice(-MAX_TRIED);
  return { draft: await saveLines(current, id, replaceLine(current.caption, current.lines ?? [], index, edited)), message };
}

// The user's own text for one line. Its link is rebuilt; Claude isn't asked.
lineRoutes.post("/line/edit", async (c) => {
  const req = await c.req.json<EditLineRequest>();
  const photo = currentSession()?.photos.find((p) => p.id === req.id);
  const draft = getDraft(req.id);
  const line = draft?.lines?.[req.index];
  if (!photo || !draft || !line) return c.json({ error: "Unknown line." }, 404);
  const text = typeof req.text === "string" ? req.text.replace(/\s+/g, " ").trim().slice(0, line.kind === "place" ? 200 : 300) : "";
  const lang = draft.lang ?? "fr";

  if (!text) {
    if (line.kind !== "place") return c.json({ error: "A line can't be empty: uncheck it instead." }, 400);
    // Back to the place proposed for the photo, unchecked as usual
    const found = req.includeMeta ? await findPlace(photo, lang) : null;
    const current = unchanged(line, req.id, req.index);
    if (!current) return c.json({ error: CHANGED }, 409);
    const off = toggleLine(current.caption, current.lines ?? [], req.index, false);
    const back: InfoLine = { ...line, text: found?.spot ?? "", url: found?.spot ? mapsUrl(found.spot) : undefined, on: false };
    const next = { text: off.text, lines: off.lines.map((l, i) => (i === req.index ? back : l)) };
    return c.json<LineResponse>({ draft: await saveLines(current, req.id, next, { place: "", placeSource: "gps" }) });
  }

  const result =
    line.kind === "place" ? await setPlace(photo, req.index, line, text, req.includeMeta) : await setText(req.id, draft, req.index, line, text, req.includeMeta ? photo.location : null);
  if (!result) return c.json({ error: CHANGED }, 409);
  if (result.draft === draft) return c.json<LineResponse>(result); // no such page: nothing changed
  // Typed by the user: they want it in the caption
  const { text: caption, lines } = toggleLine(result.draft.caption, result.draft.lines ?? [], req.index, true);
  return c.json<LineResponse>({ ...result, draft: await saveLines(result.draft, req.id, { text: caption, lines }) });
});

// Another proposal for one line. The caption, the other lines and the checkbox don't change. An empty line gets its
// first proposal, checked like at generation.
lineRoutes.post("/line", async (c) => {
  const req = await c.req.json<RefreshLineRequest>();
  const photo = currentSession()?.photos.find((p) => p.id === req.id);
  const draft = getDraft(req.id);
  const line = draft?.lines?.[req.index];
  if (!photo?.fullPath || !draft || !line) return c.json({ error: "Unknown line." }, 404);

  // A place typed by the user stays: its link and its Wikipedia page are checked again
  if (line.kind === "place" && draft.placeSource === "owner") {
    const result = await setPlace(photo, req.index, line, line.text, req.includeMeta);
    return result ? c.json<LineResponse>(result) : c.json({ error: CHANGED }, 409);
  }
  const location = req.includeMeta ? photo.location : null;
  // A title or a dish typed by the user, still without its link
  if ((line.kind === "wiki" || line.kind === "recipe") && line.text && !line.url) {
    const result = await setText(req.id, draft, req.index, line, line.text, location);
    return result ? c.json<LineResponse>(result) : c.json({ error: CHANGED }, 409);
  }
  // An artwork without its link: looked for again; if there is no page, Claude may know another artwork
  if (line.kind === "art" && line.text && !line.url) {
    const result = await setText(req.id, draft, req.index, line, line.text, location);
    if (!result) return c.json({ error: CHANGED }, 409);
    const { url } = result.draft.lines?.[req.index] ?? {};
    if (url || result.message?.startsWith("Wikipedia")) return c.json<LineResponse>(result);
  }
  if (!process.env.ANTHROPIC_API_KEY) return c.json({ error: "ANTHROPIC_API_KEY is missing: set it before starting the server." }, 400);

  const lang = draft.lang ?? "fr";
  const found = req.includeMeta ? await findPlace(photo, lang) : null;
  const nearby = req.includeMeta && draft.placeSource !== "owner" ? await findNearby(photo, lang) : [];
  const empty = isEmptyLine(line);
  // The photo's own place can only fill an empty line: otherwise it was already proposed
  const spot = empty && line.kind === "place" ? (found?.spot ?? "") : "";
  const tried = [...(line.tried ?? []), lineName(line)].filter(Boolean);
  const avoid = [...tried];
  const same = line.kind === "place" ? samePlace : sameWords;
  const others = (draft.lines ?? []).filter((l) => l !== line && !isEmptyLine(l));
  const imageBase64 = (await readFile(photo.fullPath)).toString("base64");
  anthropic ??= new Anthropic();

  let next: InfoLine | null = null;
  // One retry: the answer may repeat an earlier one, or its Wikipedia page may not exist
  for (let attempt = 1; attempt <= 2 && !next; attempt++) {
    const details = await proposeLine(anthropic, MODEL, line.kind, {
      imageBase64,
      lang,
      globalContext: req.globalContext,
      photoContext: draft.photoContext,
      place:
        draft.placeSource === "owner" && draft.place
          ? { name: withCity(draft.place, req.includeMeta ? draft.city : undefined), source: "owner" }
          : found
            ? { name: found.name, road: found.road, source: found.source }
            : null,
      nearby,
      location,
      avoid,
      others: others.map((l) => `${l.emoji} ${lineName(l)}`),
    });
    const value = { place: details.landmarkName, art: [details.artTitle, details.artArtist].filter(Boolean).join(", "), fact: details.funFact, wiki: details.wikiTitle, recipe: details.foodName, extra: details.extras[0]?.text ?? "" }[line.kind];
    if (!value && !spot) break; // nothing else to propose
    // `found` is also there for its street
    const built = (await buildLines(details, { lang, location, found: found && { ...found, spot } })).find((l) => l.kind === line.kind);
    const taken = built?.kind === "extra" && others.some((l) => l.emoji === built.emoji);
    if (built && !taken && !avoid.some((v) => same(v, lineName(built)))) next = built;
    else if (value) avoid.push(value);
  }
  if (!next) return c.json<LineResponse>({ draft, message: empty ? "Nothing to propose: Claude isn't sure of anything here." : "Nothing else to propose." });

  // Saved edits made in the meantime are kept; if this very line changed, the user's version wins
  const current = unchanged(line, req.id, req.index);
  if (!current) return c.json({ error: CHANGED }, 409);
  const replaced = replaceLine(current.caption, current.lines ?? [], req.index, { ...next, on: line.on, tried: tried.slice(-MAX_TRIED) });
  const result = empty && next.on ? toggleLine(replaced.text, replaced.lines, req.index, true) : replaced;
  return c.json<LineResponse>({ draft: await saveLines(current, req.id, result) });
});
