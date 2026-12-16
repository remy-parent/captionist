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

export type DraftDto = {
  caption: string;
  status: DraftStatus;
  /** Context entered for this photo at generation time. */
  photoContext?: string;
  /** Tones the caption was written with (missing in drafts saved before tones existed = funny). */
  tones?: Tone[];
  /** Claude's caption as generated, before any edit by the user (used to learn from rewrites). */
  generatedCaption?: string;
  /** Language the caption was generated in. */
  lang?: Lang;
  /** Description the photo had before we wrote ours (null = none). Used for undo. */
  previousDescription?: string | null;
  writtenAt?: string;
  updatedAt: string;
};

export type PhotoDto = {
  id: string;
  filename: string;
  date: string | null;
  location: { lat: number; lon: number } | null;
  /** Description currently in Photos. */
  description: string | null;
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

export type ConfigResponse = { model: string; hasApiKey: boolean };

export type GenerateRequest = {
  ids: string[];
  globalContext: string;
  includeMeta: boolean;
  style: Style;
  lang: Lang;
  /** General tones, used for every photo without its own entry in perPhotoTones. At least one. */
  tones: Tone[];
  perPhoto: Record<string, string>;
  /** Tones chosen for one photo on the review screen (key = photo id). */
  perPhotoTones?: Record<string, Tone[]>;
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

export type CommitResult = { id: string; ok: boolean; error?: string };
export type CommitResponse = { results: CommitResult[]; photos: PhotoDto[] };
