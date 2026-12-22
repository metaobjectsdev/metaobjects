// REFERENCE TEMPLATE — copy this into your repo (e.g. codegen/generators/sqlite-schema.ts) and own it.
// Then import it LOCALLY in metaobjects.config.ts:
//   import { sqliteSchemaFile } from "./codegen/generators/sqlite-schema.js";
//
// RUNTIME: this file executes under whatever runs `meta gen`, which is Node for the published CLI.
// Use `node:` builtins, never `Bun.*` globals.
// targets:       SQLite, through any driver that runs a script of several statements
//                (`node:sqlite`'s `db.exec(SCHEMA_SQL)`). The module imports nothing.
// use-when:      your shipped package creates its own SQLite database. For a database that already
//                holds data, use `meta migrate`: this DDL only creates.
// emits:         <target>/sqlite-schema.ts: SCHEMA_SQL, SCHEMA_TABLES, and SCHEMA_VIEWS when the
//                model has views.
// customize:     the file name, the constants' prefix, which package it covers, and the module's
//                shape below. Leave the plan itself alone, or the database stops agreeing with
//                `meta verify --db`.
// composes-with: node-sqlite-queries (the functions that read and write these tables).
//
// The DDL is planned as `meta schema --dialect sqlite` plans it, so a database made from this module
// passes `meta verify --db`. What it holds never depends on a run's selection, except that a run
// selecting nothing it covers writes nothing. A hand edit is discarded (`handEdits: "overwrite"`): an
// edit kept by a merge would change the database without the model knowing.

import {
  GENERATED_HEADER,
  buildProjectionViews,
  type EmittedFile,
  type GenContext,
  TsWriter,
  type Generator,
} from "@metaobjectsdev/codegen-ts/engine";
import { PACKAGE_SEPARATOR } from "@metaobjectsdev/metadata";
import { emit, planOffline } from "@metaobjectsdev/migrate-ts/offline";

const SQLITE_SCHEMA_GENERATOR_NAME = "sqlite-schema";
const DEFAULT_SQLITE_SCHEMA_FILE = "sqlite-schema.ts";
const DIALECT = "sqlite";

export interface SqliteSchemaFileOptions {
  /** Only the tables and views of this metadata package and the packages under it. Default: all. */
  readonly package?: string;
  /** The module, relative to the target's outDir. Default `sqlite-schema.ts`. */
  readonly file?: string;
  /** Put before each constant's name: `"SHOP_"` gives `SHOP_SCHEMA_SQL`. Default: nothing. */
  readonly prefix?: string;
  /** Named output target: the file lands at its outDir. */
  readonly target?: string;
}

const EMPTY_SCHEMA = { tables: [], views: [] };

/** Whether an object is this project's to generate for, and in the package asked for. */
function coverageOf(ctx: GenContext, pkg: string | undefined): (fqn: string) => boolean {
  return (fqn) =>
    (ctx.select?.(fqn) ?? true) && (pkg === undefined || fqn.startsWith(`${pkg}${PACKAGE_SEPARATOR}`));
}

/** A string as the body of a template literal: backslashes, backticks and `${` escaped. */
function escapeTemplate(text: string): string {
  return text.replace(/[\\`]|\$(?=\{)/g, "\\$&");
}

/** `export const <name> = [...] as const;`, one name a line. */
function nameList(w: TsWriter, name: string, values: readonly string[]): void {
  w.block(`export const ${name} = [`, () => {
    for (const v of values) w.line(`${JSON.stringify(v)},`);
  }, "] as const;");
}

/** `export const <name> = \`...\`;` with the SQL written as it is laid out, so the module reads as the SQL does. */
function sqlConst(w: TsWriter, name: string, sql: string): void {
  w.verbatim(`export const ${name} = \`${escapeTemplate(sql)}`);
  w.line("`;");
}

async function generateSqliteSchema(ctx: GenContext, opts: SqliteSchemaFileOptions, file: string): Promise<EmittedFile[]> {
  const prefix = opts.prefix ?? "";
  if (!/^([A-Za-z_$][\w$]*)?$/.test(prefix)) {
    throw new Error(`sqlite-schema: the prefix ${JSON.stringify(prefix)} does not start a TypeScript name. Use letters, digits and underscores, such as "SHOP_".`);
  }
  if (ctx.config.dialect !== DIALECT) {
    throw new Error(
      `sqlite-schema writes the schema for SQLite, and the config's dialect is "${ctx.config.dialect}". Set dialect: "sqlite", or use "meta migrate" for another database.`,
    );
  }
  const inScope = coverageOf(ctx, opts.package);
  if (!ctx.entities.some((o) => inScope(o.resolutionKey()))) return [];

  // What `meta schema --dialect sqlite` does: the project's settings, the lowered views, and a
  // plan from an empty database.
  const plan = await planOffline({
    ...ctx.schemaSettings,
    metadata: ctx.loadedRoot,
    dialect: DIALECT,
    snapshot: EMPTY_SCHEMA,
    views: buildProjectionViews(ctx.loadedRoot, { dialect: DIALECT }),
    inScope,
  });
  const { tables, views } = plan.expected;
  if (tables.length === 0 && views.length === 0) return [];
  const sql = emit(plan.diff.changes, { dialect: DIALECT, expectedSchema: plan.expected, actualSchema: EMPTY_SCHEMA }).up.trimEnd();

  const w = new TsWriter();
  w.line(`// ${GENERATED_HEADER}. meta gen rewrites this file and discards hand edits.`);
  w.line("//");
  w.line(`// The SQLite schema the model declares, as \`meta schema --dialect sqlite\` prints it. ${prefix}SCHEMA_SQL`);
  w.line("// creates every table, index and view in an empty database; it does not change an existing one.");
  w.blank();
  nameList(w, `${prefix}SCHEMA_TABLES`, tables.map((t) => t.name));
  w.blank();
  if (views.length > 0) {
    nameList(w, `${prefix}SCHEMA_VIEWS`, views.map((v) => v.name));
    w.blank();
  }
  sqlConst(w, `${prefix}SCHEMA_SQL`, sql);
  return [{ path: file, content: w.toString() }];
}

/**
 * One module holding the SQLite DDL the model implies, for a package that creates its own tables:
 * `SCHEMA_SQL`, `SCHEMA_TABLES`, and `SCHEMA_VIEWS` when the model has views. It imports nothing.
 * Needs `dialect: "sqlite"`.
 */
export function sqliteSchemaFile(opts: SqliteSchemaFileOptions = {}): Generator {
  const file = opts.file ?? DEFAULT_SQLITE_SCHEMA_FILE;
  const generator: Generator = {
    name: SQLITE_SCHEMA_GENERATOR_NAME,
    generate: (ctx) => generateSqliteSchema(ctx, opts, file),
    handEdits: "overwrite",
    orphanPolicy: { owns: (rel) => rel === file },
  };
  if (opts.target !== undefined) generator.target = opts.target;
  return generator;
}
