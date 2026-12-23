// miniflare-sync-fetcher-patch.test.ts — the D1 lane's SynchronousFetcher race, forced on purpose.
//
// WHY THIS EXISTS
// Miniflare 4's SynchronousFetcher shares one 0/1 Atomics flag between request and
// reply, so a late notify can make the caller read the previous call's reply. The full
// mechanism, the upstream fix and why the repo patches miniflare instead of upgrading:
// `patches/README.md`. The patch is `patches/miniflare@4.20251210.0.patch`, declared in
// the root package.json. This test keeps that patch honest.
//
// HOW THE RACE IS FORCED
// To the waiting caller, a late notify is an `Atomics.wait` that returns "ok" although
// its own reply is not there yet. The test makes `Atomics.wait` do exactly that during
// the synchronous `prepare().bind()` calls. If the patch is lost, the first such wake
// throws miniflare's AssertionError here, instead of the suite flaking at random.

import { describe, expect, test } from "bun:test";
import { startLocalD1 } from "../src/query-scenario-d1.ts";

/** Runs `call` with every other `Atomics.wait` woken early, as a late notify wakes it. */
function withStaleNotifies<T>(call: () => T): { result: T; staleWakes: number } {
  const realWait = Atomics.wait;
  let staleWakes = 0;
  let stale = false;
  Atomics.wait = ((...args: Parameters<typeof realWait>) => {
    stale = !stale;
    if (!stale) return realWait(...args);
    staleWakes++;
    return "ok";
  }) as typeof Atomics.wait;
  try {
    return { result: call(), staleWakes };
  } finally {
    Atomics.wait = realWait;
  }
}

describe("miniflare SynchronousFetcher patch (D1 lane)", () => {
  test("a stale notify does not shift any reply onto another D1 call", async () => {
    const local = await startLocalD1();
    try {
      const values = [11, 22, 33];
      const { result: statements, staleWakes } = withStaleNotifies(() =>
        values.map((n) => local.d1.prepare("SELECT ?1 AS n").bind(n)),
      );
      expect(staleWakes).toBeGreaterThan(0);
      for (const [i, statement] of statements.entries()) {
        expect((await statement.all()).results).toEqual([{ n: values[i]! }]);
      }
    } finally {
      await local.dispose();
    }
  }, 60_000);
});
