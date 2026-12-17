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

const MAX_WAIT_MS = 20_000;

/** fetch(), once more when the service says "too many requests", after the delay it asks for (20 s at most). */
export async function fetchPatiently(url: URL, headers: Record<string, string>, timeoutMs: number): Promise<Response> {
  const get = () => fetch(url, { headers, signal: AbortSignal.timeout(timeoutMs) });
  const res = await get();
  if (res.status !== 429) return res;
  const seconds = Number(res.headers.get("retry-after") ?? 3);
  await new Promise((r) => setTimeout(r, Math.min(Number.isFinite(seconds) ? seconds * 1000 : 3000, MAX_WAIT_MS)));
  return get();
}
