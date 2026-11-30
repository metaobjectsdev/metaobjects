import { test, expect } from "bun:test";
import type { Change } from "@metaobjectsdev/migrate-ts";
import { describeChange } from "../../src/lib/allow.js";
import { collapseViewPairs } from "../../src/commands/verify.js";

const allowed = { state: "allowed" } as const;
const starView = { name: "order_line_view", sql: "SELECT o.*, l.id AS line_id FROM orders o LEFT JOIN line l ON true" };
const reason = {
  kind: "definition", compared: "text", firstDifference: { expected: "o.new_col", actual: "l.id AS line_id" },
} as const;

test("a changed view renders as one entry, not a drop/create pair", () => {
  const changes: Change[] = [
    { kind: "drop-view", view: "order_line_view", reason, status: allowed },
    { kind: "create-view", view: starView, reason, status: allowed },
    { kind: "drop-view", view: "gone", reason: { kind: "undeclared" }, status: allowed },
  ];
  const out = collapseViewPairs(changes);
  expect(out.map((c) => c.kind)).toEqual(["replace-view", "drop-view"]);
});

test("a difference diff marks as a possible `*` expansion names it as a possible cause", () => {
  const text = describeChange({
    kind: "replace-view", view: starView, reason: { ...reason, starExpansion: true }, status: allowed,
  });
  expect(text).toContain("selects `*`");
  expect(text).toContain("if a table it reads has gained columns since");
});

test("a text difference diff does not mark gets no star hint, even on a `*` body", () => {
  expect(describeChange({ kind: "replace-view", view: starView, reason, status: allowed })).not.toContain("selects `*`");
});
