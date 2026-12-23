// miniflare-sync-fetcher-patch.test.ts — tripwire for the D1 lane's SynchronousFetcher fix.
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
// THIS TEST IS THE LOST-PATCH TRIPWIRE. The race itself cannot be forced through
// miniflare's public surface (the worker script is inline and the preemption is the
// scheduler's), so what is cheap and reliable to assert is that the installed bundle
// actually carries the generation protocol. If the pin moves, the patch stops
// applying, or `patchedDependencies` is dropped, the installed bundle reverts to the
// racy handshake and THIS fails loudly — instead of the suite flaking at random and
// nobody knowing why.

import { describe, expect, test } from "bun:test";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";

const nodeRequire = createRequire(import.meta.url);

/** The miniflare bundle this process actually loaded. */
const bundlePath = nodeRequire.resolve("miniflare");
const bundle = readFileSync(bundlePath, "utf8");

const PATCHED =
  "patches/miniflare@4.20251210.0.patch (declared in the repo-root package.json under \"patchedDependencies\")";

describe("miniflare SynchronousFetcher patch (D1 lane)", () => {
  test("the installed miniflare carries the generation-protocol fix", () => {
    // The caller must loop until it SEES this request's generation.
    expect(bundle).toContain("receiveReply");
    expect(bundle).toContain("(id + 1) | 0");
  });

  test("the racy single 0/1 flag is gone from the worker handshake", () => {
    // miniflare 4's worker published a bare 1. The patch publishes the generation.
    expect(bundle).not.toContain(
      "Atomics.store(notifyHandle, /* index */ 0, /* value */ 1);",
    );
  });

  test("the caller no longer resets a shared flag before each request", () => {
    // miniflare 4 cleared the flag to 0 on every fetch(); the generation protocol
    // has nothing to clear, so that reset must be absent.
    expect(bundle).not.toContain("Atomics.store(\n      this.#notifyHandle,");
  });

  test("a missing patch is reported as a missing patch, not as a mystery flake", () => {
    // If either assertion above ever fails, this message is what a reader gets.
    const carried = bundle.includes("receiveReply") && bundle.includes("(id + 1) | 0");
    if (carried) return;
    throw new Error(
      "miniflare's SynchronousFetcher is UNPATCHED: the installed bundle uses the " +
        "racy single-flag handshake, so D1 calls can desynchronise and fail every " +
        "later check in the suite. Re-apply " +
        PATCHED +
        " (run `bun install` at the repo root). Note this patch goes away with " +
        "miniflare 5, which fixes the handshake upstream. Bundle: " +
        bundlePath,
    );
  });
});
