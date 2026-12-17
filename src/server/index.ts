// Server entry point: assembles the app, serves the API and the built front end, cleans up on exit.
import { serve } from "@hono/node-server";
import { serveStatic } from "@hono/node-server/serve-static";
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { rm } from "node:fs/promises";
import { relative } from "node:path";
import { Hono } from "hono";
import { DIST, HOST, PORT } from "./config.js";
import { removeStaleWorkDirs } from "../core/workdir.js";
import { errMsg } from "../shared/errors.js";
import { loadExamples } from "./examples.js";
import { loadProfile } from "./profile.js";
import { draftRoutes } from "./routes/drafts.js";
import { exampleRoutes } from "./routes/examples.js";
import { generateRoutes } from "./routes/generate.js";
import { lineRoutes } from "./routes/lines.js";
import { selectionRoutes } from "./routes/selection.js";
import { apiGuard } from "./security.js";
import { currentSession } from "./session.js";
import { loadDrafts, protectData } from "./store.js";

const app = new Hono();
app.use("/api/*", apiGuard);
app.onError((err, c) => c.json({ error: errMsg(err) }, 500));
app.route("/api", selectionRoutes);
app.route("/api", generateRoutes);
app.route("/api", draftRoutes);
app.route("/api", lineRoutes);
app.route("/api", exampleRoutes);

// Front end (web/dist, after `npm run build`), with index.html as the SPA fallback
const distRoot = relative(process.cwd(), DIST) || ".";
app.use("/*", serveStatic({ root: distRoot }));
app.get("*", serveStatic({ root: distRoot, rewriteRequestPath: () => "/index.html" }));

await protectData();
await removeStaleWorkDirs();
await loadDrafts();
await loadExamples();
await loadProfile();
if (!existsSync(DIST)) console.warn("web/dist not found: run `npm run build` (or `npm run dev:web` for dev mode).");

serve({ fetch: app.fetch, hostname: HOST, port: PORT }, (info) => {
  const url = `http://${HOST}:${info.port}`;
  console.log(`Captionist: ${url}`);
  if (process.platform === "darwin" && !process.env.CAPTIONIST_NO_OPEN && existsSync(DIST)) execFile("open", [url]);
});

// SIGHUP: the terminal window was closed
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) {
  process.on(signal, () => {
    const dir = currentSession()?.dir;
    const done = dir ? rm(dir, { recursive: true, force: true }) : Promise.resolve();
    void done.finally(() => process.exit(0));
  });
}
