import { Hono } from "hono";
import { settleText } from "../../shared/lines.js";
import { cleanPlace, type DraftDto, type DraftPatch } from "../../shared/types.js";
import { commitApproved, undoWritten } from "../drafts-service.js";
import { countExamples, recordEdit } from "../examples.js";
import { currentSession } from "../session.js";
import { getDraft, patchDraft } from "../store.js";

export const draftRoutes = new Hono();

// Edit / approve / "Skip" a draft. Writes nothing to Photos.
draftRoutes.post("/draft", async (c) => {
  const body = await c.req.json<DraftPatch>();
  const current = getDraft(body.id);
  if (!current) return c.json({ error: "Unknown draft." }, 404);
  const patch: Partial<DraftDto> = {};
  if (typeof body.caption === "string") {
    // The checked lines are part of the text: work out which are still there, and the links of renamed ones
    const { text, lines } = settleText(body.caption, current.lines ?? [], current.lang ?? "fr", current.city);
    patch.caption = text;
    if (lines.length > 0) patch.lines = lines;
    // A place typed in the 📍 line is the owner's: later captions use it instead of GPS
    const place = lines.find((l) => l.kind === "place");
    const before = current.lines?.find((l) => l.kind === "place");
    if (place?.on && (place.text !== before?.text || place.url !== before?.url) && cleanPlace(place.text)) {
      patch.place = cleanPlace(place.text);
      patch.placeSource = "owner";
    }
  }
  if (typeof body.photoContext === "string") patch.photoContext = body.photoContext;
  if (body.status === "draft" || body.status === "approved" || body.status === "skipped") patch.status = body.status;
  // Text edited after writing: it will have to be written to Photos again
  if (patch.caption !== undefined && current.status === "written" && patch.status === undefined) patch.status = "approved";
  const draft = await patchDraft(body.id, patch);
  // A real rewrite of Claude's caption becomes a style example for later generations
  if (patch.caption !== undefined) await recordEdit(body.id, draft);
  return c.json({ draft, examples: countExamples() });
});

// Write to Photos: approved drafts only.
draftRoutes.post("/commit", async (c) => {
  if (!currentSession()) return c.json({ error: "No selection loaded." }, 400);
  const body = await c.req.json<{ ids?: string[] }>().catch(() => ({}) as { ids?: string[] });
  return c.json(await commitApproved(body.ids));
});

// Undo: restores the original description and sets the draft back to "approved".
draftRoutes.post("/undo", async (c) => {
  if (!currentSession()) return c.json({ error: "No selection loaded." }, 400);
  const body = await c.req.json<{ ids: string[] }>();
  return c.json(await undoWritten(body.ids));
});
