import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import {
  buildRegistryManifest,
  composeRegistry,
  coreProviders,
  MetaDataLoader,
  ParseError,
  type MetaDataTypeProvider,
  type TypeRegistry,
} from "@metaobjectsdev/metadata";
import { DEFINITION_JSON, EMBEDDED_TS, renderEmbedded } from "../scripts/embed-definition.js";
import { FILES_DEFINITION } from "../src/files-definition.embedded.js";
import { registerDefinition, type PackDefinition } from "../src/definition.js";
import { filesProvider } from "../src/index.js";

type Apply = (registry: unknown, def: unknown, factories: Record<string, never>) => void;
const CORE_PROVIDER_DATA = join(
  import.meta.dir,
  "..",
  "..",
  "..",
  "..",
  "server/typescript/packages/metadata/src/provider-data.ts",
);
const { applyProviderDefinition } = (await import(pathToFileURL(CORE_PROVIDER_DATA).href)) as {
  applyProviderDefinition: Apply;
};

const CONFIG_PACK_SRC = join(import.meta.dir, "..", "..", "..", "config/typescript/src/index.ts");
const DELIVERY_PACK_SRC = join(import.meta.dir, "..", "..", "..", "delivery/typescript/src/index.ts");
const { configProvider } = (await import(pathToFileURL(CONFIG_PACK_SRC).href)) as {
  configProvider: MetaDataTypeProvider;
};
const { provider: deliveryProvider } = (await import(pathToFileURL(DELIVERY_PACK_SRC).href)) as {
  provider: MetaDataTypeProvider;
};

describe("files pack definition", () => {
  test("the embedded copy is current (bun run embed)", () => {
    expect(readFileSync(EMBEDDED_TS, "utf8")).toBe(renderEmbedded(readFileSync(DEFINITION_JSON, "utf8")));
  });

  test("registers the same vocabulary core's own lowering would", () => {
    const reference: MetaDataTypeProvider = {
      id: filesProvider.id,
      dependencies: filesProvider.dependencies ?? [],
      registerTypes(registry) {
        applyProviderDefinition(registry, FILES_DEFINITION, {});
      },
    };
    const ours = buildRegistryManifest(composeRegistry([...coreProviders, filesProvider]));
    const theirs = buildRegistryManifest(composeRegistry([...coreProviders, reference]));
    expect(JSON.stringify(ours)).toBe(JSON.stringify(theirs));
  });

  test("composes with all core providers, configProvider, and deliveryProvider without conflict (ADR-0062)", () => {
    const composed = composeRegistry([...coreProviders, configProvider, deliveryProvider, filesProvider]);
    const manifest = buildRegistryManifest(composed);
    expect(manifest.types.length).toBeGreaterThan(0);
  });

  test("strict load rejects @fileKey / @fileFormat / @fileListFormat when filesProvider is not registered", async () => {
    const coreOnly = composeRegistry([...coreProviders]);
    const content = JSON.stringify({
      "metadata.root": {
        package: "acme::strict",
        children: [
          {
            "object.value": {
              name: "Sample",
              children: [
                { "field.string": { name: "taskId", "@fileKey": "task" } },
                { "field.boolean": { name: "enabled", "@fileFormat": "onOff" } },
                { "field.string": { name: "tags", isArray: true, "@fileListFormat": "comma" } },
              ],
            },
          },
        ],
      },
    });
    const res = await MetaDataLoader.fromString(content, "json", { registry: coreOnly, strict: true });
    const codes = res.errors.map((e) => (e instanceof ParseError ? e.code : e.message));
    expect(codes).toEqual(["ERR_UNKNOWN_ATTR", "ERR_UNKNOWN_ATTR", "ERR_UNKNOWN_ATTR"]);
  });

  test("strict load rejects invalid @fileFormat per field subtype and invalid @fileListFormat", async () => {
    const withFiles = composeRegistry([...coreProviders, filesProvider]);
    const content = JSON.stringify({
      "metadata.root": {
        package: "acme::bad",
        children: [
          {
            "object.value": {
              name: "Bad",
              children: [
                { "field.boolean": { name: "flag", "@fileFormat": "unixSeconds" } },
                { "field.timestamp": { name: "ts", "@fileFormat": "onOff" } },
                { "field.date": { name: "day", "@fileFormat": "unixMillis" } },
                { "field.string": { name: "text", "@fileFormat": "trueFalse" } },
                { "field.string": { name: "tags", isArray: true, "@fileListFormat": "semicolon" } },
              ],
            },
          },
        ],
      },
    });
    const res = await MetaDataLoader.fromString(content, "json", { registry: withFiles, strict: true });
    expect(res.errors.map((e) => (e instanceof ParseError ? e.code : e.message))).toEqual([
      "ERR_BAD_ATTR_VALUE",
      "ERR_BAD_ATTR_VALUE",
      "ERR_BAD_ATTR_VALUE",
      "ERR_BAD_ATTR_VALUE",
      "ERR_BAD_ATTR_VALUE",
    ]);
  });

  test("registerDefinition rejects invalid child multiplicity", () => {
    const bad: PackDefinition = {
      provider: "bad",
      types: [],
      extends: [
        {
          type: "field",
          subType: "base",
          children: [{ type: "attr", subType: "string", name: "x", min: 0, max: 3 }],
        },
      ],
    };
    expect(() =>
      composeRegistry([
        ...coreProviders,
        {
          id: "bad",
          dependencies: ["metaobjects-core-types"],
          registerTypes: (r: TypeRegistry) => registerDefinition(r, bad),
        },
      ]),
    ).toThrow();
  });
});
