import { describe, test, expect } from "bun:test";
import { resolve } from "node:path";
import {
  angularServiceFile,
  angularFormFile,
  angularGridFile,
  barrel,
} from "../src/index.js";
import { makeRenderContext, buildPkMap, buildRelationMap } from "@metaobjectsdev/codegen-ts";
import type { GenContext } from "@metaobjectsdev/codegen-ts";
import { MetaDataLoader } from "@metaobjectsdev/metadata";
import { FileSource } from "@metaobjectsdev/metadata/core";

const FIXTURE = resolve(import.meta.dir, "fixtures", "author-entity.json");

async function ctxFor(filter?: (e: any) => boolean): Promise<GenContext> {
  const { root } = await new MetaDataLoader().load([new FileSource(FIXTURE)]);
  const entities = root.objects();
  const renderContext = makeRenderContext({ outputLayout: "flat",
    dialect: "sqlite",
    loadedRoot: root,
    outDir: "/tmp",
    dbImport: "../db",
    extStyle: "none",
    pkMap: buildPkMap(root),
    relationMap: buildRelationMap(root),
  });
  return {
    entities,
    loadedRoot: root,
    matches: filter ?? (() => true),
    config: { outputLayout: "flat", outDir: "/tmp", extStyle: "none", dbImport: "../db", dialect: "sqlite" },
    renderContext,
    warn: () => {},
  };
}

describe("angularServiceFile() factory", () => {
  test("returns a Generator named 'angular-service'", () => {
    expect(angularServiceFile().name).toBe("angular-service");
  });

  test("accepts target opt", () => {
    expect(angularServiceFile({ target: "web" }).target).toBe("web");
  });

  test("emits Author.service.ts with @Injectable + CRUD methods", async () => {
    const gen = angularServiceFile();
    const ctx = await ctxFor((e) => gen.filter?.(e) ?? true);
    const files = await gen.generate(ctx);
    expect(files.length).toBe(1);
    const file = files[0]!;
    expect(file.path).toBe("Author.service.ts");
    expect(file.content).toContain("AuthorService");
    expect(file.content).toContain("@Injectable");
    expect(file.content).toContain('providedIn: "root"');
    expect(file.content).toContain("list(");
    expect(file.content).toContain("listPage(");
    expect(file.content).toContain("withCount: 1");
    expect(file.content).toContain("export interface AuthorPage");
    expect(file.content).toContain("get(");
    expect(file.content).toContain("create(");
    expect(file.content).toContain("update(");
    expect(file.content).toContain("delete(");
    expect(file.content).toContain("EntityFetcherToken");
    expect(file.content).toContain("@metaobjectsdev/angular");
  });

  // Nothing here asserted the URL SHAPE, so all five fetch sites in the template could
  // change and this suite stayed green — the gap that let the base URL sit baked in a
  // generated service unexamined. Asserted both ways: the base belongs to the provider
  // (`provideEntityFetcher({ fetcher, baseUrl })`), and the service emits the address
  // relative to it.
  test("service methods emit entity-relative URLs, never a baked base", async () => {
    const gen = angularServiceFile();
    const ctx = await ctxFor((e) => gen.filter?.(e) ?? true);
    const file = (await gen.generate(ctx))[0]!;
    expect(file.content).not.toContain("$apiPrefix");
    expect(file.content).toContain("${Author.$path}");
  });
});

describe("angularFormFile() factory", () => {
  test("returns a Generator named 'angular-form'", () => {
    expect(angularFormFile().name).toBe("angular-form");
  });

  test("emits Author.form.component.ts with reactive form + standalone Component", async () => {
    const gen = angularFormFile();
    const ctx = await ctxFor((e) => gen.filter?.(e) ?? true);
    const files = await gen.generate(ctx);
    expect(files.length).toBe(1);
    const file = files[0]!;
    expect(file.path).toBe("Author.form.component.ts");
    expect(file.content).toContain("AuthorFormComponent");
    expect(file.content).toContain("@Component");
    expect(file.content).toContain("standalone: true");
    expect(file.content).toContain("ReactiveFormsModule");
    // The primary-key 'id' field should NOT appear in the form group.
    expect(file.content).not.toMatch(/^\s+id:\s*\[/m);
    // Visible string + boolean fields appear:
    expect(file.content).toContain("name:");
    expect(file.content).toContain("bio:");
    expect(file.content).toContain("active:");
    // Validators wired for required + maxLength:
    expect(file.content).toContain("Validators.required");
    expect(file.content).toContain("Validators.maxLength(200)");
  });
});

describe("angularGridFile() factory", () => {
  test("returns a Generator named 'angular-grid'", () => {
    expect(angularGridFile().name).toBe("angular-grid");
  });

  test("emits Author.grid.component.ts with columns + gridConfig", async () => {
    const gen = angularGridFile();
    const ctx = await ctxFor((e) => gen.filter?.(e) ?? true);
    const files = await gen.generate(ctx);
    expect(files.length).toBe(1);
    const file = files[0]!;
    expect(file.path).toBe("Author.grid.component.ts");
    expect(file.content).toContain("AuthorGridComponent");
    expect(file.content).toContain("EntityGridComponent");
    expect(file.content).toContain('id: "name"');
    expect(file.content).toContain('id: "bio"');
    expect(file.content).toContain('id: "active"');
    expect(file.content).toContain("pageSize: 25");
    expect(file.content).toContain('field: "name"');
    expect(file.content).toContain('order: "asc"');
    expect(file.content).toContain("listPage(");
    expect(file.content).toContain('(pageChange)="onPageChange($event)"');
    expect(file.content).toContain("ngOnInit(): void");
  });

  test("entity with no dataGrid layout — factory filter rejects", () => {
    const gen = angularGridFile();
    const fake = {
      name: "X",
      attr: () => undefined,
      ownAttr: () => undefined,
      layouts: () => [] as any[],
      // servesReadApi walks children() looking for a source.rdb child.
      children: () => [] as any[],
    } as any;
    expect(gen.filter?.(fake)).toBe(false);
  });
});

describe("barrel() factory", () => {
  test("returns a Generator named 'angular-barrel'", () => {
    expect(barrel().name).toBe("angular-barrel");
  });

  test("emits index.ts re-exporting all per-entity Angular files", async () => {
    const gen = barrel();
    const ctx = await ctxFor((e) => gen.filter?.(e) ?? true);
    const files = await gen.generate(ctx);
    expect(files.length).toBe(1);
    const file = files[0]!;
    expect(file.path).toBe("index.ts");
    expect(file.content).toContain('./Author.service');
    expect(file.content).toContain('./Author.form.component');
    expect(file.content).toContain('./Author.grid.component');
  });
});

// `@emitAngular` was read by all four Angular generators (as a bare string literal, in
// four places — it never even had a constant). It was NEVER registered metamodel
// vocabulary: the strict loader `meta verify` runs rejects it with ERR_UNKNOWN_ATTR,
// while `meta gen` loads non-strict and honoured it. The reads are gone; this pins both
// halves, because a deletion proved only by an absent assertion is not proved at all.
describe("@emitAngular is retired", () => {
  const STALE = JSON.stringify({
    "metadata.root": {
      children: [{
        "object.entity": {
          name: "Author",
          "@emitAngular": false,
          children: [
            { "source.rdb": { "@table": "authors" } },
            { "field.long": { name: "id" } },
            { "field.string": { name: "name", "@maxLength": 80 } },
            { "identity.primary": { name: "pk", "@fields": "id", "@generation": "increment" } },
            { "layout.dataGrid": { name: "default", "@columns": ["name"] } },
          ],
        },
      }],
    },
  });

  async function staleRoot() {
    const { InMemoryStringSource } = await import("@metaobjectsdev/metadata");
    const { root, errors } = await new MetaDataLoader().load([new InMemoryStringSource(STALE)]);
    expect(errors).toEqual([]);
    return root;
  }

  test("INERT — every generator's filter admits an entity carrying it", async () => {
    const root = await staleRoot();
    const author = root.objects().find((o) => o.name === "Author")!;
    expect(author.hasAttr("emitAngular")).toBe(true); // the adopter really wrote it …
    for (const gen of [angularServiceFile(), angularFormFile(), angularGridFile()]) {
      expect(gen.filter?.(author), gen.name).toBe(true); // … and it decides nothing.
    }
  });

  test("INERT — the barrel re-exports it rather than skipping it", async () => {
    // The barrel used to apply its OWN copy of the opt-out. It now mirrors only the
    // per-generator endpoint rules, so a re-export can never name a file nobody emitted.
    const root = await staleRoot();
    const gen = barrel();
    const files = await gen.generate({
      entities: root.objects(),
      loadedRoot: root,
      matches: () => true,
      config: { outputLayout: "flat", outDir: "/tmp", extStyle: "none", dbImport: "../db", dialect: "sqlite" },
      renderContext: makeRenderContext({ outputLayout: "flat",
        dialect: "sqlite", loadedRoot: root, outDir: "/tmp", dbImport: "../db",
        extStyle: "none", pkMap: buildPkMap(root), relationMap: buildRelationMap(root),
      }),
      warn: () => {},
    });
    expect(files[0]!.content).toContain("./Author.service");
  });

  test("`filter` is how you narrow — it AND-composes with the built-in gates", async () => {
    const root = await staleRoot();
    const author = root.objects().find((o) => o.name === "Author")!;
    expect(angularServiceFile({ filter: (e) => e.name !== "Author" }).filter?.(author)).toBe(false);
  });
});

describe("composite-PK Angular service", () => {
  test("omits get, update, and delete while keeping list and create", async () => {
    const { InMemoryStringSource } = await import("@metaobjectsdev/metadata");
    const model = JSON.stringify({
      "metadata.root": {
        children: [{
          "object.entity": {
            name: "Membership",
            children: [
              { "source.rdb": { "@table": "memberships" } },
              { "field.long": { name: "tenantId" } },
              { "field.long": { name: "memberId" } },
              { "field.string": { name: "role" } },
              { "identity.primary": { name: "pk", "@fields": ["tenantId", "memberId"], "@generation": "assigned" } },
            ],
          },
        }],
      },
    });
    const { root } = await new MetaDataLoader().load([new InMemoryStringSource(model)]);
    const files = await angularServiceFile().generate({
      entities: root.objects(),
      loadedRoot: root,
      matches: () => true,
      config: { outputLayout: "flat", outDir: "/tmp", extStyle: "none", dbImport: "../db", dialect: "sqlite" },
      renderContext: makeRenderContext({
        outputLayout: "flat", dialect: "sqlite", loadedRoot: root, outDir: "/tmp", dbImport: "../db",
        extStyle: "none", pkMap: buildPkMap(root), relationMap: buildRelationMap(root),
      }),
      warn: () => {},
    });
    const svc = files[0]!.content;
    expect(svc).toContain("list(");
    expect(svc).toContain("create(");
    expect(svc).not.toContain("get(id:");
    expect(svc).not.toContain("update(id:");
    expect(svc).not.toContain("delete(id:");
  });
});

describe("composite-PK Angular form", () => {
  for (const pkFields of [["tenantId", "memberId"], ["tenantId", "regionId", "memberId"]]) {
    for (const withGroups of [true, false]) {
      test(`${withGroups ? "whole" : "flat"}-form (${pkFields.length}-part key): ${withGroups ? "only creates" : "keeps the host-driven edit"}`, async () => {
        const { InMemoryStringSource } = await import("@metaobjectsdev/metadata");
        const model = JSON.stringify({
          "metadata.root": {
            children: [{
              "object.entity": {
                name: "Membership",
                children: [
                  { "source.rdb": { "@table": "memberships" } },
                  ...pkFields.map((name) => ({ "field.long": { name, "@required": true } })),
                  { "field.string": { name: "role", "@required": true } },
                  { "identity.primary": { name: "pk", "@fields": pkFields, "@generation": "assigned" } },
                  ...(withGroups
                    ? [
                        { "group.views": { name: "create", "@views": [...pkFields, "role"] } },
                        { "group.views": { name: "update", "@views": ["role"] } },
                      ]
                    : []),
                ],
              },
            }],
          },
        });
        const { root } = await new MetaDataLoader().load([new InMemoryStringSource(model)]);
        const warnings: string[] = [];
        const files = await angularFormFile().generate({
          entities: root.objects(),
          loadedRoot: root,
          matches: () => true,
          config: { outputLayout: "flat", outDir: "/tmp", extStyle: "none", dbImport: "../db", dialect: "sqlite" },
          renderContext: makeRenderContext({
            outputLayout: "flat", dialect: "sqlite", loadedRoot: root, outDir: "/tmp", dbImport: "../db",
            extStyle: "none", pkMap: buildPkMap(root), relationMap: buildRelationMap(root),
          }),
          warn: (m) => warnings.push(m),
        });
        const form = files[0]!.content;
        expect(warnings).toEqual([]);
        expect(form).toContain("export class MembershipFormComponent");
        if (withGroups) {
          expect(form).toContain(`Composite primary key (${pkFields.join(", ")})`);
          expect(form).toContain('"editable": false');
          expect(form).not.toContain('"pkField"');
          expect(form).not.toContain("@Input() id?:");
          expect(form).not.toContain('@Input() mode?: "create" | "update"');
          expect(form).not.toContain("defaultValues");
        } else {
          expect(form).toContain('input<"create" | "update">');
          expect(form).toContain("readonly entity =");
        }
      });
    }
  }
});

describe("Angular joined section over a composite-key target", () => {
  test("is refused, naming the form, entry, target and key", async () => {
    const { InMemoryStringSource } = await import("@metaobjectsdev/metadata");
    const pkFields = ["tenantId", "regionId", "memberId"];
    const model = JSON.stringify({
      "metadata.root": {
        children: [
          {
            "object.entity": {
              name: "Membership",
              children: [
                { "source.rdb": { "@table": "memberships" } },
                ...pkFields.map((name) => ({ "field.long": { name } })),
                { "field.string": { name: "role" } },
                { "identity.primary": { name: "pk", "@fields": pkFields, "@generation": "assigned" } },
                { "group.views": { name: "contact", "@views": ["role"] } },
              ],
            },
          },
          {
            "object.entity": {
              name: "Booking",
              children: [
                { "source.rdb": { "@table": "bookings" } },
                { "field.long": { name: "id" } },
                { "field.long": { name: "memberId" } },
                { "identity.primary": { name: "pk", "@fields": ["id"], "@generation": "increment" } },
                { "identity.reference": { name: "fkMember", "@fields": ["memberId"], "@references": "Membership.tenantId" } },
                { "relationship.association": { name: "member", "@objectRef": "Membership", "@cardinality": "one" } },
                { "group.views": { name: "update", "@views": ["member.contact"] } },
              ],
            },
          },
        ],
      },
    });
    const { root, errors } = await new MetaDataLoader().load([new InMemoryStringSource(model)]);
    expect(errors).toEqual([]);
    const generated = async () => angularFormFile().generate({
      entities: root.objects(),
      loadedRoot: root,
      matches: () => true,
      config: { outputLayout: "flat", outDir: "/tmp", extStyle: "none", dbImport: "../db", dialect: "sqlite" },
      renderContext: makeRenderContext({
        outputLayout: "flat", dialect: "sqlite", loadedRoot: root, outDir: "/tmp", dbImport: "../db",
        extStyle: "none", pkMap: buildPkMap(root), relationMap: buildRelationMap(root),
      }),
      warn: () => {},
    });
    await expect(generated()).rejects.toThrow(
      /Booking: "update" group entry "member\.contact" .*"Membership".*\(tenantId, regionId, memberId\)/,
    );
  });
});

describe("ejected runtime library Angular service", () => {
  test("ejected metaobjects::audit entity Entry keeps command flagEntry on EntryService", async () => {
    const { mkdtempSync, rmSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const { InMemoryStringSource } = await import("@metaobjectsdev/metadata");
    const { defineConfig, runGen } = await import("@metaobjectsdev/codegen-ts");
    const { entityFile } = await import("@metaobjectsdev/codegen-ts/generators");
    const model = JSON.stringify({
      "metadata.root": {
        package: "metaobjects::audit",
        children: [
          {
            "object.entity": {
              name: "Entry",
              children: [
                { "source.rdb": { "@table": "audit_entries" } },
                { "field.long": { name: "id" } },
                { "field.string": { name: "message", "@required": true } },
                { "identity.primary": { name: "pk", "@fields": ["id"] } },
                { "group.views": { name: "list", "@views": ["id", "message"] } },
                { "group.views": { name: "view", "@views": ["message"] } },
              ],
            },
          },
          {
            "object.value": {
              name: "FlagEntryInput",
              children: [
                { "field.long": { name: "entryId", extends: "Entry.id" } },
                { "field.string": { name: "reason", "@required": true } },
              ],
            },
          },
          {
            "api.operational": {
              name: "AuditApi",
              children: [
                {
                  "operation.command": {
                    name: "flagEntry",
                    "@inputRef": "FlagEntryInput",
                    "@outputRef": "Entry",
                    "@public": true,
                  },
                },
              ],
            },
          },
        ],
      },
    });
    const res = await new MetaDataLoader({ strict: true }).load([
      new InMemoryStringSource(model, { id: "meta.audit.json" }),
    ]);
    expect(res.errors.map((e) => e.message)).toEqual([]);
    const dir = mkdtempSync(join(tmpdir(), "mo-ejected-ng-svc-"));
    try {
      const out = await runGen({
        config: defineConfig({
          outDir: "gen",
          outputLayout: "package",
          extStyle: "none",
          dialect: "sqlite",
          dbImport: "../db",
          generators: [entityFile(), angularServiceFile()],
        }),
        metadata: res.root,
        projectRoot: dir,
        libraries: [],
        dryRun: true,
      });
      const svcPath = join(dir, "gen", "metaobjects/audit/Entry.service.ts");
      const svc = out.rendered?.get(svcPath) ?? "";
      expect(svc).toContain("async flagEntry(");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
