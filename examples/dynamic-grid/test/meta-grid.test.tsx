/**
 * One list component for every entity: `<MetaList entity="..." />` from `@metaobjectsdev/tanstack`,
 * reading columns, formatting, sorting, pagination, filters, and batched reference lookups from `/_meta`.
 */
import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import {
  buildListDescriptor, humanizeWord, type EntityFetcher,
} from "@metaobjectsdev/runtime-web";
import { MetaModelProvider } from "@metaobjectsdev/react";
import { EntityFetcherProvider, MetaList } from "@metaobjectsdev/tanstack";
import { LAYOUT_DATA_GRID_ATTR_COLUMNS } from "@metaobjectsdev/metadata";
import { API_PREFIX } from "../src/server/app";
import { clientModel, header, headers, inProcess, mount, tableRows, type Transport } from "./client-helpers";
import { copyProject, openDemo, type Demo } from "./helpers";

let demo: Demo;
let transport: Transport;
beforeAll(async () => {
  demo = await openDemo();
  transport = inProcess(demo.app);
});
afterEach(() => {
  cleanup();
  transport.calls.length = 0;
});
afterAll(async () => {
  await demo.close();
});

async function grid(entity: string, props: { filter?: Record<string, unknown>; maxLimit?: number } = {}, on: Transport = transport) {
  const view = await mount(on, <MetaList entity={entity} {...props} />);
  await waitFor(() => expect(view.container.querySelector("tbody tr")).not.toBeNull());
  return view;
}

describe("columns", () => {
  test("come from the entity's layout.dataGrid, for every entity the server serves", async () => {
    for (const [, entity] of demo.runtime.current().served) {
      const declared = entity.layouts()[0]?.attr(LAYOUT_DATA_GRID_ATTR_COLUMNS) as string[];
      const view = await grid(entity.name);
      const desc = buildListDescriptor(view.served.model, entity.name);
      expect(headers(view.container)).toEqual((desc.groups.list ?? []).map((c) => c.header));
      expect((desc.groups.list ?? []).map((c) => c.accessorKey)).toEqual(declared);
      cleanup();
    }
  });

  test("the work order grid, spelled out", async () => {
    const view = await grid("WorkOrder");
    expect(headers(view.container)).toEqual(["Title", "Status", "Priority", "Customer", "Technician", "Estimated Hours", "Due On"]);
  });

  test("an entity the model does not declare is an error, not an empty grid", async () => {
    await expect(mount(transport, <MetaList entity="Invoice" />)).rejects.toThrow(/Invoice/);
  });
});

describe("cells are drawn from each field's metadata", () => {
  test("decimals, enums, and dates render through the shared EntityGrid cell formatters", async () => {
    const view = await grid("Technician");
    const row = tableRows(view.container)[0]!;
    expect(row[0]).toBe("Ada Okafor");
    expect(row[1]).toBe("master");
    expect(row[2]).toBe("92.5");
    expect(row[3]).toContain("2015");
  });

  test("money uses the field's currency and its view's locale, a boolean reads Yes or No", async () => {
    const view = await grid("Part");
    expect(tableRows(view.container)[0]).toEqual(["BLT-M8-40", "M8 x 40 bolt", "$0.45", "1200", "No"]);
  });

  test("a foreign key shows the row it points at via batched filter[id][in]", async () => {
    const view = await grid("WorkOrderLine");
    await waitFor(() => {
      const first = tableRows(view.container)[0];
      expect(first?.[0]).toBe("Replace oven conveyor bearing");
      expect(first?.[1]).toBe("BRG-6204");
      expect(first?.[2]).toBe("2");
    });
    expect(transport.calls.some((c) => c.path.includes("filter%5Bid%5D%5Bin%5D="))).toBe(true);
  });
});

describe("sorting, paging, and filtering", () => {
  test("the first page is sorted and sized by the layout", async () => {
    const view = await grid("WorkOrder");
    const rows = tableRows(view.container);
    expect(rows).toHaveLength(10);
    expect(rows[0]?.[0]).toBe("Annual safety inspection");
    expect(rows[0]?.[6]).toContain("2027");
    expect(transport.calls.at(0)?.path).toContain("sort=dueOn%3Adesc");
  });

  test("Next asks the server for the second page", async () => {
    const view = await grid("WorkOrder");
    fireEvent.click(view.getByRole("button", { name: /next/i }));
    await waitFor(() => expect(tableRows(view.container)).toHaveLength(2));
    expect(transport.calls.at(-1)?.path).toContain("offset=10");
  });

  test("clicking a header sorts by that field, on the server", async () => {
    const view = await grid("Technician");
    fireEvent.click(header(view.container, "Hourly Rate"));
    await waitFor(() => expect(tableRows(view.container).map((r) => r[0])).toEqual(["Cleo Lindqvist", "Ben Ruiz", "Ada Okafor"]));
    expect(transport.calls.at(-1)?.path).toContain("sort=hourlyRate%3Aasc");
  });

  test("a column whose field is not sortable does not sort", async () => {
    const project = copyProject();
    project.editModel("columns: [title, status, priority, customerId, technicianId, estimatedHours, dueOn]", "columns: [title, notes]");
    const other = await openDemo({ projectDir: project.dir });
    try {
      const on = inProcess(other.app);
      const view = await grid("WorkOrder", {}, on);
      expect(headers(view.container)).toEqual(["Title", "Notes"]);
      const listCalls = () => on.calls.filter((call) => call.path.startsWith("/api/work_orders?"));
      const before = listCalls().length;
      fireEvent.click(header(view.container, "Notes"));
      fireEvent.click(header(view.container, "Title"));
      await waitFor(() => expect(listCalls().at(-1)?.path).toContain("sort=title%3Aasc"));
      expect(listCalls().length).toBe(before + 1);
    } finally {
      cleanup();
      await other.close();
      project.remove();
    }
  });

  test("the page is never larger than api.pagination allows", async () => {
    const project = copyProject();
    project.editConfig((config) => {
      config["api"] = { pagination: { defaultLimit: 3, maxLimit: 4 } };
    });
    const other = await openDemo({ projectDir: project.dir });
    try {
      const on = inProcess(other.app);
      const view = await grid("WorkOrder", { maxLimit: 4 }, on);
      expect(tableRows(view.container)).toHaveLength(4);
    } finally {
      cleanup();
      await other.close();
      project.remove();
    }
  });

  test("`filter` lists only the related rows", async () => {
    const view = await grid("WorkOrderLine", { filter: { workOrderId: 1 } });
    expect(tableRows(view.container)).toHaveLength(2);
    const list = transport.calls.find((call) => call.path.startsWith("/api/work_order_lines?"));
    expect(list?.path).toContain("filter%5BworkOrderId%5D=1");
  });
});

describe("the row a foreign key points at", () => {
  test("batched reference labels still arrive across a refresh", async () => {
    const held: (() => void)[] = [];
    const fetcher: EntityFetcher = async <T,>(path: string, init?: RequestInit): Promise<T> => {
      if (path.includes("filter%5Bid%5D%5Bin%5D=")) await new Promise<void>((go) => held.push(go));
      return transport.fetcher<T>(path, init);
    };
    const served = await clientModel(transport);
    transport.calls.length = 0;
    const view = render(
      <EntityFetcherProvider fetcher={fetcher} baseUrl={API_PREFIX}>
        <MetaModelProvider model={served.model}>
          <MetaList entity="WorkOrder" maxLimit={served.maxLimit} />
        </MetaModelProvider>
      </EntityFetcherProvider>,
    );
    await waitFor(() => expect(held.length).toBeGreaterThan(0));
    for (const go of held.splice(0)) go();
    await waitFor(() => expect(tableRows(view.container).flat()).toContain("Harbor Bakery"));
  });
});

describe("a model that declares no package", () => {
  test("still resolves descriptors and foreign keys", async () => {
    const project = copyProject();
    project.editModel("  package: demo::workshop\n", "");
    const other = await openDemo({ projectDir: project.dir });
    try {
      const served = await clientModel(inProcess(other.app));
      const desc = buildListDescriptor(served.model, "WorkOrder");
      expect(desc.groups.list?.find((c) => c.accessorKey === "customerId")?.reference?.entity).toBe("Customer");
      expect(humanizeWord(served.model.object("Customer")!.name)).toBe("Customer");
    } finally {
      cleanup();
      await other.close();
      project.remove();
    }
  });
});

describe("@textSortCase end to end through the real server", () => {
  test("insensitive and sensitive sort text columns as declared and omit mode on numeric columns", async () => {
    const runMode = async (mode: "insensitive" | "sensitive") => {
      const project = copyProject();
      project.editModel(
        "columns: [name, level, hourlyRate, hiredOn]\n              defaultSortField: name",
        `columns: [name, level, hourlyRate, hiredOn]\n              defaultSortField: name\n              textSortCase: ${mode}`,
      );
      const other = await openDemo({ projectDir: project.dir });
      try {
        const on = inProcess(other.app);
        for (const [name, rate] of [
          ["banana", "50.00"],
          ["Apricot", "51.00"],
          ["Banana", "52.00"],
          ["apple", "53.00"],
        ] as const) {
          const res = await other.app.inject({
            method: "POST",
            url: "/api/technicians",
            payload: { name, level: "journeyman", hourlyRate: rate, hiredOn: "2020-01-01" },
          });
          expect(res.statusCode).toBe(201);
        }
        on.calls.length = 0;
        const view = await grid("Technician", {}, on);
        const initialPath = on.calls.find((c) => c.path.startsWith("/api/technicians?"))?.path ?? "";
        expect(initialPath).toContain(`sort=name%3Aasc%3A${mode}`);
        const names = tableRows(view.container).map((r) => r[0]).filter((n) => ["apple", "Apricot", "banana", "Banana"].includes(n ?? ""));
        expect(names).toEqual(
          mode === "insensitive"
            ? ["apple", "Apricot", "banana", "Banana"]
            : ["Apricot", "Banana", "apple", "banana"],
        );
        fireEvent.click(header(view.container, "Hourly Rate"));
        await waitFor(() => {
          const last = on.calls.filter((c) => c.path.startsWith("/api/technicians?")).at(-1)?.path ?? "";
          expect(last).toContain("sort=hourlyRate%3Aasc");
          expect(last).not.toContain(`%3A${mode}`);
        });
      } finally {
        cleanup();
        await other.close();
        project.remove();
      }
    };

    await runMode("insensitive");
    await runMode("sensitive");
  });
});
