// The names `enumConstantNames` reports must be names the entity generator exports: a page or an
// advisory that names a constant nothing exports sends the reader to an import that fails.

import { describe, test, expect } from "bun:test";
import { InMemoryStringSource, MetaDataLoader } from "@metaobjectsdev/metadata";
import { enumConstantNames } from "../src/enum-constant-names.js";
import { renderEntityFile } from "../src/templates/entity-file.js";
import { makeRenderContext } from "../src/render-context.js";
import { buildPkMap } from "../src/pk-resolver.js";
import { buildRelationMap } from "../src/relation-resolver.js";

const entity = (name: string, children: unknown[]) => ({
  "object.entity": {
    name,
    children: [
      { "source.rdb": { "@table": `${name.toLowerCase()}s` } },
      { "field.long": { name: "id", "@required": true } },
      { "identity.primary": { name: "pk", "@fields": ["id"], "@generation": "increment" } },
      ...children,
    ],
  },
});

const MODEL = {
  "metadata.root": {
    package: "acme::shop",
    children: [
      { "field.enum": { name: "currencyCode", abstract: true, "@values": ["USD", "EUR"] } },
      { "field.enum": { name: "region", abstract: true, "@provided": true, "@values": ["NORTH", "SOUTH"] } },
      entity("Order", [
        { "field.enum": { name: "status", "@values": ["open", "closed"] } },
        { "field.enum": { name: "currency", extends: "currencyCode" } },
        { "field.enum": { name: "region", extends: "region" } },
      ]),
      entity("OrderCopy", [{ "field.enum": { name: "lastStatus", extends: "Order.status" } }]),
    ],
  },
};

describe("enumConstantNames", () => {
  test("names what the entity generator exports, and nothing for a @provided enum", async () => {
    const { root, errors } = await new MetaDataLoader().load([
      new InMemoryStringSource(JSON.stringify(MODEL), { id: "meta.json", format: "json" }),
    ]);
    expect(errors).toEqual([]);
    const names = enumConstantNames(root);
    expect(Object.fromEntries(names)).toEqual({
      "acme::shop::Order.status": "OrderStatusEnum",
      "acme::shop::Order.currency": "CurrencyCodeEnum",
      "acme::shop::OrderCopy.lastStatus": "StatusEnum",
    });

    const ctx = makeRenderContext({
      dialect: "sqlite", loadedRoot: root, outDir: "/tmp", dbImport: "~/db",
      pkMap: buildPkMap(root), relationMap: buildRelationMap(root),
      providedEnumModule: "~/enums",
    } as Parameters<typeof makeRenderContext>[0]);
    for (const obj of root.objects()) {
      const file = renderEntityFile(obj, ctx);
      for (const [key, name] of names) {
        if (key.startsWith(`${obj.resolutionKey()}.`)) expect(file).toMatch(new RegExp(`export (?:const|\\{[^}]*) ?\\b${name}\\b`));
      }
      expect(file).not.toContain("RegionEnum");
    }
  });

  test("omits inherited discriminator enum on TPH subtypes and keeps it on the base", async () => {
    const tphModel = {
      "metadata.root": {
        package: "acme::pay",
        children: [
          {
            "object.entity": {
              name: "Payment",
              "@discriminator": "kind",
              children: [
                { "source.rdb": { "@table": "payments" } },
                { "field.long": { name: "id", "@required": true } },
                { "field.enum": { name: "kind", "@values": ["card", "bank"] } },
                { "identity.primary": { name: "pk", "@fields": ["id"], "@generation": "increment" } },
              ],
            },
          },
          {
            "object.entity": {
              name: "CardPayment",
              extends: "Payment",
              "@discriminatorValue": "card",
              children: [{ "field.string": { name: "last4" } }],
            },
          },
          {
            "object.entity": {
              name: "BankPayment",
              extends: "Payment",
              "@discriminatorValue": "bank",
              children: [{ "field.string": { name: "routing" } }],
            },
          },
        ],
      },
    };
    const { root, errors } = await new MetaDataLoader().load([
      new InMemoryStringSource(JSON.stringify(tphModel), { id: "meta.json", format: "json" }),
    ]);
    expect(errors).toEqual([]);
    const names = enumConstantNames(root);
    expect(Object.fromEntries(names)).toEqual({
      "acme::pay::Payment.kind": "PaymentKindEnum",
    });
  });
});
