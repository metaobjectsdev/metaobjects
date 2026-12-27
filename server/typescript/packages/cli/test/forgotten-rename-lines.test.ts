// Where the printed `@renamedFrom` line goes when the renamed field is not simply a field of the
// object whose table lost the column. Each case adds the printed line to the item it names and
// runs the same command again, which must then plan renames and nothing else.
import { afterAll, describe, expect, spyOn, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { run } from "../src/index.js";

type Node = Record<string, unknown>;
const roots: string[] = [];
afterAll(() => { for (const r of roots) rmSync(r, { recursive: true, force: true }); });

const object = (kind: string, name: string, children: Node[], more: Node = {}): Node =>
  ({ [`object.${kind}`]: { name, ...more, children } });
const str = (name: string): Node => ({ "field.string": { name, "@maxLength": 80 } });
const pk = [{ "field.long": { name: "id" } }, { "identity.primary": { name: "pk", "@fields": ["id"] } }];
const table = { "source.rdb": { "@kind": "table" } };

async function captured(args: string[]): Promise<{ exit: number; out: string }> {
  const lines: string[] = [];
  const keep = (...a: unknown[]) => { lines.push(a.map(String).join(" ")); };
  const spies = (["log", "error", "warn"] as const).map((m) => spyOn(console, m).mockImplementation(keep));
  try {
    return { exit: await run(args), out: lines.join("\n") };
  } finally {
    for (const s of spies) s.mockRestore();
  }
}

function project(files: Record<string, Node[]>) {
  const root = mkdtempSync(join(tmpdir(), "mo-forgotten-"));
  roots.push(root);
  mkdirSync(join(root, "metaobjects"));
  const write = (model: Record<string, Node[]>) => {
    for (const [file, children] of Object.entries(model)) {
      writeFileSync(join(root, "metaobjects", file), JSON.stringify({ "metadata.root": { package: "acme", children } }));
    }
  };
  write(files);
  return {
    write,
    baseline: () => captured(["migrate", "baseline", "--cwd", root, "--dialect", "postgres"]),
    migrate: (slug: string) => captured(["migrate", "--cwd", root, "--dialect", "postgres", "--slug", slug]),
    up: (slug: string) => {
      const dir = join(root, ".metaobjects", "migrations");
      return readFileSync(join(dir, readdirSync(dir).find((d) => d.endsWith(`-${slug}`))!, "up.sql"), "utf8");
    },
  };
}

/** Every line the refusal prints, as the item it is for, the file and the attribute. */
const printed = (out: string) => [...out.matchAll(
  /was renamed to (\S+), add this\nto that \w+ in (\S+) and run the same command again:\n\n {4}(.+)/g)]
  .map(([, item, file, line]) => ({ item: item!, file: file!, attr: JSON.parse(`{${line}}`) as Node }));

const named = (children: Node[], name: string): Node[] => children.flatMap((c) => Object.values(c) as Node[]).flatMap((n) => [
  ...(n["name"] === name ? [n] : []), ...named((n["children"] as Node[] | undefined) ?? [], name)]);

describe("the printed line names the item that declares the renamed field", () => {
  const address = (city: string) => object("value", "Address", [str(city), str("zip")]);
  const customer = (field: string) => object("entity", "Customer", [table, ...pk,
    { "field.object": { name: field, "@objectRef": "Address", "@storage": "flattened" } }]);
  const base = (field: string) => object("entity", "Base", [...pk, str(field)], { abstract: true });
  const sub = (name: string) => object("entity", name, [table], { extends: "Base" });
  const person = (field: string): Node[] => [
    object("entity", "Party", [table, ...pk, { "field.enum": { name: "kind", "@values": ["PERSON"] } }], { "@discriminator": "kind" }),
    object("entity", "Person", [str(field)], { extends: "Party", "@discriminatorValue": "PERSON" }),
  ];

  const CASES: { name: string; before: Node[]; after: Node[]; item: string; old: string; renames: string[] }[] = [
    { name: "a member of a flattened value object", before: [address("city"), customer("home")], after: [address("town"), customer("home")],
      item: "town", old: "acme::Address.city", renames: ['"home_city" TO "home_town"'] },
    { name: "a flattened field", before: [address("city"), customer("home")], after: [address("city"), customer("house")],
      item: "house", old: "acme::Customer.home", renames: ['"home_city" TO "house_city"', '"home_zip" TO "house_zip"'] },
    { name: "a field of an abstract base", before: [base("note"), sub("Cat"), sub("Dog")], after: [base("remark"), sub("Cat"), sub("Dog")],
      item: "remark", old: "acme::Base.note", renames: ['"note" TO "remark"', '"note" TO "remark"'] },
    { name: "a field of a subtype in its base's table", before: person("nick"), after: person("alias"),
      item: "alias", old: "acme::Person.nick", renames: ['"nick" TO "alias"'] },
  ];

  for (const c of CASES) {
    test(c.name, async () => {
      const p = project({ "meta.crm.json": c.before });
      expect((await p.baseline()).exit).toBe(0);
      p.write({ "meta.crm.json": c.after });
      const refused = await p.migrate("one");
      expect(refused.exit, refused.out).toBe(1);
      const lines = printed(refused.out).filter((l) => l.item === c.item);
      expect(lines, refused.out).toEqual(
        [{ item: c.item, file: "metaobjects/meta.crm.json", attr: { "@renamedFrom": { name: c.old } } }]);
      const after = structuredClone(c.after);
      Object.assign(named(after, c.item)[0]!, lines[0]!.attr);
      p.write({ "meta.crm.json": after });
      const good = await p.migrate("two");
      expect(good.exit, good.out).toBe(0);
      expect([...p.up("two").matchAll(/RENAME COLUMN (.+?);/g)].map((m) => m[1])).toEqual(c.renames);
      expect(p.up("two")).not.toMatch(/DROP COLUMN|ADD COLUMN/);
    });
  }

  test("several forgotten renames in several files are reported in one run", async () => {
    const thing = (name: string, field: string) => object("entity", name, [table, ...pk, str(field)]);
    const p = project({ "meta.a.json": [thing("Cat", "note")], "meta.b.json": [thing("Dog", "nick")] });
    expect((await p.baseline()).exit).toBe(0);
    p.write({ "meta.a.json": [thing("Cat", "notes")], "meta.b.json": [thing("Dog", "callName")] });
    const { exit, out } = await p.migrate("one");
    expect(exit).toBe(1);
    expect(printed(out).map((l) => [l.item, l.file])).toEqual([
      ["notes", "metaobjects/meta.a.json"], ["callName", "metaobjects/meta.b.json"]]);
    expect(out).toContain("--allow drop-column:public.cats.note\n    --allow drop-column:public.dogs.nick");
  });

  test("an item that already has the attribute: the whole map is printed, so it replaces the old line", async () => {
    const cat = (field: string, more: Node = {}) =>
      object("entity", "Cat", [table, ...pk, { "field.string": { name: field, "@maxLength": 80, ...more } }]);
    const p = project({ "meta.a.json": [cat("mail", { "@renamedFrom": { name: "acme::Cat.email" } })] });
    expect((await p.baseline()).exit).toBe(0);
    p.write({ "meta.a.json": [cat("address", { "@renamedFrom": { name: "acme::Cat.email" } })] });
    const { out } = await p.migrate("one");
    expect(printed(out).map((l) => l.attr)).toEqual([{ "@renamedFrom": { name: "acme::Cat.mail, acme::Cat.email" } }]);
  });
});
