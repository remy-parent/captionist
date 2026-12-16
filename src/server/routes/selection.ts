import { readFile } from "node:fs/promises";
import { Hono } from "hono";
import type { ConfigResponse, PhotosResponse, Profile, SelectionProgress } from "../../shared/types.js";
import { MODEL } from "../config.js";
import { getProfile, saveProfile } from "../profile.js";
import { currentSession, dtos, loadSelection, peopleInfo, selectionProgress } from "../session.js";

export const selectionRoutes = new Hono();

selectionRoutes.get("/config", (c) => {
  const body: ConfigResponse = { model: MODEL, hasApiKey: Boolean(process.env.ANTHROPIC_API_KEY) };
  return c.json(body);
});

const photosResponse = (): PhotosResponse => ({ photos: dtos(), people: peopleInfo() });

selectionRoutes.get("/photos", (c) => c.json(photosResponse()));

// Who's who. Turning on "read names and places from Photos" takes effect at the next selection load.
selectionRoutes.get("/profile", (c) => c.json<{ profile: Profile }>({ profile: getProfile() }));
selectionRoutes.put("/profile", async (c) => c.json<{ profile: Profile }>({ profile: await saveProfile(await c.req.json()) }));

selectionRoutes.get("/selection/progress", (c) => c.json<SelectionProgress>(selectionProgress()));

selectionRoutes.post("/selection", async (c) => {
  await loadSelection();
  return c.json(photosResponse());
});

selectionRoutes.get("/thumb/:session/:n", async (c) => {
  const s = currentSession();
  if (!s || s.id !== c.req.param("session")) return c.notFound();
  const path = s.photos[Number(c.req.param("n"))]?.thumbPath;
  if (!path) return c.notFound();
  const data = new Uint8Array(await readFile(path));
  return new Response(data, { headers: { "content-type": "image/jpeg", "cache-control": "private, max-age=3600" } });
});
