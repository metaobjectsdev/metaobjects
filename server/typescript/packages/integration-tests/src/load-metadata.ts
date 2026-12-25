// Load every JSON metadata file in a directory through the standard loader.
// Errors are aggregated and re-thrown with the directory + error codes so a
// scenario failure points at the right fixture immediately.

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { DEFAULT_WIRE_FORMAT, loadDirectory, loadString, loadUris, type MetaRoot, type WireFormat } from "@metaobjectsdev/metadata";
import { ConfigSchema, apiGuardFromConfig, apiRowCheckFromConfig, apiPaginationFromConfig, apiUnknownFieldsFromConfig, enumDefaultsFromConfig, physicalNamingFromConfig, rulesSettingsFromConfig, appendOnlyFromConfig, tenancyFromConfig, wireFormatFromConfig, type Config } from "@metaobjectsdev/sdk";

/**
 * ADR-0058 — set `root`'s physical naming, wire format and enum defaults from the nearest `.metaobjects/config.json` at or
 * above `startDir`, as a project-aware load does. A corpus that pins a committed schema
 * declares the naming that schema uses there, and every port's runner reads that one file.
 * No file up to the repository root leaves the default.
 */
export function applyNearestNaming(root: MetaRoot, startDir: string): MetaRoot {
  const config = nearestConfig(startDir);
  if (config === undefined) return root;
  root.physicalNaming = physicalNamingFromConfig(config);
  // ADR-0019 Amendment 2: the corpus pins its wire form in the same file, so generated
  // routes are emitted with it and no lane carries a literal.
  root.wireFormat = wireFormatFromConfig(config);
  // `enums.maxLength` sizes an enum column, so a corpus that sets it gets the schema it pins.
  root.enumDefaults = enumDefaultsFromConfig(config);
  // `api.pagination` gives generated list routes a page size; a corpus without it keeps the
  // default page of 50 and the default ceiling of 1000 that every other corpus is written against.
  const page = apiPaginationFromConfig(config);
  if (page !== undefined) root.apiPagination = page;
  const unknownFields = apiUnknownFieldsFromConfig(config);
  if (unknownFields !== undefined) root.apiUnknownFields = unknownFields;
  const guard = apiGuardFromConfig(config);
  const rowCheck = apiRowCheckFromConfig(config);
  if (guard !== undefined) root.apiGuard = guard;
  if (rowCheck !== undefined) root.apiRowCheck = rowCheck;
  const tenancy = tenancyFromConfig(config);
  if (tenancy !== undefined) root.tenancy = tenancy;
  const appendOnly = appendOnlyFromConfig(config);
  if (appendOnly !== undefined) root.appendOnly = appendOnly;
  // ADR-0066 §5's four settings: the service generator reads `rules.lifecycle.create` and
  // `rules.lifecycle.commands` from the root, as a project-aware load sets them.
  root.rulesSettings = rulesSettingsFromConfig(config);
  return root;
}

/** The nearest `.metaobjects/config.json` at or above `startDir`, never past the repository. */
export function nearestConfig(startDir: string): Config | undefined {
  for (let dir = startDir; ; dir = dirname(dir)) {
    const file = join(dir, ".metaobjects", "config.json");
    if (existsSync(file)) return ConfigSchema.parse(JSON.parse(readFileSync(file, "utf8")));
    // Never past the repository: a config above it belongs to something else.
    if (existsSync(join(dir, ".git")) || dirname(dir) === dir) return undefined;
  }
}

/** The wire format a hand-rolled reference server mounts with: the corpus's own, from its config. */
export function nearestWireFormat(startDir: string): WireFormat {
  const config = nearestConfig(startDir);
  return config === undefined ? DEFAULT_WIRE_FORMAT : wireFormatFromConfig(config);
}

export async function loadMetadataDir(dir: string): Promise<MetaRoot> {
  const result = await loadDirectory(dir);
  if (result.errors.length > 0) {
    const summary = result.errors
      .map((e) => `${(e as { code?: string }).code ?? "ERROR"}: ${e.message}`)
      .join("; ");
    throw new Error(`${dir}: metadata did not load cleanly: ${summary}`);
  }
  return applyNearestNaming(result.root, dir);
}

/**
 * The directory's model as an engine without schemas sees it: every object whose `source.rdb`
 * declares `@schema` is left out. SQLite and D1 have no schemas, and `meta migrate` refuses a
 * declared one there, so the SQLite and D1 artifacts and lanes build from this; the Postgres
 * ones keep the whole model. Expects the directory's one `meta.*.json` file.
 */
export async function loadMetadataDirWithoutSchemas(dir: string): Promise<MetaRoot> {
  const files = readdirSync(dir).filter((f) => f.startsWith("meta.") && f.endsWith(".json"));
  if (files.length !== 1) throw new Error(`${dir}: expected one meta.*.json file, found ${files.length}`);
  const doc = JSON.parse(readFileSync(join(dir, files[0]!), "utf8")) as {
    "metadata.root": { children: Array<Record<string, { children?: Array<Record<string, Record<string, unknown>>> }>> };
  };
  const declaresSchema = (node: Record<string, { children?: Array<Record<string, Record<string, unknown>>> }>): boolean =>
    Object.values(node).some((body) =>
      (body.children ?? []).some((c) => typeof c["source.rdb"]?.["@schema"] === "string"));
  doc["metadata.root"].children = doc["metadata.root"].children.filter((c) => !declaresSchema(c));
  const result = await loadString(JSON.stringify(doc), "json");
  if (result.errors.length > 0) {
    const summary = result.errors.map((e) => `${(e as { code?: string }).code ?? "ERROR"}: ${e.message}`).join("; ");
    throw new Error(`${dir}: metadata did not load cleanly: ${summary}`);
  }
  return applyNearestNaming(result.root, dir);
}

/**
 * Load a metadata file (URI), plus any `extra` files merged into the same root, through the
 * standard loader. Use when
 * the surrounding directory contains non-metadata files (scenario YAML,
 * seed JSON) that the directory loader would mistakenly try to parse.
 */
export async function loadMetadataFile(path: string, ...extra: string[]): Promise<MetaRoot> {
  // loadUris requires a URI scheme; convert the absolute path to file://.
  const result = await loadUris([path, ...extra].map((p) => pathToFileURL(p).href));
  if (result.errors.length > 0) {
    const summary = result.errors
      .map((e) => `${(e as { code?: string }).code ?? "ERROR"}: ${e.message}`)
      .join("; ");
    throw new Error(`${path}: metadata did not load cleanly: ${summary}`);
  }
  return applyNearestNaming(result.root, dirname(path));
}
