// The API writes to the Photos library, so it is guarded against third-party web pages
// (CSRF) and DNS rebinding. Host and Origin must be this server's own, and requests
// that modify anything must be JSON (which forces a CORS preflight).
import type { MiddlewareHandler } from "hono";
import { DEV, HOST, PORT } from "./config.js";

const ALLOWED_HOSTS = new Set([`${HOST}:${PORT}`, `localhost:${PORT}`]);
const ALLOWED_ORIGINS = new Set([`http://${HOST}:${PORT}`, `http://localhost:${PORT}`]);
if (DEV) for (const o of ["http://localhost:5173", "http://127.0.0.1:5173"]) ALLOWED_ORIGINS.add(o);

export const apiGuard: MiddlewareHandler = async (c, next) => {
  const host = c.req.header("host");
  if (!host || !ALLOWED_HOSTS.has(host)) return c.json({ error: "Host not allowed" }, 403);
  if (c.req.method !== "GET") {
    const origin = c.req.header("origin");
    if (origin && !ALLOWED_ORIGINS.has(origin)) return c.json({ error: "Origin not allowed" }, 403);
    if (!c.req.header("content-type")?.startsWith("application/json")) return c.json({ error: "JSON required" }, 415);
  }
  await next();
};
