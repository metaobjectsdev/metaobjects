// `@renamedFrom` (ADR-0076): the grammar of an old name. The load checks are the
// `*renamed-from-*` fixtures in fixtures/conformance, which every port runs.

import { describe, expect, test } from "bun:test";
import { MetaDataLoader } from "../src/index.js";
import { InMemoryStringSource } from "../src/loader/meta-data-source.js";
import { formatOldName, formerNameHints, parseOldNames } from "../src/core/renames/renamed-from.js";

describe("parseOldNames", () => {
  test("splits names at commas and parts at dots, dropping space round a comma", () => {
    expect(parseOldNames("public.customers.email ,  crm.clients.mail")).toEqual([
      ["public", "customers", "email"],
      ["crm", "clients", "mail"],
    ]);
  });

  test("a quoted part keeps its dots, commas, spaces and doubled quotes", () => {
    expect(parseOldNames('public."a.b, c"."say ""hi"""')).toEqual([["public", "a.b, c", 'say "hi"']]);
  });

  for (const bad of ["", " ", "a,", ",a", "a..b", ".a", 'a."b', 'a."b"c', 'a.b"c"', '""']) {
    test(`refuses ${JSON.stringify(bad)}`, () => expect(parseOldNames(bad)).toBeUndefined());
  }
});

test("formatOldName writes what parseOldNames reads back", () => {
  for (const parts of [["public", "customers"], ["a.b", "c,d"], ['q"q', " x "]]) {
    expect(parseOldNames(formatOldName(parts))).toEqual([parts]);
  }
});

describe("formerNameHints", () => {
  const field = (name: string, was?: string) =>
    ({ "field.string": { name, ...(was !== undefined ? { "@renamedFrom": { name: was } } : {}) } });
  const value = (name: string, children: unknown[], was?: string) =>
    ({ "object.value": { name, ...(was !== undefined ? { "@renamedFrom": { name: was } } : {}), children } });
  const root = (pkg: string, children: unknown[]) =>
    JSON.stringify({ "metadata.root": { package: pkg, children } });

  const hintsFor = async (...files: string[]) => {
    const { root: model, errors } = await new MetaDataLoader({ strict: true }).load(
      files.map((f, i) => new InMemoryStringSource(f, { id: `meta.${i}.json` })),
    );
    expect(errors.map(String)).toEqual([]);
    return formerNameHints(model);
  };
  const crm = root("acme::crm", [
    value("Client", [field("workEmail", "acme::crm::Client.email"), field("phone")], "acme::crm::Customer"),
    { "object.value": { name: "Lead", extends: "Client", children: [field("score")] } },
    value("Order", [field("total")]),
  ]);

  const cases: [name: string, message: string, hint: string][] = [
    ["an object by its short name", `"Customer" does not resolve.`, ` 'Customer' is an old name: it was renamed to 'acme::crm::Client'.`],
    ["an object with a relative package", `'..::crm::Customer' does not resolve.`, ` 'Customer' is an old name: it was renamed to 'acme::crm::Client'.`],
    ["an unchanged member of a renamed object", `"Customer.phone" does not resolve.`, ` 'Customer.phone' is an old name: it was renamed to 'acme::crm::Client.phone'.`],
    ["the renamed step of a longer path", `"Client.email.size" does not resolve.`, ` 'Client.email' is an old name: it was renamed to 'acme::crm::Client.workEmail'.`],
    ["a member alone, its owner named", `"Client" has no field "email"`, `. 'email' is an old name: it was renamed to 'acme::crm::Client.workEmail'.`],
    ["a member an extending object inherits", `"Lead" has no field "email".`, ` 'email' is an old name: it was renamed to 'acme::crm::Lead.workEmail'.`],
    ["a member alone, another object named", `"Order" has no field "email".`, ""],
    ["a name nobody had", `"Client" has no field "fax".`, ""],
    ["a name in prose, not quoted", `Client has no email.`, ""],
    ["a message about the entry itself", `'@renamedFrom' key 'name' names 'acme::crm::Client.email'.`, ""],
  ];
  for (const [name, message, hint] of cases) {
    test(name, async () => expect((await hintsFor(crm))(message)).toBe(hint));
  }

  test("a name another package uses now is not called old", async () => {
    const hint = await hintsFor(crm, root("acme::shop", [value("Customer", [field("nick")])]));
    expect(hint(`"Customer" is an object.value.`)).toBe("");
    expect(hint(`"acme::crm::Customer" does not resolve.`)).toContain("'acme::crm::Client'");
  });

  test("a model with no rename costs nothing and says nothing", async () => {
    expect((await hintsFor(root("acme", [value("A", [field("b")])])))(`"A" has no field "c".`)).toBe("");
  });
});
