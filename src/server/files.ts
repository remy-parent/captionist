// Local data files (captions, names, places): readable by this macOS account only.
import { chmod, mkdir, writeFile } from "node:fs/promises";
import { dirname } from "node:path";

export async function saveJson(file: string, data: unknown): Promise<void> {
  await mkdir(dirname(file), { recursive: true, mode: 0o700 });
  await writeFile(file, JSON.stringify(data, null, 2), { mode: 0o600 });
}

/** For files created before: `mode` above only applies to new ones. A missing file is fine. */
export async function makePrivate(path: string, mode: number): Promise<void> {
  await chmod(path, mode).catch(() => undefined);
}
