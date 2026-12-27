import { describe, test, expect } from "bun:test";
import {
  createWords,
  humanizeWord,
  loadMetaModel,
  type ActionWordKey,
  type EnumWordKey,
  type FieldWordKey,
  type GroupWordKey,
  type WordsTable,
} from "../src/index.js";

interface WorkOrder {
  id: number;
  title: string;
  status: "open" | "in_progress" | "blocked" | "done";
}

type WorkshopWordKey =
  | GroupWordKey<"WorkOrder", "list" | "view" | "create" | "update">
  | FieldWordKey<"WorkOrder", "title" | "dueOn" | "estimatedHours" | "status">
  | EnumWordKey<"WorkOrder", "status", "open" | "in_progress" | "blocked" | "done">
  | ActionWordKey<"WorkOrder", "delete" | "close", "stale_write" | "has_open_lines">;

type WorkshopRecords = { WorkOrder: WorkOrder };

const WORKSHOP_MODEL = loadMetaModel({
  "metadata.root": {
    package: "demo::workshop",
    children: [
      {
        "object.entity": {
          name: "WorkOrder",
          "@title": "Work Order",
          "@description": "Shop jobs assigned to technicians.",
          children: [
            { "field.string": { name: "title", "@title": "Job Title" } },
            { "field.date": { name: "dueOn" } },
            { "field.decimal": { name: "estimatedHours", "@title": "Est. Hours" } },
            { "field.enum": { name: "status" } },
            {
              "layout.dataGrid": {
                name: "list",
                "@title": "Active Jobs",
                "@description": "Open and scheduled shop jobs.",
              },
            },
          ],
        },
      },
    ],
  },
});

describe("words — key forms, model defaults, record functions, and second language", () => {
  test("humanizeWord turns camelCase, PascalCase, and snake_case into words", () => {
    expect(humanizeWord("dueOn")).toBe("Due On");
    expect(humanizeWord("WorkOrder")).toBe("Work Order");
    expect(humanizeWord("in_progress")).toBe("In progress");
    expect(humanizeWord("stale_write")).toBe("Stale write");
  });

  test("resolves overrides, record functions, @title/@description defaults, and humanized names", () => {
    const en: WordsTable<WorkshopWordKey, WorkshopRecords> = {
      "WorkOrder.status.in_progress": "In progress",
      "WorkOrder.delete.confirm": (w) => `Delete "${w.title}"?`,
      "WorkOrder.close.has_open_lines": "Finish all open parts lines before closing.",
      "WorkOrder.title.placeholder": "e.g. Replace front brake pads",
    };

    const t = createWords<WorkshopWordKey, WorkshopRecords>({ words: en, model: WORKSHOP_MODEL });

    // Explicit text & function overrides
    expect(t("WorkOrder.status.in_progress")).toBe("In progress");
    expect(t("WorkOrder.delete.confirm", { id: 5, title: "Brake job", status: "open" })).toBe('Delete "Brake job"?');
    expect(t("WorkOrder.close.has_open_lines")).toBe("Finish all open parts lines before closing.");
    expect(t("WorkOrder.title.placeholder")).toBe("e.g. Replace front brake pads");

    // Model `@title` and `@description` defaults
    expect(t("WorkOrder.title.label")).toBe("Job Title");
    expect(t("WorkOrder.estimatedHours.label")).toBe("Est. Hours");
    expect(t("WorkOrder.list.title")).toBe("Active Jobs");
    expect(t("WorkOrder.list.description")).toBe("Open and scheduled shop jobs.");

    // Humanized defaults when no `@title` and no override
    expect(t("WorkOrder.dueOn.label")).toBe("Due On");
    expect(t("WorkOrder.view.title")).toBe("Work Order");
    expect(t("WorkOrder.create.title")).toBe("New Work Order");
    expect(t("WorkOrder.update.title")).toBe("Edit Work Order");
    expect(t("WorkOrder.list.empty")).toBe("No work orders found.");
    expect(t("WorkOrder.status.blocked")).toBe("Blocked");
    expect(t("WorkOrder.close.stale_write")).toBe("Stale write");
    expect(t("WorkOrder.dueOn.hint")).toBe("");

    // Default confirm sentence without override uses record choice
    expect(t("WorkOrder.close.confirm", { id: 5, title: "Brake job", status: "open" })).toBe("Close Brake job?");
  });

  test("second language table overrides primary table while falling back for omitted keys", () => {
    const en: WordsTable<WorkshopWordKey, WorkshopRecords> = {
      "WorkOrder.list.title": "Work Orders",
      "WorkOrder.status.in_progress": "In progress",
      "WorkOrder.delete.confirm": (w) => `Delete ${w.title}?`,
    };
    const fr: WordsTable<WorkshopWordKey, WorkshopRecords> = {
      "WorkOrder.list.title": "Ordres de travail",
      "WorkOrder.status.in_progress": "En cours",
      "WorkOrder.delete.confirm": (w) => `Supprimer ${w.title} ?`,
    };

    const tEn = createWords<WorkshopWordKey, WorkshopRecords>({
      words: en,
      locales: { fr },
      model: WORKSHOP_MODEL,
    });
    const tFr = tEn.forLocale("fr");

    expect(tEn("WorkOrder.list.title")).toBe("Work Orders");
    expect(tFr("WorkOrder.list.title")).toBe("Ordres de travail");
    expect(tFr("WorkOrder.status.in_progress")).toBe("En cours");
    expect(tFr("WorkOrder.delete.confirm", { id: 1, title: "Freins", status: "open" })).toBe("Supprimer Freins ?");
    // Unoverridden key falls back to primary table / model default cleanly.
    expect(tFr("WorkOrder.title.label")).toBe("Job Title");

    // `withTable` layers an ad-hoc language table on top.
    const tEs = tEn.withTable({ "WorkOrder.list.title": "Órdenes de trabajo" });
    expect(tEs("WorkOrder.list.title")).toBe("Órdenes de trabajo");
    expect(tEs("WorkOrder.status.in_progress")).toBe("In progress");
  });

  test("withTable keeps every table already in the chain", () => {
    const patch = { "A.list.title": "Patched" };
    const t = createWords<string>({
      words: { "A.list.empty": "en empty" },
      fallback: { "A.list.description": "base description" },
      locales: { fr: { "A.list.title": "Titre" }, es: { "A.x.label": "Equis" } },
    });
    const layered = t.forLocale("fr").withTable(patch).withTable({ "A.y.label": "Why" });
    expect(layered("A.list.title")).toBe("Patched");
    expect(layered("A.y.label")).toBe("Why");
    expect(layered("A.list.empty")).toBe("en empty");
    expect(layered("A.list.description")).toBe("base description");

    const switched = layered.forLocale("es");
    expect(switched("A.list.title")).toBe("Patched");
    expect(switched("A.x.label")).toBe("Equis");
    expect(switched("A.list.empty")).toBe("en empty");
  });

  test("function word falls back cleanly when called without a record", () => {
    const t = createWords<WorkshopWordKey, WorkshopRecords>({
      words: {
        "WorkOrder.view.title": (w) => `Order #${w.id}: ${w.title}`,
      },
      model: WORKSHOP_MODEL,
    });
    expect(t("WorkOrder.view.title", { id: 12, title: "Brakes", status: "open" })).toBe("Order #12: Brakes");
    expect(t("WorkOrder.view.title")).toBe("Work Order");
  });
});
