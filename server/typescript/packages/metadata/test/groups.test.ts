import { describe, expect, test } from "bun:test";
import {
  InMemoryStringSource,
  MetaDataLoader,
  MetaGroup,
  MetaObject,
  WARN_GROUP_EMPTY,
  WARN_GROUP_REPLACES_BASE,
  groupMembers,
  groupsFindings,
} from "../src/index.js";

async function loadJson(doc: object) {
  return new MetaDataLoader({ strict: true }).load([
    new InMemoryStringSource(JSON.stringify(doc), { id: "model.json" }),
  ]);
}

const mf = (name: string, more: object = {}) => ({ "member.field": { name, ...more } });
const grp = (name: string, members: (string | object)[], ext?: string) => ({
  "group.members": {
    name,
    ...(ext !== undefined ? { extends: ext } : {}),
    ...(members.length > 0 ? { children: members.map((m) => (typeof m === "string" ? mf(m) : m)) } : {}),
  },
});

const BASE_MODEL = {
  "metadata.root": {
    package: "demo",
    children: [
      {
        "object.entity": {
          name: "Tracked",
          abstract: true,
          children: [
            { "field.uuid": { name: "id", "@mutability": "readOnly" } },
            { "field.timestamp": { name: "createdAt", "@autoSet": "onCreate" } },
            { "field.timestamp": { name: "updatedAt", "@autoSet": "onUpdate" } },
            { "identity.primary": { name: "pk", "@fields": ["id"], "@generation": "uuid" } },
            grp("stamps", ["id", "createdAt", "updatedAt"]),
            grp("list", ["id"]),
          ],
        },
      },
      {
        "object.entity": {
          name: "Client",
          extends: "Tracked",
          children: [
            { "source.rdb": { "@table": "client" } },
            { "field.string": { name: "name", "@required": true } },
            { "field.string": { name: "site" } },
            { "field.string": { name: "note", "@formExclude": true } },
            { "field.string": { name: "apiKey", "@secret": true } },
            grp("create", ["name", "site"]),
            grp("update", [], "Client.create"),
            grp("view", ["updatedAt"], "Client.create"),
            grp("list", ["name", "site"], "Tracked.list"),
          ],
        },
      },
    ],
  },
};

describe("screens vocabulary — groups(), group(name) and groupMembers()", () => {
  test("resolves declared, inherited, and extended groups in order", async () => {
    const res = await loadJson(BASE_MODEL);
    expect(res.errors).toEqual([]);
    const client = res.root.children().find((c) => c.name === "Client") as MetaObject;
    expect(client.groups().map((g) => g.name)).toEqual(["stamps", "list", "create", "update", "view"]);
    expect(client.group("create")).toBeInstanceOf(MetaGroup);
    expect(client.group("create")?.memberNames()).toEqual(["name", "site"]);
    expect(client.group("missing")).toBeUndefined();

    expect(groupMembers(client, "create")).toEqual(["name", "site"]);
    expect(groupMembers(client, "update")).toEqual(["name", "site"]);
    expect(groupMembers(client, "view")).toEqual(["name", "site", "updatedAt"]);
    expect(groupMembers(client, "list")).toEqual(["id", "name", "site"]);
    expect(groupMembers(client, "stamps")).toEqual(["id", "createdAt", "updatedAt"]);
    expect(groupMembers(client, "choice")).toEqual([]);
    expect(groupMembers(client, "unknown")).toEqual([]);
  });

  test("applies section 3 defaults when groups are omitted", async () => {
    const res = await loadJson({
      "metadata.root": {
        package: "demo",
        children: [
          {
            "object.entity": {
              name: "Widget",
              children: [
                { "source.rdb": { "@table": "widget" } },
                { "field.uuid": { name: "id" } },
                { "field.string": { name: "title", "@required": true } },
                { "field.string": { name: "code" } },
                { "field.string": { name: "internal", "@formExclude": true } },
                { "field.string": { name: "secret", "@secret": true } },
                { "field.timestamp": { name: "createdAt", "@default": "CURRENT_TIMESTAMP" } },
                { "field.timestamp": { name: "updatedAt", "@autoSet": "onUpdate" } },
                { "field.int": { name: "version", "@mutability": "readOnly" } },
                { "identity.primary": { name: "pk", "@fields": ["id"], "@generation": "uuid" } },
                { "layout.dataGrid": { name: "list", "@columns": ["title", "code"] } },
              ],
            },
          },
        ],
      },
    });
    expect(res.errors).toEqual([]);
    const widget = res.root.children().find((c) => c.name === "Widget") as MetaObject;
    expect(groupMembers(widget, "create")).toEqual(["title", "code"]);
    expect(groupMembers(widget, "update")).toEqual(["title", "code"]);
    expect(groupMembers(widget, "view")).toEqual([
      "id",
      "title",
      "code",
      "internal",
      "secret",
      "createdAt",
      "updatedAt",
      "version",
    ]);
    expect(groupMembers(widget, "list")).toEqual(["title", "code"]);
    expect(groupMembers(widget, "choice")).toEqual([]);
  });

  test("update defaults to written create group when update is omitted", async () => {
    const res = await loadJson({
      "metadata.root": {
        package: "demo",
        children: [
          {
            "object.entity": {
              name: "Item",
              children: [
                { "field.string": { name: "a" } },
                { "field.string": { name: "b" } },
                grp("create", ["b"]),
              ],
            },
          },
        ],
      },
    });
    expect(res.errors).toEqual([]);
    const item = res.root.children().find((c) => c.name === "Item") as MetaObject;
    expect(groupMembers(item, "update")).toEqual(["b"]);
    expect(groupMembers(item, "list")).toEqual(["a", "b"]);
  });
});

describe("screens vocabulary — load checks", () => {
  test("ERR_GROUP_MEMBER_UNRESOLVED on direct typo and cross-object extends", async () => {
    const direct = await loadJson({
      "metadata.root": {
        package: "demo",
        children: [
          {
            "object.entity": {
              name: "Client",
              children: [{ "field.string": { name: "name" } }, grp("create", ["nmae"])],
            },
          },
        ],
      },
    });
    expect(direct.errors.map((e) => e.code)).toEqual(["ERR_GROUP_MEMBER_UNRESOLVED"]);

    const viaExtends = await loadJson({
      "metadata.root": {
        package: "demo",
        children: [
          {
            "object.entity": {
              name: "Invoice",
              children: [{ "field.string": { name: "total" } }, grp("list", ["total"])],
            },
          },
          {
            "object.entity": {
              name: "Client",
              children: [{ "field.string": { name: "name" } }, grp("list", [], "Invoice.list")],
            },
          },
        ],
      },
    });
    expect(viaExtends.errors.map((e) => e.code)).toEqual(["ERR_GROUP_MEMBER_UNRESOLVED"]);
  });

  test("ERR_GROUP_EXTENDS_NOT_GROUP when extending an entity or field", async () => {
    const res = await loadJson({
      "metadata.root": {
        package: "demo",
        children: [
          { "object.entity": { name: "Tracked", abstract: true, children: [{ "field.uuid": { name: "id" } }] } },
          {
            "object.entity": {
              name: "Client",
              extends: "Tracked",
              children: [{ "field.string": { name: "name" } }, grp("create", ["name"], "Tracked")],
            },
          },
        ],
      },
    });
    expect(res.errors.map((e) => e.code)).toEqual(["ERR_GROUP_EXTENDS_NOT_GROUP"]);
  });

  test("ERR_GROUP_EXTENDS_CYCLE on mutual extends cycle", async () => {
    const res = await loadJson({
      "metadata.root": {
        package: "demo",
        children: [
          {
            "object.entity": {
              name: "Client",
              children: [
                { "field.string": { name: "name" } },
                grp("a", ["name"], "Client.b"),
                grp("b", [], "Client.a"),
              ],
            },
          },
        ],
      },
    });
    expect(res.errors.map((e) => e.code)).toEqual(["ERR_GROUP_EXTENDS_CYCLE"]);
  });

  test("ERR_GROUP_MEMBER_FORM_EXCLUDED on create/update, allowed on view/list", async () => {
    const res = await loadJson({
      "metadata.root": {
        package: "demo",
        children: [
          {
            "object.entity": {
              name: "Client",
              children: [
                { "field.string": { name: "name" } },
                { "field.string": { name: "note", "@formExclude": true } },
                grp("create", ["name", "note"]),
                grp("view", ["name", "note"]),
              ],
            },
          },
        ],
      },
    });
    expect(res.errors.map((e) => e.code)).toEqual(["ERR_GROUP_MEMBER_FORM_EXCLUDED"]);
  });
});

describe("screens vocabulary — verify advisories (groupsRule)", () => {
  test("emits WARN_GROUP_REPLACES_BASE when child group replaces base group without extends", async () => {
    const res = await loadJson({
      "metadata.root": {
        package: "demo",
        children: [
          {
            "object.entity": {
              name: "Tracked",
              abstract: true,
              children: [{ "field.uuid": { name: "id" } }, grp("list", ["id"])],
            },
          },
          {
            "object.entity": {
              name: "Client",
              extends: "Tracked",
              children: [{ "field.string": { name: "name" } }, grp("list", ["name"])],
            },
          },
        ],
      },
    });
    expect(res.errors).toEqual([]);
    const findings = [...groupsFindings(res.root)];
    expect(findings.map((f) => [f.severity, f.code])).toEqual([["warn", WARN_GROUP_REPLACES_BASE]]);
  });

  test("does NOT warn when child group extends base group", async () => {
    const res = await loadJson(BASE_MODEL);
    expect(res.errors).toEqual([]);
    expect([...groupsFindings(res.root)]).toEqual([]);
  });

  test("emits WARN_GROUP_EMPTY only when group has no effective members and nothing extends it", async () => {
    const res = await loadJson({
      "metadata.root": {
        package: "demo",
        children: [
          {
            "object.entity": {
              name: "Client",
              children: [
                { "field.string": { name: "name" } },
                grp("baseEmpty", []),
                grp("derived", ["name"], "Client.baseEmpty"),
                grp("unusedEmpty", []),
              ],
            },
          },
        ],
      },
    });
    expect(res.errors).toEqual([]);
    const findings = [...groupsFindings(res.root)];
    expect(findings.map((f) => [f.severity, f.code, f.node?.name])).toEqual([
      ["warn", WARN_GROUP_EMPTY, "unusedEmpty"],
    ]);
  });
});
