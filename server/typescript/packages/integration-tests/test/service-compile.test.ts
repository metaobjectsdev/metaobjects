// The service tier's compile gate (ADR-0067 layers 4 and 5): the shared fitness corpus and the
// api-contract rules corpus, each generated (and the fitness corpus again without interactive
// transactions, on SQLite)
// with the entity module, the contract types, the service, its Fastify and Hono transports and the
// API client of each `api.operational` (`api-client`), compiled with
// the real compiler in both profiles, every dialect and both output layouts.
//
// A separate gate from codegen-ts's `codegen-compile-conformance.test.ts`, which keeps its program
// to drizzle and zod: a service imports the entity module's allowlists and
// `@metaobjectsdev/runtime-ts`, and its transports import fastify and hono, so its program has to resolve
// all of them, which this package does. Behaviour is gated by the api-contract service
// lane (`integration-tests/test/api-contract-service.test.ts`); this asks only whether what it
// runs BUILDS, which bun, running the emitted files unchecked, never asks.
import { describe, test, expect, setDefaultTimeout } from "bun:test";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import ts from "typescript";
import { InMemoryStringSource, loadUris, MetaDataLoader, type MetaRoot } from "@metaobjectsdev/metadata";
import { apiClientFile, contractTypes, entityFile, queriesFile, serviceFile, serviceRoutesFile, serviceRoutesHonoFile } from "@metaobjectsdev/codegen-ts/generators";
import { runGen, defineConfig, type OutputLayout } from "@metaobjectsdev/codegen-ts";
import { rmSync } from "node:fs";
import { applyNearestNaming, loadMetadataFile } from "../src/load-metadata.ts";

setDefaultTimeout(120_000);

// Inside the package tree, so the emitted imports resolve through this package's node_modules
// (drizzle-orm, zod, fastify, hono and the workspace's runtime-ts), as the generated api-contract lanes do.
const GEN_TMP = join(dirname(fileURLToPath(import.meta.url)), "..", ".gen-tmp");
mkdirSync(GEN_TMP, { recursive: true });

const CORPUS = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "..", "..", "fixtures", "persistence-conformance", "canonical", "meta.fitness.json");

// The rules corpus (ADR-0066): a lifecycle with conditions, derived and declared commands, a
// query, permission points and declared errors, which the fitness corpus does not carry.
const RULES = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "..", "..", "fixtures", "api-contract-conformance", "rules", "meta.json");
// The operations corpus (ADR-0066 §1): declared operations of one `api.operational`, which the
// API client calls.
const OPERATIONS = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "..", "..", "fixtures", "api-contract-conformance", "operations", "meta.json");

// The tenant corpus (ADR-0072): the one whose own .metaobjects/config.json sets `tenancy`, so the
// service, the finders and the client all carry the tenant.
const TENANT_DIR = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "..", "..", "fixtures", "api-contract-conformance", "tenant");
const TENANT = join(TENANT_DIR, "meta.json");

async function loadCorpus(path: string = CORPUS): Promise<MetaRoot> {
  if (path === TENANT) return applyNearestNaming(await loadMetadataFile(path), TENANT_DIR);
  const result = await loadUris([pathToFileURL(path).href]);
  if (result.errors.length > 0) throw new Error(`${path} did not load: ${result.errors.map((e) => e.message).join("; ")}`);
  return result.root;
}

async function loadTenantWithoutOperations(): Promise<MetaRoot> {
  const model = JSON.parse(readFileSync(TENANT, "utf8")) as { "metadata.root": { children: object[] } };
  const root = model["metadata.root"];
  root.children = root.children.filter((c) => !("api.operational" in c));
  const result = await new MetaDataLoader().load([new InMemoryStringSource(JSON.stringify(model))]);
  if (result.errors.length > 0) throw new Error(result.errors.map((e) => e.message).join("; "));
  return applyNearestNaming(result.root, TENANT_DIR);
}

const PROFILES: ReadonlyArray<readonly [string, ts.CompilerOptions]> = [
  ["defaults", { strict: true, target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler, skipLibCheck: true }],
  [
    "tsc --init",
    {
      module: ts.ModuleKind.NodeNext,
      moduleResolution: ts.ModuleResolutionKind.NodeNext,
      target: ts.ScriptTarget.ESNext,
      types: [],
      noUncheckedIndexedAccess: true,
      exactOptionalPropertyTypes: true,
      strict: true,
      verbatimModuleSyntax: true,
      isolatedModules: true,
      noUncheckedSideEffectImports: true,
      moduleDetection: ts.ModuleDetectionKind.Force,
      skipLibCheck: true,
    },
  ],
];

function emittedTs(dir: string): string[] {
  const out: string[] = [];
  const walk = (d: string): void => {
    for (const n of readdirSync(d)) {
      const f = join(d, n);
      if (statSync(f).isDirectory()) {
        if (n !== ".metaobjects") walk(f);
      } else if (/\.tsx?$/.test(n)) out.push(f);
    }
  };
  walk(dir);
  return out.sort();
}

// A single-table (TPH) subtype that carries a lifecycle and is a keyed operation's target: its
// command and operation address the base's table, scoped to the subtype's discriminator value.
const TPH_LIFECYCLE = resolve(dirname(fileURLToPath(import.meta.url)), "fixtures", "service-tph-lifecycle.json");

// A create takes an explicit null; what a hook is handed, and the create type, hold none (as on 1.3.5).
const NULL_CREATE_CALLER = [
  'import type { TaskTicketCreate } from "./acme/desk/TaskTicket.contract.js";',
  'import type { DeskHooks, DeskService } from "./acme/desk/service/index.js";',
  'export const nulls = (s: DeskService) => s.createTaskTicket({ title: null });',
  'export const typed = (s: DeskService, title: NonNullable<TaskTicketCreate["title"]>) => s.createTaskTicket({ title });',
  "export const hooks: DeskHooks<unknown> = {",
  "  beforeCreateTaskTicket: (input) => { const title: string | undefined = input.title; void title; },",
  "};",
  "// @ts-expect-error the create type itself holds no null",
  'export const held: Pick<TaskTicketCreate, "title"> = { title: null };',
  "",
].join("\n");

const CORPORA = [
  { label: "the shared fitness corpus", path: CORPUS, pkg: "fitness", present: ["fitness/service/createProgram.ts"] },
  {
    label: "the rules corpus",
    path: RULES,
    pkg: "acme/purchasing",
    present: [
      "acme/purchasing/service/submitPurchaseRequest.ts",
      "acme/purchasing/service/decide.ts",
      "acme/purchasing/service/requestTotals.ts",
      "acme/purchasing/client/PurchasingClient.ts",
    ],
  },
  // Declared operations of every shape the client maps: a public derived-path query, a GET query
  // with input, a command with a declared error, a 204 command, keyed command and query.
  {
    label: "the operations corpus",
    path: OPERATIONS,
    pkg: "acme/notes",
    present: ["acme/notes/service/renameNote.ts", "acme/notes/client/NotesClient.ts"],
  },
  {
    label: "a single-table subtype with a lifecycle",
    path: TPH_LIFECYCLE,
    pkg: "acme/desk",
    present: ["acme/desk/service/closeBugTicket.ts", "acme/desk/service/peek.ts"],
    caller: NULL_CREATE_CALLER,
  },
  // The same create under ADR-0073: judged and validated before the hook, which still holds no null.
  {
    label: "a single-table subtype with a lifecycle, under api.rowCheck",
    path: TPH_LIFECYCLE,
    pkg: "acme/desk",
    present: ["acme/desk/service/createTaskTicket.ts", "acme/desk/service/closeBugTicket.ts"],
    caller: NULL_CREATE_CALLER,
    rowCheck: true,
    dialects: ["sqlite"],
  },
  // A project that sets `tenancy`: with the finders, which take the tenant too.
  {
    label: "the tenant corpus",
    path: TENANT,
    pkg: "acme/desk",
    present: ["acme/desk/service/createTask.ts", "acme/desk/client/DeskClient.ts"],
    queries: true,
  },
  {
    label: "the tenant corpus, without interactive transactions",
    path: TENANT,
    pkg: "acme/desk",
    present: ["acme/desk/service/createTask.ts"],
    queries: true,
    // A declared command needs an interactive transaction, so the model goes in without its API.
    withoutOperations: true,
    interactiveTransactions: false,
    dialects: ["sqlite"],
  },
  // A store without interactive transactions (Cloudflare D1, which generates as `sqlite`): the
  // service with no transaction, no hooks and no event hook (ADR-0067 §4).
  {
    label: "the shared fitness corpus, without interactive transactions",
    path: CORPUS,
    pkg: "fitness",
    present: ["fitness/service/createProgram.ts"],
    interactiveTransactions: false,
    dialects: ["sqlite"],
  },
] as const;

const ALL_DIALECTS = ["postgres", "sqlite", "mysql"] as const;

for (const corpus of CORPORA) describe(`service compile gate — ${corpus.label}`, () => {
  for (const layout of ["flat", "package"] as const satisfies readonly OutputLayout[]) {
    for (const dialect of "dialects" in corpus ? corpus.dialects : ALL_DIALECTS) {
      for (const [profile, options] of PROFILES) {
        test(`${layout} / ${dialect} [${profile}]: the service and its transport compile with zero diagnostics`, async () => {
          const root = "withoutOperations" in corpus ? await loadTenantWithoutOperations() : await loadCorpus(corpus.path);
          if ("rowCheck" in corpus) {
            root.apiGuard = "required";
            root.apiRowCheck = "on";
          }
          const dir = mkdtempSync(join(GEN_TMP, `service-compile-${layout}-${dialect}-`));
          try {
            await runGen({
              config: defineConfig({
                outDir: dir,
                extStyle: "js",
                dbImport: "~/db",
                dialect,
                outputLayout: layout,
                generators: [
                  entityFile(),
                  ...("queries" in corpus ? [queriesFile()] : []),
                  contractTypes(),
                  serviceFile("interactiveTransactions" in corpus ? { interactiveTransactions: corpus.interactiveTransactions } : undefined),
                  serviceRoutesFile(),
                  serviceRoutesHonoFile(),
                  apiClientFile(),
                ],
              }),
              metadata: root,
              projectRoot: dir,
            });
            if ("caller" in corpus) writeFileSync(join(dir, "caller.ts"), layout === "flat" ? corpus.caller.replace("./acme/desk/TaskTicket", "./TaskTicket") : corpus.caller);
            const files = emittedTs(dir);
            const rel = files.map((f) => f.slice(dir.length + 1).split("\\").join("/"));
            // The tier is present by name, so the gate cannot pass on an empty service.
            expect(rel).toContain(`${corpus.pkg}/service/index.ts`);
            for (const p of corpus.present) expect(rel).toContain(p);
            if ("rowCheck" in corpus) expect(readFileSync(join(dir, corpus.present[0]), "utf8")).toContain("await prepare(input);");
            expect(rel).toContain(`${corpus.pkg}/transport/fastify.ts`);
            expect(rel).toContain(`${corpus.pkg}/transport/hono.ts`);
            writeFileSync(join(dir, "package.json"), JSON.stringify({ type: "module" }));
            const program = ts.createProgram(files, { ...options, noEmit: true });
            const diagnostics = ts.getPreEmitDiagnostics(program).map((d) => {
              const where =
                d.file && d.start !== undefined
                  ? `${d.file.fileName.slice(dir.length + 1)}:${d.file.getLineAndCharacterOfPosition(d.start).line + 1} `
                  : "";
              return `${where}${ts.flattenDiagnosticMessageText(d.messageText, "\n")}`;
            });
            expect(diagnostics).toEqual([]);
          } finally {
            rmSync(dir, { recursive: true, force: true });
          }
        });
      }
    }
  }
});
