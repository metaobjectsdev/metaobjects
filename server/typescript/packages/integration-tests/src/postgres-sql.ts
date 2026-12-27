// Thin pg helpers shared between the migration + query scenario runners.
// Both helpers open a one-shot `pg.Client` per call (not a `pg.Pool`): `Client.end()`
// waits for the underlying TCP socket to close after `Terminate`, whereas `pg-pool`'s
// `Pool.end()` resolves before idle sockets finish closing and can race a following
// `DROP DATABASE ... WITH (FORCE)` with `57P01`.

import { Client } from "pg";

export async function executeSql(connectionUri: string, sql: string): Promise<void> {
  const client = new Client({ connectionString: connectionUri });
  await client.connect();
  try {
    await client.query(sql);
  } finally {
    await client.end();
  }
}

export async function queryRows(connectionUri: string, sql: string): Promise<Record<string, unknown>[]> {
  const client = new Client({ connectionString: connectionUri });
  await client.connect();
  try {
    const r = await client.query(sql);
    return r.rows as Record<string, unknown>[];
  } finally {
    await client.end();
  }
}
