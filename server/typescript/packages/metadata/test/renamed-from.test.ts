// `@renamedFrom` (ADR-0076): the grammar of an old name. The load checks are the
// `*renamed-from-*` fixtures in fixtures/conformance, which every port runs.

import { describe, expect, test } from "bun:test";
import { formatOldName, parseOldNames } from "../src/core/renames/renamed-from.js";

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
