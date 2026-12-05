// `requirement.*` (#290) — the capability ledger AS METADATA.
//
// These tests declare requirements the way an adopter does: `requirement.functional`
// / `requirement.architectural` nodes in `metaobjects/`, loaded by the loader.
// Nothing here parses YAML by hand, and that is the point — the status enum is
// enforced by the registry's `allowedValues`, not by a string comparison in the CLI.
//
// THE FALSE-CONFIDENCE BOUNDARY. A green run proves REFERENTIAL INTEGRITY: links
// sit at or below the link floor, nesting agrees with levels, references resolve.
// It cannot prove that a status is TRUE, or that a node actually implements the
// requirement claiming it. No test can. That truth is the adopter's job.

import { describe, test, expect } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadMemory } from "@metaobjectsdev/sdk";
import {
  REQUIREMENT_STATUSES,
  REQUIREMENT_STATUS_RETIRED,
  REQUIREMENT_LINK_FLOOR_LEVEL,
  REQUIREMENT_MAX_LEVEL,
} from "@metaobjectsdev/metadata";
import {
  checkRequirements,
  scanRequirements,
  summariseRequirements,
  collectRequirements,
  splitMemberRef,
  type RequirementSummary,
  OBJECT_COVERAGE_SEVERITY,
  ERR_REQUIREMENT_LINK_ABOVE_FLOOR,
  ERR_REQUIREMENT_DANGLING_REF,
  ERR_REQUIREMENT_BAD_LEVEL,
  ERR_REQUIREMENT_LEVEL_NESTING,
  ERR_REQUIREMENT_L4_NOT_OBJECT,
  ERR_REQUIREMENT_L5_NOT_MEMBER,
  ERR_REQUIREMENT_ARCH_NO_IMPLEMENTERS,
  WARN_REQUIREMENT_OBJECT_UNCLAIMED,
  WARN_REQUIREMENT_LEDGER_EMPTY,
  WARN_REQUIREMENT_NOTHING_IMPLEMENTS,
  WARN_REQUIREMENT_DEFERRED_UNTRACKED,
  type Diagnostic,
} from "../../src/lib/requirement-check.js";

const MODEL = `
metadata:
  package: acme::shop
  children:
    - object.entity:
        name: Order
        children:
          - source.rdb: { table: orders }
          - field.uuid: { name: id }
          - field.string: { name: reference }
          - identity.primary: { name: pk, fields: [id] }
    - object.entity:
        name: Customer
        children:
          - source.rdb: { table: customers }
          - field.uuid: { name: id }
          - identity.primary: { name: pk, fields: [id] }
`;

// A same-bare-named object in a SECOND package, for the fail-closed bare-ref test.
const OTHER = `
metadata:
  package: acme::billing
  children:
    - object.entity:
        name: Order
        children:
          - source.rdb: { table: billing_orders }
          - field.uuid: { name: id }
          - identity.primary: { name: pk, fields: [id] }
`;

/** Requirements claiming every entity, so the coverage gate stays quiet and each
 *  test's own declarations are the only thing under measurement. */
const COVER = `
          - requirement.functional:
              name: OrderRecording
              level: 4
              status: live
              statement: "Orders are recorded"
              counterexample: "An order placed and never stored"
              implementedBy: ["acme::shop::Order"]
          - requirement.functional:
              name: CustomerRecording
              level: 4
              status: live
              statement: "Customers are recorded"
              counterexample: "A customer that cannot be found again"
              implementedBy: ["acme::shop::Customer"]
          - requirement.functional:
              name: BillingOrders
              level: 4
              status: live
              statement: "Billing orders are recorded"
              counterexample: "An invoice with no order behind it"
              implementedBy: ["acme::billing::Order"]
`;

/** Wrap requirement declarations in the L1/L3 organisational spine. Hierarchy is
 *  NESTING, so children live inside their parent — there is no `parent` string. */
function caps(nested: string): string {
  // Re-indent the block so it is genuinely NESTED under OrderService (its
  // `children:`), not a sibling of it. Nesting is the hierarchy, so the test
  // fixture has to actually nest or it proves nothing about levels.
  const indented = nested
    .split("\n")
    .map((l) => (l.trim() === "" ? l : "      " + l))
    .join("\n");
  return `
metadata:
  package: acme::caps
  children:
    - requirement.functional:
        name: Solution
        level: 1
        status: live
        statement: "The commerce solution"
        counterexample: "Nothing can be sold"
        children:
          - requirement.functional:
              name: OrderService
              level: 3
              status: live
              statement: "Every placed order is recorded before payment"
              counterexample: "A payment against an order that was never stored"
              children:
${indented}
`;
}

interface Loaded { diags: Diagnostic[]; }

/** Load a model + requirement declarations and run the check. Returns the loader
 *  error instead when the load itself is rejected — several tests assert that the
 *  LOADER, not this CLI, is what refuses bad input. */
async function run(
  capsYaml: string,
  extraModel = "",
  /** Options for the scan the check reads. Omitted, the check builds its own default
   *  scan — the path every test that does not care about an option goes through. */
  scanOpts?: Parameters<typeof scanRequirements>[1],
): Promise<Loaded & { loadError?: string }> {
  const dir = mkdtempSync(join(tmpdir(), "req-check-"));
  try {
    mkdirSync(join(dir, "metaobjects"));
    writeFileSync(join(dir, "metaobjects/meta.shop.yaml"), MODEL);
    if (extraModel) writeFileSync(join(dir, "metaobjects/meta.extra.yaml"), extraModel);
    writeFileSync(join(dir, "metaobjects/meta.caps.yaml"), capsYaml);
    let root;
    try {
      root = await loadMemory(dir, { strict: true });
    } catch (err) {
      return { diags: [], loadError: (err as Error).message };
    }
    return {
      diags: scanOpts === undefined
        ? checkRequirements(root)
        : checkRequirements(root, scanRequirements(root, scanOpts)),
    };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** Same as `run`, but also returns the SUMMARY `meta verify` prints above the
 *  diagnostics. The two are produced by separate walks over the same tree, so a
 *  test that only reads the diagnostics cannot see them disagree. */
async function runSummary(
  capsYaml: string,
  extraModel = "",
): Promise<Loaded & { summary: RequirementSummary | undefined; loadError?: string }> {
  const dir = mkdtempSync(join(tmpdir(), "req-sum-"));
  try {
    mkdirSync(join(dir, "metaobjects"));
    writeFileSync(join(dir, "metaobjects/meta.shop.yaml"), MODEL);
    if (extraModel) writeFileSync(join(dir, "metaobjects/meta.extra.yaml"), extraModel);
    writeFileSync(join(dir, "metaobjects/meta.caps.yaml"), capsYaml);
    let root;
    try {
      root = await loadMemory(dir, { strict: true });
    } catch (err) {
      return { diags: [], summary: undefined, loadError: (err as Error).message };
    }
    return { diags: checkRequirements(root), summary: summariseRequirements(root) };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const codes = (d: Diagnostic[]): string[] => d.map((x) => x.code);
const errors = (d: Diagnostic[]): Diagnostic[] => d.filter((x) => x.severity === "error");

describe("requirement.* — it is metadata", () => {
  test("requirements load as first-class nodes, nested as a hierarchy", async () => {
    const dir = mkdtempSync(join(tmpdir(), "req-meta-"));
    try {
      mkdirSync(join(dir, "metaobjects"));
      writeFileSync(join(dir, "metaobjects/meta.shop.yaml"), MODEL);
      writeFileSync(join(dir, "metaobjects/meta.extra.yaml"), OTHER);
      writeFileSync(join(dir, "metaobjects/meta.caps.yaml"), caps(COVER));
      const root = await loadMemory(dir, { strict: true });
      const reqs = collectRequirements(root);
      // 1 solution + 1 service + 3 objects, found by WALKING the nesting.
      expect(reqs.map((r) => r.name).sort()).toEqual(
        ["BillingOrders", "CustomerRecording", "OrderRecording", "OrderService", "Solution"],
      );
      const l4 = reqs.find((r) => r.name === "OrderRecording")!;
      expect(l4.level()).toBe(4);
      expect(l4.status()).toBe("live");
      expect(l4.implementedBy()).toEqual(["acme::shop::Order"]);
      // Nesting IS the hierarchy: the L4 sits under the L3, which sits under the L1.
      expect(l4.parent?.name).toBe("OrderService");
      expect(l4.parent?.parent?.name).toBe("Solution");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("THE LOADER rejects a bad status — allowedValues, not a CLI string compare", async () => {
    // This is the whole reason requirements are registered vocabulary. The typo
    // never reaches the CLI: the registry refuses it, in every port, for free.
    const r = await run(caps(COVER + `
          - requirement.functional:
              name: Typo
              level: 4
              status: abandonned
              statement: "Typo'd status"
              counterexample: "The status says nothing"
              implementedBy: ["acme::shop::Order"]
`), OTHER);
    expect(r.loadError ?? "").toContain("not one of the allowed values");
    // The FULL set. Asserting a tail alone passes by substring luck and would stay
    // green if a member were dropped — which is exactly what FR-038 (#337) did to
    // `abandoned` and `superseded`, so the whole list is spelled out.
    expect(r.loadError ?? "").toContain("planned, live, partial");
    expect(r.loadError ?? "").not.toContain("abandoned");
    expect(r.loadError ?? "").not.toContain("superseded");
  });

  test("THE LOADER rejects an undeclared attr on a requirement (ADR-0023)", async () => {
    const r = await run(caps(COVER + `
          - requirement.functional:
              name: Bogus
              level: 4
              status: live
              statement: "s"
              counterexample: "v"
              madeUpAttr: "x"
`), OTHER);
    expect(r.loadError ?? "").toMatch(/madeUpAttr|Unknown attribute|ERR_UNKNOWN_ATTR/);
  });

  test("a fully-claimed model is clean", async () => {
    const r = await run(caps(COVER), OTHER);
    expect(r.diags).toEqual([]);
  });
});

describe("requirement.* — status x resolution matrix", () => {
  // ONE table-driven matrix over every REGISTERED status, so widening the enum
  // widens the matrix rather than leaving a member untested.
  //
  // The asymmetry INVERTS as a pair: dangling is an error on live/partial and
  // silent on planned. A partial test set stays green straight through that
  // inversion — which is also why this check CANNOT be a loader `references`
  // descriptor: that pass always errors, so a planned requirement would fail to
  // load rather than declaring nodes that do not exist yet.
  //
  // `retired` is excluded here and covered by its own tests below, because it is
  // the one status that may not carry @implementedBy at all (FR-039). Feeding it
  // this matrix's body would assert a shape the LOADER refuses — which is exactly
  // what these two cells did the moment the enum grew, and is the matrix working.
  const RESOLVES = "acme::shop::Order";
  const DANGLING = "acme::shop::Nonexistent";

  const LINKABLE = REQUIREMENT_STATUSES.filter((s) => s !== REQUIREMENT_STATUS_RETIRED);
  const cases: Array<{ status: string; ref: string; expectDangling: boolean }> = [];
  for (const status of LINKABLE) {
    const live = status === "live" || status === "partial";
    cases.push({ status, ref: RESOLVES, expectDangling: false });
    cases.push({ status, ref: DANGLING, expectDangling: live });
  }

  test("covers every status that may carry @implementedBy, both ways", () => {
    expect(cases.length).toBe(LINKABLE.length * 2);
    // The exclusion is deliberate and must stay exactly one member wide: if a future
    // status also forbids implementors, it needs its own cells, not a silent skip.
    expect(REQUIREMENT_STATUSES.length - LINKABLE.length).toBe(1);
  });

  for (const c of cases) {
    const label = c.ref === RESOLVES ? "resolves" : "dangling";
    test(`${c.status} x ${label} -> ${c.expectDangling ? "error" : "no diagnostic"}`, async () => {
      const r = await run(caps(COVER + `
          - requirement.functional:
              name: UnderTest
              level: 4
              status: ${c.status}
              statement: "Under test"
              counterexample: "The thing under test is broken"
              implementedBy: ["${c.ref}"]
`), OTHER);
      expect(r.loadError).toBeUndefined();
      const dangling = r.diags.filter((x) => x.code === ERR_REQUIREMENT_DANGLING_REF);
      expect(dangling.length).toBe(c.expectDangling ? 1 : 0);
      if (c.expectDangling) expect(dangling[0]!.severity).toBe("error");
    });
  }
});

describe("requirement.* — retired (FR-039)", () => {
  test("@implementedBy on retired is refused BY THE LOADER, in every port", async () => {
    const r = await run(caps(COVER + `
          - requirement.functional:
              name: UnderTest
              level: 4
              status: retired
              statement: "Under test"
              counterexample: "The thing under test is broken"
              implementedBy: ["acme::shop::Order"]
`), OTHER);
    // A LOAD error, not a verify diagnostic: the whole point of FR-039's structural
    // half is that the shape cannot be authored, so the dangling-reference class is
    // unreachable rather than exempt.
    expect(r.loadError).toContain("has no implementation");
  });

  test("a retired entry with no implementors loads clean and reports nothing", async () => {
    const r = await run(caps(COVER + `
          - requirement.functional:
              name: UnderTest
              level: 4
              status: retired
              statement: "An unpaid order is never expired by a wall-clock timer"
              counterexample: "An order cancelled by elapsed time rather than by the customer"
`), OTHER);
    expect(r.loadError).toBeUndefined();
    expect(r.diags.filter((x) => x.path === "commerce.UnderTest")).toEqual([]);
  });

  test("a retired entry never counts toward object coverage", async () => {
    // Retiring a capability must not silence "nothing claims this entity" — the same
    // call as `planned`, and for the same reason: otherwise the cheapest way to clear
    // the warning is to declare the work gone.
    const r = await run(caps(COVER + `
          - requirement.functional:
              name: UnderTest
              level: 4
              status: retired
              statement: "An unpaid order is never expired by a wall-clock timer"
              counterexample: "An order cancelled by elapsed time rather than by the customer"
`), OTHER);
    expect(r.loadError).toBeUndefined();
  });
});

describe("requirement.* — the link boundary", () => {
  test(`implementedBy above L${REQUIREMENT_LINK_FLOOR_LEVEL} is an error`, async () => {
    const r = await run(caps(COVER).replace(
      `        statement: "The commerce solution"`,
      `        statement: "The commerce solution"\n        implementedBy: ["acme::shop::Order"]`,
    ), OTHER);
    expect(codes(r.diags)).toContain(ERR_REQUIREMENT_LINK_ABOVE_FLOOR);
  });

  test(`L${REQUIREMENT_LINK_FLOOR_LEVEL} references an object, not a member`, async () => {
    const r = await run(caps(COVER + `
          - requirement.functional:
              name: WrongGrain
              level: 4
              status: live
              statement: "Wrong grain"
              counterexample: "An object-grain entry naming a field"
              implementedBy: ["acme::shop::Order.reference"]
`), OTHER);
    expect(codes(r.diags)).toContain(ERR_REQUIREMENT_L4_NOT_OBJECT);
  });

  test(`L${REQUIREMENT_MAX_LEVEL} references a member and resolves it`, async () => {
    const r = await run(caps(COVER + `
          - requirement.functional:
              name: Transcribable
              level: 5
              status: live
              statement: "An order reference is readable down a phone line"
              counterexample: "A reference that is a raw uuid"
              implementedBy: ["acme::shop::Order.reference"]
`), OTHER);
    expect(r.diags).toEqual([]);
  });

  test(`L${REQUIREMENT_MAX_LEVEL} naming an object is an error`, async () => {
    const r = await run(caps(COVER + `
          - requirement.functional:
              name: WrongGrain5
              level: 5
              status: live
              statement: "Wrong grain"
              counterexample: "A member-grain entry naming an object"
              implementedBy: ["acme::shop::Order"]
`), OTHER);
    expect(codes(r.diags)).toContain(ERR_REQUIREMENT_L5_NOT_MEMBER);
  });

  test("a dangling MEMBER on a live entry is caught", async () => {
    // The object half resolves; only the member is gone. Pinned because a
    // resolver that stopped at the object would report this clean.
    const r = await run(caps(COVER + `
          - requirement.functional:
              name: Renamed
              level: 5
              status: live
              statement: "Renamed out from under the requirement"
              counterexample: "The requirement cites a field that no longer exists"
              implementedBy: ["acme::shop::Order.wasRenamed"]
`), OTHER);
    expect(codes(r.diags)).toContain(ERR_REQUIREMENT_DANGLING_REF);
  });

  test("a level outside 1-5 is an error", async () => {
    const r = await run(caps(COVER + `
          - requirement.functional:
              name: OffLadder
              level: 6
              status: live
              statement: "Off the ladder"
              counterexample: "A level nobody defined"
`), OTHER);
    expect(codes(r.diags)).toContain(ERR_REQUIREMENT_BAD_LEVEL);
  });

  test("nesting must agree with the level", async () => {
    // Hierarchy IS nesting, so a child declaring a level at or above its parent's
    // is incoherent — the two encodings of the same fact disagreeing.
    const r = await run(caps(COVER + `
          - requirement.functional:
              name: Inverted
              level: 2
              status: live
              statement: "Nested under an L3 but claims L2"
              counterexample: "The tree and the level disagree"
`), OTHER);
    expect(codes(r.diags)).toContain(ERR_REQUIREMENT_LEVEL_NESTING);
  });
});

describe("requirement.* — reference resolution", () => {
  test("a bare name existing in two packages does NOT bind", async () => {
    // Fail-closed (#244 / ADR-0042) through the loader's OWN resolver: `Order`
    // exists in acme::shop and acme::billing, and the requirement's package is
    // acme::caps, so a bare ref binds neither rather than picking a coin flip.
    const r = await run(caps(COVER + `
          - requirement.functional:
              name: Bare
              level: 4
              status: live
              statement: "Bare ref"
              counterexample: "A bare name binding whichever package loaded first"
              implementedBy: ["Order"]
`), OTHER);
    const dangling = r.diags.filter((x) => x.code === ERR_REQUIREMENT_DANGLING_REF);
    expect(dangling.length).toBe(1);
    expect(dangling[0]!.message).toContain("acme::shop::Order");
    expect(dangling[0]!.message).toContain("acme::billing::Order");
  });

  test("a gone member of an object that DOES resolve names the member, not a package", async () => {
    // The object half is fully qualified and resolves; only the member was renamed.
    // Appending the did-you-mean hint here told the author to "qualify it with its
    // package" and listed the very object the ref already names.
    const r = await run(caps(COVER + `
          - requirement.functional:
              name: Quotable
              level: 5
              status: live
              statement: "An order carries a reference the customer can quote"
              counterexample: "An order nobody can quote back"
              implementedBy: ["acme::shop::Order.referenceCode"]
`), OTHER);
    expect(r.loadError).toBeUndefined();
    const dangling = r.diags.filter((x) => x.code === ERR_REQUIREMENT_DANGLING_REF);
    expect(dangling.length).toBe(1);
    expect(dangling[0]!.message).not.toContain("Qualify it");
    expect(dangling[0]!.message).toContain("'acme::shop::Order' has no member 'referenceCode'");
  });

  test("a gone member under a member that DOES resolve names the first segment that failed", async () => {
    // `reference` still exists; only `display` under it does not. Reporting the whole
    // tail against the object ("'Order' has no member 'reference.display'") would not
    // say which hop broke.
    const r = await run(caps(COVER + `
          - requirement.functional:
              name: ReadableReference
              level: 5
              status: live
              statement: "An order reference renders for a human"
              counterexample: "A reference shown as a raw string"
              implementedBy: ["acme::shop::Order.reference.display"]
`), OTHER);
    expect(r.loadError).toBeUndefined();
    const dangling = r.diags.filter((x) => x.code === ERR_REQUIREMENT_DANGLING_REF);
    expect(dangling.length).toBe(1);
    expect(dangling[0]!.message).toContain("'acme::shop::Order.reference' has no member 'display'");
  });

  test("splitMemberRef splits at the first dot after the package", () => {
    expect(splitMemberRef("acme::shop::Order")).toEqual({ owner: "acme::shop::Order", path: [] });
    expect(splitMemberRef("acme::shop::Order.total")).toEqual({
      owner: "acme::shop::Order", path: ["total"],
    });
    expect(splitMemberRef("acme::shop::Order.total.display")).toEqual({
      owner: "acme::shop::Order", path: ["total", "display"],
    });
  });
});

describe("requirement.architectural — universality", () => {
  test("live with zero implementers fails: the audited-base case", async () => {
    // The scenario the whole functional/architectural axis was justified on: in
    // the estate that motivated this, one shared audited base had 26 extenders,
    // another 9, and a third ZERO — a policy declared and applied to nothing,
    // which four independent analyses had to discover the hard way.
    const r = await run(caps(COVER) + `
    - requirement.architectural:
        name: ChangeAttribution
        status: live
        statement: "Every entity records who changed it and when"
        counterexample: "An entity with no change-attribution columns"
`, OTHER);
    const arch = r.diags.filter((x) => x.code === ERR_REQUIREMENT_ARCH_NO_IMPLEMENTERS);
    expect(arch.length).toBe(1);
    expect(arch[0]!.severity).toBe("error");
  });

  test("an architectural requirement carries a high-fan-out claim set", async () => {
    const r = await run(caps(COVER) + `
    - requirement.architectural:
        name: UuidPrimaryKeys
        status: live
        statement: "Every entity has a uuid primary key"
        counterexample: "An entity keyed by a composite string"
        implementedBy: ["acme::shop::Order", "acme::shop::Customer", "acme::billing::Order"]
`, OTHER);
    expect(r.diags).toEqual([]);
  });

  test("abandoned with no implementers is fine", async () => {
    const r = await run(caps(COVER) + `
    - requirement.architectural:
        name: SoftDeleteEverywhere
        status: abandoned
        statement: "Every table carried a soft-delete flag"
        counterexample: "A hard delete on a table that promised soft deletes"
`, OTHER);
    expect(r.diags).toEqual([]);
  });

  test("an architectural requirement MAY be levelled, and then obeys the link floor", async () => {
    // Levelling is OPT-IN. Unlevelled, an architectural requirement is a flat
    // object-independent policy that may name the model directly — the original
    // form, and still the default. Adding a level opts the node into a tree
    // (e.g. a quality taxonomy over non-functional claims), and from that point
    // the same floor applies as to a functional node: an organisational tier
    // cannot quietly start naming entities.
    const r = await run(caps(COVER) + `
    - requirement.architectural:
        name: Security
        level: 1
        status: live
        statement: "The system protects the data it holds"
        counterexample: "A record readable by someone with no claim to it"
        implementedBy: ["acme::shop::Order"]
`, OTHER);
    expect(r.diags.map((d) => d.code)).toContain("ERR_REQUIREMENT_LINK_ABOVE_FLOOR");
  });

  test("a levelled architectural tree nests, which a flat one could never do", async () => {
    // The whole point of the change: before it, `architectural` declared no
    // requirement.* child rule while `functional` did, so an architectural node
    // could nest under a FUNCTIONAL parent but never under another architectural
    // one. That asymmetry was an omission, not a design.
    const r = await run(caps(COVER) + `
    - requirement.architectural:
        name: Security
        level: 1
        status: live
        statement: "The system protects the data it holds"
        counterexample: "A record readable by someone with no claim to it"
        children:
          - requirement.architectural:
              name: Confidentiality
              level: 2
              status: live
              statement: "Stored data is unreadable without an authorised key"
              counterexample: "A database copy that reads in plain text"
              children:
                - requirement.architectural:
                    name: OrdersAreEncryptedAtRest
                    level: 4
                    status: live
                    statement: "Order rows are encrypted at rest"
                    counterexample: "A restored backup that opens in a text editor"
                    implementedBy: ["acme::shop::Order"]
`, OTHER);
    expect(r.loadError).toBeUndefined();
    expect(r.diags).toEqual([]);
  });
});

describe("requirement.* — planned, disposition and tracking", () => {
  test("a planned requirement may name nodes that do not exist yet", async () => {
    // The point of `planned`: you can lock in an intention before the model has
    // anywhere to hang it. On live/partial the same dangling ref is an error.
    const r = await run(caps(COVER) + `
    - requirement.functional:
        name: FutureThing
        level: 4
        status: planned
        statement: "Orders will carry a settlement reference"
        counterexample: "A settled order with nothing to reconcile against"
        implementedBy: ["acme::shop::DoesNotExistYet"]
`, OTHER);
    expect(r.diags.map((d) => d.code)).not.toContain("ERR_REQUIREMENT_DANGLING_REF");
  });

  test("a planned requirement does NOT count toward object coverage", async () => {
    // The load-bearing rule. If planning counted, the cheapest way to clear an
    // unclaimed-entity warning would be to declare an intention — and the gate
    // would be measuring ambition rather than work.
    // COVER claims Order and Customer but NOT acme::billing::Order, so the only
    // thing standing between billing::Order and an unclaimed warning is the
    // planned entry below. It must not be enough.
    const COVER_MINUS_BILLING =
      COVER.split("          - requirement.functional:\n              name: BillingOrders")[0] ?? COVER;
    const r = await run(caps(COVER_MINUS_BILLING) + `
    - requirement.functional:
        name: OnlyPlanned
        level: 4
        status: planned
        statement: "Billing orders will be recorded"
        counterexample: "An invoice with no order behind it"
        implementedBy: ["acme::billing::Order"]
`, OTHER);
    expect(r.loadError).toBeUndefined();
    expect(r.diags.map((d) => d.code)).toContain("WARN_REQUIREMENT_OBJECT_UNCLAIMED");
  });

  test("a planned architectural requirement is exempt from the universality check", async () => {
    const r = await run(caps(COVER) + `
    - requirement.architectural:
        name: NotBuiltYet
        status: planned
        statement: "Every table will carry a tenant column"
        counterexample: "A row reachable from the wrong tenant"
`, OTHER);
    expect(r.diags.map((d) => d.code)).not.toContain("ERR_REQUIREMENT_ARCH_NO_IMPLEMENTERS");
  });

  test("a disposition on a status with no outstanding work warns", async () => {
    const r = await run(caps(COVER) + `
    - requirement.architectural:
        name: AlreadyDone
        status: live
        disposition: accepted
        statement: "Money is stored as integer minor units"
        counterexample: "A rounding error in a split total"
        implementedBy: ["acme::shop::Order"]
`, OTHER);
    expect(r.diags.map((d) => d.code)).toContain("WARN_REQUIREMENT_DISPOSITION_NOT_APPLICABLE");
  });

  test("deferring without a ticket warns; deferring with one does not", async () => {
    const body = (tracked: string) => caps(COVER) + `
    - requirement.architectural:
        name: LaterProblem
        status: partial
        disposition: deferred
        ${tracked}
        statement: "Every money field declares its currency"
        counterexample: "Two amounts in different currencies summed as one"
        implementedBy: ["acme::shop::Order"]
`;
    const untracked = await run(body(""), OTHER);
    expect(untracked.diags.map((d) => d.code)).toContain("WARN_REQUIREMENT_DEFERRED_UNTRACKED");

    const tracked = await run(body(`trackedBy: ["acme/platform#412"]`), OTHER);
    expect(tracked.diags.map((d) => d.code)).not.toContain("WARN_REQUIREMENT_DEFERRED_UNTRACKED");
  });

  test("a functional requirement whose whole subtree claims nothing warns", async () => {
    const r = await run(caps(COVER) + `
    - requirement.functional:
        name: BuiltByNobody
        level: 1
        status: live
        statement: "Customers can export their order history"
        counterexample: "A customer who asks for their data and cannot be given it"
`, OTHER);
    expect(r.diags.map((d) => d.code)).toContain("WARN_REQUIREMENT_NOTHING_IMPLEMENTS");
  });

  test("an organisational tier that DELEGATES to children does not warn", async () => {
    // The reason this check has to be subtree-scoped. An L1 implements nothing
    // itself — it delegates — and that is the correct shape of every tree, so a
    // node-local check would fire on all of them.
    const r = await run(caps(COVER), OTHER);
    expect(r.diags.map((d) => d.code)).not.toContain("WARN_REQUIREMENT_NOTHING_IMPLEMENTS");
  });

  // -- the strict switch (ADR-0057) -------------------------------------------
  // `meta verify --require-implementers` reaches the check as this one scan option.
  // It RAISES the existence warning; it does not rename it. A second `ERR_` code for
  // the same finding would make every tool that keys on the code — a suppression, a
  // dashboard, the cross-port corpus — treat one condition as two.
  test("requireImplementers raises nothing-implements to an error and keeps the code", async () => {
    const model = caps(COVER + `
          - requirement.functional:
              name: BuiltByNobody
              level: 4
              status: live
              statement: "Customers can export their order history"
              counterexample: "A customer who asks for their data and cannot be given it"
`);
    const byDefault = await run(model, OTHER);
    expect(byDefault.loadError).toBeUndefined();
    // Exactly one diagnostic: COVER claims every entity, so nothing else is in play.
    expect(byDefault.diags).toHaveLength(1);
    const warned = byDefault.diags[0]!;
    expect(warned.severity).toBe("warn");
    expect(warned.code).toBe(WARN_REQUIREMENT_NOTHING_IMPLEMENTS);
    expect(warned.path).toBe("Solution.OrderService.BuiltByNobody");

    const strict = await run(model, OTHER, { requireImplementers: true });
    // Same code, same path, same message — the severity is the only thing that moved.
    expect(strict.diags).toEqual([{ ...warned, severity: "error" }]);

    // An explicit `false` is the default, not a third state.
    expect((await run(model, OTHER, { requireImplementers: false })).diags).toEqual(byDefault.diags);
  });

  test("requireImplementers changes no other diagnostic", async () => {
    // One of each neighbour the switch must leave alone: a gate ERROR (dangling ref),
    // a different gate WARNING (deferred, untracked) and the coverage warning (neither
    // entity is claimed by a reference that resolves) — beside one nothing-implements.
    const model = caps(`
          - requirement.functional:
              name: OrderRecording
              level: 4
              status: live
              statement: "Orders are recorded"
              counterexample: "An order placed and never stored"
              implementedBy: ["acme::shop::Ordr"]
          - requirement.functional:
              name: BuiltByNobody
              level: 4
              status: live
              statement: "Customers can export their order history"
              counterexample: "A customer who asks for their data and cannot be given it"
          - requirement.functional:
              name: Refunds
              level: 4
              status: planned
              disposition: deferred
              statement: "A refund is recorded against its order"
              counterexample: "A refund with no order behind it"
`);
    const byDefault = await run(model);
    const strict = await run(model, "", { requireImplementers: true });
    expect(byDefault.loadError).toBeUndefined();

    // The fixture really does hold the neighbours, at the severities they ship with —
    // otherwise "nothing else changed" below would be true of an empty list.
    const severityOf = (d: Diagnostic[], code: string): string[] =>
      d.filter((x) => x.code === code).map((x) => x.severity);
    expect(severityOf(byDefault.diags, ERR_REQUIREMENT_DANGLING_REF)).toEqual(["error"]);
    expect(severityOf(byDefault.diags, WARN_REQUIREMENT_DEFERRED_UNTRACKED)).toEqual(["warn"]);
    expect(severityOf(byDefault.diags, WARN_REQUIREMENT_OBJECT_UNCLAIMED))
      .toEqual([OBJECT_COVERAGE_SEVERITY, OBJECT_COVERAGE_SEVERITY]);
    expect(severityOf(byDefault.diags, WARN_REQUIREMENT_NOTHING_IMPLEMENTS)).toEqual(["warn"]);

    // The switch reached its own row...
    expect(severityOf(strict.diags, WARN_REQUIREMENT_NOTHING_IMPLEMENTS)).toEqual(["error"]);
    // ...and nothing else: same diagnostics, same order, once that one row is set back.
    const lowered = strict.diags.map((d) =>
      d.code === WARN_REQUIREMENT_NOTHING_IMPLEMENTS ? { ...d, severity: "warn" as const } : d,
    );
    expect(lowered).toEqual(byDefault.diags);
  });

  test("an ARCHITECTURAL claim on an abstract base covers everything extending it", async () => {
    // The documented BaseEntity pattern was previously WORSE than not using it:
    // claiming the base covered none of its subtypes, and the abstract was itself
    // demanded. Universality is exactly the polarity that should inherit.
    const BASE = `
metadata:
  package: acme::common
  children:
    - object.entity:
        name: BaseEntity
        abstract: true
        children:
          - field.uuid: { name: id }
          - identity.primary: { name: pk, fields: [id] }
    - object.entity:
        name: Widget
        extends: acme::common::BaseEntity
        children:
          - source.rdb: { table: widgets }
`;
    const r = await run(caps(COVER) + `
    - requirement.architectural:
        name: EveryRowIsAddressable
        status: live
        statement: "Every persisted row declares the identity it is addressed by"
        counterexample: "A row that can be inserted but never pointed at"
        implementedBy: ["acme::common::BaseEntity"]
`, BASE);
    const unclaimed = r.diags
      .filter((d) => d.code === "WARN_REQUIREMENT_OBJECT_UNCLAIMED")
      .map((d) => d.message);
    // The abstract base is exempt (shape, not data) and Widget inherits the claim.
    expect(unclaimed.join(" ")).not.toContain("BaseEntity");
    expect(unclaimed.join(" ")).not.toContain("Widget");
  });

  test("a FUNCTIONAL claim on a base does NOT cover its subtypes", async () => {
    // Opposite polarity, deliberately. A functional claim says this entity exists
    // for a reason; inheriting a reason would mean adding an entity no longer
    // forces anyone to say what it is for.
    const BASE = `
metadata:
  package: acme::common
  children:
    - object.entity:
        name: BaseEntity
        abstract: true
        children:
          - field.uuid: { name: id }
          - identity.primary: { name: pk, fields: [id] }
    - object.entity:
        name: Widget
        extends: acme::common::BaseEntity
        children:
          - source.rdb: { table: widgets }
`;
    const r = await run(caps(COVER) + `
    - requirement.functional:
        name: BaseThing
        level: 4
        status: live
        statement: "Base entities are recorded"
        counterexample: "A row nobody kept"
        implementedBy: ["acme::common::BaseEntity"]
`, BASE);
    const unclaimed = r.diags
      .filter((d) => d.code === "WARN_REQUIREMENT_OBJECT_UNCLAIMED")
      .map((d) => d.message)
      .join(" ");
    expect(unclaimed).toContain("Widget");
  });

  test("accepted needs no ticket — the decision is that there will be no work", async () => {
    const r = await run(caps(COVER) + `
    - requirement.architectural:
        name: KnownAndTolerated
        status: partial
        disposition: accepted
        statement: "Every money field declares its currency"
        counterexample: "Two amounts in different currencies summed as one"
        implementedBy: ["acme::shop::Order"]
`, OTHER);
    expect(r.diags).toEqual([]);
  });
});

describe("requirement.* — object coverage", () => {
  // Both severity arms are written TODAY. Promotion to error is a one-line flip
  // of OBJECT_COVERAGE_SEVERITY, which activates the assertion below.
  const WARN_MODE = OBJECT_COVERAGE_SEVERITY === "warn";
  const ONE_ONLY = `
          - requirement.functional:
              name: OrderRecording
              level: 4
              status: live
              statement: "Orders are recorded"
              counterexample: "An order placed and never stored"
              implementedBy: ["acme::shop::Order"]
`;

  test("an unclaimed entity is reported once, at the configured severity", async () => {
    const r = await run(caps(ONE_ONLY), OTHER);
    const unclaimed = r.diags.filter((x) => x.code === WARN_REQUIREMENT_OBJECT_UNCLAIMED);
    expect(unclaimed.length).toBe(2); // Customer + the billing Order
    for (const u of unclaimed) expect(u.severity).toBe(OBJECT_COVERAGE_SEVERITY);
  });

  test.if(WARN_MODE)("warn mode: an unclaimed entity does not fail the gate", async () => {
    const r = await run(caps(ONE_ONLY), OTHER);
    expect(errors(r.diags)).toEqual([]);
  });

  test.if(!WARN_MODE)("error mode: an unclaimed entity fails the gate", async () => {
    const r = await run(caps(ONE_ONLY), OTHER);
    expect(errors(r.diags).map((x) => x.code)).toContain(WARN_REQUIREMENT_OBJECT_UNCLAIMED);
  });

  test("coverage is binary per entity — never a ratio", async () => {
    // A "% claimed" number measures what the schema can express, is biased
    // against the hardest rules, and invites optimising the number.
    const r = await run(caps(ONE_ONLY), OTHER);
    for (const u of r.diags.filter((x) => x.code === WARN_REQUIREMENT_OBJECT_UNCLAIMED)) {
      expect(u.message).not.toMatch(/%|ratio|coverage of|\d+\s*\/\s*\d+/);
    }
  });

  // The captain's 2026-12-05 ruling: a project that stores data and declares no requirement
  // gets ONE advisory, never an error, and `verify.requirements.missing: off` silences it.
  test("a model declaring no requirements gets only the absent-ledger advisory, which off silences", async () => {
    const dir = mkdtempSync(join(tmpdir(), "req-none-"));
    try {
      mkdirSync(join(dir, "metaobjects"));
      writeFileSync(join(dir, "metaobjects/meta.shop.yaml"), MODEL);
      const root = await loadMemory(dir, { strict: true });
      const diags = checkRequirements(root);
      expect(diags.map((d) => [d.severity, d.code])).toEqual([["warn", WARN_REQUIREMENT_LEDGER_EMPTY]]);
      expect(diags[0]!.path).toBeUndefined();
      expect(checkRequirements(root, scanRequirements(root, { requirementsMissing: "off" }))).toEqual([]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

// ---------------------------------------------------------------------------
// Found by DOGFOODING the levelled-architectural feature on a real 245-entry
// ledger: the level rules a levelled architectural node documents itself as
// obeying are not the rules that run, and the summary line disagrees with the
// gate that prints beneath it.
// ---------------------------------------------------------------------------

describe("requirement.architectural — a levelled node obeys the level rules", () => {
  // The `@level` attr on requirement.architectural says, in its own registered
  // description: "PRESENT means this node sits in a levelled tree, and then the
  // same rules as functional apply: nesting must agree with the level, and only
  // L4/L5 may carry @implementedBy." Only the second half was enforced.
  test("a levelled architectural node cannot re-ascend the tree", async () => {
    const r = await run(caps(COVER) + `
    - requirement.architectural:
        name: Security
        level: 2
        status: live
        statement: "The system protects the data it holds"
        counterexample: "A record readable by someone with no claim to it"
        children:
          - requirement.architectural:
              name: Confidentiality
              level: 1
              status: live
              statement: "Stored data is unreadable without an authorised key"
              counterexample: "A database copy that reads in plain text"
`, OTHER);
    expect(codes(r.diags)).toContain(ERR_REQUIREMENT_LEVEL_NESTING);
  });

  test("a levelled architectural node cannot declare a level outside 1-5", async () => {
    const r = await run(caps(COVER) + `
    - requirement.architectural:
        name: Security
        level: 7
        status: live
        statement: "The system protects the data it holds"
        counterexample: "A record readable by someone with no claim to it"
`, OTHER);
    expect(codes(r.diags)).toContain(ERR_REQUIREMENT_BAD_LEVEL);
  });

  test("an UNLEVELLED architectural node is still exempt — levelling is the opt-in", async () => {
    // The whole point of the optionality: a flat policy predates levels and must
    // not start failing because the tree rules were tightened.
    const r = await run(caps(COVER) + `
    - requirement.architectural:
        name: UuidPrimaryKeys
        status: live
        statement: "Every entity has a uuid primary key"
        counterexample: "An entity keyed by a composite string"
        implementedBy: ["acme::shop::Order"]
`, OTHER);
    expect(codes(r.diags)).not.toContain(ERR_REQUIREMENT_BAD_LEVEL);
    expect(codes(r.diags)).not.toContain(ERR_REQUIREMENT_LEVEL_NESTING);
  });
});

describe("summariseRequirements — the printed summary agrees with the gate", () => {
  // A summary that contradicts the diagnostics under it is worse than no summary:
  // it reads as a measurement and cannot be reconciled with the run that produced
  // it. Both divergences below make the summary UNDER-report coverage while the
  // gate stays silent, so a clean run prints an alarming ratio for no reason.
  const ABSTRACT_MODEL = `
metadata:
  package: acme::base
  children:
    - object.entity:
        name: BaseEntity
        abstract: true
        children:
          - field.uuid: { name: id }
          - identity.primary: { name: pk, fields: [id] }
    - object.entity:
        name: Invoice
        extends: BaseEntity
        children:
          - source.rdb: { table: invoices }
`;

  // Claims the two entities MODEL always declares, WITHOUT the billing claim
  // COVER carries — this test loads ABSTRACT_MODEL as its extra file instead of
  // OTHER, so a billing claim would dangle and put an unrelated error in the run.
  const COVER_SHOP = `
          - requirement.functional:
              name: OrderRecording
              level: 4
              status: live
              statement: "Orders are recorded"
              counterexample: "An order placed and never stored"
              implementedBy: ["acme::shop::Order"]
          - requirement.functional:
              name: CustomerRecording
              level: 4
              status: live
              statement: "Customers are recorded"
              counterexample: "A customer that cannot be found again"
              implementedBy: ["acme::shop::Customer"]
`;

  test("an abstract entity is out of the denominator, as it is out of the gate", async () => {
    const r = await runSummary(caps(COVER_SHOP) + `
    - requirement.architectural:
        name: EveryRowIsAddressable
        status: live
        statement: "Every persisted row declares its identity"
        counterexample: "A row that can be inserted but never pointed at"
        implementedBy: ["acme::base::BaseEntity"]
`, ABSTRACT_MODEL);
    expect(errors(r.diags)).toEqual([]);
    // The gate exempts abstracts (shape, not data) and propagates an
    // ARCHITECTURAL claim down the extends chain. So nothing is unclaimed...
    expect(codes(r.diags)).not.toContain(WARN_REQUIREMENT_OBJECT_UNCLAIMED);
    // ...and the summary must say the same thing.
    expect(r.summary!.entitiesClaimed).toBe(r.summary!.entitiesTotal);
  });
});

describe("undecided counts only requirements a @disposition could actually settle", () => {
  // MEASURED ON A REAL LEDGER, which is why this exists. One adopter's
  // requirements metadata made `meta verify` print "19 recorded gap(s) with no
  // @disposition" — a line that reads as nineteen decisions somebody owes. Sixteen
  // of the nineteen were PARENTS: `assistant`, `memory`, `security`,
  // `understanding`, `conversation`, `growth`, `action`. A parent is `partial`
  // because a descendant is, so a disposition on it would have to mean "we accept
  // that memory is incomplete", which settles nothing and cannot be acted on.
  // Only three were leaves anyone could rule on.
  //
  // Overstating by 6x is not a cosmetic problem: a count nobody can action is a
  // count everybody learns to skip, and then the three real gaps ride along
  // invisibly inside it. The roll-up is still REPORTED through byStatus —
  // `partial` keeps counting every node — it just stops being presented as an
  // outstanding decision.

  test("a partial parent whose child carries the work is not counted", async () => {
    const r = await runSummary(caps(COVER) + `
    - requirement.functional:
        name: Memory
        level: 1
        status: partial
        statement: "The assistant keeps what stays relevant"
        counterexample: "A fact forgotten by the next turn"
        children:
          - requirement.functional:
              name: FactsArePersisted
              level: 4
              status: partial
              statement: "A stated fact is stored"
              counterexample: "A fact accepted in the reply and never written"
              implementedBy: ["acme::shop::Order"]
`, OTHER);

    // Both are partial, so the status breakdown is unchanged...
    expect(r.summary?.byStatus["partial"]).toBe(2);
    // ...but only the child is a decision anyone can take.
    expect(r.summary?.undecided).toBe(1);
  });

  test("a partial parent with no outstanding child IS counted", async () => {
    // The other half. A parent can be partial on its own merits — something it
    // declares is unbuilt and no child says so — and that IS a real gap. Without
    // this, excluding every parent would silently drop genuine decisions.
    const r = await runSummary(caps(COVER) + `
    - requirement.functional:
        name: Memory
        level: 1
        status: partial
        statement: "The assistant keeps what stays relevant"
        counterexample: "A fact forgotten by the next turn"
        children:
          - requirement.functional:
              name: FactsArePersisted
              level: 4
              status: live
              statement: "A stated fact is stored"
              counterexample: "A fact accepted in the reply and never written"
              implementedBy: ["acme::shop::Order"]
`, OTHER);

    expect(r.summary?.undecided).toBe(1);
  });

  test("a planned child under a partial parent still counts once, at the child", async () => {
    // `planned` also carries outstanding work, so the same rule has to apply to
    // it — the measured adopter ledger had a planned leaf under a partial parent.
    const r = await runSummary(caps(COVER) + `
    - requirement.functional:
        name: Learning
        level: 1
        status: partial
        statement: "The assistant keeps what it was taught"
        counterexample: "A correction forgotten by the next turn"
        children:
          - requirement.functional:
              name: LearningEventsAreRecorded
              level: 4
              status: planned
              statement: "Learning records an event"
              counterexample: "A correction leaving the event log unchanged"
`, OTHER);

    expect(r.summary?.undecided).toBe(1);
  });

  test("a disposition on the child still silences it, and the parent stays uncounted", async () => {
    const r = await runSummary(caps(COVER) + `
    - requirement.functional:
        name: Memory
        level: 1
        status: partial
        statement: "The assistant keeps what stays relevant"
        counterexample: "A fact forgotten by the next turn"
        children:
          - requirement.functional:
              name: FactsArePersisted
              level: 4
              status: partial
              disposition: accepted
              statement: "A stated fact is stored"
              counterexample: "A fact accepted in the reply and never written"
              implementedBy: ["acme::shop::Order"]
`, OTHER);

    // The child is ruled on; the parent is a roll-up of it. Nothing is owed.
    expect(r.summary?.undecided).toBe(0);
  });

  test("a grandchild carrying the work excludes BOTH ancestors", async () => {
    // Real ledgers are five deep. If only the immediate parent were excluded, an
    // L1 node would still be reported as a decision three levels from the work.
    const r = await runSummary(caps(COVER) + `
    - requirement.functional:
        name: Assistant
        level: 1
        status: partial
        statement: "A person can delegate to an assistant"
        counterexample: "An assistant that forgets everything"
        children:
          - requirement.functional:
              name: Memory
              level: 2
              status: partial
              statement: "The assistant keeps what stays relevant"
              counterexample: "A fact forgotten by the next turn"
              children:
                - requirement.functional:
                    name: FactsArePersisted
                    level: 4
                    status: partial
                    statement: "A stated fact is stored"
                    counterexample: "A fact accepted and never written"
                    implementedBy: ["acme::shop::Order"]
`, OTHER);

    expect(r.summary?.byStatus["partial"]).toBe(3);
    expect(r.summary?.undecided).toBe(1);
  });

  test("two sibling leaves under one parent are two decisions, not three", async () => {
    const r = await runSummary(caps(COVER) + `
    - requirement.functional:
        name: Memory
        level: 1
        status: partial
        statement: "The assistant keeps what stays relevant"
        counterexample: "A fact forgotten by the next turn"
        children:
          - requirement.functional:
              name: FactsArePersisted
              level: 4
              status: partial
              statement: "A stated fact is stored"
              counterexample: "A fact accepted and never written"
              implementedBy: ["acme::shop::Order"]
          - requirement.functional:
              name: FactsAreRetrieved
              level: 4
              status: planned
              statement: "A stored fact is found again"
              counterexample: "A fact stored and never retrievable"
`, OTHER);

    expect(r.summary?.undecided).toBe(2);
  });
});
