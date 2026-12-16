// Style examples: captions the user rewrote on the review screen, kept in
// ~/.captionist/style-examples.json (next to the drafts) and sent with later prompts
// so Claude imitates the user's voice. The 10 most recent are kept.
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { captionOnly } from "../shared/lines.js";
import { DEFAULT_TONES, type DraftDto, type Lang, type StyleExample, type Tone } from "../shared/types.js";
import { DATA_DIR } from "./store.js";

const FILE = join(DATA_DIR, "style-examples.json");
const MAX_KEPT = 10;
/** Examples sent with one generation: fewer means less copying and a shorter prompt. */
const MAX_IN_PROMPT = 5;

let examples: StyleExample[] = [];
let queue: Promise<void> = Promise.resolve();

export async function loadExamples(): Promise<void> {
  try {
    const parsed: unknown = JSON.parse(await readFile(FILE, "utf8"));
    examples = Array.isArray(parsed) ? (parsed as StyleExample[]) : [];
  } catch {
    examples = [];
  }
}

function persist(): Promise<void> {
  const run = queue.then(async () => {
    await mkdir(DATA_DIR, { recursive: true });
    await writeFile(FILE, JSON.stringify(examples, null, 2));
  });
  queue = run.catch(() => undefined);
  return run;
}

export function countExamples(): number {
  return examples.length;
}

/** Same text once spaces, punctuation and case are ignored: not a real rewrite. Emoji still count. */
export function sameText(a: string, b: string): boolean {
  const norm = (s: string) => s.normalize("NFC").toLowerCase().replace(/[\p{P}\s]/gu, "");
  return norm(a) === norm(b);
}

/**
 * Called after the user saved a caption. Keeps one example per generated caption: a second edit
 * updates it, going back to Claude's text removes it. Drafts from before this feature have no
 * generatedCaption and are ignored.
 */
export async function recordEdit(photoId: string, draft: DraftDto): Promise<void> {
  const original = draft.generatedCaption;
  if (!original || !draft.lang) return;
  // The lines under the caption aren't the user's style
  const edited = captionOnly(draft.caption, draft.lines);
  const index = examples.findIndex((e) => e.photoId === photoId && e.original === original);
  const existing = index >= 0 ? examples.splice(index, 1)[0] : undefined;
  if (!sameText(edited, original)) {
    examples.push({
      photoId,
      original,
      edited,
      tones: draft.tones?.length ? draft.tones : DEFAULT_TONES,
      lang: draft.lang,
      savedAt: new Date().toISOString(),
    });
    examples = examples.slice(-MAX_KEPT);
  } else if (!existing) {
    return; // nothing changed
  }
  await persist();
}

export async function clearExamples(): Promise<void> {
  examples = [];
  await persist();
}

/**
 * Examples for one photo: same language only, those sharing the photo's tones first
 * (exact same tones, then most tones in common), then the most recent.
 */
export function examplesFor(lang: Lang, tones: Tone[]): StyleExample[] {
  const score = (e: StyleExample) => {
    const common = e.tones.filter((t) => tones.includes(t)).length;
    const exact = common === tones.length && e.tones.length === tones.length;
    return (exact ? 100 : 0) + common;
  };
  return examples
    .filter((e) => e.lang === lang)
    .map((e, order) => ({ e, order }))
    .sort((a, b) => score(b.e) - score(a.e) || b.order - a.order)
    .slice(0, MAX_IN_PROMPT)
    .map(({ e }) => e);
}
