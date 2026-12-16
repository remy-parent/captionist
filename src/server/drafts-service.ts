// Writes approved drafts to Photos and undoes those writes. Callers check that a session exists.
import { setDescription } from "../core/photos.js";
import type { CommitResponse, CommitResult } from "../shared/types.js";
import { errMsg } from "../shared/errors.js";
import { currentSession, dtos, type Session } from "./session.js";
import { getDraft, patchDraft } from "./store.js";

function requireSession(): Session {
  const s = currentSession();
  if (!s) throw new Error("No selection loaded.");
  return s;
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
      await patchDraft(p.id, { status: "written", previousDescription: previous, writtenAt: new Date().toISOString() });
      results.push({ id: p.id, ok: true });
    } catch (err) {
      results.push({ id: p.id, ok: false, error: errMsg(err) });
    }
  }
  return { results, photos: dtos() };
}

/** Restores the original descriptions and sets the drafts back to "approved". */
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
      await patchDraft(p.id, { status: "approved", previousDescription: undefined, writtenAt: undefined });
      results.push({ id: p.id, ok: true });
    } catch (err) {
      results.push({ id: p.id, ok: false, error: errMsg(err) });
    }
  }
  return { results, photos: dtos() };
}
