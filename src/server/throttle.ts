/** Runs tasks one at a time, each starting at least `intervalMs` after the previous one. */
export function createThrottle(intervalMs: number): <T>(task: () => Promise<T>) => Promise<T> {
  let queue: Promise<unknown> = Promise.resolve();
  let last = 0;
  return (task) => {
    const run = queue.then(async () => {
      const wait = last + intervalMs - Date.now();
      if (wait > 0) await new Promise((r) => setTimeout(r, wait));
      last = Date.now();
      return task();
    });
    queue = run.catch(() => undefined);
    return run;
  };
}
