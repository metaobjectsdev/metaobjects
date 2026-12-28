import { describe, expect, test } from "bun:test";
import { resolve } from "node:path";
import { MetaDataLoader, canonicalSerializeEffective } from "@metaobjectsdev/metadata";
import { buildFormDescriptor, loadMetaModel } from "../src/index.js";

const REPO_ROOT = resolve(import.meta.dir, "../../../../..");

const FORM_PARITY_MODEL = JSON.stringify({
  "metadata.root": {
    package: "shop",
    children: [
      {
        "object.entity": {
          name: "Customer",
          "@title": "Client",
          children: [
            { "source.rdb": { "@table": "customers" } },
            { "field.long": { name: "id" } },
            { "field.string": { name: "name", "@required": true } },
            { "field.string": { name: "email", children: [{ "view.text": { name: "entry", children: [{ "validator.regex": { name: "emailPat", "@pattern": "[^@]+@[^@]+" } }] } }] } },
            { "field.timestamp": { name: "updatedAt", "@autoSet": "onUpdate" } },
            { "identity.primary": { name: "pk", "@fields": ["id"], "@generation": "increment" } },
            { "group.views": { name: "contact", "@title": "Contact", "@views": ["name", "email.entry"] } },
          ],
        },
      },
      {
        "object.entity": {
          name: "Order",
          children: [
            { "source.rdb": { "@table": "orders" } },
            { "field.long": { name: "id" } },
            { "field.long": { name: "customerId", "@required": true } },
            { "field.string": { name: "code", "@required": true, "@mutability": "writeOnce", children: [{ "validator.length": { name: "len", "@min": 3, "@max": 12 } }] } },
            { "field.enum": { name: "kind", "@values": ["standard", "express"], "@default": "standard" } },
            { "field.string": { name: "rushNote" } },
            { "field.boolean": { name: "gift", "@default": false } },
            { "field.string": { name: "giftMessage" } },
            { "field.currency": { name: "total", "@currency": "USD", "@default": 0, children: [{ "validator.numeric": { name: "nonNeg", "@min": 0 } }] } },
            {
              "field.enum": {
                name: "status",
                "@values": ["open", "closed"],
                "@default": "open",
                children: [{ "transition.action": { name: "close", "@from": ["open"], "@to": "closed" } }],
              },
            },
            { "field.string": { name: "secretToken", "@secret": true } },
            { "field.timestamp": { name: "createdAt", "@dbDefault": "CURRENT_TIMESTAMP" } },
            { "field.timestamp": { name: "updatedAt", "@autoSet": "onUpdate" } },
            { "identity.primary": { name: "pk", "@fields": ["id"], "@generation": "increment" } },
            { "identity.reference": { name: "fkCust", "@fields": ["customerId"], "@references": "Customer" } },
            { "relationship.association": { name: "customer", "@objectRef": "Customer", "@cardinality": "one" } },
            { "validator.presentIff": { name: "rushOnly", "@field": "rushNote", "@when": "kind", "@equals": "express" } },
            { "validator.requiredWhen": { name: "giftMsgReq", "@field": "giftMessage", "@when": "gift", "@equals": "true" } },
            { "group.views": { name: "details", "@title": "Details", "@views": ["code", "kind", "rushNote", "gift", "giftMessage", "total"] } },
            { "group.views": { name: "create", "@views": ["customerId", "details", "status"] } },
            { "group.views": { name: "update", "@views": ["customerId", "details", "status", "customer.contact"] } },
          ],
        },
      },
      {
        "object.entity": {
          name: "Auth",
          "@discriminator": "kind",
          children: [
            { "source.rdb": {} },
            { "field.long": { name: "id" } },
            { "field.string": { name: "kind", "@required": true } },
            { "field.string": { name: "label", "@required": true } },
            { "identity.primary": { name: "pk", "@fields": ["id"], "@generation": "increment" } },
          ],
        },
      },
      {
        "object.entity": {
          name: "BridgeAuth",
          extends: "Auth",
          "@discriminatorValue": "bridge",
          "@appendOnly": true,
          children: [{ "field.string": { name: "endpoint", "@required": true } }],
        },
      },
      {
        "object.value": {
          name: "RefundInput",
          children: [
            { "field.long": { name: "id", extends: "Order.id" } },
            { "field.string": { name: "reason", "@required": true, children: [{ "validator.length": { name: "rlen", "@min": 5 } }] } },
          ],
        },
      },
      {
        "api.operational": {
          name: "ShopApi",
          children: [{ "operation.command": { name: "refund", "@inputRef": "RefundInput" } }],
        },
      },
    ],
  },
});

describe("buildFormDescriptor & buildFormSchema", () => {
  test("matches codegen-ts form-whole analysis for defaults, dependent rules, pickers, lock field, joined sections, TPH and append-only", async () => {
    const {
      extractModelDefaults,
      extractDependentFieldRules,
      extractReferencePickers,
      findLockField,
      collectJoinedSections,
      resolveWholeFormLayout,
    } = await import(resolve(REPO_ROOT, "server/typescript/packages/codegen-ts/src/templates/form-whole.ts"));

    const loaded = await MetaDataLoader.fromString(FORM_PARITY_MODEL, "json", { strict: true });
    expect(loaded.errors).toEqual([]);
    const model = loadMetaModel(canonicalSerializeEffective(loaded.root));

    const serverOrder = loaded.root.objects().find((o) => o.name === "Order")!;
    const orderDesc = buildFormDescriptor(model, "Order");

    // Defaults, lock field, dependent rules, and reference pickers agree with codegen-ts.
    expect(orderDesc.config.modelDefaults).toEqual(extractModelDefaults(serverOrder));
    expect(orderDesc.config.lockField).toBe(findLockField(serverOrder));
    expect(orderDesc.config.dependentRules).toEqual(extractDependentFieldRules(serverOrder));

    const serverPickers = extractReferencePickers(serverOrder, loaded.root);
    expect(Object.keys(orderDesc.pickers)).toEqual([...serverPickers.keys()]);
    const sp = serverPickers.get("customerId")!;
    expect(orderDesc.pickers.customerId).toMatchObject({
      fieldName: sp.fieldName,
      targetEntity: sp.target.name,
      targetPath: sp.targetPath,
      pkField: sp.pkField,
      numericKey: sp.numericKey,
      choiceFields: sp.choiceFields,
      targetLabel: sp.targetLabel,
    });

    // Joined section on `Order.update` matches codegen-ts `collectJoinedSections`.
    const serverUpdateLayout = resolveWholeFormLayout(serverOrder, "update");
    const serverJoined = collectJoinedSections(serverUpdateLayout);
    expect(orderDesc.config.joinedSections?.length).toBe(serverJoined.length);
    expect(orderDesc.config.joinedSections?.[0]).toMatchObject({
      key: serverJoined[0].key,
      relationship: serverJoined[0].relationshipName,
      fkField: serverJoined[0].fkField,
      targetEntity: serverJoined[0].target.name,
      targetPath: serverJoined[0].targetPath,
      targetPkField: serverJoined[0].targetPkField,
      targetChoiceFields: serverJoined[0].targetChoiceFields,
      targetLockField: serverJoined[0].targetLockField,
      targetUpdatePermission: serverJoined[0].targetUpdatePermission,
      title: serverJoined[0].title,
      editable: serverJoined[0].editable,
      editableFields: serverJoined[0].editableFields,
    });

    // Write-once `code` editable on create, read-only on update; lifecycle `status` read-only in both.
    expect(orderDesc.config.createEditableFields).toContain("code");
    expect(orderDesc.config.updateEditableFields).not.toContain("code");
    expect(orderDesc.config.createEditableFields).not.toContain("status");
    expect(orderDesc.config.updateEditableFields).not.toContain("status");
    expect(orderDesc.config.createEditableFields).not.toContain("secretToken");

    // TPH subtype carries `<base>/<segment>` path, omits pinned discriminator field, and respects append-only.
    const bridgeDesc = buildFormDescriptor(model, "BridgeAuth");
    expect(bridgeDesc.config.entityPath).toBe("/auths/bridge");
    expect(bridgeDesc.config.editable).toBe(false);
    expect(bridgeDesc.config.createEditableFields).toEqual(["label", "endpoint"]);

    // Operation `@inputRef` value object builds an input form with no entityPath.
    const refundDesc = buildFormDescriptor(model, "RefundInput");
    expect(refundDesc.isOperationInput).toBe(true);
    expect(refundDesc.config.entityPath).toBeUndefined();
    expect(refundDesc.config.createEditableFields).toEqual(["id", "reason"]);
  });

  test("runtime safeParse validator enforces required, length, numeric, regex, enum, presentIff and requiredWhen", async () => {
    const loaded = await MetaDataLoader.fromString(FORM_PARITY_MODEL, "json", { strict: true });
    const model = loadMetaModel(canonicalSerializeEffective(loaded.root));
    const desc = buildFormDescriptor(model, "Order");

    // Missing required fields + too-short code + negative total + gift=true without giftMessage.
    const bad = desc.createSchema.safeParse({ code: "AB", kind: "standard", gift: true, total: -5 });
    expect(bad.success).toBe(false);
    if (!bad.success) {
      const fields = bad.error.issues.map((i) => i.path[0]);
      expect(fields).toContain("customerId");
      expect(fields).toContain("code");
      expect(fields).toContain("total");
      expect(fields).toContain("giftMessage");
    }

    // Valid create payload passes.
    const good = desc.createSchema.safeParse({ customerId: 1, code: "ORD-100", kind: "standard", gift: false, total: 250 });
    expect(good.success).toBe(true);

    // presentIff: required while its gate holds, refused while it does not.
    const express = { customerId: 1, code: "ORD-100", kind: "express", gift: false };
    expect(desc.createSchema.safeParse(express).success).toBe(false);
    expect(desc.createSchema.safeParse({ ...express, rushNote: "today" }).success).toBe(true);
    expect(desc.createSchema.safeParse({ ...express, kind: "standard", rushNote: "today" }).success).toBe(false);
    expect(desc.createSchema.safeParse({ ...express, kind: "standard", gift: "true" }).success).toBe(false);

    // The lifecycle field takes no input on create, so the create layout does not show it.
    expect(desc.createLayout.map((n) => (n.kind === "field" ? n.entry.field.name : n.kind))).toEqual(["customerId", "section"]);

    // Joined section updateSchema enforces Customer.email.entry view regex validator.
    const joined = desc.config.joinedSections![0]!;
    expect(joined.updateSchema.safeParse({ email: "not-an-email" }).success).toBe(false);
    expect(joined.updateSchema.safeParse({ email: "a@b.com" }).success).toBe(true);
  });

  test("form descriptor and schema enforce maxLength, formats, types, value objects, starting values, assigned PKs, tenancy, and joined titles", async () => {
    const richModel = JSON.stringify({
      "metadata.root": {
        package: "acme",
        children: [
          {
            "object.entity": {
              name: "Org",
              children: [
                { "source.rdb": { "@table": "orgs" } },
                { "field.long": { name: "id" } },
                { "field.string": { name: "name", "@required": true } },
                { "identity.primary": { name: "pk", "@fields": ["id"], "@generation": "increment" } },
              ],
            },
          },
          {
            "object.value": {
              name: "Address",
              children: [
                { "field.string": { name: "city", "@required": true, "@maxLength": 20 } },
                { "field.string": { name: "zip", "@maxLength": 10 } },
              ],
            },
          },
          {
            "object.entity": {
              name: "Profile",
              children: [
                { "source.rdb": { "@table": "profiles" } },
                { "field.long": { name: "id" } },
                { "field.long": { name: "orgId", "@required": true } },
                { "field.string": { name: "bio" } },
                { "identity.primary": { name: "pk", "@fields": ["id"], "@generation": "increment" } },
                { "identity.reference": { name: "fkOrg", "@fields": ["orgId"], "@references": "Org" } },
                { "group.views": { name: "summary", "@views": ["orgId", "bio"] } },
              ],
            },
          },
          {
            "object.entity": {
              name: "Account",
              children: [
                { "source.rdb": { "@table": "accounts" } },
                { "field.string": { name: "code" } },
                { "field.long": { name: "orgId", "@required": true, "@default": 1 } },
                { "field.long": { name: "billingOrgId" } },
                { "field.long": { name: "profileId" } },
                { "field.string": { name: "handle", "@required": true, "@maxLength": 8 } },
                { "field.string": { name: "email", "@stringFormat": "email" } },
                { "field.string": { name: "host", "@stringFormat": "hostname" } },
                { "field.uri": { name: "website" } },
                { "field.uri": { name: "rawLink", "@lenient": true } },
                { "field.inet": { name: "ip" } },
                { "field.int": { name: "seats" } },
                { "field.timestamp": { name: "createdAt", "@required": true, "@dbDefault": "now()" } },
                { "field.object": { name: "address", "@objectRef": "Address" } },
                { "identity.primary": { name: "pk", "@fields": ["code"] } },
                { "identity.reference": { name: "fkOrg", "@fields": ["orgId"], "@references": "Org" } },
                { "identity.reference": { name: "fkBillingOrg", "@fields": ["billingOrgId"], "@references": "Org" } },
                { "identity.reference": { name: "fkProfile", "@fields": ["profileId"], "@references": "Profile" } },
                { "relationship.association": { name: "profile", "@title": "Owner Profile", "@objectRef": "Profile", "@cardinality": "one" } },
                { "group.views": { name: "update", "@views": ["handle", "profile.summary"] } },
              ],
            },
          },
        ],
      },
    });

    const loaded = await MetaDataLoader.fromString(richModel, "json", { strict: true });
    expect(loaded.errors).toEqual([]);
    const model = loadMetaModel(canonicalSerializeEffective(loaded.root));
    const desc = buildFormDescriptor(model, "Account", { tenancy: { tenant: "acme::Org", ownedBy: { "acme::Account": "orgId" } } });

    // Tenant owner FK (`orgId`, disambiguated via `ownedBy` across two Org references) is omitted from inputs, defaults, and joined target sections.
    expect(desc.config.createEditableFields).not.toContain("orgId");
    expect(desc.config.updateEditableFields).not.toContain("orgId");
    expect(desc.config.createEditableFields).toContain("billingOrgId");
    expect(desc.config.modelDefaults).toBeUndefined();
    const joined = desc.config.joinedSections![0]!;
    expect(joined.title).toBe("Summary"); // group title/humanized group name, not relationship title
    expect(joined.editableFields).toEqual(["bio"]);

    // Switching `ownedBy` to the other real reference to `Org` (`billingOrgId`) excludes `billingOrgId` instead of `orgId`.
    const owned = buildFormDescriptor(model, "Account", { tenancy: { tenant: "acme::Org", ownedBy: { "acme::Account": "billingOrgId" } } });
    expect(owned.config.createEditableFields).not.toContain("billingOrgId");
    expect(owned.config.createEditableFields).toContain("orgId");

    // Assigned PK `code` (no @required, no starting value) is required on create; @required `createdAt` with @dbDefault is optional.
    expect(desc.createSchema.safeParse({ handle: "alice" }).success).toBe(false);
    expect(desc.createSchema.safeParse({ code: "A1", handle: "alice" }).success).toBe(true);

    // @maxLength, @stringFormat (email/hostname), field.uri, field.inet, field.int, and nested value object checks.
    expect(desc.createSchema.safeParse({ code: "A1", handle: "too-long-handle" }).success).toBe(false);
    expect(desc.createSchema.safeParse({ code: "A1", handle: "alice", email: "abc" }).success).toBe(false);
    expect(desc.createSchema.safeParse({ code: "A1", handle: "alice", email: "a@b.com" }).success).toBe(true);
    expect(desc.createSchema.safeParse({ code: "A1", handle: "alice", host: "bad host" }).success).toBe(false);
    expect(desc.createSchema.safeParse({ code: "A1", handle: "alice", host: "api.example.com" }).success).toBe(true);
    expect(desc.createSchema.safeParse({ code: "A1", handle: "alice", website: "not-a-url" }).success).toBe(false);
    expect(desc.createSchema.safeParse({ code: "A1", handle: "alice", website: "https://example.com" }).success).toBe(true);
    expect(desc.createSchema.safeParse({ code: "A1", handle: "alice", rawLink: "not-a-url" }).success).toBe(true);
    expect(desc.createSchema.safeParse({ code: "A1", handle: "alice", ip: "999.0.0.1" }).success).toBe(false);
    expect(desc.createSchema.safeParse({ code: "A1", handle: "alice", ip: "192.168.1.1" }).success).toBe(true);
    expect(desc.createSchema.safeParse({ code: "A1", handle: "alice", seats: 1.5 }).success).toBe(false);
    expect(desc.createSchema.safeParse({ code: "A1", handle: "alice", seats: "3" }).success).toBe(false);
    expect(desc.createSchema.safeParse({ code: "A1", handle: "alice", seats: 3 }).success).toBe(true);
    expect(desc.createSchema.safeParse({ code: "A1", handle: "alice", address: { zip: "12345" } }).success).toBe(false);
    expect(desc.createSchema.safeParse({ code: "A1", handle: "alice", address: { city: "Boston" } }).success).toBe(true);
  });
});
