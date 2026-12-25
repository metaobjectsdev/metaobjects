// migrate-owner.ts — `meta migrate` connects as the role granted `owner` on the database it
// migrates (round 2 design slice 6, part 2; migrate-ts owner.ts holds the rule).
//
// Every subcommand that connects (`--from-db`, `--apply`, `--rollback`, `baseline`,
// `apply-pending`, `status`) goes through here first, once, so they cannot disagree about who they are:
// the model says which role, the address and the environment say how to log in as it, and the
// login is checked on the server before anything runs. A model whose sources name no
// `resource.rdb`, a project with no model at all, and every dialect but PostgreSQL keep the
// address exactly as given.

import { sql } from "kysely";
import { assertConnectedAsOwner, migrationOwner, ownerConnectionUrl, type MigrationOwner } from "@metaobjectsdev/migrate-ts";
import { loadMemory, resolveCollection, type Collection } from "@metaobjectsdev/sdk";
import { collectionLoadOptions } from "./collection-load-options.js";
import { buildKyselyFromUrl, inferDialect } from "./kysely.js";
import { loadMemoryOptionsFrom, loadMetaobjectsConfig } from "./load-metaobjects-config.js";

/** The owner's login could not connect (a wrong password, a role the provisioning step has not created). */
export class OwnerConnectError extends Error {
  override readonly name = "OwnerConnectError";
}

const ERR_COLLECTION_NOT_FOUND = "ERR_COLLECTION_NOT_FOUND";

function codeOf(err: unknown): string | undefined {
  const code = (err as { code?: unknown } | null)?.code;
  return typeof code === "string" ? code : undefined;
}

/**
 * Which objects a run migrates, by resolution key — the partition `scopeExpectedSchema` makes:
 * an imported object only when `migrate.scope` names it, any other when the scope admits it.
 */
export function governedBy(collection: Collection): (fqn: string) => boolean {
  const inScope = collection.inMigrateScope;
  const imported = collection.dependencies.length > 0 ? collection.imported : undefined;
  return (fqn) => (imported?.(fqn) === true ? inScope?.(fqn) === true : (inScope?.(fqn) ?? true));
}

/** The owner of what the project's model migrates, or undefined when it declares none. */
async function ownerOfProject(metaRoot: string, genRoot: string): Promise<MigrationOwner | undefined> {
  let collection: Collection;
  try {
    collection = await resolveCollection(metaRoot);
  } catch (err) {
    // No model at all: `apply-pending` and `--rollback` replay committed SQL and need none.
    if (codeOf(err) === ERR_COLLECTION_NOT_FOUND) return undefined;
    throw err;
  }
  let loadOptions: ReturnType<typeof loadMemoryOptionsFrom> = {};
  try {
    loadOptions = loadMemoryOptionsFrom(await loadMetaobjectsConfig(genRoot));
  } catch {
    // The command's own load reports a config that does not load; providers it would add
    // cannot declare a role, so the owner is read without them.
  }
  const root = await loadMemory(collection.configDir, { ...collectionLoadOptions(collection), ...loadOptions });
  return migrationOwner(root, { governs: governedBy(collection) });
}

/**
 * The address this run connects to: the owner's login on `url` when the model names an owner,
 * else `url` unchanged. Throws `MigrationOwnerError` when the run would not be the owner, and a
 * load error when the model does not load (who owns the database cannot then be known).
 */
export async function ownerDatabaseUrl(
  url: string,
  dialect: string | undefined,
  metaRoot: string,
  genRoot: string,
  env: Readonly<Record<string, string | undefined>> = process.env,
): Promise<{ url: string; owner?: MigrationOwner }> {
  let resolved: string | undefined = dialect;
  try {
    resolved ??= inferDialect(url);
  } catch {
    return { url }; // an address no dialect reads: the command's own connect reports it
  }
  if (resolved !== "postgres") return { url };
  const owner = await ownerOfProject(metaRoot, genRoot);
  if (owner === undefined) return { url };
  const ownerUrl = ownerConnectionUrl(url, owner, env);
  let handle;
  try {
    handle = await buildKyselyFromUrl(ownerUrl, "postgres");
    await sql`SELECT 1`.execute(handle.db);
  } catch (err) {
    try { await handle?.close(); } catch { /* the connection error is what matters */ }
    throw new OwnerConnectError(`connecting as "${owner.login}", the role granted owner on ${owner.resource.resolutionKey()}: ${err instanceof Error ? err.message : String(err)}`);
  }
  try {
    await assertConnectedAsOwner(handle.db, owner);
  } finally {
    await handle.close();
  }
  return { url: ownerUrl, owner };
}
