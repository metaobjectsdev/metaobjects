// miniflare-sync-fetcher-patch.test.ts — the D1 lane's SynchronousFetcher race, forced on purpose.
//
// WHY THIS EXISTS
// The D1 lane reaches workerd through miniflare's SynchronousFetcher: `getD1Database()`
// hands back a Proxy over the native D1Database, and every property read plus every
// method call that does not return a Promise goes through it. In miniflare 4 that
// handshake used ONE shared 0/1 Atomics flag:
//
//   worker:  postMessage(reply) -> Atomics.store(handle,0,1) -> Atomics.notify(handle,0)
//   caller:  Atomics.store(handle,0,0) -> postMessage(request)
//            -> Atomics.wait(handle,0,0) -> receiveMessageOnPort(port1)?.message
//            -> assert(message?.id === id)
//
// A notify is not tied to the request that is waiting. If the worker thread is
// preempted between its store and its notify, the caller can finish call k (its wait
// returned "not-equal" because the reply was already queued), reset the flag to 0,
// post request k+1 and arm the wait — and the LATE notify from k wakes it. The port
// queue is then read empty, the assert throws, and reply k+1 lands one slot late:
// from then on every call receives the PREVIOUS call's reply, so every later D1 check
// in the suite fails. That is the "answers the wrong question" cascade, and it is why
// the same SHA could pass on a re-run.
//
// `D1Database#prepare()` and `#bind()` are always on that path — they return a proxy,
// never a Promise, so the proxy client never marks them async — which is why the
// reported stack lands on `bind()`.
//
// Upstream fixed it in cloudflare/workers-sdk PR #15552 by giving each request its own
// generation (`id + 1`, never 0) and looping `Atomics.wait` until the caller SEES that
// generation. **No miniflare 4.x release carries the fix** (the last 4.x is
// 4.20260730.0), so this repo carries it as a patchedDependency:
// `patches/miniflare@4.20251210.0.patch`, declared in the root package.json.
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
