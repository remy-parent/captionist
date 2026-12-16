import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
const JXA_SCRIPT = fileURLToPath(new URL("./photos.jxa.js", import.meta.url));

export type PhotoRef = {
  id: string;
  filename: string;
  /** Current description (caption) in Photos. */
  description: string | null;
  /** Date taken, ISO 8601. */
  date: string | null;
  location: { lat: number; lon: number } | null;
};

async function jxa(...args: string[]): Promise<string> {
  const { stdout } = await execFileAsync(
    "osascript",
    ["-l", "JavaScript", JXA_SCRIPT, ...args],
    { maxBuffer: 10 * 1024 * 1024 },
  );
  return stdout.trim();
}

/** Photos currently selected in the Photos app. */
export async function getSelection(): Promise<PhotoRef[]> {
  return JSON.parse(await jxa("list")) as PhotoRef[];
}

/** Exports the photo (rendered JPEG) into `dir`, which must already exist. */
export async function exportRendered(id: string, dir: string): Promise<void> {
  await jxa("export", id, dir);
}

/** Writes the photo's description (caption) to the Photos library. */
export async function setDescription(id: string, text: string): Promise<void> {
  await jxa("set", id, text);
}
