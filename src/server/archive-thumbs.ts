// Captions written before the archive existed have no thumbnail: asks Photos for those photos again, once, in the
// background. Photos only exports them, nothing is written to the library.
import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { exportPhoto, smallThumb } from "../core/images.js";
import { createWorkDir } from "../core/workdir.js";
import { errMsg } from "../shared/errors.js";
import { entriesWithoutThumb, markThumbsTried, setThumb } from "./archive.js";
import { selectionProgress } from "./session.js";

const pause = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** One photo at a time, and never while a selection loads: the user is waiting for that one. Never throws. */
export async function recoverThumbs(): Promise<void> {
  const missing = entriesWithoutThumb();
  if (missing.length === 0) return;
  const failed: string[] = [];
  let problem = "";
  try {
    const dir = await createWorkDir();
    try {
      for (const { id, photoId } of missing) {
        while (selectionProgress().phase !== "idle") await pause(500);
        const own = join(dir, id);
        try {
          await mkdir(own);
          await setThumb(id, await smallThumb(await exportPhoto(photoId, own)));
        } catch (err) {
          failed.push(id);
          problem = errMsg(err);
        }
        await rm(own, { recursive: true, force: true });
      }
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
    // Deleted photo, video, original only in iCloud: not asked again. If nothing worked, Photos itself may be the
    // problem (no permission yet): another try at the next start.
    if (failed.length < missing.length) await markThumbsTried(failed);
    if (failed.length > 0) console.warn(`${failed.length} of ${missing.length} archive thumbnails couldn't be recovered from Photos (last problem: ${problem})`);
  } catch (err) {
    console.error(`Archive thumbnails not recovered: ${errMsg(err)}`);
  }
}
