// History of the captions written to Photos: archive.json next to the drafts, and a small copy of each photo in
// archive/thumbs (the session's own thumbnails are temporary). It never leaves this Mac.
import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { smallThumb } from "../core/images.js";
import { errMsg } from "../shared/errors.js";
import type { ArchiveEntry, ArchiveEntryDto, ArchiveResponse } from "../shared/types.js";
import { saveJson } from "./files.js";
import { allDrafts, DATA_DIR } from "./store.js";

const FILE = join(DATA_DIR, "archive.json");
const THUMBS = join(DATA_DIR, "archive", "thumbs");
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** In the order they were written to Photos. */
let entries: ArchiveEntry[] = [];
/** Set when the file can't be read nor put aside: it must not be overwritten. */
let unusable = false;
let queue: Promise<void> = Promise.resolve();

const thumbFile = (id: string): string => join(THUMBS, `${id}.jpg`);

/** Through a temporary file: an interrupted write never damages the archive. */
async function save(next: ArchiveEntry[]): Promise<void> {
  if (unusable) throw new Error(`${FILE} can't be read`);
  await saveJson(`${FILE}.tmp`, next);
  await rename(`${FILE}.tmp`, FILE);
  entries = next;
}

/** Changes are made one after the other, each from the result of the one before. */
function change(work: () => Promise<void>): Promise<void> {
  const run = queue.then(work);
  queue = run.catch(() => undefined);
  return run;
}

function isEntry(value: unknown): value is ArchiveEntry {
  const e = value as Partial<ArchiveEntry> | null;
  return typeof e?.id === "string" && UUID.test(e.id) && typeof e.photoId === "string" && typeof e.caption === "string" && typeof e.writtenAt === "string";
}

/** Captions written before the archive existed; their thumbnails are gone (see archive-thumbs.ts). */
function fromDrafts(): ArchiveEntry[] {
  return Object.entries(allDrafts())
    .flatMap(([photoId, d]) =>
      d.status === "written" && d.writtenAt
        ? [{ id: randomUUID(), photoId, filename: "", caption: d.caption, writtenAt: d.writtenAt, place: d.place || undefined, lang: d.lang, thumb: false }]
        : [],
    )
    .sort((a, b) => a.writtenAt.localeCompare(b.writtenAt));
}

/** Call it after `loadDrafts`. Never throws: without its archive, the app still works. */
export async function loadArchive(): Promise<void> {
  let text: string | null = null;
  try {
    text = await readFile(FILE, "utf8");
    const saved = JSON.parse(text) as unknown;
    if (!Array.isArray(saved) || !saved.every(isEntry)) throw new Error("not a list of captions");
    entries = saved;
    return;
  } catch (err) {
    const missing = text === null && (err as NodeJS.ErrnoException).code === "ENOENT";
    try {
      if (!missing) {
        const aside = join(DATA_DIR, `archive.corrupt-${Date.now()}.json`);
        await rename(FILE, aside);
        console.warn(`The archive can't be read (${errMsg(err)}). It was kept as ${aside}, and a new one is started.`);
      }
      // Saved even when empty: the drafts are only copied once
      await save(missing ? fromDrafts() : []);
    } catch (failure) {
      if (!missing) unusable = true;
      console.error(`The archive can't be used: ${errMsg(failure)}`);
    }
  }
}

async function saveThumb(id: string, image: Buffer): Promise<void> {
  await mkdir(THUMBS, { recursive: true, mode: 0o700 });
  await writeFile(thumbFile(id), image, { mode: 0o600 });
}

/** Adds a caption that was just written to Photos. `thumbPath`: the session's thumbnail. */
export function addToArchive(entry: Omit<ArchiveEntry, "id" | "thumb">, thumbPath: string | null): Promise<void> {
  return change(async () => {
    const id = randomUUID();
    let thumb = false;
    if (thumbPath) {
      try {
        await saveThumb(id, await smallThumb(thumbPath));
        thumb = true;
      } catch (err) {
        console.error(`No archive thumbnail for ${entry.filename}: ${errMsg(err)}`);
      }
    }
    try {
      await save([...entries, { id, ...entry, thumb }]);
    } catch (err) {
      await rm(thumbFile(id), { force: true });
      throw err;
    }
  });
}

/** Removes the captions of a photo written from `since` on: Photos has its original one back. */
export function removeFromArchive(photoId: string, since: string): Promise<void> {
  return change(async () => {
    const gone = entries.filter((e) => e.photoId === photoId && e.writtenAt >= since);
    if (gone.length === 0) return;
    await save(entries.filter((e) => !gone.includes(e)));
    for (const e of gone) await rm(thumbFile(e.id), { force: true });
  });
}

/** Captions from before the archive existed, whose photo wasn't asked for yet. Newest first: they are seen first. */
export const entriesWithoutThumb = (): ArchiveEntry[] => entries.filter((e) => !e.thumb && !e.thumbTried && !e.filename).reverse();

/** Does nothing if the entry was removed in the meantime. */
export function setThumb(id: string, image: Buffer): Promise<void> {
  return change(async () => {
    if (!entries.some((e) => e.id === id)) return;
    await saveThumb(id, image);
    await save(entries.map((e) => (e.id === id ? { ...e, thumb: true } : e)));
  });
}

export function markThumbsTried(ids: string[]): Promise<void> {
  return change(() => (ids.length > 0 ? save(entries.map((e) => (ids.includes(e.id) ? { ...e, thumbTried: true } : e))) : Promise.resolve()));
}

const toDto = ({ thumb, thumbTried: _, ...entry }: ArchiveEntry): ArchiveEntryDto => ({ ...entry, thumbUrl: thumb ? `/api/archive/thumb/${entry.id}` : null });

/** Newest first. */
export function archivePage(offset: number, limit: number): ArchiveResponse {
  const newest = [...entries].reverse().sort((a, b) => b.writtenAt.localeCompare(a.writtenAt));
  return { entries: newest.slice(offset, offset + limit).map(toDto), total: entries.length };
}

/** The JPEG, or null if there is none. Only the shape of an id is accepted: it can't name another file. */
export async function archiveThumb(id: string): Promise<Buffer | null> {
  return UUID.test(id) ? readFile(thumbFile(id)).catch(() => null) : null;
}
