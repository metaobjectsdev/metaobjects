import { describe, expect, test } from "bun:test";
import { MetaDataLoader, InMemoryStringSource } from "@metaobjectsdev/metadata";
import { buildPkMap } from "../src/pk-resolver.js";
import { buildRelationMap } from "../src/relation-resolver.js";
import { makeRenderContext } from "../src/render-context.js";
import { flattenLayoutFields, resolveWholeFormLayout } from "../src/templates/form-whole.js";
import { buildRecordLayout, defaultRecordViewKind } from "../src/templates/record-groups.js";

const INHERITED_MULTI_VIEW_YAML = `
metadata.root:
  package: desk
  children:
    - object.entity:
        name: Tracked
        abstract: true
        children:
          - field.long:
              name: id
              children:
                - view.text: { name: plain }
                - view.hotlink: { name: link }
          - field.string:
              name: code
              required: true
              children:
                - view.textarea: { name: plain, title: Plain Code }
                - view.hotlink: { name: link, title: Linked Code }
          - field.currency:
              name: amountCents
              currency: USD
              children:
                - view.currency: { name: plain, locale: de-DE }
                - view.text: { name: compact }
          - identity.primary: { name: pk, fields: [id], generation: increment }
    - object.entity:
        name: Ticket
        extends: desk::Tracked
        children:
          - source.rdb: { role: primary, table: tickets }
          - field.string: { name: subject }
          - group: { name: list, views: [code, code.link, subject] }
`;

async function loadChild() {
  const { root, errors } = await new MetaDataLoader().load([
    new InMemoryStringSource(INHERITED_MULTI_VIEW_YAML, { id: "desk.yaml", format: "yaml" }),
  ]);
  expect(errors.map((e) => e.message)).toEqual([]);
  const ticket = root.objects().find((o) => o.name === "Ticket")!;
  const ctx = makeRenderContext({
    outputLayout: "flat",
    dialect: "postgres",
    loadedRoot: root,
    outDir: "/tmp/out",
    dbImport: "../db",
    extStyle: "none",
    pkMap: buildPkMap(root),
    relationMap: buildRelationMap(root),
  });
  return { root, ticket, ctx };
}

describe("child entity with own view groups over inherited multi-view fields", () => {
  test("resolveWholeFormLayout default layout passes child entity as owner (form-whole.ts)", async () => {
    const { ticket } = await loadChild();
    const createEntries = flattenLayoutFields(
      resolveWholeFormLayout(ticket, "create", undefined, ticket.fields()),
    );
    const createCode = createEntries.find((e) => e.field.name === "code");
    expect(createCode?.view?.name).toBe("plain");
    expect(createCode?.view?.subType).toBe("textarea");

    const updateEntries = flattenLayoutFields(
      resolveWholeFormLayout(ticket, "update", undefined, ticket.fields()),
    );
    const updateCode = updateEntries.find((e) => e.field.name === "code");
    expect(updateCode?.view?.name).toBe("plain");
    expect(updateCode?.view?.subType).toBe("textarea");
  });

  test("defaultRecordViewKind passes child entity as owner (record-groups.ts)", async () => {
    const { ticket } = await loadChild();
    const codeField = ticket.fields().find((f) => f.name === "code")!;
    expect(defaultRecordViewKind(codeField, ticket)).toBe("textarea");
  });

  test("buildRecordLayout without a view group passes child entity as owner (record-groups.ts)", async () => {
    const { ticket, ctx } = await loadChild();
    const layout = buildRecordLayout(ticket, ctx);
    expect(layout.hasViewGroup).toBe(false);

    const codeEntry = layout.leadingFields.find((e) => e.field.name === "code");
    expect(codeEntry?.view?.name).toBe("plain");
    expect(codeEntry?.viewKind).toBe("textarea");
    expect(codeEntry?.label).toBe("Plain Code");

    const amountEntry = layout.leadingFields.find((e) => e.field.name === "amountCents");
    expect(amountEntry?.view?.name).toBe("plain");
    expect(amountEntry?.viewKind).toBe("currency");
    expect(amountEntry?.currency).toEqual({ currency: "USD", locale: "de-DE" });
  });
});
