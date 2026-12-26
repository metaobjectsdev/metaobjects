import { describe, expect, test } from "bun:test";
import {
  buildIfMatchHeaders,
  diffChangedFields,
  evaluateDependentFields,
  extractListRows,
  extractServerFormError,
  formatChoiceLabel,
  formatChoiceOption,
  lookupWordOverride,
  mergeFormDefaults,
  stripHiddenDependentValues,
  type DependentFieldRule,
} from "../src/index.js";

describe("screens form helpers (runtime-web)", () => {
  test("lookupWordOverride resolves static strings and record functions, returning undefined when absent", () => {
    const words = {
      "Order.update.stale_write": "Record changed elsewhere.",
      "Order.delete.confirm": (r: Record<string, unknown>) => `Delete ${String(r.orderNumber)}?`,
    };
    expect(lookupWordOverride(words, "Order.update.stale_write")).toBe("Record changed elsewhere.");
    expect(lookupWordOverride(words, "Order.delete.confirm", { orderNumber: "ORD-7" })).toBe("Delete ORD-7?");
    expect(lookupWordOverride(words, "Order.update.unknown")).toBeUndefined();
    expect(lookupWordOverride(undefined, "Order.update.stale_write")).toBeUndefined();
  });

  test("formatChoiceOption and formatChoiceLabel build picker rows and headings from choice fields", () => {
    expect(formatChoiceOption({ id: 3, name: "Acme Corp", email: "hi@acme.test" }, "id", ["name"])).toEqual({
      value: "3",
      label: "Acme Corp",
    });
    expect(formatChoiceOption({ id: 3, name: "Acme Corp", email: "hi@acme.test" }, "id", ["name", "email"])).toEqual({
      value: "3",
      label: "Acme Corp",
      detail: "hi@acme.test",
    });
    expect(formatChoiceLabel({ id: 3, name: "Acme Corp", email: "hi@acme.test" }, "id", ["name", "email"])).toBe(
      "Acme Corp (hi@acme.test)",
    );
    expect(formatChoiceLabel(null, "id", ["name"])).toBe("");
  });

  test("extractListRows normalizes bare arrays, { rows }, and { data }", () => {
    expect(extractListRows([{ id: 1 }])).toEqual([{ id: 1 }]);
    expect(extractListRows({ rows: [{ id: 2 }] })).toEqual([{ id: 2 }]);
    expect(extractListRows({ data: [{ id: 3 }] })).toEqual([{ id: 3 }]);
    expect(extractListRows(null)).toEqual([]);
  });

  test("buildIfMatchHeaders includes If-Match only when lockValue is non-empty", () => {
    expect(buildIfMatchHeaders("2026-12-25T00:00:00Z")).toEqual({
      "Content-Type": "application/json",
      "If-Match": "2026-12-25T00:00:00Z",
    });
    expect(buildIfMatchHeaders(undefined)).toEqual({ "Content-Type": "application/json" });
    expect(buildIfMatchHeaders("")).toEqual({ "Content-Type": "application/json" });
  });

  test("diffChangedFields returns only changed editable fields and {} when unchanged", () => {
    const baseline = { id: 1, name: "Acme", email: "a@b.test", notes: null };
    expect(diffChangedFields({ id: 1, name: "Acme", email: "a@b.test" }, baseline, ["name", "email"])).toEqual({});
    expect(diffChangedFields({ id: 1, name: "Acme 2", email: "a@b.test" }, baseline, ["name", "email"])).toEqual({
      name: "Acme 2",
    });
  });

  test("evaluateDependentFields and stripHiddenDependentValues handle presentIff and requiredWhen", () => {
    const rules: DependentFieldRule[] = [
      { kind: "presentIff", field: "refundReason", when: "status", equals: "refunded" },
      { kind: "requiredWhen", field: "promoNote", when: "status", equals: "pending" },
    ];

    const pending = evaluateDependentFields(rules, { status: "pending" });
    expect([...pending.hidden]).toEqual(["refundReason"]);
    expect([...pending.required]).toEqual(["promoNote"]);

    const refunded = evaluateDependentFields(rules, { status: "refunded" });
    expect([...refunded.hidden]).toEqual([]);
    expect([...refunded.required]).toEqual(["refundReason"]);

    // On create: hidden field's previously typed value is deleted completely.
    expect(
      stripHiddenDependentValues({ status: "pending", refundReason: "old typed value" }, pending.hidden, false),
    ).toEqual({ status: "pending" });

    // On edit: if baseline had a value, hidden field is cleared to null; if baseline was already null, omitted.
    expect(
      stripHiddenDependentValues(
        { status: "pending", refundReason: "old value" },
        pending.hidden,
        true,
        { status: "refunded", refundReason: "old value" },
      ),
    ).toEqual({ status: "pending", refundReason: null });
    expect(
      stripHiddenDependentValues(
        { status: "pending", refundReason: "briefly typed" },
        pending.hidden,
        true,
        { status: "pending", refundReason: null },
      ),
    ).toEqual({ status: "pending" });
  });

  test("mergeFormDefaults applies @default < parent < initialValues < draft precedence", () => {
    expect(
      mergeFormDefaults(
        { status: "pending", programId: "default-prog", note: "from-default" },
        { programId: "parent-prog", authorId: "parent-author" },
        { authorId: "init-author", title: "From init" },
        { title: "From draft" },
      ),
    ).toEqual({
      status: "pending",
      programId: "parent-prog",
      note: "from-default",
      authorId: "init-author",
      title: "From draft",
    });
  });

  test("extractServerFormError maps API issues to fields, resolves refusal from words, and flags 409 conflicts", () => {
    const words = {
      "Order.update.stale_write": "Another person updated this order first.",
      "Order.create.email_taken": "That email is already registered.",
    };

    const validation = extractServerFormError(
      {
        status: 400,
        body: {
          error: "validation",
          issues: [
            { path: ["email"], message: "Invalid email address" },
            { path: ["amountCents"], message: "Must be positive" },
          ],
        },
      },
      { entity: "Order", action: "create", words },
    );
    expect(validation.isConflict).toBe(false);
    expect(validation.fieldIssues).toEqual([
      { field: "email", message: "Invalid email address" },
      { field: "amountCents", message: "Must be positive" },
    ]);

    const conflict = extractServerFormError(
      { status: 409, body: { error: "stale_write" } },
      { entity: "Order", action: "update", words },
    );
    expect(conflict.isConflict).toBe(true);
    expect(conflict.message).toBe("Another person updated this order first.");

    const customRefusal = extractServerFormError(
      { status: 409, body: { error: "email_taken", field: "email" } },
      { entity: "Order", action: "create", words },
    );
    expect(customRefusal.isConflict).toBe(false);
    expect(customRefusal.message).toBe("That email is already registered.");
    expect(customRefusal.fieldIssues).toEqual([
      { field: "email", message: "That email is already registered.", code: "email_taken" },
    ]);
  });
});
