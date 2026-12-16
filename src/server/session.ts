// Session: the Photos selection at the time "Load selection" was clicked.
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { prepareImage } from "../core/images.js";
import { getSelection, type PhotoRef } from "../core/photos.js";
import { mapPool } from "../core/pool.js";
import type { PhotoDto, SelectionProgress } from "../shared/types.js";
import { CONCURRENCY, MAX_PHOTOS } from "./config.js";
import { errMsg } from "../shared/errors.js";
import { getDraft } from "./store.js";

export type SessionPhoto = PhotoRef & { fullPath: string | null; thumbPath: string | null; error?: string };
export type Session = { id: string; dir: string; photos: SessionPhoto[] };

let session: Session | null = null;
let progress: SelectionProgress = { phase: "idle", ready: 0, total: 0 };

/** Polled by the UI while a selection loads. */
export function selectionProgress(): SelectionProgress {
  return progress;
}

export function currentSession(): Session | null {
  return session;
}

export function toDto(p: SessionPhoto, index: number, s: Session): PhotoDto {
  return {
    id: p.id,
    filename: p.filename,
    date: p.date,
    location: p.location,
    description: p.description,
    thumbUrl: p.thumbPath ? `/api/thumb/${s.id}/${index}` : null,
    error: p.error,
    draft: getDraft(p.id),
  };
}

export function dtos(): PhotoDto[] {
  const s = session;
  return s ? s.photos.map((p, i) => toDto(p, i, s)) : [];
}

export async function loadSelection(): Promise<void> {
  progress = { phase: "listing", ready: 0, total: 0 };
  try {
    const refs = await getSelection();
    if (refs.length > MAX_PHOTOS) throw new Error(`${refs.length} photos selected: ${MAX_PHOTOS} maximum at a time.`);
    progress = { phase: "exporting", ready: 0, total: refs.length };
    const previous = session;
    const dir = await mkdtemp(join(tmpdir(), "captionist-"));
    const photos = await mapPool(refs, CONCURRENCY, async (ref, i): Promise<SessionPhoto> => {
      try {
        return { ...ref, ...(await prepareImage(ref, dir, i, true)) };
      } catch (err) {
        return { ...ref, fullPath: null, thumbPath: null, error: errMsg(err) };
      } finally {
        progress = { ...progress, ready: progress.ready + 1 };
      }
    });
    session = { id: Date.now().toString(36), dir, photos };
    if (previous) await rm(previous.dir, { recursive: true, force: true });
  } finally {
    progress = { ...progress, phase: "idle" };
  }
}
