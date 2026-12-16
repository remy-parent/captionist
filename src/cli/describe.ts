// Headless CLI: captions the photos selected in Photos and writes the captions directly.
// To review before writing, use the UI (`npm start`).
import Anthropic from "@anthropic-ai/sdk";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { DEFAULT_MODEL, describeImage } from "../core/claude.js";
import { prepareImage } from "../core/images.js";
import { getSelection, setDescription } from "../core/photos.js";
import { mapPool } from "../core/pool.js";
import { normalizeTones, TONES, type Lang, type Style } from "../shared/types.js";

const { values: opts } = parseArgs({
  options: {
    lang: { type: "string", default: "fr" },
    style: { type: "string", default: "short" },
    tones: { type: "string", default: "funny" },
    emoji: { type: "boolean", default: false },
    context: { type: "string", default: "" },
    "with-meta": { type: "boolean", default: false },
    model: { type: "string", default: DEFAULT_MODEL },
    concurrency: { type: "string", default: "3" },
    overwrite: { type: "boolean", default: false },
    "dry-run": { type: "boolean", default: false },
  },
});

const lang = (opts.lang ?? "fr") as Lang;
const style = (opts.style ?? "short") as Style;
const model = opts.model ?? DEFAULT_MODEL;
const concurrency = Math.max(1, Number(opts.concurrency ?? "3") || 3);
const overwrite = opts.overwrite ?? false;
const dryRun = opts["dry-run"] ?? false;
const withMeta = opts["with-meta"] ?? false;
const toneNames = (opts.tones ?? "funny").split(",").map((t) => t.trim()).filter(Boolean);
const tones = normalizeTones(toneNames);

async function main(): Promise<void> {
  if (!process.env.ANTHROPIC_API_KEY) {
    console.error("ANTHROPIC_API_KEY is missing (export ANTHROPIC_API_KEY=sk-ant-...).");
    process.exit(1);
  }
  if (lang !== "fr" && lang !== "en") {
    console.error("--lang must be one of: fr | en");
    process.exit(1);
  }
  if (style !== "short" && style !== "rich") {
    console.error("--style must be one of: short | rich");
    process.exit(1);
  }
  if (tones.length === 0 || tones.length !== new Set(toneNames).size) {
    console.error(`--tones must be a comma-separated list of: ${TONES.join(" | ")}`);
    process.exit(1);
  }

  const selection = await getSelection();
  if (selection.length === 0) {
    console.error("No photos selected in Photos.");
    process.exit(1);
  }
  const todo = overwrite ? selection : selection.filter((p) => !p.description);
  console.log(`${selection.length} selected, ${todo.length} to caption${dryRun ? " (dry-run)" : ""}`);
  if (todo.length === 0) return;

  const client = new Anthropic();
  const workDir = await mkdtemp(join(tmpdir(), "captionist-"));
  let failed = 0;

  try {
    await mapPool(todo, concurrency, async (photo, i) => {
      try {
        const { fullPath } = await prepareImage(photo, workDir, i, false);
        const { caption } = await describeImage(client, model, {
          imageBase64: (await readFile(fullPath)).toString("base64"),
          lang,
          style,
          tones,
          emoji: opts.emoji,
          globalContext: opts.context,
          date: withMeta ? photo.date : null,
          location: withMeta ? photo.location : null,
        });
        if (!dryRun) await setDescription(photo.id, caption);
        console.log(`✓ ${photo.filename} → ${caption}`);
      } catch (err) {
        failed++;
        console.error(`✗ ${photo.filename}: ${err instanceof Error ? err.message : String(err)}`);
      }
    });
  } finally {
    await rm(workDir, { recursive: true, force: true });
  }

  console.log(`Done: ${todo.length - failed} ok, ${failed} failed.`);
  if (failed > 0) process.exit(1);
}

await main();
