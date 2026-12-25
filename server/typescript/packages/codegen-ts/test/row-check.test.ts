// ADR-0073 in the TypeScript generators: which question the generated service asks and where, what
// the flat routes refuse, what the security plan covers, and the policy generator's own seam. The
// shared `guarded/row-check` corpus gates the answers; here is what no request can tell apart.

import { describe, expect, test } from "bun:test";
import ts from "typescript";
import { InMemoryStringSource, MetaDataLoader, type MetaRoot } from "@metaobjectsdev/metadata";
import { librarySources } from "@metaobjectsdev/metadata/library";
import { contractTypes, entityFile, iamPolicyFile, routesFile, routesFileHono, securityTests, serviceFile } from "../src/generators/index.js";
import { defineConfig, runGen, securityTestPlan, type Generator } from "../src/index.js";
import { iamPolicyFile as referenceIamPolicy } from "../src/reference/iam-policy.js";
import { routesFile as referenceRoutes } from "../src/reference/routes.js";
import { routesFileHono as referenceRoutesHono } from "../src/reference/routes-hono.js";
import { makeScratchDir, removeTree } from "../src/scratch-dir.js";

const pk = { "identity.primary": { name: "pk", "@fields": "id", "@generation": "increment" } };
const NOTE = {
  "object.entity": {
    name: "Note",
    children: [
      { "source.rdb": { "@table": "notes" } },
      { "field.long": { name: "id" } },
      { "field.string": { name: "title", "@required": true, "@maxLength": 80 } },
      {
        "field.enum": {
          name: "status", "@values": ["draft", "filed"], "@default": "draft",
          children: [
            { "transition.action": { name: "file", "@from": ["draft"], "@to": "filed" } },
            { "transition.action": { name: "reopen", "@from": ["filed"], "@to": "draft", "@public": true } },
          ],
        },
      },
      pk,
    ],
  },
};
const TPH = [
  {
    "object.entity": {
      name: "Asset", "@discriminator": "kind",
      children: [
        { "source.rdb": { "@table": "assets" } },
        { "field.long": { name: "id" } },
        { "field.enum": { name: "kind", "@required": true, "@values": ["Doc", "Clip"] } },
        { "field.string": { name: "title", "@required": true, "@maxLength": 80 } },
        pk,
      ],
    },
  },
  { "object.entity": { name: "Doc", extends: "Asset", "@discriminatorValue": "Doc", children: [{ "field.int": { name: "pages" } }] } },
];

async function load(opts: { children?: unknown[]; rowCheck?: "on" | "off"; iam?: boolean } = {}): Promise<MetaRoot> {
  const { root, errors } = await new MetaDataLoader({ strict: true }).load([
    ...(opts.iam === true ? librarySources(["iam/db"]) : []),
    new InMemoryStringSource(JSON.stringify({ "metadata.root": { package: "acme", children: opts.children ?? [NOTE] } })),
  ]);
  expect(errors.map((e) => e.message)).toEqual([]);
  root.apiGuard = "required";
  if (opts.rowCheck !== undefined) root.apiRowCheck = opts.rowCheck;
  return root;
}

/** The generated text by file name without its extension (`updateNote`). */
async function generate(root: MetaRoot, ...generators: Generator[]): Promise<Record<string, string>> {
  const dir = makeScratchDir("row-check-");
  try {
    const run = await runGen({
      config: defineConfig({ outDir: "gen", extStyle: "none", dialect: "postgres", dbImport: "../db", generators }),
      metadata: root,
      projectRoot: dir,
      dryRun: true,
    });
    return Object.fromEntries([...(run.rendered ?? new Map<string, string>())].map(([path, text]) => [path.replace(/^.*\/|\.ts$/g, ""), text]));
  } finally {
    removeTree(dir);
  }
}

const count = (text: string, part: string): number => text.split(part).length - 1;
/** Each part is present, after the one before it. */
function inOrder(text: string, ...parts: string[]): void {
  let at = -1;
  for (const part of parts) {
    const next = text.indexOf(part, at + 1);
    expect(next, `${part}\nin\n${text}`).toBeGreaterThan(at);
    at = next;
  }
}

const GATE = (p: string, tx = "tx") => `await checkPermission(deps.policy, "acme.Note.${p}", opts.actor, undefined, undefined, ${tx});`;
const ROW = (p: string, row: string, input: string, tx = "tx") => `await checkPermission(deps.policy, "acme.Note.${p}", opts.actor, ${row}, ${input}, ${tx});`;

describe("the generated service with api.rowCheck on", () => {
  test("a read asks, reads, answers a missing row 404, and asks again with the row", async () => {
    const { getNote } = await generate(await load({ rowCheck: "on" }), entityFile(), serviceFile());
    inOrder(getNote!, GATE("get", "db"), "readOne(", "notFound();", ROW("get", "row", "undefined", "db"), "return row");
  });

  test("an update validates before the row check, and the before hook and the write come after it", async () => {
    const { updateNote } = await generate(await load({ rowCheck: "on" }), entityFile(), serviceFile());
    inOrder(updateNote!, "inWriteTransaction(", GATE("update"), "loadForWrite(", "notFound();", "await prepare(patch);", ROW("update", "current", "data"), "hooks.beforeUpdateNote(", "updateRow(");
    expect(count(updateNote!, "await checkPermission(")).toBe(2);
  });

  test("a delete asks about the row under its lock, before its hook", async () => {
    const { deleteNote } = await generate(await load({ rowCheck: "on" }), entityFile(), serviceFile());
    inOrder(deleteNote!, GATE("delete"), "loadForWrite(", "notFound();", ROW("delete", "current", "undefined"), "beforeDeleteNote", "deleteRow");
  });

  test("a create has no row, so it asks again with the validated input", async () => {
    const { createNote } = await generate(await load({ rowCheck: "on" }), entityFile(), serviceFile());
    inOrder(createNote!, GATE("create"), ROW("create", "undefined", "values"), "insertRow(");
  });

  test("a create that takes null is judged on the validated input, and its hook gets the plain type", async () => {
    const children = [...NOTE["object.entity"].children, { "field.string": { name: "body" } }];
    const note = { "object.entity": { ...NOTE["object.entity"], children } };
    const { createNote } = await generate(await load({ children: [note], rowCheck: "on" }), entityFile(), contractTypes(), serviceFile());
    inOrder(createNote!, "validateBody(NoteInsertWithNullsSchema, given", "await prepare(input);", ROW("create", "undefined", "values"),
      "so a null may still be in it.", "hooks.beforeCreateNote(input as ", "insertRow(");
  });

  test("a transition gains the gate in front of the load; a public one asks neither question", async () => {
    const { fileNote, reopenNote } = await generate(await load({ rowCheck: "on" }), entityFile(), serviceFile());
    inOrder(fileNote!, GATE("file"), "loadForWrite(", "notFound();", ROW("file", "current", "undefined"), "checkState(");
    expect(reopenNote).not.toContain("checkPermission");
  });

  test("a list asks once, with no row", async () => {
    const on = await generate(await load({ rowCheck: "on" }), entityFile(), serviceFile());
    const off = await generate(await load(), entityFile(), serviceFile());
    expect(count(on.listNotes!, "await checkPermission(")).toBe(1);
    expect(on.listNotes).toBe(off.listNotes!);
  });

  test("an inheritance subtype's row is asked about after the discriminator hid the others", async () => {
    const files = await generate(await load({ children: TPH, rowCheck: "on" }), entityFile(), serviceFile());
    for (const op of ["getDoc", "updateDoc", "deleteDoc"]) {
      expect(count(files[op]!, "await checkPermission("), op).toBe(2);
      inOrder(files[op]!, "await checkPermission(", "notFound();", "await checkPermission(");
    }
  });

  test("a store with no interactive transaction still asks, and the file says the row may be out of date", async () => {
    const files = await generate(await load({ rowCheck: "on" }), entityFile(), serviceFile({ interactiveTransactions: false }));
    for (const op of ["updateNote", "deleteNote", "fileNote"]) {
      expect(count(files[op]!, "await checkPermission("), op).toBe(2);
      expect(files[op]!.replace(/\s+\*?\s*/g, " "), op).toMatch(/one concurrent write out of date/);
    }
    expect(files.getNote).not.toMatch(/out of date/);
  });

  test("the setting does nothing without the guard", async () => {
    const root = await load({ rowCheck: "on" });
    root.apiGuard = undefined;
    const plain = await load();
    plain.apiGuard = undefined;
    expect(await generate(root, entityFile(), serviceFile())).toEqual(await generate(plain, entityFile(), serviceFile()));
  });

  test("an extended object with a read view locks the table row, then reads the view before the row check", async () => {
    const extended = [
      {
        "object.entity": {
          name: "Folder",
          children: [
            { "source.rdb": { "@table": "folders" } },
            { "field.long": { name: "id" } },
            { "field.string": { name: "owner", "@required": true, "@maxLength": 80 } },
            pk,
          ],
        },
      },
      {
        "object.entity": {
          name: "Card",
          children: [
            { "source.rdb": { "@role": "primary", "@table": "cards" } },
            { "source.rdb": { "@role": "replica", "@kind": "view", "@view": "v_cards" } },
            { "field.long": { name: "id" } },
            { "field.long": { name: "folderId", "@required": true } },
            { "field.string": { name: "title", "@required": true, "@maxLength": 80 } },
            {
              "field.enum": {
                name: "status", "@values": ["draft", "filed"], "@default": "draft",
                children: [{ "transition.action": { name: "file", "@from": ["draft"], "@to": "filed" } }],
              },
            },
            {
              "field.string": {
                name: "folderOwner",
                children: [{ "origin.passthrough": { "@from": "Folder.owner", "@via": "Card.folder" } }],
              },
            },
            { "relationship.association": { name: "folder", "@objectRef": "Folder", "@cardinality": "one" } },
            pk,
            { "identity.reference": { name: "fkFolder", "@fields": "folderId", "@references": "Folder" } },
          ],
        },
      },
    ];
    const files = await generate(await load({ children: extended, rowCheck: "on" }), entityFile(), serviceFile());
    inOrder(files.updateCard!, "loadForWrite(", "notFound();", "readThroughView(tx, cardView", 'checkPermission(deps.policy, "acme.Card.update", opts.actor, current, data, tx)');
    inOrder(files.deleteCard!, "loadForWrite(", "notFound();", "readThroughView(tx, cardView", 'checkPermission(deps.policy, "acme.Card.delete", opts.actor, current, undefined, tx)');
    inOrder(files.fileCard!, "loadForWrite(", "notFound();", "readThroughView(tx, cardView", 'checkPermission(deps.policy, "acme.Card.file", opts.actor, current, undefined, tx)');

    const input = { "object.value": { name: "PeekInput", children: [{ "field.long": { name: "cardId", extends: "Card.id" } }] } };
    const api = { "api.operational": { name: "Cards", children: [{ "operation.query": { name: "peekCard", "@inputRef": "PeekInput", "@outputRef": "Card" } }] } };
    const { peekCard } = await generate(await load({ children: [...extended, input, api], rowCheck: "on" }), entityFile(), serviceFile());
    const source = ts.createSourceFile("peekCard.ts", peekCard!, ts.ScriptTarget.ES2022, true);
    const host = ts.createCompilerHost({});
    host.getSourceFile = (name) => (name === "peekCard.ts" ? source : undefined);
    const program = ts.createProgram(["peekCard.ts"], { noUnusedLocals: true, noLib: true, noResolve: true }, host);
    const unused = program.getSemanticDiagnostics(source).filter((d) => d.code === 6133 || d.code === 6192 || d.code === 6196);
    expect(unused.map((d) => ts.flattenDiagnosticMessageText(d.messageText, " "))).toEqual([]);
  });
});

describe("the flat routes with api.rowCheck on", () => {
  const TOTALS = {
    "object.entity": { ...NOTE["object.entity"], name: "Entry" },
  };
  for (const [name, factory, instead] of [
    ["routesFile", routesFile, "serviceRoutesFile()"],
    ["routesFile, ejected", referenceRoutes, "serviceRoutesFile()"],
    ["routesFileHono", routesFileHono, "serviceRoutesHonoFile()"],
    ["routesFileHono, ejected", referenceRoutesHono, "serviceRoutesHonoFile()"],
  ] as const) {
    test(`${name} refuses an object with a route for one record, and names the service`, async () => {
      const run = generate(await load({ children: [TOTALS], rowCheck: "on" }), entityFile(), factory());
      await expect(run).rejects.toThrow("acme::Entry");
      await expect(run).rejects.toThrow(instead);
      await generate(await load({ children: [TOTALS], rowCheck: "off" }), entityFile(), factory());
    });
  }
});

describe("the generated security tests with api.rowCheck on", () => {
  test("one case per guarded route that acts on one record, and none for a list or a create", async () => {
    const plan = securityTestPlan(await load({ rowCheck: "on" }), { surface: "service" });
    const cases = plan.cases.filter((c) => c.case === "refused_row");
    expect(cases.map((c) => `${c.method} ${c.path}`).sort()).toEqual([
      "DELETE /notes/{id}", "GET /notes/{id}", "PATCH /notes/{id}", "POST /notes/{id}/file", "PUT /notes/{id}",
    ]);
    expect(cases.every((c) => c.permission !== null)).toBe(true);
  });

  test("the harness must name the rows, and only then", async () => {
    const file = "security.test";
    const on = (await generate(await load({ rowCheck: "on" }), entityFile(), serviceFile(), securityTests({ framework: "bun" })))[file]!;
    expect(on).toContain("readonly rowCheck: {");
    expect(on).toContain("PATCH /notes/{id} — a row the policy refuses -> 403");
    const off = (await generate(await load(), entityFile(), serviceFile(), securityTests({ framework: "bun" })))[file]!;
    expect(off).not.toMatch(/rowCheck|the policy refuses/);
  });

  test("declared GET operations allow non-401/403 non-5xx on the allowed row while derived GET keeps 200", async () => {
    const root = await load({
      rowCheck: "on",
      children: [
        NOTE,
        {
          "object.value": {
            name: "PeekInput",
            children: [{ "field.long": { name: "noteId", extends: "Note.id" } }],
          },
        },
        {
          "api.operational": {
            name: "Notes",
            children: [{ "operation.query": { name: "peekNote", "@inputRef": "PeekInput", "@outputRef": "Note" } }],
          },
        },
      ],
    });
    const out = (await generate(root, entityFile(), serviceFile(), securityTests({ framework: "bun" })))["security.test"]!;
    expect(out).toContain("function assertRowAllowed(route: string, status: number): void");
    expect(out).toContain('assertRowAllowed("GET /notes/{id}/peekNote", own.status);');
    // Derived CRUD GET still expects 200 on the allowed row.
    const crudGetStart = out.indexOf('test("GET /notes/{id} — a row the policy refuses -> 403"');
    const crudGetEnd = out.indexOf("\n  });", crudGetStart);
    expect(out.slice(crudGetStart, crudGetEnd)).toContain("expect(own.status).toBe(200);");
  });

  test("synthesizes valid sample input from length, range, pattern, enum, and validator.required; marks unsatisfiable operations skipped", async () => {
    const root = await load({
      rowCheck: "on",
      children: [
        NOTE,
        {
          "object.value": {
            name: "ValidInput",
            children: [
              { "field.long": { name: "noteId", extends: "Note.id" } },
              {
                "field.string": {
                  name: "label",
                  "@required": true,
                  children: [{ "validator.length": { name: "len", "@min": 5, "@max": 10 } }],
                },
              },
              {
                "field.int": {
                  name: "score",
                  "@required": true,
                  children: [{ "validator.numeric": { name: "rng", "@min": 10, "@max": 20 } }],
                },
              },
              {
                "field.string": {
                  name: "code",
                  "@required": true,
                  children: [
                    { "validator.length": { name: "codeLen", "@min": 4 } },
                    { "validator.regex": { name: "pat", "@pattern": "^[0-9]{4}$" } },
                  ],
                },
              },
              {
                "field.enum": {
                  name: "kind",
                  "@values": ["urgent", "normal"],
                  children: [{ "validator.required": { name: "req" } }],
                },
              },
              {
                "field.string": {
                  name: "tags",
                  "@required": true,
                  isArray: true,
                  children: [{ "validator.array": { name: "arr", "@min": 2, "@max": 4 } }],
                },
              },
            ],
          },
        },
        {
          "object.value": {
            name: "UnsatisfiablePatternInput",
            children: [
              { "field.long": { name: "noteId", extends: "Note.id" } },
              {
                "field.string": {
                  name: "ticket",
                  "@required": true,
                  children: [{ "validator.regex": { name: "pw", "@pattern": "^[A-Z]{3}-[0-9]{3}$" } }],
                },
              },
            ],
          },
        },
        {
          "object.value": {
            name: "UnsatisfiableComparisonInput",
            children: [
              { "field.long": { name: "noteId", extends: "Note.id" } },
              { "field.int": { name: "low", "@required": true } },
              { "field.int": { name: "high", "@required": true } },
              { "validator.comparison": { name: "ordered", "@left": "low", "@op": "lt", "@right": "high" } },
            ],
          },
        },
        {
          "api.operational": {
            name: "Notes",
            children: [
              { "operation.command": { name: "tagNote", "@inputRef": "ValidInput", "@outputRef": "Note" } },
              { "operation.command": { name: "unlockNote", "@inputRef": "UnsatisfiablePatternInput", "@outputRef": "Note" } },
              { "operation.command": { name: "rangeNote", "@inputRef": "UnsatisfiableComparisonInput", "@outputRef": "Note" } },
            ],
          },
        },
      ],
    });

    const plan = securityTestPlan(root, { surface: "service" });
    const tagRoute = plan.routes.find((r) => r.operationName === "tagNote")!;
    expect(tagRoute.rowCheckNotCoveredReason).toBeUndefined();
    expect(tagRoute.sampleBody).toEqual({
      label: "aaaaa",
      score: 10,
      code: "0000",
      kind: "urgent",
      tags: ["a", "a"],
    });

    const unlockRoute = plan.routes.find((r) => r.operationName === "unlockNote")!;
    expect(unlockRoute.rowCheckNotCoveredReason).toContain("ticket");

    const rangeRoute = plan.routes.find((r) => r.operationName === "rangeNote")!;
    expect(rangeRoute.rowCheckNotCoveredReason).toContain("comparison");

    const out = (await generate(root, entityFile(), serviceFile(), securityTests({ framework: "bun" })))["security.test"]!;
    expect(out).toContain('test("POST /notes/{id}/tagNote — a row the policy refuses -> 403"');
    expect(out).toContain('test.skip("POST /notes/{id}/unlockNote (unlockNote) — a row the policy refuses -> 403 (not covered:');
    expect(out).toContain('test.skip("POST /notes/{id}/rangeNote (rangeNote) — a row the policy refuses -> 403 (not covered:');
  });

  test("judges a sample's cross-field validators by value, not by its written form", async () => {
    const cases = {
      decimalAbove: { "validator.comparison": { name: "v", "@left": "amount", "@op": "gt", "@right": "floor" } },
      decimalSame: { "validator.comparison": { name: "v", "@left": "amount", "@op": "eq", "@right": "floor" } },
      decimalGate: { "validator.requiredWhen": { name: "v", "@field": "memo", "@when": "amount", "@equals": "1" } },
      booleanGate: { "validator.requiredWhen": { name: "v", "@field": "memo", "@when": "flag", "@equals": "1" } },
    };
    const root = await load({
      rowCheck: "on",
      children: [
        NOTE,
        ...Object.entries(cases).map(([name, validator]) => ({
          "object.value": {
            name: `${name}Input`,
            children: [
              { "field.long": { name: "noteId", extends: "Note.id" } },
              { "field.decimal": { name: "amount", "@precision": 5, "@scale": 2, "@required": true } },
              { "field.int": { name: "floor", "@required": true } },
              { "field.boolean": { name: "flag", "@required": true } },
              { "field.string": { name: "memo" } },
              validator,
            ],
          },
        })),
        {
          "api.operational": {
            name: "Notes",
            children: Object.keys(cases).map((name) => ({
              "operation.command": { name, "@inputRef": `${name}Input`, "@outputRef": "Note" },
            })),
          },
        },
      ],
    });

    const routes = securityTestPlan(root, { surface: "service" }).routes;
    const reason = (name: string) => routes.find((r) => r.operationName === name)!.rowCheckNotCoveredReason;
    expect(reason("decimalAbove")).toContain("comparison");
    expect(reason("decimalSame")).toBeUndefined();
    expect(reason("decimalGate")).toContain("requiredWhen");
    expect(reason("booleanGate")).toContain("requiredWhen");
  });
});

describe("the generated iam policy with api.rowCheck on", () => {
  test("takes the application's own limit as a dependency, and the copy writes the same", async () => {
    const root = await load({ rowCheck: "on", iam: true });
    const files = await generate(root, entityFile(), iamPolicyFile(), securityTests({ framework: "bun" }));
    expect(files.policy).toContain("readonly allowsRow?:");
    expect(files["policy.test"]).toContain("the application's row limit narrows what a role allows, and never widens it");
    expect(await generate(root, entityFile(), referenceIamPolicy(), securityTests({ framework: "bun" }))).toEqual(files);
  });

  test("the roles are asked before the limit, on both ways a role can allow", async () => {
    const { policy } = await generate(await load({ rowCheck: "on", iam: true }), entityFile(), iamPolicyFile());
    const allows = policy!.slice(policy!.indexOf("async allows("));
    inOrder(allows, "holdsEverywhere(", "holdsInOrganisation(", "deps.allowsRow === undefined", "=== true;");
  });

  test("without the setting the policy has no such dependency", async () => {
    for (const rowCheck of [undefined, "off"] as const) {
      const files = await generate(await load({ iam: true, ...(rowCheck && { rowCheck }) }), entityFile(), iamPolicyFile(), securityTests({ framework: "bun" }));
      expect(files.policy + files["policy.test"]!).not.toMatch(/allowsRow|IamRowQuestion/);
    }
  });
});
