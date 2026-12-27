// FR-038 §8 — deletion integrity for generated stubs.
//
// When a requirement is deleted its stubs become orphans. The draft said
// "an existing stub is removed", which is safe only for an UNTOUCHED stub: on a
// filled one it eats assertions somebody wrote. So regen removes what it wrote and
// REFUSES what a human changed, naming it — the detect-and-refuse doctrine (#258),
// which is recoverable where deletion is not.
//
// Pure decision logic, no filesystem: the caller supplies the predicates. That
// keeps the rule itself testable without staging directories.
//
// "Untouched" is proven from the COMMITTED hash manifest, not the snapshot body —
// the bodies are gitignored, so a body-based check could never prove anything on a
// fresh clone and cleanup would refuse everything forever. It is the same question,
// asked of the same evidence, as the overwrite decision.

import { InMemoryStringSource, MetaDataLoader } from "@metaobjectsdev/metadata";
import { describe, test, expect } from "bun:test";
import { reconcileOrphans, refusedOrphanMessage } from "../src/reconcile-orphans.js";

const SNAPSHOT = "// @generated\ntest('x', () => { expect.unreachable('stub'); });\n";
const EDITED = "// @generated\ntest('x', () => { expect(real()).toBe(true); });\n";

function reconcile(args: {
  previouslyGenerated: string[];
  emitted: string[];
  current?: Record<string, string>;
  snapshot?: Record<string, string>;
  owns?: (p: string) => boolean;
}) {
  return reconcileOrphans({
    previouslyGenerated: args.previouslyGenerated,
    emitted: args.emitted,
    owns: args.owns ?? ((p) => p.startsWith("requirements/")),
    exists: (p) => args.current?.[p] !== undefined,
    // Derived here exactly as the real caller derives it: does the file's content
    // still match what we recorded writing?
    isUntouched: (p) => {
      const recorded = args.snapshot?.[p];
      return recorded !== undefined && recorded === args.current?.[p];
    },
  });
}

describe("reconcileOrphans", () => {
  test("an untouched orphan is removed", () => {
    const d = reconcile({
      previouslyGenerated: ["requirements/gone.test.ts"],
      emitted: [],
      current: { "requirements/gone.test.ts": SNAPSHOT },
      snapshot: { "requirements/gone.test.ts": SNAPSHOT },
    });
    expect(d.remove).toEqual(["requirements/gone.test.ts"]);
    expect(d.refused).toEqual([]);
  });

  test("a HAND-EDITED orphan is REFUSED, never removed", () => {
    // The rule that matters. Deleting this destroys the assertions somebody wrote,
    // and unlike a refusal that is not recoverable.
    const d = reconcile({
      previouslyGenerated: ["requirements/gone.test.ts"],
      emitted: [],
      current: { "requirements/gone.test.ts": EDITED },
      snapshot: { "requirements/gone.test.ts": SNAPSHOT },
    });
    expect(d.refused).toEqual(["requirements/gone.test.ts"]);
    expect(d.remove).toEqual([]);
  });

  test("a still-emitted file is not an orphan at all", () => {
    const d = reconcile({
      previouslyGenerated: ["requirements/live.test.ts"],
      emitted: ["requirements/live.test.ts"],
      current: { "requirements/live.test.ts": EDITED },
      snapshot: { "requirements/live.test.ts": SNAPSHOT },
    });
    expect(d.remove).toEqual([]);
    expect(d.refused).toEqual([]);
  });

  test("files this generator does not own are never touched", () => {
    // Orphan reconciliation is opt-in and namespace-scoped. A generator must not
    // delete another generator's output just because it stopped emitting its own.
    const d = reconcile({
      previouslyGenerated: ["src/Council.ts", "requirements/gone.test.ts"],
      emitted: [],
      current: { "src/Council.ts": SNAPSHOT, "requirements/gone.test.ts": SNAPSHOT },
      snapshot: { "src/Council.ts": SNAPSHOT, "requirements/gone.test.ts": SNAPSHOT },
    });
    expect(d.remove).toEqual(["requirements/gone.test.ts"]);
  });

  test("an orphan already gone from disk just drops its snapshot", () => {
    const d = reconcile({
      previouslyGenerated: ["requirements/gone.test.ts"],
      emitted: [],
      current: {},
      snapshot: { "requirements/gone.test.ts": SNAPSHOT },
    });
    expect(d.vanished).toEqual(["requirements/gone.test.ts"]);
    expect(d.remove).toEqual([]);
    expect(d.refused).toEqual([]);
  });

  test("no record of ever writing it is REFUSED, not assumed untouched", () => {
    // Fail closed: with nothing to compare against we cannot prove the file is
    // untouched, and guessing wrong deletes someone's work. The write path answers
    // this identical uncertainty the identical way.
    const d = reconcile({
      previouslyGenerated: ["requirements/gone.test.ts"],
      emitted: [],
      current: { "requirements/gone.test.ts": SNAPSHOT },
      snapshot: {},
    });
    expect(d.refused).toEqual(["requirements/gone.test.ts"]);
    expect(d.remove).toEqual([]);
  });

  test("nothing emitted and nothing previously generated is a no-op", () => {
    const d = reconcile({ previouslyGenerated: [], emitted: [] });
    expect(d.remove).toEqual([]);
    expect(d.refused).toEqual([]);
    expect(d.vanished).toEqual([]);
  });
});

describe("refusedOrphanMessage — a model that records the rename names the new object", () => {
  const load = async () => {
    const value = (name: string, was?: string) => ({
      "object.value": {
        name, ...(was !== undefined ? { "@renamedFrom": { name: was } } : {}),
        children: [{ "field.string": { name: "label" } }],
      },
    });
    const { root, errors } = await new MetaDataLoader({ strict: true }).load([new InMemoryStringSource(JSON.stringify({
      "metadata.root": {
        package: "acme::crm",
        children: [value("Client", "acme::crm::Customer"), value("SalesOrder", "acme::shop::CustomerOrder"), value("Label")],
      },
    }), { id: "meta.crm.json" })]);
    expect(errors.map(String)).toEqual([]);
    return root;
  };
  const CLIENT = " 'acme::crm::Customer' was renamed to 'acme::crm::Client': its files are now generated under that name.";
  const ORDER = " 'acme::shop::CustomerOrder' was renamed to 'acme::crm::SalesOrder': its files are now generated under that name.";

  test("a file with the old name in it", async () => {
    const root = await load();
    for (const file of ["crm/Customer.queries.ts", "crm/customer_queries.py", "useCustomers/CustomerApi.java"]) {
      expect(refusedOrphanMessage([file], "g", root)).toEndWith(`follow a rename).${CLIENT}`);
    }
  });

  test("the more exact old name wins, and each object is named once", async () => {
    const root = await load();
    expect(refusedOrphanMessage(["CustomerOrder.ts", "CustomerOrder.routes.ts"], "g", root)).toEndWith(`follow a rename).${ORDER}`);
    expect(refusedOrphanMessage(["Customer.ts", "CustomerOrder.ts"], "g", root)).toEndWith(CLIENT + ORDER);
  });

  test("a file with no old name in it, and only its directory has one", async () => {
    const root = await load();
    expect(refusedOrphanMessage(["Customer/Label.ts", "Customerless.ts"], "g", root))
      .toBe(refusedOrphanMessage(["Customer/Label.ts", "Customerless.ts"], "g"));
  });
});
