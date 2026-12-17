import { Hono } from "hono";
import { archivePage, archiveThumb } from "../archive.js";

/** Captions per page. */
const PAGE = 20;
const MAX_PAGE = 100;

export const archiveRoutes = new Hono();

/** A number from the query string, kept between `min` and `max`. Missing or not a number: `fallback`. */
function numberIn(value: string | undefined, fallback: number, min: number, max: number): number {
  const n = value?.trim() ? Math.trunc(Number(value)) : NaN;
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
}

// Both work without a loaded selection.
archiveRoutes.get("/archive", (c) =>
  c.json(archivePage(numberIn(c.req.query("offset"), 0, 0, Number.MAX_SAFE_INTEGER), numberIn(c.req.query("limit"), PAGE, 1, MAX_PAGE))),
);

archiveRoutes.get("/archive/thumb/:id", async (c) => {
  const image = await archiveThumb(c.req.param("id"));
  if (!image) return c.notFound();
  return new Response(new Uint8Array(image), { headers: { "content-type": "image/jpeg", "cache-control": "private, max-age=3600" } });
});
