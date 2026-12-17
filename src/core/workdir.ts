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

/** Deletes the exports of processes that no longer run. Never throws: it must not prevent starting. */
export async function removeStaleWorkDirs(): Promise<void> {
  const names = await readdir(tmpdir()).catch(() => []);
  for (const name of names) {
    const pid = /^captionist-(\d+)-\w{6}$/.exec(name)?.[1];
    if (pid && !isRunning(Number(pid))) await rm(join(tmpdir(), name), { recursive: true, force: true }).catch(() => undefined);
  }
}
