// Drafts persisted in ~/.captionist/drafts.json: the UI can be closed and
// the review resumed later. Nothing is written to Photos here.
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { upgradeDraft } from "../shared/lines.js";
import type { DraftDto } from "../shared/types.js";

const FILE = process.env.CAPTIONIST_DRAFTS ?? join(homedir(), ".captionist", "drafts.json");
/** The app's local data folder (~/.captionist by default): other local files live next to the drafts. */
export const DATA_DIR = dirname(FILE);

let drafts: Record<string, DraftDto> = {};
let queue: Promise<void> = Promise.resolve();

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
  const run = queue.then(async () => {
    await mkdir(dirname(FILE), { recursive: true });
    await writeFile(FILE, JSON.stringify(drafts, null, 2));
  });
  queue = run.catch(() => undefined);
  return run;
}

export function getDraft(id: string): DraftDto | null {
  return drafts[id] ?? null;
}

export async function patchDraft(id: string, patch: Partial<DraftDto>): Promise<DraftDto> {
  const current: DraftDto = drafts[id] ?? { caption: "", status: "draft", updatedAt: "" };
  const next: DraftDto = { ...current, ...patch, updatedAt: new Date().toISOString() };
  drafts[id] = next;
  await persist();
  return next;
}
