# Dependency patches

## `miniflare@4.20251210.0.patch` — the D1 lane's SynchronousFetcher race

**What it is.** A port of [cloudflare/workers-sdk PR #15552][1] into the miniflare 4
bundle, applied to the pinned `miniflare@4.20251210.0` via `patchedDependencies` in
the repo-root `package.json`.

Miniflare's `SynchronousFetcher` is the only way Node reaches a D1 binding:
`mf.getD1Database()` returns a Proxy over the native D1Database in workerd, and every
property read plus every method call that does not return a Promise goes through it.
In miniflare 4 that handshake used **one shared 0/1 `Atomics` flag**:

```
worker:  postMessage(reply) -> Atomics.store(handle,0,1) -> Atomics.notify(handle,0)
caller:  Atomics.store(handle,0,0) -> postMessage(request)
         -> Atomics.wait(handle,0,0) -> receiveMessageOnPort(port1)?.message
         -> assert(message?.id === id)
```

A notify is **not** tied to the request that is waiting. If the worker thread is
preempted between its `store` and its `notify`, the caller can finish call *k* (its
wait returned `"not-equal"` because the reply was already queued — that part is
harmless and common), reset the flag to `0`, post request *k+1* and arm the wait — and
the **late notify from *k*** wakes it. `receiveMessageOnPort` then returns `undefined`
(reply *k+1* does not exist yet), the assert throws, and reply *k+1* lands one slot
late. From then on **every call receives the previous call's reply**: the port queue is
permanently off by one and every later D1 check in the suite fails.

`prepare()` and `bind()` are *always* on that path — they return a proxy, never a
Promise, so the proxy client never marks them async — which is why the reported stack
lands on `bind()`.

**The fix.** Each request now owns a generation (`id + 1`, never 0) that the worker
stores once its reply is already in the port's queue, and the caller loops
`Atomics.wait` until it *sees* that generation. A stale notify just makes it re-check
and wait again. The patch changes both sides: the inline worker script embedded in
`dist/src/index.js`, and the caller.

**Why a patch and not a version bump.** No miniflare **4.x** release carries the fix —
the last 4.x is `4.20260730.0`, and it still ships the vulnerable single-flag
handshake. The fix merged upstream on 2026-09-16, after the 4.x line ended.

**This patch goes away with miniflare 5.** Miniflare 5 contains the same fix
(`receiveReply()` with the generation protocol), so when this repo moves to miniflare
5, delete this patch and its `patchedDependencies` entry — and note that 5 is a
breaking rewrite of the constructor (`workers` array; `modules`, `script` and
`d1Databases` are rejected, and `d1Persist` is gone), so `startLocalD1()` needs
retargeting at the same time.

**Verifying, and reproducing the failure.**
`server/typescript/packages/integration-tests/test/miniflare-sync-fetcher-patch.test.ts`
forces the race: it makes `Atomics.wait` wake early, as a late notify does, during real
D1 `prepare().bind()` calls. With the patch, every call still gets its own reply. Without
it, miniflare's `AssertionError` is thrown, so a lost patch fails loudly instead of the
suite flaking at random. A clean `bun install --frozen-lockfile` in a fresh copy applies
the patch.

[1]: https://github.com/cloudflare/workers-sdk/pull/15552
