import { describe, expect, test } from "bun:test";
import { z as z4 } from "zod";
import { formIssueMessage, formSentence, formTestId, formWord, type FormIssueLike, type FormProblemContext } from "@metaobjectsdev/runtime-web";
import { defineScreens } from "@metaobjectsdev/runtime-web";

const base = (value: unknown, extra: Partial<FormProblemContext> = {}): FormProblemContext =>
  ({ entity: "Parcel", mode: "create", name: "title", label: "Title", value, ...extra });

function said(schema: { safeParse(v: unknown): { success: boolean; error?: { issues: readonly unknown[] } | undefined } }, value: unknown, extra: Partial<FormProblemContext> = {}): string {
  const parsed = schema.safeParse(value);
  expect(parsed.success).toBe(false);
  return formIssueMessage(parsed.error!.issues[0] as FormIssueLike, base(value, extra));
}

describe("plain form messages", () => {
  test("a blank box is needed, whichever rule caught it", () => {
    for (const v of [undefined, null, "", Number.NaN]) {
      expect(said(z4.string().min(3), v)).toBe("Title is needed.");
      expect(said(z4.enum(["A", "B"]), v)).toBe("Title is needed.");
    }
  });

  test("text says the limit and the length now", () => {
    expect(said(z4.string().max(80), "x".repeat(95))).toBe("At most 80 characters (95 now).");
    expect(said(z4.string().min(3), "x")).toBe("At least 3 characters (1 now).");
    expect(said(z4.string().max(1), "xx")).toBe("At most 1 character (2 now).");
  });

  test("numbers, money and lists", () => {
    expect(said(z4.number().min(1), 0)).toBe("At least 1.");
    expect(said(z4.number().gt(0), 0)).toBe("More than 0.");
    expect(said(z4.number().max(10), 11)).toBe("At most 10.");
    expect(said(z4.number().min(500), 1, { money: { currency: "USD" } })).toBe("At least $5.00.");
    expect(said(z4.number().int(), 1.5)).toBe("Type a whole number.");
    expect(said(z4.number(), "abc")).toBe("Type a number.");
    expect(said(z4.array(z4.string()).min(2), ["a"])).toBe("At least 2 items (1 now).");
  });

  test("a choice, a format and a check with its own message", () => {
    expect(said(z4.enum(["A", "B"]), "C")).toBe("Pick one of the choices.");
    expect(said(z4.string().email(), "nope")).toBe("Title is not in the right format.");
    expect(said(z4.string().refine(() => false, "Ask the depot first"), "x")).toBe("Ask the depot first");
  });

  test("zod 3 issues read the same", () => {
    const say = (issue: FormIssueLike, value: unknown): string => formIssueMessage(issue, base(value));
    expect(say({ code: "invalid_type", expected: "string" }, undefined)).toBe("Title is needed.");
    expect(say({ code: "too_big", type: "string", maximum: 80, inclusive: true }, "x".repeat(95))).toBe("At most 80 characters (95 now).");
    expect(say({ code: "too_small", type: "number", minimum: 0, inclusive: false }, 0)).toBe("More than 0.");
    expect(say({ code: "invalid_type", expected: "integer" }, 1.5)).toBe("Type a whole number.");
    expect(say({ code: "invalid_enum_value", options: ["A"] }, "C")).toBe("Pick one of the choices.");
    expect(say({ code: "invalid_string" }, "nope")).toBe("Title is not in the right format.");
  });

  test("a check that names its rule reads as that rule", () => {
    const issue = { code: "custom", message: "Must be 80 characters or fewer", params: { rule: "tooLong", limit: 80 } };
    expect(formIssueMessage(issue, base("x".repeat(95)))).toBe("At most 80 characters (95 now).");
  });

  test("words replace a message for one field, one form or every form", () => {
    const issue: FormIssueLike = { code: "too_big", origin: "string", maximum: 80 };
    const say = (words: Record<string, string | ((f: unknown) => string)>): string =>
      formIssueMessage(issue, base("x".repeat(95), { words, name: "lines.0.title" }));
    const every = { "form.problem.tooLong": formWord((f) => `${f.label}: ${f.length}/${f.limit}`) };
    expect(say(every)).toBe("Title: 95/80");
    expect(say({ ...every, "Parcel.create.problem.tooLong": "Shorter, please." })).toBe("Shorter, please.");
    expect(say({ ...every, "Parcel.lines.title.problem.tooLong": "A short line." })).toBe("A short line.");
  });

  test("the sentences of the whole form", () => {
    const ctx = { entity: "Parcel", mode: "update" as const };
    expect(formSentence("problems", ctx, 1)).toBe("Not saved: one field needs a fix.");
    expect(formSentence("problems", ctx, 3)).toBe("Not saved: 3 fields need a fix.");
    expect(formSentence("unchanged", ctx)).toBe("Not saved: nothing has changed yet.");
    expect(formSentence("cancel", { ...ctx, words: { "Parcel.update.cancel": "Back", "form.cancel": "Stop" } })).toBe("Back");
  });

  test("a typed words table takes the form's sentences, and still refuses a key nobody reads", () => {
    const fetcher = (async () => undefined) as never;
    defineScreens<{ words: "Parcel.title.label" }>({
      fetcher,
      words: {
        "Parcel.title.label": "Name",
        "form.problems": (f) => `${f.count} to fix`,
        "form.problem.tooLong": (f) => `${f.length}`,
        "Parcel.title.problem.required": "Give it a name.",
      },
    });
    // @ts-expect-error a key nobody reads
    defineScreens<{ words: "Parcel.title.label" }>({ fetcher, words: { "form.problme": "x" } });
    expect(true).toBe(true);
  });
});

describe("form test ids", () => {
  const at = { entity: "Parcel", mode: "create" } as const;
  test("a prefix names every part", () => {
    expect(formTestId("p", { ...at, part: "form" })).toBe("p");
    expect(formTestId("p", { ...at, part: "field", name: "size" })).toBe("p.field.size");
    expect(formTestId("p", { ...at, part: "save" })).toBe("p.save");
    expect(formTestId("p", { ...at, part: "summary" })).toBe("p.summary");
    expect(formTestId(undefined, { ...at, part: "save" })).toBeUndefined();
  });
  test("a function can use any scheme and leave a part out", () => {
    const id = (p: { part: string; name?: string | undefined }) => (p.part === "field" ? `f-${p.name}` : undefined);
    expect(formTestId(id, { ...at, part: "field", name: "size" })).toBe("f-size");
    expect(formTestId(id, { ...at, part: "form" })).toBeUndefined();
  });
});
