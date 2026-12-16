import Anthropic from "@anthropic-ai/sdk";
import { readFile } from "node:fs/promises";
import { Hono } from "hono";
import { proposeLine } from "../../core/claude.js";
import { replaceLine } from "../../shared/lines.js";
import type { InfoLine, RefreshLineRequest } from "../../shared/types.js";
import { MODEL } from "../config.js";
import { buildLines, lineValue, sameWords } from "../lines.js";
import { placeFor } from "../places.js";
import { currentSession } from "../session.js";
import { getDraft, patchDraft } from "../store.js";

export const lineRoutes = new Hono();

const MAX_TRIED = 20;
let anthropic: Anthropic | null = null;

/** "Cascade du château" and "Cascade du château, Nice" are the same place. */
const samePlace = (a: string, b: string) => sameWords(a, b) || sameWords(a.split(",")[0] ?? "", b.split(",")[0] ?? "");

// Another proposal for one line. The caption, the other lines and the checkbox don't change.
lineRoutes.post("/line", async (c) => {
  const req = await c.req.json<RefreshLineRequest>();
  const photo = currentSession()?.photos.find((p) => p.id === req.id);
  const draft = getDraft(req.id);
  const line = draft?.lines?.[req.index];
  if (!photo?.fullPath || !draft || !line) return c.json({ error: "Unknown line." }, 404);
  if (!process.env.ANTHROPIC_API_KEY) return c.json({ error: "ANTHROPIC_API_KEY is missing: set it before starting the server." }, 400);

  const lang = draft.lang ?? "fr";
  const found = req.includeMeta && photo.location ? await placeFor(photo.location.lat, photo.location.lon, lang) : null;
  const tried = [...(line.tried ?? []), lineValue(line)].filter(Boolean);
  const avoid = [...tried];
  const same = line.kind === "place" ? samePlace : sameWords;
  const others = (draft.lines ?? []).filter((l) => l !== line);
  const imageBase64 = (await readFile(photo.fullPath)).toString("base64");
  anthropic ??= new Anthropic();

  let next: InfoLine | null = null;
  // One retry: the answer may repeat an earlier one, or its Wikipedia page may not exist
  for (let attempt = 1; attempt <= 2 && !next; attempt++) {
    const details = await proposeLine(anthropic, MODEL, line.kind, {
      imageBase64,
      lang,
      globalContext: req.globalContext,
      photoContext: draft.photoContext,
      place:
        draft.placeSource === "owner" && draft.place
          ? { name: draft.place, source: "owner" }
          : found
            ? { name: found.name, road: found.road, source: "gps" }
            : null,
      location: req.includeMeta ? photo.location : null,
      avoid,
      others: others.map((l) => `${l.emoji} ${lineValue(l)}`),
    });
    const value = { place: details.landmarkName, fact: details.funFact, wiki: details.wikiTitle, recipe: details.foodName, extra: details.extras[0]?.text ?? "" }[line.kind];
    if (!value) break; // nothing else to propose
    // `found` only for its street: without a landmark there is nothing new to show
    const built = (await buildLines(details, { lang, found: found && { ...found, spot: "" } })).find((l) => l.kind === line.kind);
    const taken = built?.kind === "extra" && others.some((l) => l.emoji === built.emoji);
    if (built && !taken && !avoid.some((v) => same(v, lineValue(built)))) next = built;
    else avoid.push(value);
  }
  if (!next) return c.json({ draft, found: false });

  // Saved edits made in the meantime are kept; if this very line changed, the user's version wins
  const current = getDraft(req.id);
  if (!current || JSON.stringify(current.lines?.[req.index]) !== JSON.stringify(line)) {
    return c.json({ error: "This line changed in the meantime." }, 409);
  }
  const { text, lines } = replaceLine(current.caption, current.lines ?? [], req.index, { ...next, on: line.on, tried: tried.slice(-MAX_TRIED) });
  return c.json({
    found: true,
    draft: await patchDraft(req.id, {
      caption: text,
      lines,
      // No longer the place the owner typed
      ...(line.kind === "place" ? { place: "", placeSource: "gps" as const } : {}),
      // Already in Photos: to be written again if its text changed
      ...(current.status === "written" && text !== current.caption ? { status: "approved" as const } : {}),
    }),
  });
});
