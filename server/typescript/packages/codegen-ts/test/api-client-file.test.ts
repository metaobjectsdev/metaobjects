// The API client generator (`api-client`): one typed fetch client per api.operational over the
// routes the service serves. This file holds the walk, the paths, the emitted text, the client's
// behaviour against a stub fetch, the reference twin and the compile gate. The round trip against
// the generated service routes is in `integration-tests/test/api-client-roundtrip.test.ts`.
import { describe, expect, test, setDefaultTimeout } from "bun:test";
import { mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import ts from "typescript";
import { InMemoryStringSource, loadUris, MetaDataLoader, type MetaRoot } from "@metaobjectsdev/metadata";
import { apiClientFile, contractTypes, serviceRoutesFile, serviceFile, entityFile } from "../src/generators/index.js";
import { apiClientFile as refApiClientFile } from "../src/reference/api-client.js";
import { defineConfig, runGen, type OutputLayout } from "../src/index.js";
import { apiClientPath, apiClientsOf, apiVariableName, serviceModelOf } from "../src/service-walk.js";
import { makeScratchDir, removeTree } from "../src/scratch-dir.js";
import type { Generator } from "../src/generator.js";
import { COMPILE_TEST_TIMEOUT_MS } from "./compile-timeout.js";

setDefaultTimeout(COMPILE_TEST_TIMEOUT_MS);

const FIXTURES = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "..", "..", "fixtures");
const OPERATIONS = join(FIXTURES, "api-contract-conformance", "operations", "meta.json");
const BEARER = join(FIXTURES, "contract-conformance", "operations-bearer", "meta.json");
const RULES = join(FIXTURES, "api-contract-conformance", "rules", "meta.json");

async function loadFile(path: string): Promise<MetaRoot> {
  const result = await loadUris([pathToFileURL(path).href]);
  if (result.errors.length > 0) throw new Error(`${path}: ${result.errors.map((e) => e.message).join("; ")}`);
  return result.root;
}

async function load(pkg: string, children: unknown[]): Promise<MetaRoot> {
  const result = await new MetaDataLoader({ strict: true }).load([
    new InMemoryStringSource(JSON.stringify({ "metadata.root": { package: pkg, children } }), { id: "client.json" }),
  ]);
  expect(result.errors.map((e) => e.message)).toEqual([]);
  return result.root;
}

/** The files `generators` write for `root`, by path under the target, plus any run warnings. */
async function genWithWarnings(
  root: MetaRoot,
  generators: Generator[],
  layout: OutputLayout = "package",
  apiPrefix = "/api",
): Promise<{ files: Record<string, string>; warnings: readonly string[] }> {
  const dir = makeScratchDir("api-client-");
  try {
    const r = await runGen({
      config: defineConfig({ outDir: "gen", extStyle: "js", dialect: "postgres", outputLayout: layout, apiPrefix, generators }),
      metadata: root,
      projectRoot: dir,
      dryRun: true,
    });
    const out = join(dir, "gen");
    const files = Object.fromEntries([...(r.rendered ?? new Map<string, string>())].map(([path, content]) => [path.slice(out.length + 1), content]));
    return { files, warnings: r.warnings };
  } finally {
    removeTree(dir);
  }
}

/** The files `generators` write for `root`, by path under the target. */
async function gen(root: MetaRoot, generators: Generator[], layout: OutputLayout = "package", apiPrefix = "/api"): Promise<Record<string, string>> {
  return (await genWithWarnings(root, generators, layout, apiPrefix)).files;
}

const clients = (files: Record<string, string>) => Object.keys(files).filter((p) => p.includes("client/")).sort();

describe("api-client — the walk", () => {
  test("one client per api.operational, its operations the service walk's, in model order", async () => {
    const root = await loadFile(OPERATIONS);
    const [notes, ...rest] = apiClientsOf(root);
    expect(rest).toEqual([]);
    expect(notes!.name).toBe("Notes");
    expect(notes!.package).toBe("acme::notes");
    expect(notes!.operations.map((o) => o.name)).toEqual(["noteCount", "searchNotes", "postMessage", "clearDrafts", "renameNote", "pinNotes", "noteDigest", "noteRecord", "noteRecords"]);
    // The same records the routes are mounted from: the method, path and key agree by construction.
    const served = serviceModelOf(root)[0]!.operations;
    for (const op of notes!.operations) expect(served).toContainEqual(op);
    expect(notes!.addressVariable).toBe("NOTES_ADDRESS");
    expect(notes!.credentialVariable).toBe("NOTES_CREDENTIAL");
    expect(notes!.bearer).toBe(false);
  });

  test("a granted API presents a bearer token, naming the credentials its grants declare", async () => {
    const [api] = apiClientsOf(await loadFile(BEARER));
    expect(api!.name).toBe("ShipmentApi");
    expect(api!.bearer).toBe(true);
    expect(api!.credentials).toEqual(["acme::shipping::Shop.carrierKey"]);
    expect(api!.addressVariable).toBe("SHIPMENT_API_ADDRESS");
    expect(api!.credentialVariable).toBe("SHIPMENT_API_CREDENTIAL");
  });

  test("the variable names are the names contract's: the API name in upper snake case", () => {
    expect(apiVariableName("PaymentsApi", "address")).toBe("PAYMENTS_API_ADDRESS");
    expect(apiVariableName("larkspur", "credential")).toBe("LARKSPUR_CREDENTIAL");
  });

  test("an operation two APIs declare identically is a method of each client", async () => {
    const op = { "operation.query": { name: "ping", "@outputRef": "Pong", "@public": true } };
    const root = await load("acme::versioned", [
      { "object.value": { name: "Pong", children: [{ "field.string": { name: "at" } }] } },
      { "api.operational": { name: "V1", children: [op] } },
      { "api.operational": { name: "V2", children: [op] } },
    ]);
    expect(apiClientsOf(root).map((c) => [c.name, c.operations.map((o) => o.name)])).toEqual([["V1", ["ping"]], ["V2", ["ping"]]]);
    expect(apiClientPath("acme::versioned", "V2")).toBe("acme/versioned/client/V2Client.ts");
  });

  test("a model with no api.operational writes no client", async () => {
    const root = await load("acme::plain", [
      { "object.entity": { name: "Thing", children: [
        { "source.rdb": { "@table": "things" } },
        { "field.long": { name: "id" } },
        { "identity.primary": { name: "pk", "@fields": ["id"] } },
      ] } },
    ]);
    expect(clients(await gen(root, [contractTypes(), apiClientFile()]))).toEqual([]);
  });
});

describe("api-client — what it writes", () => {
  test("the file sits under the API's package, in either layout", async () => {
    const root = await loadFile(OPERATIONS);
    for (const layout of ["flat", "package"] as const) {
      expect(clients(await gen(root, [contractTypes(), apiClientFile()], layout))).toEqual(["acme/notes/client/NotesClient.ts"]);
    }
  });

  test("each method calls its operation's route, with the key, input and list query the routes read", async () => {
    const files = await gen(await loadFile(OPERATIONS), [contractTypes(), apiClientFile()]);
    const text = files["acme/notes/client/NotesClient.ts"]!;
    expect(text).toContain('from "../operations.contract.js";');
    expect(text).toContain('noteCount: (opts) => call("GET", "/api/noteCount", undefined, undefined, opts),');
    // A GET carries its input in the query string; a POST in the body.
    expect(text).toContain('searchNotes: (input, opts) => call("GET", "/api/search/notes", { ...input }, undefined, opts),');
    expect(text).toContain('postMessage: (input, opts) => call("POST", "/api/messages", undefined, input, opts),');
    // A command with no output answers 204: void.
    expect(text).toContain("clearDrafts(opts?: NotesClientCallOptions): Promise<NotesClientResult<void, ClearDraftsError>>;");
    // A keyed command: the key fills the path, and the borrowed member is not the caller's to send.
    expect(text).toContain('renameNote(id: number | string, input: Omit<RenameNoteInput, "noteId">, opts?: NotesClientCallOptions)');
    expect(text).toContain("call(\"PUT\", `/api/notes/${encodeURIComponent(String(id))}/title`, undefined, input, opts)");
    // An input that holds only the borrowed key: no input parameter at all.
    expect(text).toContain("noteDigest(id: number | string, opts?: NotesClientCallOptions)");
    // A list of keys is many rows: the list travels in the body and no key is in the path.
    expect(text).toContain("pinNotes(input: PinNotesInput, opts?: NotesClientCallOptions)");
    expect(text).toContain('call("POST", "/api/notes/pinNotes", undefined, input, opts)');
    // Not granted: no credential variable is read.
    expect(text).not.toContain("NOTES_CREDENTIAL");
    expect(text).toContain('variable("NOTES_ADDRESS")');
  });

  test("a granted API defaults its token to the credential variable; a target-row output is the entity's contract type", async () => {
    const files = await gen(await loadFile(BEARER), [contractTypes(), apiClientFile()]);
    const text = files["acme/shipping/client/ShipmentApiClient.ts"]!;
    expect(text).toContain('return options.token ?? variable("SHIPMENT_API_CREDENTIAL");');
    expect(text).toContain("acme::shipping::Shop.carrierKey");
    expect(text).toContain('import type { Shipment } from "../Shipment.contract.js";');
    expect(text).toContain("Promise<ShipmentApiClientResult<Shipment, BookShipmentError>>");
    // A @many query takes the list query.
    expect(text).toContain("openShipments(query?: ShipmentApiClientListQuery, opts?: ShipmentApiClientCallOptions)");
    expect(text).toContain("export type ShipmentApiClientListQuery =");
  });

  test("an empty prefix calls the routes at the root", async () => {
    const files = await gen(await loadFile(OPERATIONS), [contractTypes(), apiClientFile()], "package", "");
    expect(files["acme/notes/client/NotesClient.ts"]).toContain('call("GET", "/noteCount", undefined, undefined, opts)');
  });

  test("the reference twin writes the same bytes", async () => {
    for (const path of [OPERATIONS, BEARER, RULES]) {
      const root = await loadFile(path);
      for (const layout of ["flat", "package"] as const) {
        const builtin = await gen(root, [contractTypes(), apiClientFile()], layout);
        const owned = await gen(root, [contractTypes(), refApiClientFile()], layout);
        expect(clients(builtin).length).toBeGreaterThan(0);
        expect(owned).toEqual(builtin);
      }
    }
  });

  test("a run writes the same bytes twice", async () => {
    const root = await loadFile(BEARER);
    expect(await gen(root, [contractTypes(), apiClientFile()])).toEqual(await gen(root, [contractTypes(), apiClientFile()]));
  });
});

// ---------------------------------------------------------------------------------------------
// Behaviour: the emitted client against a stub fetch. It imports only types, so it runs as is.
// ---------------------------------------------------------------------------------------------

interface Seen {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: string | undefined;
}

type Reply = { status: number; body?: string };

function stubFetch(reply: Reply, seen: Seen[]) {
  return async (url: string, init: { method: string; headers: Record<string, string>; body?: string }) => {
    seen.push({ url, method: init.method, headers: init.headers, body: init.body });
    return new Response(reply.status === 204 ? null : (reply.body ?? ""), { status: reply.status });
  };
}

async function clientModule(path: string, file: string): Promise<Record<string, (...args: unknown[]) => unknown>> {
  const dir = mkdtempSync(join(import.meta.dir, "tmp-api-client-run-"));
  try {
    const files = await gen(await loadFile(path), [contractTypes(), apiClientFile()]);
    const target = join(dir, "client.ts");
    writeFileSync(target, files[file]!);
    return (await import(pathToFileURL(target).href)) as Record<string, (...args: unknown[]) => unknown>;
  } finally {
    removeTree(dir);
  }
}

type AnyClient = Record<string, (...args: unknown[]) => Promise<{ ok: boolean; status: number; value?: unknown; error?: unknown }>>;

describe("api-client — what the client does", () => {
  test("it calls the route with the input where the routes read it, and answers the output", async () => {
    const mod = await clientModule(OPERATIONS, "acme/notes/client/NotesClient.ts");
    const seen: Seen[] = [];
    const client = mod.createNotesClient!({ baseUrl: "https://notes.example/", fetch: stubFetch({ status: 200, body: '{"hits":2}' }, seen), headers: { "x-actor": "amy" } }) as AnyClient;
    expect(await client.searchNotes!({ q: "a b" }, { headers: { "x-grants": "notes.read" } })).toEqual({ ok: true, status: 200, value: { hits: 2 } });
    expect(seen[0]!.url).toBe("https://notes.example/api/search/notes?q=a+b");
    expect(seen[0]!.method).toBe("GET");
    expect(seen[0]!.body).toBeUndefined();
    expect(seen[0]!.headers).toEqual({ accept: "application/json", "x-actor": "amy", "x-grants": "notes.read" });

    await client.renameNote!(7, { title: "new" });
    expect(seen[1]).toMatchObject({ url: "https://notes.example/api/notes/7/title", method: "PUT", body: '{"title":"new"}' });
    expect(seen[1]!.headers["content-type"]).toBe("application/json");
  });

  test("a refusal answers the error body, typed by the operation", async () => {
    const mod = await clientModule(OPERATIONS, "acme/notes/client/NotesClient.ts");
    const client = mod.createNotesClient!({ baseUrl: "http://x", fetch: stubFetch({ status: 409, body: '{"error":"recipient_unknown"}' }, []) }) as AnyClient;
    expect(await client.postMessage!({ to: "nobody", text: "hi" })).toEqual({ ok: false, status: 409, error: { error: "recipient_unknown" } });
  });

  test("a 204 answers no value; a body the contract does not describe throws", async () => {
    const mod = await clientModule(OPERATIONS, "acme/notes/client/NotesClient.ts");
    const ok = mod.createNotesClient!({ baseUrl: "http://x", fetch: stubFetch({ status: 204 }, []) }) as AnyClient;
    expect(await ok.clearDrafts!()).toEqual({ ok: true, status: 204, value: undefined });
    const bad = mod.createNotesClient!({ baseUrl: "http://x", fetch: stubFetch({ status: 502, body: "<html>bad gateway</html>" }, []) }) as AnyClient;
    await expect(bad.clearDrafts!()).rejects.toThrow("Notes answered 502 with a body the contract does not describe");
  });

  test("a caller's header replaces the client's own in any letter case, and the call's wins over the client's", async () => {
    const mod = await clientModule(BEARER, "acme/shipping/client/ShipmentApiClient.ts");
    const seen: Seen[] = [];
    const client = mod.createShipmentApiClient!({
      baseUrl: "http://x",
      token: "k-1",
      headers: { Authorization: "Bearer client", Accept: "text/plain", "X-Actor": "amy" },
      fetch: stubFetch({ status: 200, body: "[]" }, seen),
    }) as AnyClient;
    await client.openShipments!();
    await client.openShipments!(undefined, { headers: { authorization: "Bearer call", "x-actor": "bo" } });
    const sent = seen.map((s) => Object.fromEntries(new Headers(s.headers)));
    expect(sent[0]).toEqual({ accept: "text/plain", authorization: "Bearer client", "x-actor": "amy" });
    expect(sent[1]).toEqual({ accept: "text/plain", authorization: "Bearer call", "x-actor": "bo" });
  });

  test("the address and the key come from the API's variables when no option gives them", async () => {
    const mod = await clientModule(BEARER, "acme/shipping/client/ShipmentApiClient.ts");
    const seen: Seen[] = [];
    const saved = { a: process.env.SHIPMENT_API_ADDRESS, c: process.env.SHIPMENT_API_CREDENTIAL };
    process.env.SHIPMENT_API_ADDRESS = "https://carrier.example";
    process.env.SHIPMENT_API_CREDENTIAL = "k-123";
    try {
      const client = mod.createShipmentApiClient!({ fetch: stubFetch({ status: 200, body: "[]" }, seen) }) as AnyClient;
      await client.openShipments!({ limit: 5, "filter[delivered][eq]": false });
      expect(seen[0]!.url).toBe("https://carrier.example/api/shipments/openShipments?limit=5&filter%5Bdelivered%5D%5Beq%5D=false");
      expect(seen[0]!.headers.authorization).toBe("Bearer k-123");
      // An option wins over the variable.
      const other = mod.createShipmentApiClient!({ baseUrl: "http://other", token: () => "k-9", fetch: stubFetch({ status: 200, body: "[]" }, seen) }) as AnyClient;
      await other.openShipments!();
      expect(seen[1]!.url).toBe("http://other/api/shipments/openShipments");
      expect(seen[1]!.headers.authorization).toBe("Bearer k-9");
      delete process.env.SHIPMENT_API_ADDRESS;
      expect(() => mod.createShipmentApiClient!({})).toThrow("ShipmentApiClient: no address. Pass baseUrl, or set SHIPMENT_API_ADDRESS.");
    } finally {
      for (const [k, v] of [["SHIPMENT_API_ADDRESS", saved.a], ["SHIPMENT_API_CREDENTIAL", saved.c]] as const) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    }
  });
});

// ---------------------------------------------------------------------------------------------
// The compile gate: the client and the contract types it imports, built with the real compiler.
// ---------------------------------------------------------------------------------------------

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
      } else if (/\.ts$/.test(n)) out.push(f);
    }
  };
  walk(dir);
  return out.sort();
}

const COMPILE_CORPORA = [
  { label: "the operations corpus", path: OPERATIONS, client: "acme/notes/client/NotesClient.ts" },
  { label: "a granted API (operations-bearer)", path: BEARER, client: "acme/shipping/client/ShipmentApiClient.ts" },
  { label: "the rules corpus", path: RULES, client: "acme/purchasing/client/PurchasingClient.ts" },
] as const;

for (const corpus of COMPILE_CORPORA) describe(`api-client compile gate — ${corpus.label}`, () => {
  for (const layout of ["flat", "package"] as const) {
    for (const [profile, options] of PROFILES) {
      test(`${layout} [${profile}]: the client and the contract types compile with zero diagnostics`, async () => {
        const root = await loadFile(corpus.path);
        // Inside the package tree, so `zod` resolves through this package's node_modules.
        const dir = mkdtempSync(join(import.meta.dir, `tmp-api-client-compile-${layout}-`));
        try {
          await runGen({
            config: defineConfig({ outDir: dir, extStyle: "js", dialect: "postgres", outputLayout: layout, apiPrefix: "/api", generators: [contractTypes(), apiClientFile()] }),
            metadata: root,
            projectRoot: dir,
          });
          const files = emittedTs(dir);
          const rel = files.map((f) => f.slice(dir.length + 1).split("\\").join("/"));
          // The client is present by name, so the gate cannot pass on an empty tree.
          expect(rel).toContain(corpus.client);
          writeFileSync(join(dir, "package.json"), JSON.stringify({ type: "module" }));
          const program = ts.createProgram(files, { ...options, noEmit: true });
          const diagnostics = ts.getPreEmitDiagnostics(program).map((d) => {
            const where = d.file && d.start !== undefined ? `${d.file.fileName.slice(dir.length + 1)}:${d.file.getLineAndCharacterOfPosition(d.start).line + 1} ` : "";
            return `${where}${ts.flattenDiagnosticMessageText(d.messageText, "\n")}`;
          });
          expect(diagnostics).toEqual([]);
        } finally {
          removeTree(dir);
        }
      });
    }
  }
});

// The service generators are not needed for a client, and a client is not needed for a service:
// each runs without the other.
test("the client runs beside the service tier and changes none of its files", async () => {
  const root = await loadFile(OPERATIONS);
  const tier = [entityFile(), contractTypes(), serviceFile(), serviceRoutesFile()];
  const without = await gen(root, tier);
  const withClient = await gen(root, [...tier, apiClientFile()]);
  for (const [path, content] of Object.entries(without)) expect(withClient[path]).toBe(content);
  expect(clients(withClient)).toEqual(["acme/notes/client/NotesClient.ts"]);
});

// ---------------------------------------------------------------------------------------------
// Sourceless entity targets (entity with a key and no table) and non-silent skips.
// ---------------------------------------------------------------------------------------------

const SOURCELESS_MAIL_MODEL = [
  {
    "object.value": {
      name: "EmailMeta",
      children: [{ "field.string": { name: "providerId" } }],
    },
  },
  {
    "object.entity": {
      name: "Email",
      children: [
        { "field.string": { name: "email_id" } },
        { "field.string": { name: "to", "@required": true } },
        { "field.string": { name: "subject" } },
        { "field.object": { name: "meta", "@objectRef": "EmailMeta" } },
        { "identity.primary": { name: "pk", "@fields": ["email_id"] } },
      ],
    },
  },
  {
    "object.value": {
      name: "SendEmailInput",
      children: [
        { "field.string": { name: "to", "@required": true } },
        { "field.string": { name: "subject", "@required": true } },
      ],
    },
  },
  {
    "object.value": {
      name: "CancelEmailInput",
      children: [
        { "field.string": { name: "emailId", extends: "Email.email_id" } },
        { "field.string": { name: "reason" } },
      ],
    },
  },
  {
    "api.operational": {
      name: "MailApi",
      children: [
        {
          "operation.query": {
            name: "getEmail",
            "@outputRef": "Email",
            "@public": true,
            children: [{ "binding.rest": { name: "http", "@method": "GET", "@path": "/emails/{email_id}" } }],
          },
        },
        {
          "operation.query": {
            name: "listEmails",
            "@outputRef": "Email",
            "@many": true,
            "@public": true,
            children: [{ "binding.rest": { name: "http", "@method": "GET", "@path": "/emails" } }],
          },
        },
        {
          "operation.command": {
            name: "sendEmail",
            "@inputRef": "SendEmailInput",
            "@outputRef": "Email",
            "@errors": ["invalid_recipient"],
            "@public": true,
            children: [{ "binding.rest": { name: "http", "@method": "POST", "@path": "/emails" } }],
          },
        },
        {
          "operation.command": {
            name: "cancelEmail",
            "@inputRef": "CancelEmailInput",
            "@outputRef": "Email",
            "@errors": ["already_sent"],
            "@public": true,
            children: [{ "binding.rest": { name: "http", "@method": "POST", "@path": "/emails/{email_id}/cancel" } }],
          },
        },
      ],
    },
  },
];

describe("api-client — entity with a key and no table", () => {
  test("writes the client and its contracts, with zero warnings, and the reference twin matches", async () => {
    const root = await load("acme::mail", SOURCELESS_MAIL_MODEL);
    expect(apiClientsOf(root).map((c) => [c.name, c.operations.map((o) => o.name)])).toEqual([
      ["MailApi", ["getEmail", "listEmails", "sendEmail", "cancelEmail"]],
    ]);

    for (const layout of ["flat", "package"] as const) {
      const { files, warnings } = await genWithWarnings(root, [contractTypes(), apiClientFile()], layout);
      expect(warnings).toEqual([]);
      expect(clients(files)).toEqual(["acme/mail/client/MailApiClient.ts"]);
      const clientText = files["acme/mail/client/MailApiClient.ts"]!;
      expect(clientText).toContain("getEmail(id: number | string, opts?: MailApiClientCallOptions): Promise<MailApiClientResult<GetEmailOutput, GetEmailError>>;");
      expect(clientText).toContain("call(\"GET\", `/api/emails/${encodeURIComponent(String(id))}`, undefined, undefined, opts)");
      expect(clientText).toContain("listEmails(query?: MailApiClientListQuery, opts?: MailApiClientCallOptions): Promise<MailApiClientResult<ListEmailsOutput, ListEmailsError>>;");
      expect(clientText).toContain("sendEmail(input: SendEmailInput, opts?: MailApiClientCallOptions): Promise<MailApiClientResult<Email, SendEmailError>>;");
      expect(clientText).toContain('cancelEmail(id: number | string, input: Omit<CancelEmailInput, "emailId">, opts?: MailApiClientCallOptions): Promise<MailApiClientResult<Email, CancelEmailError>>;');
      const owned = await gen(root, [contractTypes(), refApiClientFile()], layout);
      expect(owned).toEqual(files);
    }
  });

  for (const layout of ["flat", "package"] as const) {
    for (const [profile, options] of PROFILES) {
      test(`${layout} [${profile}]: client and contract types for a sourceless entity compile with zero diagnostics`, async () => {
        const root = await load("acme::mail", SOURCELESS_MAIL_MODEL);
        const dir = mkdtempSync(join(import.meta.dir, `tmp-api-client-sourceless-${layout}-`));
        try {
          await runGen({
            config: defineConfig({ outDir: dir, extStyle: "js", dialect: "postgres", outputLayout: layout, apiPrefix: "/api", generators: [contractTypes(), apiClientFile()] }),
            metadata: root,
            projectRoot: dir,
          });
          const files = emittedTs(dir);
          const rel = files.map((f) => f.slice(dir.length + 1).split("\\").join("/"));
          expect(rel).toContain("acme/mail/client/MailApiClient.ts");
          writeFileSync(join(dir, "package.json"), JSON.stringify({ type: "module" }));
          const program = ts.createProgram(files, { ...options, noEmit: true });
          const diagnostics = ts.getPreEmitDiagnostics(program).map((d) => {
            const where = d.file && d.start !== undefined ? `${d.file.fileName.slice(dir.length + 1)}:${d.file.getLineAndCharacterOfPosition(d.start).line + 1} ` : "";
            return `${where}${ts.flattenDiagnosticMessageText(d.messageText, "\n")}`;
          });
          expect(diagnostics).toEqual([]);
        } finally {
          removeTree(dir);
        }
      });
    }
  }

  test("running beside service and service-routes does not emit broken service files for the sourceless entity", async () => {
    const root = await load("acme::mail", SOURCELESS_MAIL_MODEL);
    const { files, warnings } = await genWithWarnings(root, [entityFile(), contractTypes(), serviceFile(), serviceRoutesFile(), apiClientFile()]);
    expect(warnings.filter((w) => w.startsWith("api-client:") || w.startsWith("contract-types:"))).toEqual([]);
    expect(clients(files)).toEqual(["acme/mail/client/MailApiClient.ts"]);
    expect(Object.keys(files).filter((p) => p.includes("/service/") || p.includes("/transport/"))).toEqual([]);
  });

  test("the generated client for a sourceless entity calls the routes at runtime", async () => {
    const dir = mkdtempSync(join(import.meta.dir, "tmp-api-client-sourceless-run-"));
    try {
      const root = await load("acme::mail", SOURCELESS_MAIL_MODEL);
      const files = await gen(root, [contractTypes(), apiClientFile()]);
      const target = join(dir, "client.ts");
      writeFileSync(target, files["acme/mail/client/MailApiClient.ts"]!);
      const mod = (await import(pathToFileURL(target).href)) as Record<string, (...args: unknown[]) => unknown>;
      const seen: Seen[] = [];
      const client = mod.createMailApiClient!({
        baseUrl: "https://mail.example",
        fetch: stubFetch({ status: 200, body: '{"email_id":"em-1","to":"a@b.example","subject":"hi","meta":null}' }, seen),
      }) as AnyClient;
      const got = await client.getEmail!("em-1");
      expect(got).toEqual({ ok: true, status: 200, value: { email_id: "em-1", to: "a@b.example", subject: "hi", meta: null } });
      expect(seen[0]).toMatchObject({ url: "https://mail.example/api/emails/em-1", method: "GET" });
    } finally {
      removeTree(dir);
    }
  });

  test("primary key fields on a sourceless entity contract answer type are required without @required", async () => {
    const root = await load("acme::acct", [
      {
        "object.entity": {
          name: "Account",
          children: [
            { "field.long": { name: "id" } },
            { "field.string": { name: "nickname" } },
            { "identity.primary": { name: "pk", "@fields": ["id"] } },
          ],
        },
      },
      {
        "api.operational": {
          name: "AccountApi",
          children: [
            {
              "operation.query": {
                name: "getAccount",
                "@outputRef": "Account",
                "@public": true,
                children: [{ "binding.rest": { name: "http", "@method": "GET", "@path": "/accounts/{id}" } }],
              },
            },
          ],
        },
      },
    ]);
    for (const [profile, options] of PROFILES) {
      const dir = mkdtempSync(join(import.meta.dir, "tmp-api-client-sourceless-pk-"));
      try {
        await runGen({
          config: defineConfig({ outDir: dir, extStyle: "js", dialect: "postgres", outputLayout: "package", apiPrefix: "/api", generators: [contractTypes(), apiClientFile()] }),
          metadata: root,
          projectRoot: dir,
        });
        const contractPath = join(dir, "acme/acct/Account.contract.ts");
        const contractText = readFileSync(contractPath, "utf-8");
        expect(contractText).toContain("id: number;");
        expect(contractText).not.toContain("id?:");
        const consumer = join(dir, "consumer.ts");
        writeFileSync(
          consumer,
          [
            `import { createAccountApiClient } from "./acme/acct/client/AccountApiClient.js";`,
            `export async function readAccountId(baseUrl: string): Promise<number> {`,
            `  const client = createAccountApiClient({ baseUrl });`,
            `  const res = await client.getAccount(42);`,
            `  if (!res.ok) throw new Error(res.error.error);`,
            `  const id: number = res.value.id;`,
            `  return id;`,
            `}`,
          ].join("\n"),
        );
        writeFileSync(join(dir, "package.json"), JSON.stringify({ type: "module" }));
        const files = emittedTs(dir);
        const program = ts.createProgram(files, { ...options, noEmit: true });
        const diagnostics = ts.getPreEmitDiagnostics(program).map((d) => {
          const where = d.file && d.start !== undefined ? `${d.file.fileName.slice(dir.length + 1)}:${d.file.getLineAndCharacterOfPosition(d.start).line + 1} ` : "";
          return `[${profile}] ${where}${ts.flattenDiagnosticMessageText(d.messageText, "\n")}`;
        });
        expect(diagnostics).toEqual([]);
      } finally {
        removeTree(dir);
      }
    }
  });
});

describe("api-client — never silent when an operation cannot get a client", () => {
  test("warns with API, operation and reason when a target entity has a composite primary key", async () => {
    const root = await load("acme::comp", [
      {
        "object.entity": {
          name: "TenantItem",
          children: [
            { "field.string": { name: "tenantId" } },
            { "field.string": { name: "code" } },
            { "identity.primary": { name: "pk", "@fields": ["tenantId", "code"] } },
          ],
        },
      },
      {
        "api.operational": {
          name: "ItemApi",
          children: [
            {
              "operation.query": {
                name: "getItem",
                "@outputRef": "TenantItem",
                "@public": true,
                children: [{ "binding.rest": { name: "http", "@method": "GET", "@path": "/items/{tenantId}/{code}" } }],
              },
            },
          ],
        },
      },
    ]);
    const { files, warnings } = await genWithWarnings(root, [contractTypes(), apiClientFile()]);
    expect(clients(files)).toEqual([]);
    expect(warnings.some((w) => w.includes("api-client") && w.includes("ItemApi") && w.includes("getItem") && /composite primary key/i.test(w))).toBe(true);
  });

  test("warns with API, operation and reason when a target entity has no primary identity and no relational source", async () => {
    const root = await load("acme::nokey", [
      {
        "object.entity": {
          name: "Loose",
          children: [{ "field.string": { name: "label" } }],
        },
      },
      {
        "api.operational": {
          name: "LooseApi",
          children: [
            {
              "operation.query": {
                name: "getLoose",
                "@outputRef": "Loose",
                "@public": true,
              },
            },
          ],
        },
      },
    ]);
    const { files, warnings } = await genWithWarnings(root, [contractTypes(), apiClientFile()]);
    expect(clients(files)).toEqual([]);
    expect(warnings.some((w) => w.includes("api-client") && w.includes("LooseApi") && w.includes("getLoose") && /primary/i.test(w))).toBe(true);
    expect(warnings.some((w) => w.includes("contract-types") && w.includes("getLoose") && w.includes("Loose"))).toBe(true);
  });

  test("warns with API, operation and reason when a target entity is abstract", async () => {
    const root = await load("acme::abs", [
      {
        "object.entity": {
          name: "AbstractThing",
          abstract: true,
          children: [
            { "field.string": { name: "id" } },
            { "identity.primary": { name: "pk", "@fields": ["id"] } },
          ],
        },
      },
      {
        "api.operational": {
          name: "ThingApi",
          children: [
            {
              "operation.query": {
                name: "getThing",
                "@outputRef": "AbstractThing",
                "@public": true,
              },
            },
          ],
        },
      },
    ]);
    const { files, warnings } = await genWithWarnings(root, [contractTypes(), apiClientFile()]);
    expect(clients(files)).toEqual([]);
    expect(warnings.some((w) => w.includes("api-client") && w.includes("ThingApi") && w.includes("getThing") && /abstract/i.test(w))).toBe(true);
  });

  test("emits valid operations and still warns on skipped ones in the same API", async () => {
    const root = await load("acme::mixed", [
      {
        "object.value": {
          name: "Pong",
          children: [{ "field.string": { name: "ok" } }],
        },
      },
      {
        "object.entity": {
          name: "Pair",
          children: [
            { "field.string": { name: "a" } },
            { "field.string": { name: "b" } },
            { "identity.primary": { name: "pk", "@fields": ["a", "b"] } },
          ],
        },
      },
      {
        "api.operational": {
          name: "MixedApi",
          children: [
            { "operation.query": { name: "ping", "@outputRef": "Pong", "@public": true } },
            { "operation.query": { name: "listPairs", "@outputRef": "Pair", "@many": true, "@public": true } },
          ],
        },
      },
    ]);
    const { files, warnings } = await genWithWarnings(root, [contractTypes(), apiClientFile()]);
    expect(clients(files)).toEqual(["acme/mixed/client/MixedApiClient.ts"]);
    expect(files["acme/mixed/client/MixedApiClient.ts"]).toContain("ping(");
    expect(files["acme/mixed/client/MixedApiClient.ts"]).not.toContain("listPairs(");
    expect(warnings.some((w) => w.includes("api-client") && w.includes("MixedApi") && w.includes("listPairs") && /composite primary key/i.test(w))).toBe(true);
  });

  test("does not warn when a caller's own filter excludes a target entity", async () => {
    const root = await load("acme::mail", SOURCELESS_MAIL_MODEL);
    const { files, warnings } = await genWithWarnings(root, [contractTypes(), apiClientFile({ filter: () => false })]);
    expect(clients(files)).toEqual([]);
    expect(warnings.filter((w) => w.startsWith("api-client:"))).toEqual([]);
  });
});
