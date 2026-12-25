// Core model rule `credential-by-view` (`WARN_CREDENTIAL_BY_VIEW`):
// advises when a field declares `view.password` without an effective `@secret: true`.

import { describe, expect, test } from "bun:test";
import {
  InMemoryStringSource,
  MetaDataLoader,
  WARN_CREDENTIAL_BY_VIEW,
  credentialByViewRule,
} from "../src/index.js";

async function runRule(doc: unknown) {
  const result = await new MetaDataLoader({ strict: true }).load([
    new InMemoryStringSource(JSON.stringify(doc), { id: "meta.test.json" }),
  ]);
  expect(result.errors.map(String)).toEqual([]);
  return [...credentialByViewRule.check(result.root)];
}

describe("credentialByViewRule (WARN_CREDENTIAL_BY_VIEW)", () => {
  test("advises on a field declaring view.password without @secret", async () => {
    const findings = await runRule({
      "metadata.root": {
        package: "acme::auth",
        children: [
          {
            "object.entity": {
              name: "Account",
              children: [
                { "field.long": { name: "id" } },
                { "field.string": { name: "passwordHash", children: [{ "view.password": {} }] } },
                { "identity.primary": { name: "id", "@fields": ["id"] } },
              ],
            },
          },
        ],
      },
    });
    expect(findings).toHaveLength(1);
    expect(findings[0]!.severity).toBe("warn");
    expect(findings[0]!.code).toBe(WARN_CREDENTIAL_BY_VIEW);
    expect(findings[0]!.node?.name).toBe("passwordHash");
    expect(findings[0]!.message).toBe(
      'field "passwordHash" uses view.password without @secret: true. Marking a credential ' +
        "through a UI view is deprecated and will stop hiding the field at the next major; " +
        "add @secret: true (or run `meta upgrade --apply`).",
    );
  });

  test("is clean when @secret: true sits beside view.password or stands alone", async () => {
    const findings = await runRule({
      "metadata.root": {
        package: "acme::auth",
        children: [
          {
            "object.entity": {
              name: "Account",
              children: [
                { "field.long": { name: "id" } },
                { "field.string": { name: "passwordHash", "@secret": true, children: [{ "view.password": {} }] } },
                { "field.string": { name: "apiKey", "@secret": true } },
                { "identity.primary": { name: "id", "@fields": ["id"] } },
              ],
            },
          },
        ],
      },
    });
    expect(findings).toEqual([]);
  });

  test("is clean when a field inherits @secret: true via extends and adds view.password", async () => {
    const findings = await runRule({
      "metadata.root": {
        package: "acme::auth",
        children: [
          { "field.string": { name: "SecretText", abstract: true, "@secret": true } },
          {
            "object.entity": {
              name: "Account",
              children: [
                { "field.long": { name: "id" } },
                { "field.string": { name: "pin", extends: "SecretText", children: [{ "view.password": {} }] } },
                { "identity.primary": { name: "id", "@fields": ["id"] } },
              ],
            },
          },
        ],
      },
    });
    expect(findings).toEqual([]);
  });

  test("reports an inherited view.password ONCE on its declaring base, never repeated on subtypes", async () => {
    const findings = await runRule({
      "metadata.root": {
        package: "acme::auth",
        children: [
          { "field.string": { name: "LegacyPin", abstract: true, children: [{ "view.password": {} }] } },
          {
            "object.entity": {
              name: "BaseAccount",
              abstract: true,
              children: [
                { "field.string": { name: "passwordHash", children: [{ "view.password": {} }] } },
              ],
            },
          },
          {
            "object.entity": {
              name: "AdminAccount",
              extends: "BaseAccount",
              children: [
                { "field.long": { name: "id" } },
                { "field.string": { name: "pin", extends: "LegacyPin" } },
                { "identity.primary": { name: "id", "@fields": ["id"] } },
              ],
            },
          },
        ],
      },
    });
    expect(findings.map((f) => f.node?.name)).toEqual(["LegacyPin", "passwordHash"]);
  });

  test("warns when @secret: false is paired with view.password", async () => {
    const findings = await runRule({
      "metadata.root": {
        package: "acme::auth",
        children: [
          {
            "object.entity": {
              name: "Account",
              children: [
                { "field.long": { name: "id" } },
                { "field.string": { name: "pin", "@secret": false, children: [{ "view.password": {} }] } },
                { "identity.primary": { name: "id", "@fields": ["id"] } },
              ],
            },
          },
        ],
      },
    });
    expect(findings.map((f) => f.code)).toEqual([WARN_CREDENTIAL_BY_VIEW]);
  });

  test("says the value of a value object's member IS sent, own or inherited view alike, and names the fix", async () => {
    const findings = await runRule({
      "metadata.root": {
        package: "acme::auth",
        children: [
          { "field.string": { name: "token", abstract: true, "@secret": false, children: [{ "view.password": {} }] } },
          {
            "object.value": {
              name: "Grant",
              children: [
                { "field.string": { name: "apiKey", children: [{ "view.password": {} }] } },
                { "field.string": { name: "refresh", extends: "token" } },
                { "field.string": { name: "sealed", "@secret": true, children: [{ "view.password": {} }] } },
              ],
            },
          },
        ],
      },
    });
    expect(findings.map((f) => f.node?.name)).toEqual(["token", "apiKey", "refresh"]);
    expect(findings[1]!.code).toBe(WARN_CREDENTIAL_BY_VIEW);
    expect(findings[1]!.message).toBe(
      'field "apiKey" of value object "Grant" uses view.password, but its value IS sent: a value object goes into an ' +
        "answer whole, and view.password only masks the form input. Move the secret to the entity, as a field of its " +
        "own, and mark it @secret: true.",
    );
  });
});
