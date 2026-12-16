// Session: the Photos selection at the time "Load selection" was clicked.
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { prepareImage } from "../core/images.js";
import { getSelection, type PhotoRef } from "../core/photos.js";
import { mapPool } from "../core/pool.js";
import { readPlaces } from "../core/apple-places.js";
import { readPeople } from "../core/people.js";
import { uuidOf } from "../core/photos-db.js";
import type { Place } from "../core/place.js";
import type { PeopleInfo, PhotoDto, SelectionProgress } from "../shared/types.js";
import { CONCURRENCY, MAX_PHOTOS } from "./config.js";
import { errMsg } from "../shared/errors.js";
import { getProfile } from "./profile.js";
import { getDraft } from "./store.js";

/** `place`: the one Photos shows, if it was read. */
export type SessionPhoto = PhotoRef & { people: string[]; place: Place | null; fullPath: string | null; thumbPath: string | null; error?: string };
export type Session = { id: string; dir: string; photos: SessionPhoto[]; people: PeopleInfo };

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
    people: p.people,
    thumbUrl: p.thumbPath ? `/api/thumb/${s.id}/${index}` : null,
    error: p.error,
    draft: getDraft(p.id),
  };
}

export function peopleInfo(): PeopleInfo {
  return session?.people ?? { source: "off", known: [] };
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
    // People's names and places from Photos, only if the owner turned it on (reads the library database)
    let people: PeopleInfo = { source: "off", known: [] };
    let byUuid: Record<string, string[]> = {};
    let places: Record<string, Place> = {};
    if (getProfile().readPhotosPeople) {
      const result = readPeople(refs.map((r) => r.id));
      if (result.ok) {
        people = { source: "photos", known: result.known };
        byUuid = result.byUuid;
      } else {
        people = { source: "error", message: result.message, known: [] };
      }
      const found = readPlaces(refs.map((r) => r.id));
      if (found.ok) places = found.byUuid;
      else people.placesMessage = found.message;
    }
    const previous = session;
    const dir = await mkdtemp(join(tmpdir(), "captionist-"));
    const photos = await mapPool(refs, CONCURRENCY, async (r, i): Promise<SessionPhoto> => {
      const ref = { ...r, people: byUuid[uuidOf(r.id)] ?? [], place: places[uuidOf(r.id)] ?? null };
      try {
        return { ...ref, ...(await prepareImage(ref, dir, i, true)) };
      } catch (err) {
        return { ...ref, fullPath: null, thumbPath: null, error: errMsg(err) };
      } finally {
        progress = { ...progress, ready: progress.ready + 1 };
      }
    });
    session = { id: Date.now().toString(36), dir, photos, people };
    if (previous) await rm(previous.dir, { recursive: true, force: true });
  } finally {
    progress = { ...progress, phase: "idle" };
  }
}
