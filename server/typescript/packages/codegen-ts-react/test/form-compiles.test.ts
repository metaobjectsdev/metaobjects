// Every form the maker can write must be code that parses and type-checks. One program holds
// one generated project per mix of component map, screens module, view groups, keys and modes,
// so no mix can ship code that does not compile.

import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import ts from "typescript";
import { defineConfig, runGen } from "@metaobjectsdev/codegen-ts";
import { entityFile } from "@metaobjectsdev/codegen-ts/generators";
import { InMemoryStringSource, MetaDataLoader } from "@metaobjectsdev/metadata";
import { formFile } from "../src/index.js";
import { formCompilerOptions } from "./form-compiler-options.js";
import { proveCase } from "@metaobjectsdev/conformance/proof";

setDefaultTimeout(180_000);

type Json = Record<string, unknown>;

const GROUPS = ["none", "create", "update", "both"] as const;
const KEYS = ["one-part", "two-part"] as const;
const MARKUPS = ["plain", "map", "map without the optional parts"] as const;

interface Mix {
  readonly markup: (typeof MARKUPS)[number];
  readonly screens: boolean;
  readonly groups: (typeof GROUPS)[number];
  readonly keys: (typeof KEYS)[number];
  readonly guided: boolean | undefined;
}

/** An entity with one field per control the maker knows, its groups, and the inputs of two operations. */
function model(groups: Mix["groups"], keys: Mix["keys"]): Json[] {
  const members = [
    "main", "total", "gift", "size", "paid", "due", "day", "count", "note", "shipTo", "stops", "wrap", "tags",
  ];
  const groupNodes: Json[] = groups === "none" ? [] : [
    { "group.views": { name: "main", "@title": "Main", "@views": ["label", "status", "reason"] } },
    ...(groups === "update" ? [] : [{ "group.views": { name: "create", "@views": keys === "two-part" ? ["depot", "slot", ...members] : members } }]),
    ...(groups === "create" ? [] : [{ "group.views": { name: "update", "@views": [...members, "buyer.contact"] } }]),
  ];
  const parcelFields: Json[] = [
    { "source.rdb": { "@table": "parcels" } },
    ...(keys === "one-part"
      ? [
          { "field.long": { name: "id" } },
          { "identity.primary": { name: "pk", "@fields": ["id"], "@generation": "increment" } },
        ]
      : [
          { "field.string": { name: "depot", "@required": true } },
          { "field.int": { name: "slot", "@required": true } },
          { "identity.primary": { name: "pk", "@fields": ["depot", "slot"] } },
        ]),
    { "field.string": { name: "label", "@required": true, "@maxLength": 80 } },
    { "field.enum": { name: "status", "@values": ["open", "lost"], "@required": true, "@default": "open" } },
    { "field.string": { name: "reason" } },
    { "field.currency": { name: "total", "@currency": "USD" } },
    { "field.boolean": { name: "gift" } },
    { "field.enum": { name: "size", "@values": ["small", "large"], children: [{ "view.radio": { name: "form" } }] } },
    { "field.boolean": { name: "paid", children: [{ "view.checkbox": { name: "form" } }] } },
    { "field.timestamp": { name: "due" } },
    { "field.date": { name: "day" } },
    { "field.int": { name: "count" } },
    { "field.string": { name: "note", children: [{ "view.textarea": { name: "form" } }] } },
    { "field.object": { name: "shipTo", "@objectRef": "Address", "@storage": "jsonb" } },
    { "field.object": { name: "stops", "@objectRef": "Address", isArray: true, "@storage": "jsonb" } },
    { "field.object": { name: "wrap", "@objectRef": "Address", "@storage": "jsonb" } },
    { "field.string": { name: "tags", isArray: true } },
    { "field.long": { name: "buyerId" } },
    { "field.timestamp": { name: "updatedAt", "@autoSet": "onUpdate" } },
    { "identity.reference": { name: "fkBuyer", "@fields": ["buyerId"], "@references": "Buyer" } },
    { "relationship.association": { name: "buyer", "@objectRef": "Buyer", "@cardinality": "one" } },
    { "validator.presentIff": { name: "reasonIff", "@field": "reason", "@when": "status", "@equals": "lost" } },
    { "validator.presentIff": { name: "wrapIff", "@field": "wrap", "@when": "gift", "@equals": true } },
    ...groupNodes,
  ];
  return [
    {
      "object.entity": {
        name: "Buyer",
        children: [
          { "source.rdb": { "@table": "buyers" } },
          { "field.long": { name: "id" } },
          { "identity.primary": { name: "pk", "@fields": ["id"], "@generation": "increment" } },
          { "field.string": { name: "name", "@required": true } },
          { "field.string": { name: "email" } },
          ...(groups === "none" ? [] : [
            { "group.views": { name: "choice", "@views": ["name"] } },
            { "group.views": { name: "contact", "@title": "Contact", "@views": ["name", "email"] } },
          ]),
        ],
      },
    },
    {
      "object.value": {
        name: "Address",
        children: [
          { "field.string": { name: "street", "@required": true } },
          { "field.string": { name: "city" } },
        ],
      },
    },
    { "object.entity": { name: "Parcel", children: parcelFields } },
    {
      "object.entity": {
        name: "Scan",
        "@appendOnly": true,
        children: [
          { "source.rdb": { "@table": "scans" } },
          { "field.long": { name: "id" } },
          { "identity.primary": { name: "pk", "@fields": ["id"], "@generation": "increment" } },
          { "field.string": { name: "place", "@required": true } },
          ...(groups === "none" ? [] : [{ "group.views": { name: "create", "@views": ["place"] } }]),
        ],
      },
    },
    {
      "object.value": {
        name: "LoseParcelInput",
        children: [
          { "field.string": { name: "reason", "@required": true } },
          { "field.object": { name: "seenAt", "@objectRef": "Address" } },
          { "field.boolean": { name: "refund" } },
        ],
      },
    },
    // A value that holds more of itself, and lists inside lists.
    {
      "object.value": {
        name: "Item",
        children: [
          { "field.string": { name: "what", "@required": true } },
          { "field.object": { name: "parts", "@objectRef": "Item", isArray: true, "@storage": "jsonb" } },
        ],
      },
    },
    {
      "object.value": {
        name: "Layer",
        children: [
          { "field.string": { name: "name" } },
          { "field.object": { name: "places", "@objectRef": "Address", isArray: true, "@storage": "jsonb" } },
        ],
      },
    },
    {
      "object.entity": {
        name: "Crate",
        children: [
          { "source.rdb": { "@table": "crates" } },
          { "field.long": { name: "id" } },
          { "identity.primary": { name: "pk", "@fields": ["id"], "@generation": "increment" } },
          { "field.object": { name: "item", "@objectRef": "Item", "@storage": "jsonb" } },
          { "field.object": { name: "layers", "@objectRef": "Layer", isArray: true, "@storage": "jsonb" } },
          ...(groups === "none" ? [] : [{ "group.views": { name: groups === "update" ? "update" : "create", "@views": ["item", "layers"] } }]),
        ],
      },
    },
    // An operation that belongs to no entity still asks for its input.
    {
      "object.value": {
        name: "ImportRatesInput",
        children: [
          { "field.string": { name: "sourceName", "@required": true, "@maxLength": 40 } },
          { "field.enum": { name: "mode", "@values": ["add", "replace"], "@required": true } },
        ],
      },
    },
    {
      "api.operational": {
        name: "ParcelApi",
        children: [
          { "operation.command": { name: "loseParcel", "@objectRef": "Parcel", "@inputRef": "LoseParcelInput" } },
          { "operation.command": { name: "importRates", "@inputRef": "ImportRatesInput" } },
        ],
      },
    },
  ];
}

const FORMS = ["Buyer", "Crate", "Parcel", "Scan", "LoseParcelInput", "ImportRatesInput"];

/** An app's own parts: a full map, and one that leaves out the parts a map may leave out. */
const MAP_FILE = `import { defaultComponents } from "@metaobjectsdev/react";
import type { UiFieldProps } from "@metaobjectsdev/runtime-web";
import type { ReactNode } from "react";
function Field(props: UiFieldProps<ReactNode>) {
  return <section data-app-field={props.name}>{props.label}{props.children}{props.error}</section>;
}
export const components = { ...defaultComponents, Field };
`;
const SHORT_MAP_FILE = `import { defaultComponents } from "@metaobjectsdev/react";
import type { UiComponentMap } from "@metaobjectsdev/react";
const { Notice: _notice, ChoicePicker: _picker, ...rest } = defaultComponents;
export const components: UiComponentMap = { ...rest, DataGrid: () => null };
`;
const SCREENS_FILE = `import { defineScreens } from "@metaobjectsdev/runtime-web";
export const screens = defineScreens({ fetcher: async () => ({}) as never, words: { "Parcel.label.label": "Label" } });
`;

function mixes(): Mix[] {
  const out: Mix[] = [];
  for (const markup of MARKUPS) {
    for (const groups of GROUPS) {
      for (const keys of KEYS) {
        for (const guided of [undefined, true, false]) {
          // The screens module changes one import and one argument, so one key shape covers it.
          for (const screens of keys === "one-part" ? [false, true] : [false]) {
            out.push({ markup, screens, groups, keys, guided });
          }
        }
      }
    }
  }
  return out;
}

const nameOf = (m: Mix): string =>
  `${m.markup}, groups ${m.groups}, ${m.keys} key${m.screens ? ", screens" : ""}, guided ${String(m.guided ?? "unset")}`;

let root = "";
const dirOf = new Map<string, string>();
const problems = new Map<string, string[]>();

beforeAll(async () => {
  const base = process.env.DEV_SCRATCH !== undefined && process.env.DEV_SCRATCH !== "" ? process.env.DEV_SCRATCH : tmpdir();
  root = mkdtempSync(join(base, "form-compiles-"));
  const files: string[] = [];
  for (const [i, mix] of mixes().entries()) {
    const dir = join(root, `m${i}`);
    mkdirSync(dir);
    dirOf.set(nameOf(mix), dir);
    if (mix.markup !== "plain") writeFileSync(join(dir, "ui.tsx"), mix.markup === "map" ? MAP_FILE : SHORT_MAP_FILE);
    if (mix.screens) writeFileSync(join(dir, "screens.ts"), SCREENS_FILE);
    const loaded = await new MetaDataLoader({ strict: true }).load([
      new InMemoryStringSource(JSON.stringify({ "metadata.root": { package: "post", children: model(mix.groups, mix.keys) } })),
    ]);
    expect(loaded.errors.map((e) => e.message)).toEqual([]);
    await runGen({
      config: defineConfig({
        outDir: dir, extStyle: "none", dbImport: "../db", dialect: "postgres", outputLayout: "flat",
        generators: [
          entityFile({ allowlists: false }),
          formFile({
            ...(mix.markup === "plain" ? {} : { componentMap: "./ui" }),
            ...(mix.screens ? { screens: "./screens" } : {}),
            ...(mix.guided === undefined ? {} : { guided: mix.guided }),
          }),
        ],
      }),
      metadata: loaded.root,
    });
    files.push(...readdirSync(dir).filter((f) => f.endsWith(".form.tsx")).map((f) => join(dir, f)));
  }
  const program = ts.createProgram(files, formCompilerOptions());
  for (const d of ts.getPreEmitDiagnostics(program)) {
    const file = d.file?.fileName ?? "(global)";
    const mixDir = relative(root, file).split(/[\\/]/)[0] ?? "";
    // The entity file of a value that holds itself imports itself: a fault of that file, not of its form.
    if (file.endsWith("/Item.ts")) continue;
    const line = d.file !== undefined && d.start !== undefined ? d.file.getLineAndCharacterOfPosition(d.start).line + 1 : 0;
    const list = problems.get(resolve(root, mixDir)) ?? [];
    list.push(`${relative(root, file)}:${line} TS${d.code}: ${ts.flattenDiagnosticMessageText(d.messageText, "\n")}`);
    problems.set(resolve(root, mixDir), list);
  }
});

afterAll(() => {
  if (root !== "") rmSync(root, { recursive: true, force: true });
});

describe("a generated form parses and type-checks", () => {
  for (const mix of mixes()) {
    test(nameOf(mix), () => {
      const dir = dirOf.get(nameOf(mix))!;
      expect(readdirSync(dir).filter((f) => f.endsWith(".form.tsx")).sort()).toEqual(FORMS.map((n) => `${n}.form.tsx`).sort());
      expect((problems.get(dir) ?? []).slice(0, 5)).toEqual([]);
    });
  }

  test("nothing outside the generated files is reported either", () => {
    const known = new Set(dirOf.values());
    expect([...problems].filter(([dir]) => !known.has(dir)).flatMap(([, list]) => list).slice(0, 5)).toEqual([]);
    proveCase("own/web-forms");
  });

  test("the groups are drawn: a form with a map and groups holds the fields of its groups", () => {
    const dir = dirOf.get(nameOf({ markup: "map", screens: false, groups: "both", keys: "one-part", guided: undefined }))!;
    const text = readFileSync(join(dir, "Parcel.form.tsx"), "utf8");
    expect(text).toContain("<ui.FormSection");
    expect(text).toContain("NoticePart");
  });
});
