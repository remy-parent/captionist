import { execFile } from "node:child_process";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import { stripMetadata } from "./jpeg.js";
import { exportRendered, type PhotoRef } from "./photos.js";

const execFileAsync = promisify(execFile);

export type PreparedImage = { fullPath: string; thumbPath: string | null };

/** Exports the photo from Photos into `dir`, an existing and empty folder; returns the file. */
export async function exportPhoto(id: string, dir: string): Promise<string> {
  await exportRendered(id, dir);
  const exported = (await readdir(dir)).find((f) => /\.(jpe?g|png|heic)$/i.test(f));
  if (!exported) throw new Error("nothing exported (video? original only in iCloud?)");
  return join(dir, exported);
}

/**
 * Exports the photo from Photos (rendered JPEG) into workDir/<index>/, then
 * resizes it with sips (bundled with macOS): 1568px max for Claude,
 * 1200px for the photo cards of the UI (sharp on Retina screens). The one for Claude has no metadata (position, date, camera).
 */
export async function prepareImage(
  ref: PhotoRef,
  workDir: string,
  index: number,
  withThumb: boolean,
): Promise<PreparedImage> {
  // One subfolder per photo: avoids filename collisions on export
  const dir = join(workDir, String(index));
  await mkdir(dir, { recursive: true });
  const source = await exportPhoto(ref.id, dir);

  const fullPath = join(dir, "full.jpg");
  await execFileAsync("sips", ["-Z", "1568", "-s", "format", "jpeg", source, "--out", fullPath]);
  await writeFile(fullPath, stripMetadata(await readFile(fullPath)));

  let thumbPath: string | null = null;
  if (withThumb) {
    thumbPath = join(dir, "thumb.jpg");
    await execFileAsync("sips", ["-Z", "1200", "-s", "format", "jpeg", source, "--out", thumbPath]);
  }
  return { fullPath, thumbPath };
}

/** A small copy of an image (288px: sharp at 72 × 54 on a Retina screen), without its metadata (position, date, camera). */
export async function smallThumb(source: string): Promise<Buffer> {
  const small = join(dirname(source), "small.jpg");
  await execFileAsync("sips", ["-Z", "288", "-s", "format", "jpeg", source, "--out", small]);
  return stripMetadata(await readFile(small));
}
