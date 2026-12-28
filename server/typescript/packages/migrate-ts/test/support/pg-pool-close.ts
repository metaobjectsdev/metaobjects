// Copy of ../../../integration-tests/src/pg-pool-close.ts — this package's typecheck allows only its own folder, and the packages must not depend on each other.
// pg-pool-close.ts — wait for every pooled `pg.Client` socket to close before
// returning from pool shutdown.
//
// `pg-pool`'s `Pool.prototype.end()` removes idle clients from `_clients`
// synchronously and calls `client.end(cb)` without awaiting `cb`, so `pool.end()`
// resolves while the Postgres `Terminate` handshake is still in flight and
// `pg-pool`'s idle `'error'` listener is still attached to each client. When a
// test immediately runs `DROP DATABASE ... WITH (FORCE)` or stops Postgres,
// Postgres terminates the still-open backend with SQLSTATE `57P01`, which
// `pg-pool` re-emits as an unhandled `'error'` event on the pool.

/** Minimal `pg.Pool` surface needed to wait for every connected client to close. */
export interface PgPoolLike {
  ending?: boolean;
  on(event: "connect" | "remove", listener: (client: unknown) => void): unknown;
  removeListener?(event: "connect" | "remove", listener: (client: unknown) => void): unknown;
  off?(event: "connect" | "remove", listener: (client: unknown) => void): unknown;
  end(): Promise<void>;
}

/**
 * Tracks every client opened on `pool` and returns an idempotent `close()` that
 * waits until every connected client has emitted `'remove'` (fired from
 * `client.end(cb)` after the TCP socket closes).
 *
 * Attach immediately after constructing `pool`, before any connection is opened.
 * Attaches no `'error'` listener, so unexpected connection errors still surface
 * instead of being hidden.
 */
export function pgPoolCloser(
  pool: PgPoolLike,
  endPool?: () => Promise<void>,
): () => Promise<void> {
  const live = new Set<unknown>();
  let closing = false;
  let closePromise: Promise<void> | undefined;
  let drained: (() => void) | undefined;

  const onConnect = (client: unknown): void => {
    live.add(client);
  };
  const onRemove = (client: unknown): void => {
    live.delete(client);
    if (closing && live.size === 0 && drained !== undefined) {
      const done = drained;
      drained = undefined;
      done();
    }
  };

  pool.on("connect", onConnect);
  pool.on("remove", onRemove);

  return (): Promise<void> => {
    if (closePromise !== undefined) return closePromise;
    closing = true;

    closePromise = (async () => {
      try {
        if (endPool !== undefined) {
          await endPool();
        }
      } finally {
        try {
          if (pool.ending !== true) {
            await pool.end();
          }
        } finally {
          if (live.size > 0) {
            await new Promise<void>((resolve) => {
              drained = resolve;
            });
          }
          const off = pool.removeListener ?? pool.off;
          off?.call(pool, "connect", onConnect);
          off?.call(pool, "remove", onRemove);
        }
      }
    })();

    return closePromise;
  };
}
