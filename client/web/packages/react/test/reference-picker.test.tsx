import { afterEach, describe, expect, test } from "bun:test";
import "./setup.js";
import { cleanup, render, waitFor } from "@testing-library/react";
import { ReferencePickerField } from "../src/index.js";

afterEach(cleanup);

describe("ReferencePickerField", () => {
  test("a new value never shows the label of the value before it", async () => {
    const fetcher = async <T,>(path: string): Promise<T> => {
      if (path === "/customers/55") return { id: 55, name: "Old Co" } as T;
      if (path === "/customers/99") throw { status: 403, body: { error: "forbidden" } };
      return [] as T;
    };
    const picker = (value: number) => (
      <ReferencePickerField
        name="customerId"
        label="Customer"
        value={value}
        onChange={() => {}}
        targetPath="/customers"
        pkField="id"
        choiceFields={["name"]}
        numericKey
        isEdit
        fetcher={fetcher}
      />
    );
    const { container, rerender } = render(picker(55));
    const selected = (value: number) => container.querySelector(`option[value="${value}"]`)?.textContent;
    await waitFor(() => expect(selected(55)).toBe("Old Co"));

    rerender(picker(99));
    await waitFor(() => expect(container.querySelector('[data-picker-error="customerId"]')).not.toBeNull());
    expect(selected(99)).toBe("99");
  });
});
