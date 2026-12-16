import { readFile } from "node:fs/promises";
import { Hono } from "hono";
import type { ConfigResponse, SelectionProgress } from "../../shared/types.js";
import { MODEL } from "../config.js";
import { currentSession, dtos, loadSelection, selectionProgress } from "../session.js";

export const selectionRoutes = new Hono();

selectionRoutes.get("/config", (c) => {
  const body: ConfigResponse = { model: MODEL, hasApiKey: Boolean(process.env.ANTHROPIC_API_KEY) };
  return c.json(body);
});

selectionRoutes.get("/photos", (c) => c.json({ photos: dtos() }));

selectionRoutes.get("/selection/progress", (c) => c.json<SelectionProgress>(selectionProgress()));

selectionRoutes.post("/selection", async (c) => {
  await loadSelection();
  return c.json({ photos: dtos() });
});

selectionRoutes.get("/thumb/:session/:n", async (c) => {
  const s = currentSession();
  if (!s || s.id !== c.req.param("session")) return c.notFound();
  const path = s.photos[Number(c.req.param("n"))]?.thumbPath;
  if (!path) return c.notFound();
  const data = new Uint8Array(await readFile(path));
  return new Response(data, { headers: { "content-type": "image/jpeg", "cache-control": "private, max-age=3600" } });
});
