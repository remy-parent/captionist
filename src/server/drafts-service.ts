// Writes approved drafts to Photos and undoes those writes. Callers check that a session exists.
import { setDescription } from "../core/photos.js";
import type { CommitResponse, CommitResult } from "../shared/types.js";
import { errMsg } from "../shared/errors.js";
import { addToArchive, removeFromArchive } from "./archive.js";
import { currentSession, dtos, type Session } from "./session.js";
import { getDraft, patchDraft } from "./store.js";

function requireSession(): Session {
  const s = currentSession();
  if (!s) throw new Error("No selection loaded.");
  return s;
}

/** Photos is already up to date at this point: a problem with the archive is logged, never reported as a failed write. */
async function archived(change: Promise<void>): Promise<void> {
  await change.catch((err: unknown) => console.error(`The archive wasn't updated: ${errMsg(err)}`));
}

/** Writes every approved, non-empty draft to Photos (only `ids` if given). */
export async function commitApproved(ids?: string[]): Promise<CommitResponse> {
  const s = requireSession();
  const results: CommitResult[] = [];
  for (const p of s.photos) {
    if (ids && !ids.includes(p.id)) continue;
    const draft = getDraft(p.id);
    if (!draft || draft.status !== "approved" || !draft.caption.trim()) continue;
    try {
      // Remember the original description only once (for undo)
      const previous = draft.previousDescription !== undefined ? draft.previousDescription : p.description;
      await setDescription(p.id, draft.caption);
      p.description = draft.caption;
      const writtenAt = new Date().toISOString();
      const firstWrittenAt = draft.previousDescription !== undefined ? (draft.firstWrittenAt ?? draft.writtenAt ?? writtenAt) : writtenAt;
      await patchDraft(p.id, { status: "written", previousDescription: previous, writtenAt, firstWrittenAt });
      await archived(
        addToArchive({ photoId: p.id, filename: p.filename, caption: draft.caption, writtenAt, place: draft.place || undefined, lang: draft.lang }, p.thumbPath),
      );
      results.push({ id: p.id, ok: true });
    } catch (err) {
      results.push({ id: p.id, ok: false, error: errMsg(err) });
    }
  }
  return { results, photos: dtos() };
}

/** Restores the original descriptions, sets the drafts back to "approved" and takes their captions out of the archive. */
export async function undoWritten(ids: string[]): Promise<CommitResponse> {
  const s = requireSession();
  const results: CommitResult[] = [];
  for (const p of s.photos) {
    if (!ids.includes(p.id)) continue;
    const draft = getDraft(p.id);
    if (!draft || draft.status !== "written") continue;
    try {
      const restored = draft.previousDescription ?? null;
      await setDescription(p.id, restored ?? "");
      p.description = restored;
      const since = draft.firstWrittenAt ?? draft.writtenAt;
      await patchDraft(p.id, { status: "approved", previousDescription: undefined, writtenAt: undefined, firstWrittenAt: undefined });
      if (since) await archived(removeFromArchive(p.id, since));
      results.push({ id: p.id, ok: true });
    } catch (err) {
      results.push({ id: p.id, ok: false, error: errMsg(err) });
    }
  }
  return { results, photos: dtos() };
}
