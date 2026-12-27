// Core model rule `append-only-cascade-delete` (`WARN_APPEND_ONLY_CASCADE_DELETE`):
// advises (never errors) when a relationship or reference delete rule would cascade-delete
// rows of an append-only object (ADR-0074).
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { MetaDataLoader } from "../src/loader/meta-data-loader.js";
import { InMemoryStringSource } from "../src/loader/meta-data-source.js";
import {
  APPEND_ONLY_CASCADE_DELETE_RULE_ID,
  WARN_APPEND_ONLY_CASCADE_DELETE,
  appendOnlyCascadeDeleteRule,
} from "../src/core/object/append-only-cascade-delete-rule.js";
import type { MetaRoot } from "../src/shared/meta-root.js";

const pk = { "identity.primary": { name: "pk", "@fields": "id", "@generation": "increment" } };

async function check(children: unknown[]) {
  const { root, errors } = await new MetaDataLoader({ strict: true }).load([
    new InMemoryStringSource(JSON.stringify({ "metadata.root": { package: "acme", children } })),
  ]);
  expect(errors.map((e) => e.message)).toEqual([]);
  return [...appendOnlyCascadeDeleteRule.check(root as MetaRoot)];
}

describe(`core model rule ${APPEND_ONLY_CASCADE_DELETE_RULE_ID}`, () => {
  test("warns on parent-side composition targeting an @appendOnly entity (default cascade)", async () => {
    const findings = await check([
      {
        "object.entity": {
          name: "Account",
          children: [
            { "field.long": { name: "id" } },
            pk,
            { "relationship.composition": { name: "entries", "@objectRef": "AuditEntry", "@cardinality": "many" } },
          ],
        },
      },
      {
        "object.entity": {
          name: "AuditEntry",
          "@appendOnly": true,
          children: [
            { "field.long": { name: "id" } },
            { "field.long": { name: "accountId", "@required": true } },
            pk,
            { "identity.reference": { name: "accountRef", "@fields": "accountId", "@references": "Account" } },
          ],
        },
      },
    ]);
    expect(findings).toHaveLength(1);
    expect(findings[0]).toMatchObject({ severity: "warn", code: WARN_APPEND_ONLY_CASCADE_DELETE });
  });

  test("warns on explicit @onDelete: cascade from an association", async () => {
    const findings = await check([
      {
        "object.entity": {
          name: "Account",
          children: [
            { "field.long": { name: "id" } },
            pk,
            { "relationship.association": { name: "entries", "@objectRef": "AuditEntry", "@cardinality": "many", "@onDelete": "cascade" } },
          ],
        },
      },
      {
        "object.entity": {
          name: "AuditEntry",
          "@appendOnly": true,
          children: [{ "field.long": { name: "id" } }, pk],
        },
      },
    ]);
    expect(findings).toHaveLength(1);
    expect(findings[0]!.code).toBe(WARN_APPEND_ONLY_CASCADE_DELETE);
  });

  test("warns on child-side relationship with cascade on an inherited @appendOnly entity", async () => {
    const findings = await check([
      {
        "object.entity": {
          name: "Account",
          children: [{ "field.long": { name: "id" } }, pk],
        },
      },
      {
        "object.entity": {
          name: "BaseLog", abstract: true, "@appendOnly": true,
          children: [{ "field.long": { name: "id" } }, pk],
        },
      },
      {
        "object.entity": {
          name: "AuditEntry", extends: "BaseLog",
          children: [
            { "field.long": { name: "accountId", "@required": true } },
            { "identity.reference": { name: "accountRef", "@fields": "accountId", "@references": "Account" } },
            { "relationship.association": { name: "account", "@objectRef": "Account", "@cardinality": "one", "@onDelete": "cascade" } },
          ],
        },
      },
    ]);
    expect(findings).toHaveLength(1);
    expect(findings[0]!.code).toBe(WARN_APPEND_ONLY_CASCADE_DELETE);
  });

  test("warns on identity.reference with explicit @onDelete: cascade on an @appendOnly entity", async () => {
    const findings = await check([
      {
        "object.entity": {
          name: "Account",
          children: [{ "field.long": { name: "id" } }, pk],
        },
      },
      {
        "object.entity": {
          name: "AuditEntry",
          "@appendOnly": true,
          children: [
            { "field.long": { name: "id" } },
            { "field.long": { name: "accountId", "@required": true } },
            pk,
            { "identity.reference": { name: "accountRef", "@fields": "accountId", "@references": "Account", "@onDelete": "cascade" } },
          ],
        },
      },
    ]);
    expect(findings).toHaveLength(1);
    expect(findings[0]!.code).toBe(WARN_APPEND_ONLY_CASCADE_DELETE);
  });

  test("clean when @onDelete is restrict or no-action, or target is mutable", async () => {
    const findings = await check([
      {
        "object.entity": {
          name: "Account",
          children: [
            { "field.long": { name: "id" } },
            pk,
            { "relationship.association": { name: "entries", "@objectRef": "AuditEntry", "@cardinality": "many" } },
            { "relationship.composition": { name: "strictEntries", "@objectRef": "AuditEntry", "@cardinality": "many", "@onDelete": "restrict" } },
            { "relationship.composition": { name: "notes", "@objectRef": "Note", "@cardinality": "many" } },
          ],
        },
      },
      {
        "object.entity": {
          name: "AuditEntry", "@appendOnly": true,
          children: [{ "field.long": { name: "id" } }, pk],
        },
      },
      {
        "object.entity": {
          name: "Note",
          children: [{ "field.long": { name: "id" } }, pk],
        },
      },
    ]);
    expect(findings).toEqual([]);
  });

  test("flags exactly the shared cross-port cases", async () => {
    const shared = JSON.parse(
      readFileSync(new URL("../../../../../fixtures/model-rules-conformance/append-only-cascade-delete.json", import.meta.url), "utf8"),
    );
    const findings = await check(shared.model["metadata.root"].children);
    const keyOf = (f: (typeof findings)[number]): string => {
      if (f.node !== undefined) return `${f.node.parent!.name}.${f.node.name}`;
      if (f.path !== undefined) return f.path.split("::").pop()!;
      throw new Error("finding has neither node nor path");
    };
    expect(findings.map(keyOf).sort()).toEqual(shared.findings);
  });
});
