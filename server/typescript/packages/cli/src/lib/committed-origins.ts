import { readSnapshot, withRecordedOrigins, type SchemaSnapshot } from "@metaobjectsdev/migrate-ts";

/** The live schema with the model item of each table and column, from the committed schema file. */
export async function withCommittedOrigins(live: SchemaSnapshot, path: string): Promise<SchemaSnapshot> {
  // A file that is missing or unreadable costs only the names: renames then need the `table`
  // or `column` key. The commands that depend on the file report it themselves.
  const recorded = await readSnapshot(path).catch(() => null);
  return recorded === null ? live : withRecordedOrigins(live, recorded);
}
