import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { InMemoryStringSource, MetaDataLoader } from "@metaobjectsdev/metadata";
import type { GenContext } from "../src/generator.js";
import { apiDocsFile } from "../src/generators/api-docs-file.js";
import { agentDocsFile } from "../src/generators/agent-docs-file.js";
import { renderAgentUiPage } from "../src/generators/agent-ui-page.js";
import { buildPkMap } from "../src/pk-resolver.js";
import { buildRelationMap } from "../src/relation-resolver.js";
import { makeRenderContext } from "../src/render-context.js";

const REPO_ROOT = resolve(import.meta.dir, "../../../../..");
const GROUPS_INPUT = resolve(
  REPO_ROOT,
  "fixtures/docs-page-conformance/cases/schema-view-groups/input/meta.shop.json",
);
const NO_GROUPS_INPUT = resolve(
  REPO_ROOT,
  "fixtures/docs-page-conformance/cases/schema-model/input/meta.fleet.json",
);

async function loadModel(filePath: string) {
  const res = await new MetaDataLoader().load([
    new InMemoryStringSource(readFileSync(filePath, "utf8"), { id: "meta.json", format: "json" }),
  ]);
  expect(res.errors).toEqual([]);
  return res.root;
}

function makeCtx(root: Awaited<ReturnType<typeof loadModel>>, includeUiTier = true): GenContext {
  const renderContext = makeRenderContext({
    dialect: "postgres",
    loadedRoot: root,
    outDir: "/tmp/out",
    dbImport: "~/db",
    pkMap: buildPkMap(root),
    relationMap: buildRelationMap(root),
    outputLayout: "package",
  });
  return {
    entities: root.objects(),
    loadedRoot: root,
    matches: () => true,
    config: {
      outDir: "/tmp/out",
      extStyle: "none",
      dbImport: "~/db",
      dialect: "postgres",
      outputLayout: "package",
      includeUiTier,
    } as never,
    renderContext,
    warn: () => {},
    projectRoot: "/tmp",
  };
}

describe("view groups in TypeScript API docs and agent pages", () => {
  test("api-docs human and AGENT-API pages list written, inherited, replaced and extended groups", async () => {
    const root = await loadModel(GROUPS_INPUT);
    const files = await apiDocsFile().generate(makeCtx(root));
    const byPath = new Map(files.map((f) => [f.path, f.content]));

    const orderPage = byPath.get("api/acme/shop/Order.md")!;
    expect(orderPage).toContain("## View groups");
    expect(orderPage).toContain("- `stamps` · views: `createdAt`, `updatedAt`");
    expect(orderPage).toContain(
      "- `list` · views: `id`, `id.link`, `orderNumber`, `email` · view validators: `email.entry` (`looksLikeEmail` `validator.regex`)",
    );
    expect(orderPage).toContain(
      "- `create` · views: `id`, `orderNumber`, `customerId`, `email.entry`, `notes`, `secretToken` · accepts: `orderNumber`, `customerId`, `email` · view validators: `email.entry` (`looksLikeEmail` `validator.regex`)",
    );
    expect(orderPage).toContain(
      "- `update` · views: `orderNumber`, `email.entry`, `updatedAt` · accepts: `email` · view validators: `email.entry` (`looksLikeEmail` `validator.regex`)",
    );
    // Unwritten defaults (view, choice) are not listed.
    expect(orderPage).not.toContain("- `view` ·");
    expect(orderPage).not.toContain("- `choice` ·");

    const priorityPage = byPath.get("api/acme/shop/PriorityOrder.md")!;
    expect(priorityPage).toContain(
      "- `update` · views: `email.entry`, `expediteCode` · accepts: `email` · view validators: `email.entry` (`looksLikeEmail` `validator.regex`)",
    );
    expect(priorityPage).toContain(
      "- `brief` · views: `id`, `id.link`, `orderNumber`, `email` · view validators: `email.entry` (`looksLikeEmail` `validator.regex`)",
    );

    // Control entity with no groups gets no View groups section.
    const tagPage = byPath.get("api/acme/shop/Tag.md")!;
    expect(tagPage).not.toContain("## View groups");

    // AGENT-API.md lists groups per unit and omits them for Tag.
    const agentApi = byPath.get("api/AGENT-API.md")!;
    expect(agentApi).toContain("View groups:");
    expect(agentApi).toContain(
      "- `update` · views: `orderNumber`, `email.entry`, `updatedAt` · accepts: `email` · view validators: `email.entry` (`looksLikeEmail` `validator.regex`)",
    );
    const tagSection = agentApi.slice(agentApi.indexOf("## Tag"));
    expect(tagSection).not.toContain("View groups:");
  });

  test("agent/ui.md and agent/schema.md list groups and omit them for objects without groups", async () => {
    const root = await loadModel(GROUPS_INPUT);
    const uiPage = renderAgentUiPage(root, "/api");
    expect(uiPage).toContain("**View groups**");
    expect(uiPage).toContain(
      "- `create` · views: `id`, `orderNumber`, `customerId`, `email.entry`, `notes`, `secretToken` · accepts: `orderNumber`, `customerId`, `email` · view validators: `email.entry` (`looksLikeEmail` `validator.regex`)",
    );
    const tagUi = uiPage.slice(uiPage.indexOf("## `acme::shop::Tag`"));
    expect(tagUi).not.toContain("**View groups**");

    const agentFiles = await agentDocsFile().generate(makeCtx(root, true));
    const schemaPage = agentFiles.find((f) => f.path === "agent/schema.md")!.content;
    expect(schemaPage).toContain("## View groups");
    expect(schemaPage).toContain("`acme::shop::Order.update`");
    expect(schemaPage).not.toContain("`acme::shop::Tag.");
    expect(schemaPage).not.toContain("`acme::shop::Tracked.");
  });

  test("a model without groups emits no View groups section in api-docs or agent pages", async () => {
    const root = await loadModel(NO_GROUPS_INPUT);
    const apiFiles = await apiDocsFile().generate(makeCtx(root));
    for (const f of apiFiles) {
      expect(f.content).not.toContain("View groups");
    }
    const agentFiles = await agentDocsFile().generate(makeCtx(root, true));
    for (const f of agentFiles) {
      expect(f.content).not.toContain("View groups");
    }
  });
});
