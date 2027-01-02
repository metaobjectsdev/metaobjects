// A view.* child directly under group.views is refused with ERR_CHILD_NOT_ALLOWED
// in both default (non-strict) and strict loads, with a message naming the view,
// group and object and telling the author to declare the view under its field and
// name it in @views. A view declared under its field keeps working in both modes.

import { describe, test, expect } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { MetaDataLoader } from "../src/loader/meta-data-loader.js";
import { InMemoryStringSource } from "../src/loader/meta-data-source.js";
import { ParseError } from "../src/errors.js";

const FIXTURE = join(
  import.meta.dir,
  "../../../../../fixtures/conformance/error-group-view-child-not-allowed",
);

const expectedDoc = JSON.parse(
  readFileSync(join(FIXTURE, "expected-errors.json"), "utf8"),
) as {
  errors: { code: string; messageIncludes: string[]; source: { jsonPath: string } }[];
};

const VALID_VIEW_UNDER_FIELD = JSON.stringify({
  "metadata.root": {
    package: "demo",
    children: [
      {
        "object.entity": {
          name: "Order",
          children: [
            { "field.long": { name: "id" } },
            {
              "identity.primary": {
                name: "pk",
                "@fields": ["id"],
                "@generation": "increment",
              },
            },
            {
              "field.string": {
                name: "code",
                children: [{ "view.text": { name: "summary" } }],
              },
            },
            {
              "group.views": {
                name: "list",
                "@views": ["code.summary"],
              },
            },
          ],
        },
      },
    ],
  },
});

describe("view directly under group.views", () => {
  test.each([false, true])("is refused once with fix guidance (strict: %p)", async (strict) => {
    const { errors } = await MetaDataLoader.fromDirectory(join(FIXTURE, "input"), { strict });
    const actual = errors.map((e) =>
      e instanceof ParseError
        ? [e.code, (e.source as { jsonPath?: string } | undefined)?.jsonPath]
        : [e.message],
    );
    expect(actual).toEqual(expectedDoc.errors.map((e) => [e.code, e.source.jsonPath]));
    for (const needle of expectedDoc.errors[0]!.messageIncludes) {
      expect(errors[0]!.message).toContain(needle);
    }
  });

  test.each([false, true])("view under field referenced in @views still loads (strict: %p)", async (strict) => {
    const loader = new MetaDataLoader({ strict });
    const { errors } = await loader.load([
      new InMemoryStringSource(VALID_VIEW_UNDER_FIELD, { id: "valid.json", format: "json" }),
    ]);
    expect(errors).toEqual([]);
  });
});
