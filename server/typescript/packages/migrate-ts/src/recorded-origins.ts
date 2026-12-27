import { qualifiedDbName } from "./qualified-name.js";
import type { SchemaSnapshot } from "./types.js";

/**
 * A live database read back does not know which model item each table and column came from; the
 * committed schema file does. This puts the file's record on the live tables and columns of the
 * same database name, so a rename planned against the database is found the way the offline
 * diff finds it. A table or column the file does not hold stays without a record.
 */
export function withRecordedOrigins(live: SchemaSnapshot, recorded: SchemaSnapshot): SchemaSnapshot {
  const byId = new Map(recorded.tables.map((t) => [qualifiedDbName(t), t] as const));
  return {
    ...live,
    tables: live.tables.map((t) => {
      const known = byId.get(qualifiedDbName(t));
      if (known === undefined) return t;
      const columns = new Map(known.columns.map((c) => [c.name, c.origin] as const));
      return {
        ...t,
        ...(known.origin !== undefined ? { origin: known.origin } : {}),
        columns: t.columns.map((c) => {
          const origin = columns.get(c.name);
          return origin === undefined ? c : { ...c, origin };
        }),
      };
    }),
  };
}
