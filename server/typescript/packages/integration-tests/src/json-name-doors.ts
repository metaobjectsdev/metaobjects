// json-name-doors.ts: runs fixtures/json-name-conformance/doors/cases.json (ADR-0079) against the
// GENERATED API of the corpus's one model, on SQLite (bun:sqlite), in every shape TypeScript
// generates: the flat routes on Fastify and on Hono, and the service behind either transport.
//
// What the database holds is written and read here by the model's own names and columns, and never
// through the generated code: a converter that is wrong in both directions would agree with itself.

import { Database } from "bun:sqlite";
import { drizzle } from "drizzle-orm/bun-sqlite";
import Fastify, { type FastifyInstance } from "fastify";
import { Hono } from "hono";
import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import ts from "typescript";
import { defineConfig, runGen, type Generator } from "@metaobjectsdev/codegen-ts";
import { contractTypes, entityFile, outputParser, promptRender, queriesFile, reportExport, routesFile, routesFileHono, serviceFile, serviceRoutesFile, serviceRoutesHonoFile } from "@metaobjectsdev/codegen-ts/generators";
import { isMetaObject, type MetaField, type MetaObject, type MetaRoot, type UnknownFieldsMode } from "@metaobjectsdev/metadata";
import { buildExpectedSchema, diff, emit } from "@metaobjectsdev/migrate-ts";
import { loadMetadataFile } from "./load-metadata.ts";

export type Row = Record<string, unknown>;

export interface DoorRequest {
  readonly method: string;
  readonly path: string;
  readonly body?: Row;
  readonly status: number;
  readonly reply?: unknown;
  readonly partial?: boolean;
  readonly absent?: readonly string[];
  readonly absentPerRow?: readonly (readonly string[])[];
  readonly notReply?: Row;
  readonly ids?: readonly [string, readonly unknown[]];
  readonly envelope?: { readonly ids: readonly [string, readonly unknown[]]; readonly total?: number };
  readonly keepNext?: boolean;
  readonly anyOrder?: string;
  readonly paths?: readonly (readonly (string | number)[])[];
  readonly text?: string;
  readonly textHas?: readonly string[];
  readonly stored?: { readonly object: string; readonly row: Row };
  readonly received?: { readonly operation: string; readonly input: Row };
}

export interface DoorCase {
  readonly name: string;
  readonly door: string;
  readonly kind: string;
  readonly settings?: { readonly api?: { readonly unknownFields?: UnknownFieldsMode } };
  readonly requests?: readonly DoorRequest[];
  readonly template?: string;
  readonly templates?: readonly string[];
  readonly payload?: Row;
  readonly text?: string;
  readonly value?: Row;
  readonly has?: readonly string[];
  readonly hasNot?: readonly string[];
  readonly object?: string;
  readonly names?: readonly (readonly [string, string])[];
  readonly createBodyKeys?: readonly string[];
}

interface DoorCorpus {
  readonly apiPrefix: string;
  readonly seed: Readonly<Record<string, readonly Row[]>>;
  readonly views: Readonly<Record<string, string>>;
  readonly cases: readonly DoorCase[];
}

const HERE = dirname(fileURLToPath(import.meta.url));
export const DOORS_DIR = join(HERE, "../../../../../fixtures/json-name-conformance/doors");
export const DOORS = JSON.parse(readFileSync(join(DOORS_DIR, "cases.json"), "utf8")) as DoorCorpus;

/** One case that only some languages have (`language.json`). */
export function languageCase(name: string): DoorCase & Row {
  const { cases } = JSON.parse(readFileSync(join(DOORS_DIR, "language.json"), "utf8")) as { cases: (DoorCase & Row)[] };
  const found = cases.find((c) => c.name === name);
  if (found === undefined) throw new Error(`language.json has no case ${name}`);
  return found;
}

/** The corpus's model, with the wire settings its cases are written against. */
export async function loadDoorsModel(unknownFields?: UnknownFieldsMode): Promise<MetaRoot> {
  const root = await loadMetadataFile(join(DOORS_DIR, "meta.json"));
  root.wireFormat = { ...root.wireFormat, decimals: "string", nullMembers: "omit" };
  if (unknownFields !== undefined) root.apiUnknownFields = unknownFields;
  return root;
}

export type DoorLane = "routes" | "routes-hono" | "service" | "service-hono";
export const DOOR_LANES: readonly DoorLane[] = ["routes", "routes-hono", "service", "service-hono"];
const isService = (lane: DoorLane): boolean => lane.startsWith("service");
const isHono = (lane: DoorLane): boolean => lane.endsWith("hono");

function generatorsOf(lane: DoorLane): Generator[] {
  const model = [entityFile(), queriesFile(), reportExport(), promptRender(), outputParser()];
  if (lane === "routes") return [...model, routesFile()];
  if (lane === "routes-hono") return [...model, routesFileHono()];
  return [...model, contractTypes(), serviceFile(), lane === "service" ? serviceRoutesFile() : serviceRoutesHonoFile()];
}

export interface GeneratedDoors {
  readonly dir: string;
  readonly files: readonly string[];
  close(): void;
}

/** Generate `root` with `generators` into a scratch tree, with the SQLite `db` module its routes import. */
export async function generateDoors(root: MetaRoot, generators: Generator[]): Promise<GeneratedDoors> {
  const tmpRoot = join(HERE, "..", ".gen-tmp");
  mkdirSync(tmpRoot, { recursive: true });
  const dir = mkdtempSync(join(tmpRoot, "json-name-doors-"));
  cpSync(join(DOORS_DIR, "templates"), join(dir, "templates", "doors"), { recursive: true });
  const result = await runGen({
    config: defineConfig({ outDir: dir, extStyle: "none", outputLayout: "package", dbImport: "./db", dialect: "sqlite", apiPrefix: DOORS.apiPrefix, targets: { docs: { outDir: join(dir, "docs") } }, generators }),
    metadata: root,
    projectRoot: dir,
  });
  // The flat Hono routes serve no subtype on its own, and say so.
  const warnings = result.warnings.filter((w) => !w.startsWith("[routes-file-hono] no Hono routes emitted for the TPH subtype"));
  if (warnings.length > 0) throw new Error(`codegen produced warnings: ${warnings.join("; ")}`);
  writeFileSync(join(dir, "db.ts"), `
import { Database } from "bun:sqlite";
import { drizzle } from "drizzle-orm/bun-sqlite";
export const client = new Database(":memory:");
export const db = drizzle(client);
`);
  return { dir, files: result.files.map((f) => f.path), close: () => rmSync(dir, { recursive: true, force: true }) };
}

function filesUnder(dir: string, wanted: (path: string) => boolean): string[] {
  return readdirSync(dir).sort().flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return name === ".metaobjects" ? [] : filesUnder(path, wanted);
    return wanted(path) ? [path] : [];
  });
}

/** What `tsc --strict` says about the generated modules under `dir`. */
export function compileDoors(dir: string): string[] {
  const program = ts.createProgram(filesUnder(dir, (p) => /\.tsx?$/.test(p) && !p.endsWith("/db.ts")), {
    strict: true, noEmit: true, skipLibCheck: true, types: [], jsx: ts.JsxEmit.ReactJSX,
    target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler,
  });
  return ts.getPreEmitDiagnostics(program)
    .filter((d) => d.file?.fileName.startsWith(`${dir}/`) && !d.file.fileName.endsWith("/db.ts"))
    .map((d) => `${d.file!.fileName.slice(dir.length + 1)}:${d.file!.getLineAndCharacterOfPosition(d.start ?? 0).line + 1} ${ts.flattenDiagnosticMessageText(d.messageText, "\n")}`);
}

const importFile = async (path: string): Promise<Row> => (await import(pathToFileURL(path).href)) as Row;

/** `a/:id` and `a/{id}` against the path of a request that was sent. */
function routeMatches(pattern: string, path: string): boolean {
  const want = pattern.split("/");
  const got = path.split("/");
  return want.length === got.length && want.every((part, i) => part.startsWith(":") || part === got[i]);
}

export interface RouteEntry { readonly method: string; readonly path: string }

export interface DoorsApi {
  readonly routes: readonly RouteEntry[];
  /** The routes no request of any case has called yet. */
  uncalled(): RouteEntry[];
  reset(): void;
  send(request: DoorRequest): Promise<{ status: number; text: string }>;
  /** The stored row of one object by its key, under the model's names. */
  storedRow(object: string, id: unknown): Row | undefined;
  /** What each declared operation's body received since the last reset. */
  readonly received: Record<string, unknown>;
  close(): Promise<void>;
}

export async function startDoorsApi(root: MetaRoot, lane: DoorLane): Promise<DoorsApi> {
  const generated = await generateDoors(root, generatorsOf(lane));
  const { client, db } = (await importFile(join(generated.dir, "db.ts"))) as { client: Database; db: ReturnType<typeof drizzle> };
  const schema = buildExpectedSchema(root, { dialect: "sqlite" });
  const planned = await diff({ expected: { ...schema, views: [] }, actual: { tables: [], views: [] }, dialect: "sqlite" });
  client.run("PRAGMA foreign_keys = OFF");
  client.exec(emit(planned.changes, { dialect: "sqlite" }).up);
  for (const [name, sql] of Object.entries(DOORS.views)) client.run(`CREATE VIEW "${name}" AS ${sql}`);

  const received: Record<string, unknown> = {};
  const answer = (operation: string) => (input: Row): Row => {
    received[operation] = { ...input };
    return { itemId: input["itemId"], p: input["p"], q: input["q"] };
  };
  const deps = { db, bodies: { relabel: answer("relabel"), searchLabels: answer("searchLabels") } };

  const routes: RouteEntry[] = [];
  let dispatch: (method: string, url: string, body: Row | undefined) => Promise<{ status: number; text: string }>;
  const fastify = Fastify();
  const hono = new Hono();
  if (isHono(lane)) {
    dispatch = async (method, url, body) => {
      const res = await hono.request(url, { method, ...(body === undefined ? {} : { body: JSON.stringify(body), headers: { "content-type": "application/json" } }) });
      return { status: res.status, text: await res.text() };
    };
  } else {
    fastify.addHook("onRoute", (r) => {
      for (const method of [r.method].flat()) if (method !== "HEAD") routes.push({ method, path: r.url });
    });
    dispatch = async (method, url, body) => {
      const res = await fastify.inject({ method: method as "GET", url, ...(body === undefined ? {} : { payload: body }) });
      return { status: res.statusCode, text: res.body };
    };
  }
  if (isService(lane)) {
    const file = filesUnder(generated.dir, (p) => p.endsWith(isHono(lane) ? "/transport/hono.ts" : "/transport/fastify.ts"))[0];
    if (file === undefined) throw new Error("the service lane wrote no transport");
    const transport = await importFile(file);
    const index = await importFile(join(file, "..", "..", "service", "index.ts"));
    const create = Object.entries(index).find(([k]) => /^create\w+Service$/.test(k))![1] as (d: unknown) => unknown;
    const mount = Object.entries(transport).find(([k]) => k.endsWith(isHono(lane) ? "HonoRoutes" : "ServiceRoutes"))![1];
    const service = create(deps);
    if (isHono(lane)) (mount as (a: Hono, o: unknown) => void)(hono, { service });
    else await fastify.register(mount as (f: FastifyInstance, o: unknown) => Promise<void>, { service });
  } else {
    for (const file of filesUnder(generated.dir, (p) => /\.routes(\.hono)?\.ts$/.test(p))) {
      for (const [name, value] of Object.entries(await importFile(file))) {
        if (typeof value !== "function" || !name.endsWith("Routes")) continue;
        if (isHono(lane)) (value as (a: Hono, d: unknown) => void)(hono, deps);
        else await fastify.register(value as (f: FastifyInstance) => Promise<void>);
      }
    }
  }
  if (isHono(lane)) for (const r of hono.routes) if (r.method !== "ALL") routes.push({ method: r.method, path: r.path });
  await fastify.ready();
  const unique = [...new Map(routes.map((r) => [`${r.method} ${r.path}`, r])).values()];
  const called = new Set<RouteEntry>();

  const tables = new Map(schema.tables.map((t) => [t.name, t]));
  const codec = new RowCodec(root);
  return {
    routes: unique,
    received,
    uncalled: () => unique.filter((r) => !called.has(r)),
    reset: () => {
      for (const key of Object.keys(received)) delete received[key];
      for (const table of tables.keys()) client.run(`DELETE FROM "${table}"`);
      for (const [object, rows] of Object.entries(DOORS.seed)) {
        for (const row of rows) {
          const cells = codec.toColumns(String(row["kind"] ?? object), row);
          const columns = Object.keys(cells);
          client.run(
            `INSERT INTO "${codec.tableOf(object)}" (${columns.map((c) => `"${c}"`).join(", ")}) VALUES (${columns.map(() => "?").join(", ")})`,
            Object.values(cells) as never,
          );
        }
      }
    },
    send: async ({ method, path, body }) => {
      const pathname = path.split("?")[0]!;
      // A fixed segment before a placeholder: `/assets/tunnel` is not `/assets/:id`.
      const hit = unique.filter((r) => r.method === method && routeMatches(r.path, pathname))
        .sort((a, b) => a.path.split(":").length - b.path.split(":").length)[0];
      if (hit !== undefined) called.add(hit);
      return dispatch(method, path, body);
    },
    storedRow: (object, id) => {
      const row = client.query(`SELECT * FROM "${codec.tableOf(object)}" WHERE "id" = ?`).get(id as never) as Row | null;
      return row === null ? undefined : codec.fromColumns(object, row);
    },
    close: async () => {
      await fastify.close();
      client.close();
      generated.close();
    },
  };
}

/** Rows under the model's names, to and from columns. A stored document keeps its JSON names. */
class RowCodec {
  constructor(private readonly root: MetaRoot) {}

  private object(name: string): MetaObject {
    const found = this.root.children().find((c): c is MetaObject => isMetaObject(c) && c.name === name);
    if (found === undefined) throw new Error(`the doors model has no object ${name}`);
    return found;
  }

  tableOf(object: string): string {
    const base = object === "Asset" || this.object(object).superData?.name === "Asset" ? "Asset" : object;
    return `${base.replace(/(?<=[a-z])[A-Z]/g, (c) => `_${c}`).toLowerCase()}s`;
  }

  toColumns(object: string, row: Row): Row {
    return Object.fromEntries(Object.entries(row).map(([name, value]) => {
      const field = this.object(object).findField(name);
      if (field === undefined) throw new Error(`${object} has no field ${name}`);
      return [columnOf(name), typeof value === "object" && value !== null ? JSON.stringify(this.document(field, value, "out")) : value];
    }));
  }

  fromColumns(object: string, columns: Row): Row {
    const out: Row = {};
    for (const field of this.object(object).fields()) {
      const value = columns[columnOf(field.name)];
      if (value === null || value === undefined) continue;
      out[field.name] = field.objectRef === undefined ? value : this.document(field, JSON.parse(String(value)), "in");
    }
    return out;
  }

  /** One stored document: `out` writes the JSON names, `in` reads them back. */
  private document(field: MetaField, value: unknown, way: "in" | "out"): unknown {
    const ref = field.objectRef;
    if (ref === undefined || value === null || typeof value !== "object") return value;
    if (Array.isArray(value)) return value.map((v) => this.document(field, v, way));
    if (field.subType === "map") return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, this.value(ref, v as Row, way)]));
    return this.value(ref, value as Row, way);
  }

  private value(ref: string, value: Row, way: "in" | "out"): Row {
    const out: Row = {};
    for (const field of this.object(ref.split("::").at(-1)!).fields()) {
      const [from, to] = way === "out" ? [field.name, field.effectiveJsonName] : [field.effectiveJsonName, field.name];
      if (from in value) out[to] = this.document(field, value[from], way);
    }
    return out;
  }
}

const columnOf = (name: string): string => name.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`);
