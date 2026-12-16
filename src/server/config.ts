import { fileURLToPath } from "node:url";
import { DEFAULT_MODEL } from "../core/claude.js";

export const PORT = Number(process.env.PORT ?? 4173);
export const HOST = "127.0.0.1";
export const DEV = process.env.CAPTIONIST_DEV === "1";
export const MODEL = process.env.CAPTIONIST_MODEL ?? DEFAULT_MODEL;
export const MAX_PHOTOS = 60;
/** How many photos are exported / sent to Claude in parallel. */
export const CONCURRENCY = 3;
/** Built front end; resolved relative to src/server/. */
export const DIST = fileURLToPath(new URL("../../web/dist", import.meta.url));
