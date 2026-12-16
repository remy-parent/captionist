import Anthropic from "@anthropic-ai/sdk";
import { readFile } from "node:fs/promises";
import { Hono } from "hono";
import { streamSSE } from "hono/streaming";
import { describeImage, type PersonInPhoto } from "../../core/claude.js";
import { mapPool } from "../../core/pool.js";
import { cleanPlace, normalizeNames, normalizeTones, type GenerateRequest } from "../../shared/types.js";
import { CONCURRENCY, MODEL } from "../config.js";
import { errMsg } from "../../shared/errors.js";
import { examplesFor } from "../examples.js";
import { placeFor } from "../places.js";
import { getProfile } from "../profile.js";
import { currentSession } from "../session.js";
import { getDraft, patchDraft } from "../store.js";

export const generateRoutes = new Hono();

let anthropic: Anthropic | null = null;

// Streaming generation (SSE): each draft is sent as soon as it is ready.
generateRoutes.post("/generate", async (c) => {
  const s = currentSession();
  if (!s) return c.json({ error: "No selection loaded." }, 400);
  if (!process.env.ANTHROPIC_API_KEY) return c.json({ error: "ANTHROPIC_API_KEY is missing: set it before starting the server." }, 400);
  const req = await c.req.json<GenerateRequest>();
  if (!Array.isArray(req.ids)) return c.json({ error: "missing ids" }, 400);
  const generalTones = normalizeTones(req.tones);
  if (generalTones.length === 0) return c.json({ error: "At least one tone is required." }, 400);
  // A photo's own tones win over the general ones; an empty or invalid list falls back to them
  const tonesFor = (id: string) => {
    const own = normalizeTones(req.perPhotoTones?.[id]);
    return own.length > 0 ? own : generalTones;
  };
  // Same for the emoji; anything but a boolean is ignored
  const emojiFor = (id: string) => {
    const own = req.perPhotoEmoji?.[id];
    return typeof own === "boolean" ? own : req.emoji === true;
  };
  // The owner and their relations, matched by name (case-insensitive)
  const profile = getProfile();
  const withRelations = (names: string[]): PersonInPhoto[] =>
    names.map((name) => {
      const key = name.toLowerCase();
      if (profile.me && profile.me.toLowerCase() === key) return { name, me: true };
      const relation = profile.relations.find((r) => r.name.toLowerCase() === key)?.label;
      return relation ? { name, relation } : { name };
    });
  const client = (anthropic ??= new Anthropic());
  const targets = s.photos.filter((p) => req.ids.includes(p.id) && p.fullPath);

  return streamSSE(c, async (stream) => {
    await mapPool(targets, CONCURRENCY, async (p) => {
      try {
        const existing = getDraft(p.id);
        const feedback = req.feedback?.[p.id];
        const photoContext = req.perPhoto?.[p.id];
        const tones = tonesFor(p.id);
        const emoji = emojiFor(p.id);
        // Names edited by the user if sent, otherwise those Photos has
        const people = req.perPhotoPeople && p.id in req.perPhotoPeople ? normalizeNames(req.perPhotoPeople[p.id]) : p.people;
        // The place: typed by the user (now or before) wins; else from GPS, only if metadata is on
        const typed = req.perPhotoPlace && p.id in req.perPhotoPlace ? cleanPlace(req.perPhotoPlace[p.id]) : undefined;
        const ownerPlace = typed ?? (existing?.placeSource === "owner" ? (existing.place ?? "") : undefined);
        const place =
          ownerPlace !== undefined
            ? ownerPlace
              ? { name: ownerPlace, source: "owner" as const }
              : null
            : req.includeMeta && p.location
              ? await placeFor(p.location.lat, p.location.lon, req.lang).then((name) => (name ? { name, source: "gps" as const } : null))
              : null;
        const caption = await describeImage(client, MODEL, {
          imageBase64: (await readFile(p.fullPath as string)).toString("base64"),
          lang: req.lang,
          style: req.style,
          tones,
          emoji,
          examples: examplesFor(req.lang, tones),
          people: withRelations(people),
          place,
          globalContext: req.globalContext,
          photoContext,
          date: req.includeMeta ? p.date : null,
          location: req.includeMeta ? p.location : null,
          previous: feedback && existing ? existing.caption : undefined,
          feedback,
        });
        const draft = await patchDraft(p.id, { caption, generatedCaption: caption, lang: req.lang, status: "draft", photoContext, tones, emoji, people,
          place: place?.name ?? "",
          placeSource: ownerPlace !== undefined ? "owner" : "gps",
        });
        await stream.writeSSE({ event: "draft", data: JSON.stringify({ type: "draft", id: p.id, draft }) });
      } catch (err) {
        await stream.writeSSE({ event: "error", data: JSON.stringify({ type: "error", id: p.id, message: errMsg(err) }) });
      }
    });
    await stream.writeSSE({ event: "done", data: JSON.stringify({ type: "done" }) });
  });
});
