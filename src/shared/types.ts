// Types shared between the server (src/server) and the front end (web/src).
// No imports here: this file is compiled by both tsconfigs.

export type Lang = "fr" | "en";
export type Style = "short" | "rich";
export type DraftStatus = "draft" | "approved" | "skipped" | "written";

/** Caption tones, in display order. Several can be blended into one caption. */
export const TONES = ["funny", "tender", "nostalgic", "deadpan", "poetic", "obvious"] as const;
export type Tone = (typeof TONES)[number];
export const TONE_LABELS: Record<Tone, string> = {
  funny: "Funny",
  tender: "Tender",
  nostalgic: "Nostalgic",
  deadpan: "Deadpan",
  poetic: "Poetic",
  obvious: "Obvious",
};
export const DEFAULT_TONES: Tone[] = ["funny"];

/** Obvious is always one short line, whatever the chosen style. */
export function effectiveStyle(style: Style, tones: readonly Tone[]): Style {
  return tones.includes("obvious") ? "short" : style;
}

/** Known tones only, without duplicates, in display order (may be empty). */
export function normalizeTones(value: unknown): Tone[] {
  const list: unknown[] = Array.isArray(value) ? value : [];
  return TONES.filter((t) => list.includes(t));
}

/** A proposal for a line under the caption: "📍 Monaco : https://…". Links are built by the app, never by Claude. */
export type InfoLine = {
  kind: "place" | "art" | "fact" | "wiki" | "recipe" | "extra";
  emoji: string;
  /** Empty when the line is only a link (Wikipedia). No text and no link: an empty line, for the user to fill in. */
  text: string;
  url?: string;
  /** Checked: the line is in the caption text. */
  on: boolean;
  /** Unchecked by the app when the place changed, because the page was about another one. */
  paused?: boolean;
  /** Earlier proposals replaced with "Propose another": Claude avoids them. */
  tried?: string[];
};

export type DraftDto = {
  /** The whole text, checked lines included: written to Photos and copied as is. */
  caption: string;
  /** Lines under the caption, in order: 📍, 🎨, 🧐, 📜 and 🍽️, always there but maybe empty, then the extras. */
  lines?: InfoLine[];
  status: DraftStatus;
  /** Context entered for this photo at generation time. */
  photoContext?: string;
  /** Tones the caption was written with (missing in drafts saved before tones existed = funny). */
  tones?: Tone[];
  /** Whether the caption was asked to end with one emoji (missing in older drafts = off). */
  emoji?: boolean;
  /** Whether the caption may mention the people in the photo (missing = no). */
  names?: boolean;
  /** Whether the caption may say when the photo was taken (missing = no). */
  showDate?: boolean;
  /** Claude's caption as generated, without the lines, before any edit by the user (used to learn from rewrites). */
  generatedCaption?: string;
  /** Language the caption was generated in. */
  lang?: Lang;
  /** Names of the people in the photo the caption was written with (from Photos, edited by the user). */
  people?: string[];
  /** Place the caption was written with, or the one typed in the 📍 line ("" = none). */
  place?: string;
  /** "gps": found from the photo's position (by Photos, or OpenStreetMap). "owner": typed by the user, kept over GPS. */
  placeSource?: "gps" | "owner";
  /** Where the photo was taken: completes the search for a place typed by the user. */
  city?: string;
  /** Description the photo had before we wrote ours (null = none). Used for undo. */
  previousDescription?: string | null;
  writtenAt?: string;
  /** When `previousDescription` was first overwritten: the captions archived since then go with it on undo. */
  firstWrittenAt?: string;
  updatedAt: string;
};

export type PhotoDto = {
  id: string;
  filename: string;
  date: string | null;
  location: { lat: number; lon: number } | null;
  /** Description currently in Photos. */
  description: string | null;
  /** Names Photos.app has for the faces in this photo (People); empty if not read. */
  people: string[];
  thumbUrl: string | null;
  /** Set if the photo export failed (video, original only in iCloud…). */
  error?: string;
  draft: DraftDto | null;
};

/** A caption the user rewrote: Claude's version and theirs. Used as a voice example in later prompts. */
export type StyleExample = {
  photoId: string;
  original: string;
  edited: string;
  tones: Tone[];
  lang: Lang;
  savedAt: string;
};

export type ExamplesResponse = { count: number };

/** Progress of "Load selection": listing the selection, then exporting each photo (export + resize). */
export type SelectionProgress = { phase: "idle" | "listing" | "exporting"; ready: number; total: number };

/** One person the owner described once: "Julie" = "ma sœur". */
export type Relation = { name: string; label: string };

/** Who's who, stored locally in ~/.captionist/profile.json. */
export type Profile = {
  /** Read person names and places from the Photos library database (needs Full Disk Access). Off by default. */
  readPhotosPeople: boolean;
  /** The owner's name in Photos ("Remy"): written as "moi" / "me", only in photos where this name is listed. */
  me: string;
  relations: Relation[];
};

/** Whether names were read from Photos for the current selection, and why not. */
export type PeopleInfo = {
  source: "off" | "photos" | "error";
  message?: string;
  /** Why places couldn't be read from Photos (OpenStreetMap is used instead). */
  placesMessage?: string;
  /** Every named person in the Photos library, for suggestions. */
  known: string[];
};

export type PhotosResponse = { photos: PhotoDto[]; people: PeopleInfo };

/** A place typed by the user: single spaces, trimmed, at most 200 characters. */
export const cleanPlace = (value: unknown): string =>
  typeof value === "string" ? value.replace(/\s+/g, " ").trim().slice(0, 200) : "";

/** Cleans a list of names: trimmed, single spaces, no empties or duplicates (case-insensitive), at most 20. */
export function normalizeNames(value: unknown): string[] {
  const out: string[] = [];
  for (const raw of Array.isArray(value) ? value : []) {
    if (typeof raw !== "string") continue;
    const name = raw.replace(/\s+/g, " ").trim().slice(0, 60);
    if (name && !out.some((n) => n.toLowerCase() === name.toLowerCase())) out.push(name);
  }
  return out.slice(0, 20);
}

export type ConfigResponse = { model: string; hasApiKey: boolean };

export type GenerateRequest = {
  ids: string[];
  globalContext: string;
  includeMeta: boolean;
  style: Style;
  lang: Lang;
  /** General tones, used for every photo without its own entry in perPhotoTones. At least one. */
  tones: Tone[];
  /** General emoji choice: on = exactly one emoji at the end, off or missing = none. */
  emoji?: boolean;
  perPhoto: Record<string, string>;
  /** Tones chosen for one photo on the review screen (key = photo id). */
  perPhotoTones?: Record<string, Tone[]>;
  /** Emoji choice for one photo, made on the review screen (key = photo id). Wins over the general one. */
  perPhotoEmoji?: Record<string, boolean>;
  /** Whether the caption may mention people (key = photo id). Default: the choice in the draft, else no. */
  perPhotoNames?: Record<string, boolean>;
  /** Whether the caption may say when the photo was taken (key = photo id). Default: the choice in the draft, else no. */
  perPhotoShowDate?: Record<string, boolean>;
  /** Photos that already have a draft: rewrite the caption and keep the lines under it. */
  onlyCaption?: boolean;
  /** Names of the people in each photo, as edited by the user (key = photo id). Default: names from Photos. */
  perPhotoPeople?: Record<string, string[]>;
  /** User feedback for regeneration (key = photo id). */
  feedback?: Record<string, string>;
};

export type GenerateEvent =
  | { type: "draft"; id: string; draft: DraftDto }
  | { type: "error"; id: string; message: string }
  | { type: "done" };

export type DraftPatch = {
  id: string;
  caption?: string;
  status?: DraftStatus;
  photoContext?: string;
};

/** "Propose another" for one line of a draft, or a first proposal if it is empty. */
export type RefreshLineRequest = { id: string; index: number; includeMeta: boolean; globalContext: string };
/** The user's own name for one line. An empty place goes back to the one proposed for the photo. */
export type EditLineRequest = { id: string; index: number; text: string; includeMeta: boolean };
/** `message`: what couldn't be done, for the user. */
export type LineResponse = { draft: DraftDto; message?: string };

export type CommitResult = { id: string; ok: boolean; error?: string };
export type CommitResponse = { results: CommitResult[]; photos: PhotoDto[] };

/** A caption written to Photos, as kept in archive.json. A photo written twice has two entries. */
export type ArchiveEntry = {
  id: string;
  photoId: string;
  /** Empty for captions written before the archive existed. */
  filename: string;
  caption: string;
  writtenAt: string;
  place?: string;
  lang?: Lang;
  /** Whether a small copy of the photo was kept. */
  thumb: boolean;
  /** Photos was asked for a missing one and couldn't give it. */
  thumbTried?: boolean;
};

export type ArchiveEntryDto = Omit<ArchiveEntry, "thumb" | "thumbTried"> & { thumbUrl: string | null };

/** One page of the archive, newest first; `total` counts every entry. */
export type ArchiveResponse = { entries: ArchiveEntryDto[]; total: number };
