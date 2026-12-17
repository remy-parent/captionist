// Temporary folders for exported photos. Their name holds the process id, so that the ones left by a crash can be
// told from those of a running Captionist.
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

export const createWorkDir = (): Promise<string> => mkdtemp(join(tmpdir(), `captionist-${process.pid}-`));

function isRunning(pid: number): boolean {
  try {
    process.kill(pid, 0); // only checks
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === "EPERM";
  }
}

/** Deletes the exports of some processes. Never throws: it must not prevent starting or stopping. */
async function removeWorkDirs(of: (pid: number) => boolean): Promise<void> {
  const names = await readdir(tmpdir()).catch(() => []);
  for (const name of names) {
    const pid = /^captionist-(\d+)-\w{6}$/.exec(name)?.[1];
    if (pid && of(Number(pid))) await rm(join(tmpdir(), name), { recursive: true, force: true }).catch(() => undefined);
  }
}

/** Those left by a crash. */
export const removeStaleWorkDirs = (): Promise<void> => removeWorkDirs((pid) => !isRunning(pid));
/** Those of this process, when it stops. */
export const removeOwnWorkDirs = (): Promise<void> => removeWorkDirs((pid) => pid === process.pid);
