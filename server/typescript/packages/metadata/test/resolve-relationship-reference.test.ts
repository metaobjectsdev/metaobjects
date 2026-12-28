import { describe, expect, test } from "bun:test";
import { MetaDataLoader } from "../src/loader/meta-data-loader.js";
import { InMemoryStringSource } from "../src/loader/meta-data-source.js";
import {
  referenceCandidatesFor,
  resolveRelationshipReference,
} from "../src/core/relationship/resolve-relationship-reference.js";
import type { MetaObject } from "../src/core/object/meta-object.js";
import type { MetaRoot } from "../src/shared/meta-root.js";

const MATCH_MODEL = {
  "metadata.root": {
    package: "repro",
    children: [
      {
        "object.entity": {
          name: "Team",
          children: [
            { "field.int": { name: "id" } },
            { "identity.primary": { name: "id", "@fields": ["id"] } },
          ],
        },
      },
      {
        "object.entity": {
          name: "Match",
          children: [
            { "field.int": { name: "id" } },
            { "field.int": { name: "homeTeamId" } },
            { "field.int": { name: "awayTeamId" } },
            { "identity.primary": { name: "id", "@fields": ["id"] } },
            { "identity.reference": { name: "homeTeamRef", "@fields": ["homeTeamId"], "@references": "Team" } },
            { "relationship.association": { name: "homeTeam", "@objectRef": "Team", "@cardinality": "one" } },
            { "identity.reference": { name: "awayTeamRef", "@fields": ["awayTeamId"], "@references": "Team" } },
            { "relationship.association": { name: "awayTeam", "@objectRef": "Team", "@cardinality": "one" } },
          ],
        },
      },
    ],
  },
};

async function loadMatch(): Promise<MetaObject> {
  const { root, errors } = await new MetaDataLoader().load([
    new InMemoryStringSource(JSON.stringify(MATCH_MODEL), { id: "meta.repro.json" }),
  ]);
  expect(errors).toEqual([]);
  return root.findObject("Match")!;
}

/** The `Team` entity in `match`'s model: the ladder takes the bound target node, never a name. */
function teamOf(match: MetaObject): MetaObject {
  return (match.root() as MetaRoot).findObject("Team")!;
}

describe("resolveRelationshipReference", () => {
  test("enumerates every candidate reference for the target", async () => {
    const match = await loadMatch();
    const candidates = referenceCandidatesFor(match, teamOf(match));
    expect(candidates.map((r) => r.name)).toEqual(["homeTeamRef", "awayTeamRef"]);
  });

  test("name pairing resolves each association to its own reference", async () => {
    const match = await loadMatch();
    expect(resolveRelationshipReference(match, "homeTeam", teamOf(match))?.name).toBe("homeTeamRef");
    expect(resolveRelationshipReference(match, "awayTeam", teamOf(match))?.name).toBe("awayTeamRef");
  });

  test("@sourceRefField wins over name pairing", async () => {
    const match = await loadMatch();
    expect(
      resolveRelationshipReference(match, "homeTeam", teamOf(match), "awayTeamId")?.name,
    ).toBe("awayTeamRef");
  });

  test("a single candidate resolves regardless of name", async () => {
    const { root, errors } = await new MetaDataLoader().load([
      new InMemoryStringSource(
        JSON.stringify({
          "metadata.root": {
            package: "repro",
            children: [
              { "object.entity": { name: "Team", children: [
                { "field.int": { name: "id" } },
                { "identity.primary": { name: "id", "@fields": ["id"] } },
              ] } },
              { "object.entity": { name: "Match", children: [
                { "field.int": { name: "id" } },
                { "field.int": { name: "winnerFk" } },
                { "identity.primary": { name: "id", "@fields": ["id"] } },
                { "identity.reference": { name: "anythingAtAll", "@fields": ["winnerFk"], "@references": "Team" } },
                { "relationship.association": { name: "champion", "@objectRef": "Team", "@cardinality": "one" } },
              ] } },
            ],
          },
        }),
        { id: "meta.repro.json" },
      ),
    ]);
    expect(errors).toEqual([]);
    const match = root.findObject("Match")!;
    expect(resolveRelationshipReference(match, "champion", teamOf(match))?.name).toBe("anythingAtAll");
  });

  test("unpairable names return undefined rather than guessing", async () => {
    const { root, errors } = await new MetaDataLoader().load([
      new InMemoryStringSource(
        JSON.stringify({
          "metadata.root": {
            package: "repro",
            children: [
              { "object.entity": { name: "Team", children: [
                { "field.int": { name: "id" } },
                { "identity.primary": { name: "id", "@fields": ["id"] } },
              ] } },
              { "object.entity": { name: "Match", children: [
                { "field.int": { name: "id" } },
                { "field.int": { name: "alphaFk" } },
                { "field.int": { name: "betaFk" } },
                { "identity.primary": { name: "id", "@fields": ["id"] } },
                { "identity.reference": { name: "alphaRef", "@fields": ["alphaFk"], "@references": "Team" } },
                { "identity.reference": { name: "betaRef", "@fields": ["betaFk"], "@references": "Team" } },
                { "relationship.association": { name: "winner", "@objectRef": "Team", "@cardinality": "one" } },
              ] } },
            ],
          },
        }),
        { id: "meta.repro.json" },
      ),
    ]);
    // #368 rule (e) (validation-passes.ts) now flags this fixture as a load
    // error — it's the exact ambiguity the ladder returning undefined exists
    // to surface. The ladder function itself is unchanged; assert its return
    // value directly against the merged root rather than requiring a clean load.
    expect(errors.map((e) => (e as { code?: string }).code)).toEqual(["ERR_INVALID_RELATIONSHIP"]);
    const match = root.findObject("Match")!;
    expect(resolveRelationshipReference(match, "winner", teamOf(match))).toBeUndefined();
  });

  test("suffix stripping never applies to the relationship name", async () => {
    // "valid" must NOT be stripped to "val" and pair with valRef.
    const { root, errors } = await new MetaDataLoader().load([
      new InMemoryStringSource(
        JSON.stringify({
          "metadata.root": {
            package: "repro",
            children: [
              { "object.entity": { name: "Team", children: [
                { "field.int": { name: "id" } },
                { "identity.primary": { name: "id", "@fields": ["id"] } },
              ] } },
              { "object.entity": { name: "Match", children: [
                { "field.int": { name: "id" } },
                { "field.int": { name: "valFk" } },
                { "field.int": { name: "otherFk" } },
                { "identity.primary": { name: "id", "@fields": ["id"] } },
                { "identity.reference": { name: "valRef", "@fields": ["valFk"], "@references": "Team" } },
                { "identity.reference": { name: "otherRef", "@fields": ["otherFk"], "@references": "Team" } },
                { "relationship.association": { name: "valid", "@objectRef": "Team", "@cardinality": "one" } },
              ] } },
            ],
          },
        }),
        { id: "meta.repro.json" },
      ),
    ]);
    // #368 rule (e) (validation-passes.ts) now flags this fixture as a load
    // error too — see the comment on "unpairable names return undefined
    // rather than guessing" above.
    expect(errors.map((e) => (e as { code?: string }).code)).toEqual(["ERR_INVALID_RELATIONSHIP"]);
    const match = root.findObject("Match")!;
    expect(resolveRelationshipReference(match, "valid", teamOf(match))).toBeUndefined();
  });

  test("composite @sourceRefField picks a candidate by a later column and refuses shared columns", async () => {
    const doc = {
      "metadata.root": {
        package: "repro",
        children: [
          { "object.entity": { name: "Party", children: [
            { "field.int": { name: "tenantId" } },
            { "field.int": { name: "partyId" } },
            { "identity.primary": { name: "pk", "@fields": ["tenantId", "partyId"] } },
          ] } },
          { "object.entity": { name: "Contract", children: [
            { "field.int": { name: "id" } },
            { "field.int": { name: "tenantId" } },
            { "field.int": { name: "buyerId" } },
            { "field.int": { name: "sellerId" } },
            { "identity.primary": { name: "pk", "@fields": ["id"] } },
            { "identity.reference": { name: "buyerRef", "@fields": ["tenantId", "buyerId"], "@references": "Party" } },
            { "identity.reference": { name: "sellerRef", "@fields": ["tenantId", "sellerId"], "@references": "Party" } },
            { "relationship.association": { name: "firstParty", "@objectRef": "Party", "@cardinality": "one", "@sourceRefField": "buyerId" } },
            { "relationship.association": { name: "secondParty", "@objectRef": "Party", "@cardinality": "one", "@sourceRefField": "sellerId" } },
          ] } },
        ],
      },
    };
    const { root, errors } = await new MetaDataLoader().load([
      new InMemoryStringSource(JSON.stringify(doc), { id: "meta.repro.json" }),
    ]);
    expect(errors).toEqual([]);
    const contract = root.findObject("Contract")!;
    const party = root.findObject("Party")!;
    expect(resolveRelationshipReference(contract, "firstParty", party, "buyerId")?.name).toBe("buyerRef");
    expect(resolveRelationshipReference(contract, "secondParty", party, "sellerId")?.name).toBe("sellerRef");
    // Shared first column must return undefined (never pick first declared, never fall through to name pairing)
    expect(resolveRelationshipReference(contract, "buyer", party, "tenantId")).toBeUndefined();
  });

  test("composite @sourceRefField shared first column fails load even when name would pair", async () => {
    const doc = {
      "metadata.root": {
        package: "repro",
        children: [
          { "object.entity": { name: "Party", children: [
            { "field.int": { name: "tenantId" } },
            { "field.int": { name: "partyId" } },
            { "identity.primary": { name: "pk", "@fields": ["tenantId", "partyId"] } },
          ] } },
          { "object.entity": { name: "Contract", children: [
            { "field.int": { name: "id" } },
            { "field.int": { name: "tenantId" } },
            { "field.int": { name: "buyerId" } },
            { "field.int": { name: "sellerId" } },
            { "identity.primary": { name: "pk", "@fields": ["id"] } },
            { "identity.reference": { name: "buyerRef", "@fields": ["tenantId", "buyerId"], "@references": "Party" } },
            { "identity.reference": { name: "sellerRef", "@fields": ["tenantId", "sellerId"], "@references": "Party" } },
            { "relationship.association": { name: "buyer", "@objectRef": "Party", "@cardinality": "one", "@sourceRefField": "tenantId" } },
          ] } },
        ],
      },
    };
    const { errors } = await new MetaDataLoader().load([
      new InMemoryStringSource(JSON.stringify(doc), { id: "meta.repro.json" }),
    ]);
    expect(errors.map((e) => (e as { code?: string }).code)).toEqual(["ERR_INVALID_RELATIONSHIP"]);
    const msg = errors[0]!.message;
    expect(msg).toContain("buyerRef(tenantId, buyerId)");
    expect(msg).toContain("sellerRef(tenantId, sellerId)");
    expect(msg).toContain("only one of them");
  });

  test("composite three-part key picks by third column and refuses shared middle column", async () => {
    const doc = {
      "metadata.root": {
        package: "repro",
        children: [
          { "object.entity": { name: "Hub", children: [
            { "field.int": { name: "tenantId" } },
            { "field.int": { name: "regionId" } },
            { "field.string": { name: "hubCode" } },
            { "identity.primary": { name: "pk", "@fields": ["tenantId", "regionId", "hubCode"] } },
          ] } },
          { "object.entity": { name: "Shipment", children: [
            { "field.int": { name: "id" } },
            { "field.int": { name: "tenantId" } },
            { "field.int": { name: "regionId" } },
            { "field.string": { name: "originCode" } },
            { "field.string": { name: "destCode" } },
            { "identity.primary": { name: "pk", "@fields": ["id"] } },
            { "identity.reference": { name: "originRef", "@fields": ["tenantId", "regionId", "originCode"], "@references": "Hub" } },
            { "identity.reference": { name: "destRef", "@fields": ["tenantId", "regionId", "destCode"], "@references": "Hub" } },
            { "relationship.association": { name: "departure", "@objectRef": "Hub", "@cardinality": "one", "@sourceRefField": "originCode" } },
            { "relationship.association": { name: "middle", "@objectRef": "Hub", "@cardinality": "one", "@sourceRefField": "regionId" } },
          ] } },
        ],
      },
    };
    const { root, errors } = await new MetaDataLoader().load([
      new InMemoryStringSource(JSON.stringify(doc), { id: "meta.repro.json" }),
    ]);
    expect(errors.map((e) => (e as { code?: string }).code)).toEqual(["ERR_INVALID_RELATIONSHIP"]);
    expect(errors[0]!.message).toContain("originRef(tenantId, regionId, originCode)");
    expect(errors[0]!.message).toContain("destRef(tenantId, regionId, destCode)");
    expect(errors[0]!.message).toContain("only one of them");
    const shipment = root.findObject("Shipment")!;
    const hub = root.findObject("Hub")!;
    expect(resolveRelationshipReference(shipment, "departure", hub, "originCode")?.name).toBe("originRef");
    expect(resolveRelationshipReference(shipment, "arrival", hub, "destCode")?.name).toBe("destRef");
    expect(resolveRelationshipReference(shipment, "middle", hub, "regionId")).toBeUndefined();
  });

  test("first-column match wins over later-column match when unique", async () => {
    const doc = {
      "metadata.root": {
        package: "repro",
        children: [
          { "object.entity": { name: "Node", children: [
            { "field.int": { name: "a" } },
            { "field.int": { name: "b" } },
            { "identity.primary": { name: "pk", "@fields": ["a", "b"] } },
          ] } },
          { "object.entity": { name: "Pair", children: [
            { "field.int": { name: "id" } },
            { "field.int": { name: "x" } },
            { "field.int": { name: "y" } },
            { "field.int": { name: "z" } },
            { "identity.primary": { name: "pk", "@fields": ["id"] } },
            { "identity.reference": { name: "firstRef", "@fields": ["x", "y"], "@references": "Node" } },
            { "identity.reference": { name: "secondRef", "@fields": ["z", "x"], "@references": "Node" } },
            { "relationship.association": { name: "picked", "@objectRef": "Node", "@cardinality": "one", "@sourceRefField": "x" } },
          ] } },
        ],
      },
    };
    const { root, errors } = await new MetaDataLoader().load([
      new InMemoryStringSource(JSON.stringify(doc), { id: "meta.repro.json" }),
    ]);
    expect(errors).toEqual([]);
    const pair = root.findObject("Pair")!;
    const node = root.findObject("Node")!;
    expect(resolveRelationshipReference(pair, "picked", node, "x")?.name).toBe("firstRef");
    expect(resolveRelationshipReference(pair, "x", node)?.name).toBe("firstRef");
  });

  test("composite name pairing matches a unique later column and refuses a shared first column", async () => {
    const doc = {
      "metadata.root": {
        package: "repro",
        children: [
          { "object.entity": { name: "Party", children: [
            { "field.int": { name: "tenantId" } },
            { "field.int": { name: "partyId" } },
            { "identity.primary": { name: "pk", "@fields": ["tenantId", "partyId"] } },
          ] } },
          { "object.entity": { name: "Contract", children: [
            { "field.int": { name: "id" } },
            { "field.int": { name: "tenantId" } },
            { "field.int": { name: "buyerId" } },
            { "field.int": { name: "sellerId" } },
            { "identity.primary": { name: "pk", "@fields": ["id"] } },
            { "identity.reference": { name: "refA", "@fields": ["tenantId", "buyerId"], "@references": "Party" } },
            { "identity.reference": { name: "refB", "@fields": ["tenantId", "sellerId"], "@references": "Party" } },
            { "relationship.association": { name: "buyer", "@objectRef": "Party", "@cardinality": "one" } },
            { "relationship.association": { name: "seller", "@objectRef": "Party", "@cardinality": "one" } },
            { "relationship.association": { name: "tenant", "@objectRef": "Party", "@cardinality": "one" } },
          ] } },
        ],
      },
    };
    const { root, errors } = await new MetaDataLoader().load([
      new InMemoryStringSource(JSON.stringify(doc), { id: "meta.repro.json" }),
    ]);
    expect(errors.map((e) => (e as { code?: string }).code)).toEqual(["ERR_INVALID_RELATIONSHIP"]);
    expect(errors[0]!.message).toContain("Contract.tenant");
    const contract = root.findObject("Contract")!;
    const party = root.findObject("Party")!;
    expect(resolveRelationshipReference(contract, "buyer", party)?.name).toBe("refA");
    expect(resolveRelationshipReference(contract, "seller", party)?.name).toBe("refB");
    expect(resolveRelationshipReference(contract, "tenant", party)).toBeUndefined();
  });
});
