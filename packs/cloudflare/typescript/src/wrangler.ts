/**
 * `wrangler.jsonc`: one Worker's Wrangler configuration, written from the model and the settings.
 * Keys checked against https://developers.cloudflare.com/workers/wrangler/configuration/ and the
 * schema of the wrangler version the scripts pin.
 *
 * The top-level environment (the production one, else the first) is written at the top level
 * (`wrangler deploy`), and every other environment is an `env.<name>` block (`wrangler deploy
 * --env <name>`). Wrangler inherits some top-level keys into an env block and not others (`vars`,
 * `secrets` and every binding are never inherited), and a forgotten key is a silent difference
 * between environments. So each env block is written in full: every key the top level has, with
 * that environment's own value, an empty one included.
 *
 * Every fact carries a `//` comment naming where it came from. Paths in the model and settings are
 * from the repository root; Wrangler reads them from the file's own directory, so they are
 * rewritten relative to where the file is written. What the model does not say (a rate limiting
 * binding, `observability`, `placement`) is added by hand; meta gen keeps the edit.
 */
import { posix } from "node:path";
import { nodeAddress } from "@metaobjectsdev/pack-delivery";
import { VERSION_METADATA_BINDING, WRANGLER_SCHEMA_REF } from "./constants.js";
import { local, type Binding, type Site, type SiteEnvironment } from "./plan.js";

// ── a small JSONC writer: objects whose entries may carry a comment line ─────

interface Entry {
  readonly key: string;
  readonly value: Json;
  readonly comment?: string;
}

class Obj {
  constructor(readonly entries: readonly Entry[]) {}
}

type Json = string | number | boolean | null | readonly Json[] | Obj;

function entry(key: string, value: Json, comment?: string): Entry {
  return comment === undefined ? { key, value } : { key, value, comment };
}

function obj(...entries: (Entry | undefined)[]): Obj {
  const kept = entries.filter((e): e is Entry => e !== undefined);
  // A key written twice would parse as its last value, silently: refuse it here instead.
  const dup = kept.find((e, i) => kept.findIndex((x) => x.key === e.key) !== i);
  if (dup !== undefined) throw new Error(`wrangler.jsonc: key "${dup.key}" written twice`);
  return new Obj(kept);
}

function isScalar(v: Json): v is string | number | boolean | null {
  return v === null || typeof v !== "object";
}

function print(v: Json, indent: string): string {
  if (isScalar(v)) return JSON.stringify(v);
  const inner = `${indent}  `;
  if (v instanceof Obj) {
    if (v.entries.length === 0) return "{}";
    const lines: string[] = [];
    v.entries.forEach((e, i) => {
      if (e.comment !== undefined) for (const c of e.comment.split("\n")) lines.push(`${inner}// ${c}`);
      lines.push(`${inner}${JSON.stringify(e.key)}: ${print(e.value, inner)}${i < v.entries.length - 1 ? "," : ""}`);
    });
    return `{\n${lines.join("\n")}\n${indent}}`;
  }
  const arr = v as readonly Json[];
  if (arr.length === 0) return "[]";
  if (arr.every(isScalar)) return `[${arr.map((x) => JSON.stringify(x)).join(", ")}]`;
  return `[\n${arr.map((x) => `${inner}${print(x, inner)}`).join(",\n")}\n${indent}]`;
}

/** The text with its full-line `//` comments removed, as JSON. The generated file has no other comments. */
export function parseGeneratedJsonc(text: string): unknown {
  return JSON.parse(
    text
      .split("\n")
      .filter((l) => !/^\s*\/\//.test(l))
      .join("\n"),
  );
}

// ── the configuration ────────────────────────────────────────────────────────

/** A repository-root path as Wrangler reads it from the file at `configPath`. */
export function fromConfig(configPath: string, path: string): string {
  const rel = posix.relative(posix.dirname(posix.normalize(configPath)), posix.normalize(path));
  return rel === "" ? "." : rel;
}

/** A directory as Wrangler's own examples write one: `./dist/client`. */
function dirFromConfig(configPath: string, path: string): string {
  const rel = fromConfig(configPath, path);
  return rel === "." || rel.startsWith("../") ? rel : `./${rel}`;
}

function bindingsOf<K extends Binding["kind"]>(e: SiteEnvironment, kind: K): Extract<Binding, { kind: K }>[] {
  return e.bindings.filter((b): b is Extract<Binding, { kind: K }> => b.kind === kind);
}

const APP_SETTINGS = (s: Site, e: SiteEnvironment): string => `environments.${e.node.name}.apps.${nodeAddress(s.app)}`;

/** One environment's keys, each written whether or not it is empty (see the module comment). */
function environmentEntries(s: Site, e: SiteEnvironment, configPath: string): Entry[] {
  const out: Entry[] = [];
  const push = (key: string, value: Json, comment?: string): void => void out.push(entry(key, value, comment));
  const settings = APP_SETTINGS(s, e);
  /** One binding list, its comment naming each binding's resource. */
  const pushBindings = <K extends Binding["kind"]>(key: string, kind: K, none: string, one: (b: Extract<Binding, { kind: K }>) => Obj): void => {
    const bs = bindingsOf(e, kind);
    push(key, bs.map(one), bs.length === 0 ? `no ${none} binding` : bs.map((b) => b.from).join("\n"));
  };
  push("name", e.cfName, `${e.apps.map((a) => `${a.type}.${a.subType} ${local(a)}`).join(", ")} in ${e.node.name}`);
  push("account_id", e.accountId, `targets.${e.target}.accountId`);
  if (e.main !== undefined) push("main", fromConfig(configPath, e.main), `${settings}.main`);
  push("compatibility_date", e.compatibilityDate ?? "", `${settings}.compatibilityDate`);
  push("compatibility_flags", [...e.compatibilityFlags], `${settings}.compatibilityFlags`);
  if (e.workersDev !== undefined) push("workers_dev", e.workersDev, `${settings}.workersDev`);
  push(
    "routes",
    e.hosts.map((pattern) => obj(entry("pattern", pattern), entry("custom_domain", true))),
    `environments.${e.node.name}.hosts: each a custom domain, its DNS record and certificate made by Cloudflare`,
  );
  if (e.assets !== undefined) {
    const a = e.assets;
    push(
      "assets",
      obj(
        entry("directory", dirFromConfig(configPath, a.directory)),
        a.binding === undefined ? undefined : entry("binding", a.binding, `${settings}.assetsBinding`),
        a.notFound === undefined ? undefined : entry("not_found_handling", a.notFound, `${settings}.notFound`),
        a.workerFirst === undefined ? undefined : entry("run_worker_first", a.workerFirst === true ? true : [...a.workerFirst], `${settings}.workerFirst`),
      ),
      "the app's build.static @directory",
    );
  }
  push("triggers", obj(entry("crons", e.crons.map((c) => c.schedule))), e.crons.length > 0 ? e.crons.map((c) => c.from).join("\n") : "no app.job runs here, so no Cron Triggers");
  push("vars", obj(...e.vars.map((v) => entry(v.name, v.value ?? "", v.from))), "values the app reads: its own from the settings, and what says which release runs");
  push("secrets", obj(entry("required", e.secrets.map((v) => v.name))), "secrets the app reads: values from their store, copied by sync-secrets.sh");
  pushBindings("d1_databases", "d1", "D1", (b) =>
    obj(
      entry("binding", b.binding),
      entry("database_name", b.databaseName),
      b.databaseId === undefined ? undefined : entry("database_id", b.databaseId),
      b.migrationsDir === undefined ? undefined : entry("migrations_dir", fromConfig(configPath, b.migrationsDir)),
    ),
  );
  pushBindings("kv_namespaces", "kv", "KV", (b) => obj(entry("binding", b.binding), b.namespaceId === undefined ? undefined : entry("id", b.namespaceId)));
  pushBindings("r2_buckets", "r2", "R2", (b) => obj(entry("binding", b.binding), entry("bucket_name", b.bucket)));
  push("version_metadata", obj(entry("binding", VERSION_METADATA_BINDING)), "how the Worker reads its own version id and tag, which deploy.sh sets to the release's version");
  const queues = bindingsOf(e, "queue");
  push(
    "queues",
    obj(
      entry("producers", queues.filter((q) => q.publishes).map((q) => obj(entry("binding", q.binding), entry("queue", q.queue)))),
      entry("consumers", queues.filter((q) => q.consumes).map((q) => obj(entry("queue", q.queue)))),
    ),
    queues.length === 0 ? "no queue binding" : queues.map((q) => `${q.from}: ${[q.publishes ? "publishes" : "", q.consumes ? "consumes" : ""].filter((x) => x !== "").join(" and ")}`).join("\n"),
  );
  return out;
}

/** `wrangler.jsonc` for one Worker, `configPath` being where it is written; `header` is its `//` lines. */
export function renderWrangler(s: Site, header: readonly string[], configPath: string): string {
  const top = s.top!;
  const rest = s.environments.filter((e) => e !== top);
  const depth = posix.normalize(configPath).split("/").length - 1;
  const schema = `${depth === 0 ? "./" : "../".repeat(depth)}${WRANGLER_SCHEMA_REF}`;
  const root = obj(
    entry("$schema", schema),
    ...environmentEntries(s, top, configPath),
    rest.length === 0
      ? undefined
      : entry(
          "env",
          obj(...rest.map((e) => entry(e.name, obj(...environmentEntries(s, e, configPath)), `\`wrangler deploy --env ${e.name}\``))),
          "Every environment is written in full: Wrangler does not inherit vars, secrets or bindings into an env block.",
        ),
  );
  const lines = [
    ...header,
    `// \`wrangler deploy\` deploys ${top.name}${rest.length === 0 ? ", the only environment" : `; \`wrangler deploy --env <name>\` deploys ${rest.map((e) => e.name).join(", ")}`}.`,
    "// Deploy with deploy.sh <environment> beside this file. Rate limiting bindings and other keys the model",
    "// does not hold are added by hand in the block they apply to: meta gen keeps the edit.",
    print(root, ""),
  ];
  return `${lines.join("\n")}\n`;
}
