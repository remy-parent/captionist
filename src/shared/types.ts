// Types shared between the server (src/server) and the front end (web/src).
// No imports here: this file is compiled by both tsconfigs.

export type Lang = "fr" | "en";
export type Style = "short" | "rich";
export type DraftStatus = "draft" | "approved" | "skipped" | "written";

export type DraftDto = {
  caption: string;
  status: DraftStatus;
  /** Context entered for this photo at generation time. */
  photoContext?: string;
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

export type ConfigResponse = { model: string; hasApiKey: boolean };

export type GenerateRequest = {
  ids: string[];
  globalContext: string;
  includeMeta: boolean;
  style: Style;
  lang: Lang;
  perPhoto: Record<string, string>;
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
