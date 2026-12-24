// Statement counts for integration tests that read Prisma's `query` log event. The engine delivers those events through
// its asynchronous log callback, apart from the query's own promise, so on a busy runner the event can arrive after the
// awaited call has returned: CI run 51608212906 counted 0 of 1 in packages/domain/test/prefs.int.test.ts. Reading the
// log right after `await` was a race; this waits for the events instead.

/**
 * The query log once it has settled: at least `atLeast` entries have arrived (or `timeoutMs` passed), and then no new
 * entry for `quietMs`, so a stray extra statement still shows in the count. Returns the log as `read()` gives it.
 */
export async function settledStatements(
  read: () => readonly string[],
  atLeast: number,
  { timeoutMs = 2_000, quietMs = 25 }: { timeoutMs?: number; quietMs?: number } = {},
): Promise<readonly string[]> {
  const deadline = Date.now() + timeoutMs;
  const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 5));
  while (read().length < atLeast && Date.now() < deadline) await tick();
  let seen = read().length;
  let quietSince = Date.now();
  while (Date.now() - quietSince < quietMs && Date.now() < deadline) {
    await tick();
    if (read().length !== seen) {
      seen = read().length;
      quietSince = Date.now();
    }
  }
  return read();
}
