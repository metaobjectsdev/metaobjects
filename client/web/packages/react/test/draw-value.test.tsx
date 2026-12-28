import "./setup.js";
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { afterEach, describe, expect, test } from "bun:test";
import { cleanup, render } from "@testing-library/react";
import {
  defineScreens,
  type DrawRenderer,
  type EntityFetcher,
  type ScreenDraw,
} from "@metaobjectsdev/runtime-web";
import type { ReactNode } from "react";
import {
  ScreensProvider,
  arrayValueAs,
  booleanValueAs,
  renderRecordFieldValue,
  useOptionalScreens,
} from "../src/index.js";

afterEach(() => { cleanup(); });

const fetcher: EntityFetcher = async <T,>() => ({} as T);

describe("useOptionalScreens", () => {
  function Probe() {
    const screens = useOptionalScreens();
    return <span data-has={screens ? "yes" : "no"} />;
  }

  test("returns undefined outside ScreensProvider and the screens config inside", () => {
    const { container, rerender } = render(<Probe />);
    expect(container.querySelector("span")?.getAttribute("data-has")).toBe("no");

    const screens = defineScreens({ fetcher });
    rerender(
      <ScreensProvider screens={screens}>
        <Probe />
      </ScreensProvider>,
    );
    expect(container.querySelector("span")?.getAttribute("data-has")).toBe("yes");
  });
});

describe("renderRecordFieldValue", () => {
  test("uses draw on the record surface when supplied, else keeps built-in drawing and falls back to text", () => {
    const draw: ScreenDraw<string, DrawRenderer<any, ReactNode>> = {
      badge: (v) => <span data-badge={String(v)}>{`B:${String(v)}`}</span>,
      currency: { record: (v) => <strong data-money="custom">{`AMT:${String(v)}`}</strong> },
    };

    // Custom app-owned view drawn by `draw.badge`.
    const r1 = render(<div>{renderRecordFieldValue(draw, "badge", "completed", { field: "status" })}</div>);
    expect(r1.container.querySelector('[data-badge="completed"]')?.textContent).toBe("B:completed");
    cleanup();

    // Built-in view overridden on the record surface.
    const r2 = render(<div>{renderRecordFieldValue(draw, "currency", 4900, { field: "amountCents" }, { currency: "USD", locale: "en-US" })}</div>);
    expect(r2.container.querySelector('[data-money="custom"]')?.textContent).toBe("AMT:4900");
    cleanup();

    // Built-in views without a draw override keep today's record drawing.
    expect(renderRecordFieldValue(undefined, "checkbox", true, { field: "active" })).toBe("Yes");
    expect(renderRecordFieldValue(undefined, "checkbox", false, { field: "active" })).toBe("No");
    expect(renderRecordFieldValue(undefined, "password", "secret", { field: "pw" })).toBe("•••••");
    expect(renderRecordFieldValue(undefined, "currency", 4900, { field: "amountCents" }, { currency: "USD", locale: "en-US" })).toBe("$49.00");

    // App-owned view with no drawing falls back to the value as text.
    expect(renderRecordFieldValue(undefined, "mapPin", "42.36,-71.06", { field: "coords" })).toBe("42.36,-71.06");
  });

  test("handles arrays without calling scalar formatters, matches grid defaults, and parses date-only strings field-wise", () => {
    // Arrays never hit scalar checkbox/currency/date formatters.
    expect(renderRecordFieldValue(undefined, "checkbox", [false], { field: "flags" })).toBe("[false]");
    expect(renderRecordFieldValue(undefined, "checkbox", [], { field: "flags" })).toBe("[]");
    expect(renderRecordFieldValue(undefined, "currency", [], { field: "amounts" }, { currency: "USD", locale: "en-US" })).toBe("[]");
    expect(renderRecordFieldValue(undefined, "currency", [500], { field: "amounts" }, { currency: "USD", locale: "en-US" })).toBe("[500]");

    // Shared grid defaults: null checkbox -> "No", non-finite currency -> "".
    expect(renderRecordFieldValue(undefined, "checkbox", null, { field: "active" })).toBe("No");
    expect(renderRecordFieldValue(undefined, "currency", "not-a-number", { field: "amountCents" })).toBe("");

    // Date-only values stay on the declared calendar day west of UTC. Run in a child process
    // so setting TZ never poisons JSC's cached Date#toLocaleDateString() formatter in this worker.
    const indexMod = resolve(import.meta.dir, "../src/index.ts");
    const child = spawnSync(
      process.execPath,
      [
        "-e",
        `const { renderRecordFieldValue } = await import(${JSON.stringify(indexMod)}); ` +
          `console.log(renderRecordFieldValue(undefined, "date", "2026-03-05", { field: "dueDate" }));`,
      ],
      { env: { ...process.env, TZ: "America/Los_Angeles" }, encoding: "utf8" },
    );
    expect(child.status, child.stderr).toBe(0);
    const out = child.stdout.trim();
    expect(out).toContain("5");
    expect(out).not.toMatch(/3\/4\/2026|Mar\s+4/);
  });
});

describe("booleanValueAs and arrayValueAs", () => {
  test("booleanValueAs converts true/false strings, keeps invalid text, and applies blank tristate", () => {
    const createFn = booleanValueAs(false);
    const editFn = booleanValueAs(true);
    expect(createFn("true")).toBe(true);
    expect(createFn("FALSE")).toBe(false);
    expect(createFn("")).toBeUndefined();
    expect(editFn("")).toBeNull();
    expect(createFn("maybe")).toBe("maybe");
    expect(createFn(true)).toBe(true);
  });

  test("arrayValueAs converts comma-separated and JSON arrays with optional element typing", () => {
    expect(arrayValueAs(false)("alpha, beta")).toEqual(["alpha", "beta"]);
    expect(arrayValueAs(false)('["x","y"]')).toEqual(["x", "y"]);
    expect(arrayValueAs(false, "number")("1, 2.5")).toEqual([1, 2.5]);
    expect(arrayValueAs(false, "boolean")("true, false")).toEqual([true, false]);
    expect(arrayValueAs(false)("")).toBeUndefined();
    expect(arrayValueAs(true)("")).toBeNull();
  });
});
