import Anthropic from "@anthropic-ai/sdk";
import { readFile } from "node:fs/promises";
import { Hono } from "hono";
import { streamSSE } from "hono/streaming";
import { describeImage, type PersonInPhoto } from "../../core/claude.js";
import { mapPool } from "../../core/pool.js";
import { captionOnly, composeText, replaceCaption, standardLines, withCity } from "../../shared/lines.js";
import { normalizeNames, normalizeTones, type GenerateRequest } from "../../shared/types.js";
import { CONCURRENCY, MODEL } from "../config.js";
import { errMsg } from "../../shared/errors.js";
import { examplesFor } from "../examples.js";
import { buildLines } from "../lines.js";
import { findNearby } from "../nearby.js";
import { findPlace } from "../places.js";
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
        const names = req.perPhotoNames?.[p.id] ?? existing?.names ?? false;
        const showDate = req.perPhotoShowDate?.[p.id] ?? existing?.showDate ?? false;
        const onlyCaption = req.onlyCaption === true && existing !== undefined && existing !== null;
        // The lines that stay are in the draft's language
        const lang = (onlyCaption && existing.lang) || req.lang;
        // Names edited by the user if sent, otherwise those Photos has
        const people = req.perPhotoPeople && p.id in req.perPhotoPeople ? normalizeNames(req.perPhotoPeople[p.id]) : p.people;
        // The place: typed by the user in the 📍 line wins; else Photos' or GPS, only if metadata is on
        const ownerPlace = existing?.placeSource === "owner" ? existing.place : undefined;
        const found = !ownerPlace && req.includeMeta ? await findPlace(p, lang) : null;
        const nearby = !ownerPlace && req.includeMeta ? await findNearby(p, lang) : [];
        // The photo's city completes it, only if metadata is on
        const ownerCity = ownerPlace && req.includeMeta ? existing?.city : undefined;
        const place = ownerPlace
          ? { name: withCity(ownerPlace, ownerCity), source: "owner" as const }
          : found
            ? { name: found.name, road: found.road, source: found.source }
            : null;
        const { caption, details } = await describeImage(client, MODEL, {
          imageBase64: (await readFile(p.fullPath as string)).toString("base64"),
          lang,
          style: req.style,
          tones,
          emoji,
          withDetails: !onlyCaption,
          examples: examplesFor(lang, tones),
          people: withRelations(people),
          names,
          place,
          nearby,
          globalContext: req.globalContext,
          photoContext,
          // Asked for in the caption: sent even if metadata is off (the date only)
          date: req.includeMeta || showDate ? p.date : null,
          showDate: showDate && Boolean(p.date),
          location: req.includeMeta ? p.location : null,
          previous: feedback && existing ? captionOnly(existing.caption, existing.lines) : undefined,
          feedback,
        });
        if (onlyCaption) {
          // The lines as they are now
          const current = getDraft(p.id) ?? existing;
          const draft = await patchDraft(p.id, {
            caption: replaceCaption(current.caption, current.lines ?? [], caption),
            generatedCaption: caption,
            lang,
            status: "draft",
            photoContext,
            tones,
            emoji,
            names,
            showDate,
            people,
          });
          await stream.writeSSE({ event: "draft", data: JSON.stringify({ type: "draft", id: p.id, draft }) });
          return;
        }
        const proposed = await buildLines(details, {
          lang,
          ownerLine: ownerPlace ? existing?.lines?.find((l) => l.kind === "place") : undefined,
          ownerPlace,
          city: ownerCity,
          location: req.includeMeta ? p.location : null,
          found,
        });
        const lines = standardLines(proposed);
        const draft = await patchDraft(p.id, {
          caption: composeText(caption, lines),
          lines,
          generatedCaption: caption,
          lang,
          status: "draft",
          photoContext,
          tones,
          emoji,
          names,
          showDate,
          people,
          place: ownerPlace ?? found?.name ?? "",
          city: ownerPlace ? existing?.city : found?.city || details.landmarkCity || undefined,
          placeSource: ownerPlace ? "owner" : "gps",
        });
        await stream.writeSSE({ event: "draft", data: JSON.stringify({ type: "draft", id: p.id, draft }) });
      } catch (err) {
        await stream.writeSSE({ event: "error", data: JSON.stringify({ type: "error", id: p.id, message: errMsg(err) }) });
      }
    });
    await stream.writeSSE({ event: "done", data: JSON.stringify({ type: "done" }) });
  });
});
