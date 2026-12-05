import "./setup.js";
import { describe, test, expect, afterEach } from "bun:test";
import { render, cleanup, fireEvent } from "@testing-library/react";
import React from "react";
import { z } from "zod";
import { useEntityForm, numberValueAs } from "../src/use-entity-form.js";

afterEach(() => { cleanup(); });

const g = globalThis as Record<string, unknown>;
for (const name of ["HTMLElement", "Element", "Node", "FileList", "File", "Blob"]) {
  if (g[name] === undefined) g[name] = (window as unknown as Record<string, unknown>)[name];
}

// What `<Entity>.meta.ts` carries for an int, a double, a decimal and an optional long.
const Item = {
  $entity: "Item",
  $table: "items",
  $path: "/items",
  qty: { name: "qty", label: "Qty", view: "number", htmlType: "number" },
  weight: { name: "weight", label: "Weight", view: "number", htmlType: "number", step: "any" },
  price: { name: "price", label: "Price", view: "number", htmlType: "text", inputMode: "decimal" },
  limit: { name: "limit", label: "Limit", view: "number", htmlType: "number" },
} as const;

// The shapes the generated InsertSchema and UpdateSchema give these columns.
const insertSchema = z.object({
  qty: z.number().int(),
  weight: z.number(),
  price: z.string(),
  limit: z.number().int().optional(),
});
const updateSchema = insertSchema.partial().extend({ limit: z.number().int().optional().nullable() });

interface Values { qty: number; weight: number; price: string; limit?: number | null }

function Form(props: { onValues: (v: unknown) => void; defaults?: Partial<Values> }) {
  const form = useEntityForm<typeof Item, Values>(
    Item,
    props.defaults === undefined ? insertSchema : updateSchema,
    props.defaults === undefined ? {} : { defaultValues: props.defaults },
  );
  return (
    <form onSubmit={form.handleSubmit((v) => props.onValues(v))}>
      <input {...form.input.qty} />
      <input {...form.input.weight} />
      <input {...form.input.price} />
      <input {...form.input.limit} />
    </form>
  );
}

async function submit(container: HTMLElement): Promise<void> {
  fireEvent.submit(container.querySelector("form")!);
  await new Promise((r) => setTimeout(r, 20));
}

function type(container: HTMLElement, name: string, value: string): void {
  fireEvent.change(container.querySelector(`input[name="${name}"]`)!, { target: { value } });
}

describe("useEntityForm — number inputs", () => {
  test("create: typed numbers arrive as numbers, a decimal stays a string, a blank optional is omitted", async () => {
    let submitted: Record<string, unknown> | undefined;
    const { container } = render(<Form onValues={(v) => { submitted = v as Record<string, unknown>; }} />);
    type(container, "qty", "42");
    type(container, "weight", "12.5");
    type(container, "price", "9.99");
    type(container, "limit", "");
    await submit(container);
    expect(submitted).toEqual({ qty: 42, weight: 12.5, price: "9.99" });
    expect(submitted?.limit).toBeUndefined();
  });

  test("edit: a cleared optional number is sent as null, which clears the column", async () => {
    let submitted: Record<string, unknown> | undefined;
    const { container } = render(
      <Form onValues={(v) => { submitted = v as Record<string, unknown>; }} defaults={{ qty: 1, weight: 2, price: "3", limit: 5 }} />,
    );
    type(container, "qty", "7");
    type(container, "limit", "");
    await submit(container);
    expect(submitted).toEqual({ qty: 7, weight: 2, price: "3", limit: null });
  });

  test("numberValueAs: the conversion a nested member registers with", () => {
    expect(numberValueAs(false)("3")).toBe(3);
    expect(numberValueAs(false)("")).toBeUndefined();
    expect(numberValueAs(true)(" ")).toBeNull();
    expect(numberValueAs(true)(4)).toBe(4);
  });
});
