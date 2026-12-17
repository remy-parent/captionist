// The optional lines under a caption, kept in step with the text of the caption box. The text is what gets
// written and copied, as is; the lines only remember the proposals and whether each one is in the text.
// Used by the server and the review screen, so that both always agree. No Node imports.
import type { InfoLine, Lang } from "./types.js";

/** Also encodes the characters that can cut a link short in plain text. */
export const encodeQuery = (s: string): string =>
  encodeURIComponent(s).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
/** Always a search by name: a photo's position never goes into a link. */
export const mapsUrl = (name: string): string => `https://www.google.com/maps/search/?api=1&query=${encodeQuery(name)}`;
/** Lower case, no accents or punctuation, single spaces. */
export const normWords = (s: string): string =>
  (s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).join(" ");
/** "Parc de la Torse" → "Parc de la Torse, Aix-en-Provence", unless the user already gave a town. */
export const withCity = (name: string, city?: string): string =>
  !city || name.includes(",") || ` ${normWords(name)} `.includes(` ${normWords(city)} `) ? name : `${name}, ${city}`;
export const recipeUrl = (food: string, lang: Lang): string =>
  `https://www.google.com/search?q=${encodeQuery(lang === "en" ? `${food} recipe` : `recette ${food}`)}`;

/** The lines every draft has, in order, even when there is nothing to say: the user can fill them in. */
const STANDARD = [
  { kind: "place", emoji: "📍" },
  { kind: "art", emoji: "🎨" },
  { kind: "fact", emoji: "🧐" },
  { kind: "wiki", emoji: "📜" },
  { kind: "recipe", emoji: "🍽️" },
] as const;

/** Nothing proposed or typed yet: shown with a placeholder, never checked, never in the text. */
export const isEmptyLine = (l: InfoLine): boolean => !l.text && !l.url;

/** The standard lines, empty where there is none, then the extras. The same array if nothing is missing. */
export function standardLines(before: InfoLine[] = []): InfoLine[] {
  // 🎨 could be an extra before it became a standard line
  const old = before.some((l) => l.kind === "art") ? undefined : before.find((l) => l.kind === "extra" && l.emoji === "🎨");
  const lines = old ? before.map((l): InfoLine => (l === old ? { ...l, kind: "art" } : l)) : before;
  const standard = STANDARD.map(({ kind, emoji }): InfoLine => lines.find((l) => l.kind === kind) ?? { kind, emoji, text: "", on: false });
  const all = [...standard, ...lines.filter((l) => !standard.includes(l))];
  return all.length === lines.length && all.every((l, i) => l === lines[i]) ? lines : all;
}

const body = (l: Pick<InfoLine, "text" | "url">): string => [l.text, l.url].filter(Boolean).join(" : ");
export const formatLine = (l: InfoLine): string => `${l.emoji} ${body(l)}`;

/** The caption followed by its checked lines. */
export const composeText = (caption: string, lines: InfoLine[]): string =>
  [caption, ...lines.filter((l) => l.on).map(formatLine)].join("\n");

const BUILT_IN = STANDARD.map((l) => l.emoji);

/** What follows `emoji` at the start of a row; null if the row starts with something else. */
function afterEmoji(row: string, emoji: string): string | null {
  // With or without the invisible "show as emoji" character (U+FE0F), which some keyboards leave out
  const start = [emoji, emoji.replace(/\uFE0F/g, "")].find((e) => row.trimStart().startsWith(e));
  if (start === undefined) return null;
  const rest = row.trim().slice(start.length).replace(/^\uFE0F/, "");
  return /^[\u200D\u{1F3FB}-\u{1F3FF}]/u.test(rest) ? null : rest.trim(); // part of a longer emoji
}

/** "Nice : https://…" → name and link. */
function parseBody(rest: string): { text: string; url?: string } {
  const m = /^(.*?)[\s:]*(https?:\/\/\S+)$/.exec(rest);
  return m ? { text: m[1] ?? "", url: m[2] } : { text: rest.replace(/[\s:]+$/, "") };
}

/** For each row of the text, the index of the line it shows (undefined: the user's own text). */
function matchRows(rows: string[], lines: InfoLine[]): (number | undefined)[] {
  const found: (number | undefined)[] = rows.map(() => undefined);
  const taken = new Set<number>();
  const pass = (test: (row: string, line: InfoLine, r: number) => boolean) =>
    rows.forEach((row, r) => {
      if (found[r] !== undefined) return;
      const i = lines.findIndex((line, j) => !taken.has(j) && test(row, line, r));
      if (i < 0) return;
      found[r] = i;
      taken.add(i);
    });
  pass((row, line) => !isEmptyLine(line) && row.trim() === formatLine(line).trim());
  // Edited or typed by the user: recognized by its emoji. The first row is the caption, which may itself start with
  // the emoji of an extra or of an empty line, or be a single emoji.
  pass((row, line, r) => {
    const rest = afterEmoji(row, line.emoji);
    if (rest === null) return false;
    if (r > 0) return rest !== "" || line.kind !== "extra";
    return rest !== "" && line.kind !== "extra" && (line.kind === "place" || !isEmptyLine(line));
  });
  return found;
}

/** The rows of the text that are lines (`true`), or the caption and the user's own text (`false`). */
function rowsOf(text: string, lines: InfoLine[], areLines: boolean): string[] {
  const rows = text.split("\n");
  const found = matchRows(rows, lines);
  return rows.filter((row, r) => (found[r] !== undefined || (r > 0 && BUILT_IN.some((e) => afterEmoji(row, e) !== null))) === areLines);
}

/** The text without its lines: what Claude learns from and rewrites. */
export const captionOnly = (text: string, lines: InfoLine[] = []): string => rowsOf(text, lines, false).join("\n").trim();

/** Another caption above the same lines, as they are in the text. */
export const replaceCaption = (text: string, lines: InfoLine[], caption: string): string => [caption, ...rowsOf(text, lines, true)].join("\n");

/**
 * The text as the review card shows it: the user's own rows (edited in the caption box), and the rows of the checked
 * lines (shown under it). `at`: how many of the user's rows come before that line.
 */
export function splitText(text: string, lines: InfoLine[] = []): { own: string[]; shown: { index: number; row: string; at: number }[] } {
  const rows = text.split("\n");
  const found = matchRows(rows, lines);
  const own: string[] = [];
  const shown: { index: number; row: string; at: number }[] = [];
  rows.forEach((row, r) => {
    const index = found[r];
    if (index !== undefined && lines[index]?.on) shown.push({ index, row, at: own.length });
    else own.push(row);
  });
  return { own, shown };
}

/**
 * The whole text again after the user edited their own rows (`typed`): each line stays where it was between them, the
 * last ones at the end. A line typed by hand ("📍 name") takes the place of the one already there.
 */
export function joinText(text: string, lines: InfoLine[], typed: string): string {
  const { own, shown } = splitText(text, lines);
  if (typed === own.join("\n")) return text;
  const next = typed ? typed.split("\n") : [];
  let same = 0; // unchanged rows at the start, then at the end
  while (same < Math.min(own.length, next.length) && own[same] === next[same]) same++;
  let tail = 0;
  while (tail < Math.min(own.length, next.length) - same && own.at(-1 - tail) === next.at(-1 - tail)) tail++;

  const kept = shown.filter(({ index }) => {
    const line = lines[index];
    if (!line) return true;
    const r = next.findIndex((row, i) => i > 0 && !own.includes(row) && afterEmoji(row, line.emoji));
    if (r < 0) return true;
    // Its link, not shown while typing, is kept so that it gets rebuilt for the new name
    if (line.url && (line.kind === "place" || line.kind === "recipe") && !/https?:\/\//.test(next[r] ?? "")) next[r] += ` : ${line.url}`;
    return false;
  });
  const out: string[] = [];
  let used = 0;
  for (const { row, at } of kept) {
    const to = at >= own.length - tail ? next.length - (own.length - at) : at <= same ? at : next.length - tail;
    while (used < to) out.push(next[used++] ?? "");
    out.push(row);
  }
  return [...out, ...next.slice(used)].join("\n");
}

export type TextAndLines = { text: string; lines: InfoLine[] };

/** The link for a name typed by the user. `city`: where the photo was taken. */
export const linkFor = (line: InfoLine, text: string, lang: Lang, city?: string): string | undefined =>
  line.kind === "place" ? mapsUrl(withCity(text, city)) : line.kind === "recipe" ? recipeUrl(text, lang) : undefined;

/**
 * After the user edited the text: a line no longer there is unchecked, an edited one keeps the user's version.
 * A renamed place or dish gets a new link, unless the user removed or replaced the link; a renamed artwork loses its
 * link until the server finds the new one. A typed "📍 name" fills the
 * empty line. An emoji left without its text is removed. Everything else in the text is left as is.
 */
export function settleText(text: string, before: InfoLine[], lang: Lang, city?: string): TextAndLines {
  const lines = standardLines(before);
  const rows = text.split("\n");
  const bare = new Set<number>();
  const found = matchRows(rows, lines);
  const next = lines.map((line): InfoLine => ({ ...line, on: false }));
  rows.forEach((row, r) => {
    const i = found[r];
    const old = i === undefined ? undefined : lines[i];
    if (i === undefined || !old) return;
    if (row.trim() === formatLine(old).trim()) {
      next[i] = { ...old, on: true };
      return;
    }
    const rest = afterEmoji(row, old.emoji) ?? "";
    if (!rest) {
      bare.add(r);
      return;
    }
    const typed = parseBody(rest);
    const retyped = !old.on && !typed.url && Boolean(old.url);
    let url = typed.url;
    if (typed.text === old.text) {
      if (retyped) url = old.url;
    } else if (typed.text && (retyped || (isEmptyLine(old) && !typed.url) || (old.url && typed.url === old.url))) {
      url = old.kind === "art" ? undefined : (linkFor(old, typed.text, lang, city) ?? typed.url);
    }
    const edited = { ...old, text: typed.text, url, on: true };
    if (url !== typed.url) rows[r] = formatLine(edited);
    // Not our format: kept word for word
    next[i] = url === typed.url && body(edited) !== rest ? { ...edited, text: rest, url: undefined } : edited;
  });
  return { text: rows.filter((_, r) => !bare.has(r)).join("\n"), lines: next };
}

/** Checks (adds at its place) or unchecks (removes) one line. An empty line can't be checked. */
export function toggleLine(text: string, lines: InfoLine[], index: number, on: boolean): TextAndLines {
  const line = lines[index];
  if (!line || (on && isEmptyLine(line))) return { text, lines };
  const rows = text.split("\n");
  const found = matchRows(rows, lines);
  const at = found.indexOf(index);
  if (!on && at >= 0) rows.splice(at, 1);
  if (on && at < 0) {
    const previous = found.reduce<number>((last, i, r) => (i !== undefined && i < index ? r : last), -1);
    const following = found.findIndex((i) => i !== undefined && i > index);
    if (previous >= 0) rows.splice(previous + 1, 0, formatLine(line));
    else if (following >= 0) rows.splice(following, 0, formatLine(line));
    else {
      while (rows.length > 1 && !rows.at(-1)?.trim()) rows.pop();
      rows.push(formatLine(line));
    }
  }
  return { text: rows.join("\n"), lines: lines.map((l, i) => (i === index ? { ...l, on } : l)) };
}

/** Replaces one line by another proposal; the rest of the text doesn't change. */
export function replaceLine(text: string, lines: InfoLine[], index: number, line: InfoLine): TextAndLines {
  const rows = text.split("\n");
  const at = matchRows(rows, lines).indexOf(index);
  if (at >= 0) rows[at] = formatLine(line);
  return { text: rows.join("\n"), lines: lines.map((l, i) => (i === index ? line : l)) };
}

/**
 * The lines the user typed or renamed in the text and that only the server can link: 📍 (its Wikipedia page is checked
 * again), 🎨 and 📜. Not a place with the user's own link.
 */
export function linesToCheck(before: InfoLine[], after: InfoLine[]): { index: number; text: string }[] {
  return after.flatMap((l, index) => {
    const toLink = l.kind === "place" ? l.url?.startsWith(mapsUrl("")) : (l.kind === "art" || l.kind === "wiki") && !l.url;
    const changed = l.text !== before.find((b) => b.kind === l.kind)?.text;
    return l.on && l.text && toLink && changed ? [{ index, text: l.text }] : [];
  });
}

/** The title of a Wikipedia page, from its address. */
export function wikiTitle(url: string | undefined): string {
  try {
    return decodeURIComponent(url?.split("/wiki/")[1]?.split(/[?#]/)[0] ?? "").replace(/_/g, " ");
  } catch {
    return "";
  }
}

/** What a line says, in words: shown and edited on the review screen, and sent to Claude to avoid repeats. */
export const lineName = (line: InfoLine): string => line.text || wikiTitle(line.url);

/**
 * Drafts saved by earlier versions. Lines stored beside the caption (no `kind`): puts the checked ones into the text.
 * Lines missing: adds the empty ones.
 */
export function upgradeDraft<D extends { caption: string; lines?: InfoLine[] }>(draft: D): D {
  if (!draft.lines?.some((l) => !l.kind)) {
    const lines = standardLines(draft.lines);
    return lines === draft.lines ? draft : { ...draft, lines };
  }
  const kinds: Record<string, InfoLine["kind"]> = { "📍": "place", "🧐": "fact", "📜": "wiki", "🍽️": "recipe" };
  const lines = draft.lines.map((l): InfoLine => {
    const kind = kinds[l.emoji] ?? "extra";
    // Some of these links had the photo's position
    return { ...l, kind, url: kind === "place" && /query=-?[\d.]+%2C-?[\d.]+$/.test(l.url ?? "") ? mapsUrl(l.text) : l.url };
  });
  return { ...draft, caption: composeText(draft.caption, lines), lines: standardLines(lines) };
}
