// Drafts persisted in ~/.captionist/drafts.json: the UI can be closed and
// the review resumed later. Nothing is written to Photos here.
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { upgradeDraft } from "../shared/lines.js";
import type { DraftDto } from "../shared/types.js";
import { makePrivate, saveJson } from "./files.js";

const FILE = process.env.CAPTIONIST_DRAFTS ?? join(homedir(), ".captionist", "drafts.json");
/** The app's local data folder (~/.captionist by default): other local files live next to the drafts. */
export const DATA_DIR = dirname(FILE);

let drafts: Record<string, DraftDto> = {};
let queue: Promise<void> = Promise.resolve();

/** Files created by earlier versions could be read by other accounts of this Mac. */
export async function protectData(): Promise<void> {
  // A folder chosen with CAPTIONIST_DRAFTS may hold other things: only its files are changed
  if (!process.env.CAPTIONIST_DRAFTS) await makePrivate(DATA_DIR, 0o700);
  const others = ["profile.json", "style-examples.json", "places.json", "landmarks.json", "archive.json"].map((name) => join(DATA_DIR, name));
  for (const file of [FILE, ...others]) await makePrivate(file, 0o600);
}

export async function loadDrafts(): Promise<void> {
  try {
    const saved = JSON.parse(await readFile(FILE, "utf8")) as Record<string, DraftDto>;
    drafts = Object.fromEntries(Object.entries(saved).map(([id, draft]) => [id, upgradeDraft(draft)]));
  } catch {
    drafts = {};
  }
}

// Serialized writes: concurrent generations don't interleave.
function persist(): Promise<void> {
  const run = queue.then(() => saveJson(FILE, drafts));
  queue = run.catch(() => undefined);
  return run;
}

export function getDraft(id: string): DraftDto | null {
  return drafts[id] ?? null;
}

export function allDrafts(): Readonly<Record<string, DraftDto>> {
  return drafts;
}

export async function patchDraft(id: string, patch: Partial<DraftDto>): Promise<DraftDto> {
  const current: DraftDto = drafts[id] ?? { caption: "", status: "draft", updatedAt: "" };
  const next: DraftDto = { ...current, ...patch, updatedAt: new Date().toISOString() };
  drafts[id] = next;
  await persist();
  return next;
}
