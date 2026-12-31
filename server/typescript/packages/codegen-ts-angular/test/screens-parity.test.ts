import { describe, expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import ts from "typescript";
import { MetaDataLoader, InMemoryStringSource } from "@metaobjectsdev/metadata";
import {
  buildPkMap, buildRelationMap, defineConfig, makeRenderContext, runGen,
  type GenContext,
} from "@metaobjectsdev/codegen-ts";
import { entityFile } from "@metaobjectsdev/codegen-ts/generators";
import {
  angularFormFile,
  angularGridFile,
  angularRecordFile,
  angularServiceFile,
  barrel,
  type AngularFormOpts,
} from "../src/index.js";

const MODEL_GROUPED = `
metadata.root:
  package: shop
  children:
    - api.operational:
        name: shopApi
        children:
          - operation.command:
              name: refundOrder
              title: Refund order
              inputRef: shop::RefundInput
              outputRef: shop::RefundReceipt
              confirm: true
    - object.value:
        name: RefundInput
        children:
          - field.long:
              name: orderId
              extends: "shop::Order.id"
              children:
                - view.text: { name: form }
          - field.string:
              name: reason
              required: true
              children:
                - view.text:
                    name: entry
                    children:
                      - validator.length: { name: minReason, min: 3 }
    - object.value:
        name: RefundReceipt
        children:
          - field.string: { name: code }
          - field.currency: { name: amountCents, currency: USD, locale: en-US }
    - object.entity:
        name: Customer
        children:
          - source.rdb: { role: primary, table: customers }
          - field.long: { name: id }
          - field.string: { name: name, required: true }
          - field.string:
              name: email
              children:
                - view.text:
                    name: entry
                    children:
                      - validator.regex: { name: emailFmt, pattern: "^[^@ ]+@[^@ ]+$" }
          - field.timestamp: { name: updatedAt, autoSet: onUpdate }
          - identity.primary: { name: pk, fields: [id], generation: increment }
          - group: { name: choice, views: [name] }
          - group: { name: contact, title: Contact info, views: [name, email.entry] }
          - group: { name: list, views: [id, name, email] }
    - object.entity:
        name: Order
        children:
          - source.rdb: { role: primary, table: orders }
          - field.long:
              name: id
              children:
                - view.text: { name: plain }
                - view.hotlink: { name: link }
          - field.string: { name: orderNumber, required: true, mutability: writeOnce }
          - field.long: { name: customerId, required: true }
          - field.enum:
              name: status
              values: [draft, paid, refunded]
              default: draft
              children:
                - transition.action: { name: pay, title: Mark paid, from: [draft], to: paid }
          - field.string: { name: notes }
          - field.timestamp: { name: updatedAt, autoSet: onUpdate }
          - identity.primary: { name: pk, fields: [id], generation: increment }
          - identity.reference: { name: fkCustomer, fields: [customerId], references: shop::Customer }
          - relationship.association: { name: customer, cardinality: one, objectRef: shop::Customer, sourceRefField: customerId }
          - relationship.association: { name: items, cardinality: many, objectRef: shop::OrderItem }
          - group: { name: meta, title: Details, views: [orderNumber, status] }
          - group: { name: view, views: [id, id.link, meta, customer, customer.contact, items, pay, refundOrder, delete] }
          - group: { name: create, views: [orderNumber, customerId, notes] }
          - group: { name: update, views: [meta, orderNumber, orderNumber, customerId, notes, updatedAt, customer.contact] }
    - object.entity:
        name: OrderItem
        children:
          - source.rdb: { role: primary, table: order_items }
          - field.long: { name: id }
          - field.long: { name: orderId, required: true }
          - field.string: { name: sku, required: true }
          - identity.primary: { name: pk, fields: [id], generation: increment }
          - identity.reference: { name: fkOrder, fields: [orderId], references: shop::Order }
          - group: { name: list, views: [orderId, sku] }
    - object.projection:
        name: OrderSummary
        children:
          - source.rdb: { kind: view, table: v_order_summary }
          - field.long: { name: id, extends: "shop::Order.id" }
          - field.string: { name: orderNumber, extends: "shop::Order.orderNumber" }
          - identity.primary: { name: pk, extends: "shop::Order.pk" }
          - group: { name: view, views: [id, orderNumber] }
`;

async function loadYaml(yaml: string) {
  const { root, errors } = await new MetaDataLoader().load([new InMemoryStringSource(yaml, { id: "shop.yaml", format: "yaml" })]);
  expect(errors.map((e) => e.message)).toEqual([]);
  return root;
}

async function generateAll(yaml: string, opts: { forms?: boolean; grids?: boolean; records?: boolean; form?: AngularFormOpts } = {}) {
  const root = await loadYaml(yaml);
  const out = new Map<string, string>();
  const dir = mkdtempSync(join(tmpdir(), "ng-screens-"));
  const warnings: string[] = [];
  try {
    const res = await runGen({
      config: defineConfig({
        outDir: dir, extStyle: "none", dbImport: "../db", outputLayout: "flat", dialect: "postgres",
        generators: [
          entityFile(),
          angularServiceFile(),
          ...(opts.forms === false ? [] : [angularFormFile(opts.form)]),
          ...(opts.records === false ? [] : [angularRecordFile()]),
          ...(opts.grids === false ? [] : [angularGridFile()]),
          barrel(opts.form?.inputs === undefined ? undefined : { inputs: opts.form.inputs }),
        ],
      }),
      metadata: root,
    });
    warnings.push(...(res.warnings ?? []));
    for (const f of res.files) out.set(relative(dir, f.path), readFileSync(f.path, "utf-8"));
    return { files: out, warnings };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** A compile takes seconds, and more on a busy machine. */
const COMPILE_TIMEOUT_MS = 60_000;

/** What the TypeScript compiler finds wrong in sets of generated files, each set in its own folder of one program. */
function typeProblems(...sets: ReadonlyMap<string, string>[]): string[] {
  const dir = mkdtempSync(join(tmpdir(), "ng-tsc-"));
  try {
    const entryFiles: string[] = [];
    for (const [i, files] of sets.entries()) {
      for (const [rel, content] of files) {
        const abs = join(dir, `set${i}`, rel);
        mkdirSync(dirname(abs), { recursive: true });
        writeFileSync(abs, content, "utf-8");
        if (rel.endsWith(".ts")) entryFiles.push(abs);
      }
    }
    const repoRoot = resolve(import.meta.dir, "../../../../..");
    const angularPkg = join(repoRoot, "client/web/packages/angular");
    const runtimeWebPkg = join(repoRoot, "client/web/packages/runtime-web");
    const runtimeTsPkg = join(repoRoot, "server/typescript/packages/runtime-ts");
    const codegenNm = join(repoRoot, "server/typescript/packages/codegen-ts/node_modules");
    const angularNm = join(angularPkg, "node_modules");
    const options: ts.CompilerOptions = {
      target: ts.ScriptTarget.ES2023,
      module: ts.ModuleKind.ESNext,
      moduleResolution: ts.ModuleResolutionKind.Bundler,
      lib: ["lib.es2023.d.ts", "lib.dom.d.ts"],
      strict: true,
      noEmit: true,
      skipLibCheck: true,
      experimentalDecorators: true,
      baseUrl: dir,
      paths: {
        "@metaobjectsdev/angular": [join(angularPkg, "src/index.ts")],
        "@metaobjectsdev/runtime-web": [join(runtimeWebPkg, "src/index.ts")],
        "@metaobjectsdev/runtime-ts/*": [join(runtimeTsPkg, "src/*")],
        "@angular/*": [join(angularNm, "@angular/*")],
        zod: [join(codegenNm, "zod")],
        "drizzle-orm": [join(codegenNm, "drizzle-orm")],
        "drizzle-orm/*": [join(codegenNm, "drizzle-orm/*")],
      },
    };
    const prog = ts.createProgram(entryFiles, options);
    const diags = ts.getPreEmitDiagnostics(prog).filter((d) => d.file?.fileName.startsWith(dir));
    return diags.map((d) => `${d.file?.fileName}:${ts.flattenDiagnosticMessageText(d.messageText, "\n")}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe("Angular screens codegen parity (Record, Forms, Actions)", () => {
  test("takesInput(field, mode) on non-grouped forms: omits joined/autoSet/readOnly on create, read-only on update, respects viewForContext('form')", async () => {
    const yaml = `
metadata.root:
  children:
    - object.entity:
        name: Product
        children:
          - source.rdb: { role: primary, table: products }
          - field.long: { name: id }
          - field.string: { name: code, required: true, mutability: writeOnce }
          - field.string: { name: secretHash, children: [{ view.password: {} }] }
          - field.string: { name: auditTag, mutability: readOnly }
          - field.timestamp: { name: updatedAt, autoSet: onUpdate }
          - field.enum:
              name: kind
              values: [a, b]
              children:
                - view.text: { name: grid, title: Kind col }
                - view.dropdown: { name: form, title: Kind control }
          - identity.primary: { name: pk, fields: [id], generation: increment }
`;
    const root = await loadYaml(yaml);
    const ctx: GenContext = {
      entities: root.objects(),
      loadedRoot: root,
      matches: () => true,
      config: { outputLayout: "flat", outDir: "/tmp", extStyle: "none", dbImport: "../db", dialect: "sqlite" },
      renderContext: makeRenderContext({
        outputLayout: "flat", dialect: "sqlite", loadedRoot: root, outDir: "/tmp",
        dbImport: "../db", extStyle: "none", pkMap: buildPkMap(root), relationMap: buildRelationMap(root),
      }),
      warn: () => {},
    };
    const files = await angularFormFile().generate(ctx);
    const form = files[0]!.content;
    expect(form).toContain("code:");
    expect(form).toContain("kind:");
    expect(form).toContain("Kind control");
    expect(form).not.toMatch(/^\s+auditTag:\s*\[/m);
    expect(form).not.toMatch(/^\s+updatedAt:\s*\[/m);
    expect(form).not.toContain("secretHash");
    expect(form).toContain('data-readonly="auditTag"');
    expect(form).toContain('data-readonly="code"');
  });

  test("grouped model emits whole forms (sections, repeat-read-only, view validators, joined section, pickers, lifecycle state read-only, @inputRef form)", async () => {
    const { files } = await generateAll(MODEL_GROUPED);

    const orderForm = files.get("Order.form.component.ts")!;
    expect(orderForm).toBeDefined();
    expect(orderForm).toContain("export type OrderFormFieldKey =");
    expect(orderForm).toContain("export type OrderFormSectionKey =");
    expect(orderForm).toContain('"meta"');
    expect(orderForm).toContain('"customer.contact"');
    expect(orderForm).toContain('"lockField": "updatedAt"');
    expect(orderForm).toMatch(/"createOmittedFields":\s*\[\s*"id",\s*"updatedAt",?\s*\]/);
    // Lifecycle state `status` is moved by actions, so not in updateEditableFields; writeOnce `orderNumber` is create-only.
    expect(orderForm).toMatch(/"createEditableFields":\s*\[\s*"orderNumber",\s*"customerId",\s*"notes",?\s*\]/);
    expect(orderForm).toMatch(/"updateEditableFields":\s*\[\s*"customerId",\s*"notes",?\s*\]/);
    // Repeat field `orderNumber` marked readOnly/duplicate or non-input, joined section carries Customer's view regex validator!
    expect(orderForm).toContain('^[^@ ]+@[^@ ]+$');
    expect(orderForm).toContain("export const orderFormPickers:");
    expect(orderForm).toContain('"/customers"');

    // Operation @inputRef value object gets its own form with view-level validator!
    const refundForm = files.get("RefundInput.form.component.ts")!;
    expect(refundForm).toBeDefined();
    expect(refundForm).toContain("RefundInputFormComponent");
    expect(refundForm).toContain('"kind": "minLength"');
    expect(refundForm).toContain('"value": 3');

    // Projection gets no form!
    expect(files.has("OrderSummary.form.component.ts")).toBe(false);
  });

  test("grouped model emits record with view group (same field twice, sections, 1:N related list omitting back-ref, to-one section, references, and actions)", async () => {
    const { files } = await generateAll(MODEL_GROUPED);

    const orderRec = files.get("Order.record.component.ts")!;
    expect(orderRec).toBeDefined();
    expect(orderRec).toContain('export type OrderRecordEntryKey = "id" | "id.link" | "orderNumber" | "status" | "customer";');
    expect(orderRec).toContain('export type OrderRecordSectionKey = "meta" | "customer.contact" | "items";');
    expect(orderRec).toContain("export const orderActions: RecordActionsSpec =");
    expect(orderRec).toContain('name: "pay"');
    expect(orderRec).toContain('name: "refundOrder"');
    expect(orderRec).toContain("form: RefundInputFormComponent");
    expect(orderRec).toContain('"amountCents"');
    expect(orderRec).toContain('name: "delete"');
    // `view` group named `[pay, refundOrder, delete]`, so `update` is excluded!
    expect(orderRec).not.toContain('name: "update"');
    // 1:N related list `items` omits back-reference `orderId` from columns.
    expect(orderRec).toContain('"backRefField": "orderId"');
    expect(orderRec).toContain('"sku"');

    // Projection gets a read-only record component with no actions.
    const summaryRec = files.get("OrderSummary.record.component.ts")!;
    expect(summaryRec).toBeDefined();
    expect(summaryRec).not.toContain("orderSummaryActions");
  });

  test("grouped model emits typed state-change and command methods plus recordsChanged() on Angular service", async () => {
    const { files } = await generateAll(MODEL_GROUPED);
    const svc = files.get("Order.service.ts")!;
    expect(svc).toContain("recordsChanged()");
    expect(svc).toContain("async payOrder(id: number): Promise<OrderRow>");
    expect(svc).toContain("async refundOrder(id: number, input: Omit<RefundInputData, \"orderId\">): Promise<RefundReceiptData>");
    expect(svc).toContain("sendAction");
  });

  test("refuses create/update group on projection, to-many in form, and relationship.group in create by name", async () => {
    const badProj = `
metadata.root:
  children:
    - object.entity:
        name: Base
        children:
          - source.rdb: { role: primary, table: base }
          - field.long: { name: id }
          - identity.primary: { name: pk, fields: [id], generation: increment }
    - object.projection:
        name: BadProj
        children:
          - source.rdb: { kind: view, table: v_bad }
          - field.long: { name: id, extends: "Base.id" }
          - identity.primary: { name: pk, extends: "Base.pk" }
          - group: { name: update, views: [id] }
`;
    await expect(generateAll(badProj)).rejects.toThrow(/BadProj/);

    const badCreateJoined = MODEL_GROUPED.replace(
      "group: { name: create, views: [orderNumber, customerId, notes] }",
      "group: { name: create, views: [orderNumber, customerId, customer.contact] }",
    );
    await expect(generateAll(badCreateJoined)).rejects.toThrow(/customer\.contact/);

    const badToMany = MODEL_GROUPED.replace(
      "group: { name: update, views: [meta, orderNumber, orderNumber, customerId, notes, updatedAt, customer.contact] }",
      "group: { name: update, views: [orderNumber, items] }",
    );
    await expect(generateAll(badToMany)).rejects.toThrow(/items/);
  });

  test("generated Angular artifacts for grouped model (incl. list & R8 nested/repeated VOs) compile cleanly under strict TypeScript", async () => {
    const { files } = await generateAll(MODEL_GROUPED);
    expect(typeProblems(files)).toEqual([]);
  }, COMPILE_TIMEOUT_MS);

  test("angularFormFile({ guided, inputs }): guided forms with a cancel, and a form for an app's own operation, that compile", async () => {
    const flat = `
metadata.root:
  package: shop
  children:
    - object.value:
        name: MergeInput
        children:
          - field.string: { name: into, required: true, maxLength: 12 }
          - field.currency: { name: feeCents, currency: USD }
    - object.value:
        name: Address
        children:
          - field.string: { name: city }
    - object.entity:
        name: Parcel
        children:
          - source.rdb: { role: primary, table: parcels }
          - field.long: { name: id }
          - field.string: { name: code, required: true, maxLength: 8 }
          - identity.primary: { name: pk, fields: [id], generation: increment }
`;
    const form = { guided: true, inputs: (o: { name: string }) => o.name === "MergeInput" };
    const { files } = await generateAll(flat, { form });
    const grouped = await generateAll(MODEL_GROUPED, { form });
    expect(typeProblems(files, grouped.files)).toEqual([]);
    const names = [...files.keys()].filter((n) => n.endsWith(".form.component.ts")).sort();
    expect(names).toEqual(["MergeInput.form.component.ts", "Parcel.form.component.ts"]);
    expect(files.get("Parcel.form.component.ts")).toContain("@Input() onCancel?: () => void;");
    expect(files.get("MergeInput.form.component.ts")).toContain('[hideGiven]="true"');
    expect(files.get("index.ts")).toContain('export * from "./MergeInput.form.component";');

    const unset = await generateAll(flat);
    expect([...unset.files.keys()].filter((n) => n.endsWith(".form.component.ts"))).toEqual(["Parcel.form.component.ts"]);
    expect(unset.files.get("Parcel.form.component.ts")).not.toContain("onCancel");
  }, COMPILE_TIMEOUT_MS);
});

const LIST_AND_VO_MODEL = `
metadata.root:
  package: desk
  children:
    - object.value:
        name: Address
        children:
          - field.string: { name: city }
          - field.string: { name: zip }
          - field.string: { name: secretCode, children: [{ view.password: {} }] }
          - field.string: { name: internalTag, children: [{ view.hidden: {} }] }
    - object.value:
        name: LineItem
        children:
          - field.string: { name: sku }
          - field.currency: { name: unitCents, currency: USD, locale: en-US }
    - object.value:
        name: ShipInput
        children:
          - field.long: { name: orderId, extends: "desk::Order.id", children: [{ view.text: { name: form } }] }
    - object.value:
        name: CancelInput
        children:
          - field.long: { name: orderId, extends: "desk::Order.id", children: [{ view.text: { name: form } }] }
          - field.string: { name: reason, required: true }
    - object.value:
        name: ArchiveInput
        children:
          - field.long: { name: ids, isArray: true, required: true }
    - object.entity:
        name: Customer
        children:
          - source.rdb: { role: primary, table: customers }
          - field.long: { name: id }
          - field.string: { name: name, required: true }
          - identity.primary: { name: pk, fields: [id], generation: increment }
          - group: { name: choice, views: [name] }
          - group: { name: view, views: [id, name] }
    - object.entity:
        name: Order
        children:
          - source.rdb: { role: primary, table: orders }
          - field.long:
              name: id
              children:
                - view.text: { name: plain }
                - view.hotlink: { name: link, title: Open }
          - field.string: { name: orderNumber, filterable: true, sortable: true }
          - field.long:
              name: customerId
              children:
                - view.hotlink: { name: customer, title: Customer }
          - field.enum: { name: status, values: [open, shipped, cancelled], filterable: true, sortable: true }
          - field.currency: { name: totalCents, currency: USD, locale: en-US, filterable: true, sortable: true }
          - field.date: { name: dueOn, filterable: true, sortable: true }
          - field.boolean: { name: gift, filterable: true, sortable: true }
          - field.string: { name: secretNote, sortable: false }
          - field.object: { name: shipping, objectRef: desk::Address, storage: jsonb }
          - field.object: { name: lines, objectRef: desk::LineItem, isArray: true, storage: jsonb }
          - identity.primary: { name: pk, fields: [id], generation: increment }
          - identity.reference: { name: fkCustomer, fields: [customerId], references: desk::Customer }
          - layout.dataGrid: { name: list, filterable: true, defaultSortField: orderNumber, textSortCase: sensitive }
          - group: { name: list, views: [id, id.link, orderNumber, customerId.customer, status, totalCents, dueOn, gift, secretNote] }
          - group: { name: desk, views: [orderNumber, status, cancelOrder, importOrders] }
          - group: { name: view, views: [orderNumber, shipping, lines] }
          - group: { name: create, views: [orderNumber, customerId] }
    - api.operational:
        name: OrderApi
        children:
          - operation.command: { name: shipOrder, inputRef: desk::ShipInput, outputRef: desk::Order, opens: Order.view }
          - operation.command: { name: cancelOrder, inputRef: desk::CancelInput, confirm: true, title: Cancel it }
          - operation.command: { name: archiveOrders, objectRef: desk::Order, inputRef: desk::ArchiveInput }
          - operation.command: { name: recountOrders, objectRef: desk::Order }
    - place.page: { name: importOrders, title: Import orders }
`;

describe("Angular screens codegen parity — Piece 2 (List L1-L7 & Record R8 VOs)", () => {
  test("list emits groupColumns (same field twice, filter specs, links, sortable), ListSpec (actions, textSort, groupActions), and strict TS compiles", async () => {
    const { files, warnings } = await generateAll(LIST_AND_VO_MODEL);
    expect(warnings.filter((w) => w.includes("no screen offers"))).toEqual([]);

    const grid = files.get("Order.grid.component.ts")!;
    expect(grid).toBeDefined();
    expect(grid).toContain('export type OrderListGroupName = "list" | "desk" | "view";');
    expect(grid).toContain("export const orderGroupColumns:");
    expect(grid).toContain("export const orderList: ListSpec =");
    // Same field twice (`id` and `id.link`)
    expect(grid).toContain('id: "id"');
    expect(grid).toContain('id: "id.link"');
    // Filter specs by kind (text, choice, currency, date, boolean)
    expect(grid).toContain('"kind": "text"');
    expect(grid).toContain('"kind": "choice"');
    expect(grid).toContain('"kind": "currency"');
    expect(grid).toContain('"kind": "date"');
    expect(grid).toContain('"kind": "boolean"');
    // Links (`id.link` -> Order.view, `customerId.customer` -> Customer.view)
    expect(grid).toContain('"place": "Order.view"');
    expect(grid).toContain('"place": "Customer.view"');
    // textSort carries sensitive case for text sortable fields only (`orderNumber`, `status`)
    expect(grid).toContain('case: "sensitive"');
    expect(grid).toContain('fields: ["orderNumber", "status"]');
    // Actions wired across row, selection, list, delete, page, and groupActions
    expect(grid).toContain('name: "shipOrder"');
    expect(grid).toContain('name: "cancelOrder"');
    expect(grid).toContain("form: CancelInputFormComponent");
    expect(grid).toContain('name: "archiveOrders"');
    expect(grid).toContain('name: "recountOrders"');
    expect(grid).toContain('name: "delete"');
    expect(grid).toContain('name: "importOrders"');
    expect(grid).toContain('"desk": [');

    // R8: Record layout emits nested fields for single VO (`shipping`) and repeated VO (`lines`),
    // skipping credential (`secretCode`) and hidden (`internalTag`) VO members!
    const rec = files.get("Order.record.component.ts")!;
    expect(rec).toContain('"field": "shipping"');
    expect(rec).toContain('"field": "city"');
    expect(rec).toContain('"field": "zip"');
    expect(rec).not.toContain("secretCode");
    expect(rec).not.toContain("internalTag");
    expect(rec).toContain('"field": "lines"');
    expect(rec).toContain('"isArray": true');
    expect(rec).toContain('"field": "unitCents"');
    expect(rec).toContain("EntityRecordViewComponent");
    expect(rec).not.toContain("resolveNestedRecordValue");
    expect(rec).not.toContain("resolvePartNotice");
    expect(rec).not.toContain("lookupWordOverride");
    expect(rec).not.toContain("notice()");
    expect(rec).not.toContain("fieldEntries()");
    expect(grid).not.toContain("asRecords(");

    // Strict TypeScript compile check of every emitted file (including Order.grid.component.ts & Order.record.component.ts)!
    const dir = mkdtempSync(join(tmpdir(), "ng-list-tsc-"));
    try {
      const entryFiles: string[] = [];
      for (const [rel, content] of files) {
        const abs = join(dir, rel);
        mkdirSync(dirname(abs), { recursive: true });
        writeFileSync(abs, content, "utf-8");
        if (rel.endsWith(".ts")) entryFiles.push(abs);
      }
      const repoRoot = resolve(import.meta.dir, "../../../../..");
      const angularPkg = join(repoRoot, "client/web/packages/angular");
      const runtimeWebPkg = join(repoRoot, "client/web/packages/runtime-web");
      const runtimeTsPkg = join(repoRoot, "server/typescript/packages/runtime-ts");
      const codegenNm = join(repoRoot, "server/typescript/packages/codegen-ts/node_modules");
      const angularNm = join(angularPkg, "node_modules");
      const prog = ts.createProgram(entryFiles, {
        target: ts.ScriptTarget.ES2023,
        module: ts.ModuleKind.ESNext,
        moduleResolution: ts.ModuleResolutionKind.Bundler,
        lib: ["lib.es2023.d.ts", "lib.dom.d.ts"],
        strict: true,
        noEmit: true,
        skipLibCheck: true,
        experimentalDecorators: true,
        baseUrl: dir,
        paths: {
          "@metaobjectsdev/angular": [join(angularPkg, "src/index.ts")],
          "@metaobjectsdev/runtime-web": [join(runtimeWebPkg, "src/index.ts")],
          "@metaobjectsdev/runtime-ts/*": [join(runtimeTsPkg, "src/*")],
          "@angular/*": [join(angularNm, "@angular/*")],
          zod: [join(codegenNm, "zod")],
          "drizzle-orm": [join(codegenNm, "drizzle-orm")],
          "drizzle-orm/*": [join(codegenNm, "drizzle-orm/*")],
        },
      });
      const diags = ts.getPreEmitDiagnostics(prog).filter((d) => d.file?.fileName.startsWith(dir));
      expect(diags.map((d) => `${d.file?.fileName}:${ts.flattenDiagnosticMessageText(d.messageText, "\n")}`)).toEqual([]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, COMPILE_TIMEOUT_MS);

  test("a command needing a form not emitted in this run is left out and warned by name", async () => {
    const { files, warnings } = await generateAll(LIST_AND_VO_MODEL, { forms: false });
    const grid = files.get("Order.grid.component.ts")!;
    expect(grid).not.toContain('name: "cancelOrder"');
    expect(warnings.filter((w) => w.includes("cancelOrder"))).toHaveLength(1);
  });

  test("an ambiguous link whose target record the row cannot name is refused by name", async () => {
    const badLink = LIST_AND_VO_MODEL
      .replace(
        "- field.string: { name: secretNote, sortable: false }",
        `- field.string:
              name: secretNote
              sortable: false
              children:
                - view.hotlink: { name: customer, opens: Customer.view }
          - field.long: { name: payerId }
          - identity.reference: { name: fkPayer, fields: [payerId], references: desk::Customer }`,
      )
      .replace(
        "views: [id, id.link, orderNumber, customerId.customer, status, totalCents, dueOn, gift, secretNote]",
        "views: [orderNumber, secretNote.customer]",
      );
    await expect(generateAll(badLink)).rejects.toThrow(/secretNote\.customer.*Customer\.view/s);
  });

  test("barrel gates record/form/grid re-exports on configured generators (review-1)", async () => {
    const { files } = await generateAll(LIST_AND_VO_MODEL, { records: false });
    const idx = files.get("index.ts")!;
    expect(idx).toContain("./Order.service");
    expect(idx).toContain("./Order.form.component");
    expect(idx).toContain("./Order.grid.component");
    expect(idx).not.toContain(".record.component");
  });

  test("generated Angular screens render real DOM controls (form inputs/sections/picker, record sections/VOs/actions, list search/filters/export/New) and respond to ngOnChanges (review-5/7)", async () => {
    const { files } = await generateAll(LIST_AND_VO_MODEL);
    const formSrc = files.get("Order.form.component.ts")!;
    const cancelFormSrc = files.get("CancelInput.form.component.ts")!;
    const recSrc = files.get("Order.record.component.ts")!;
    const gridSrc = files.get("Order.grid.component.ts")!;

    // Verify review-5 & review-7 wiring on generated components
    expect(formSrc).toContain("<mo-whole-form");
    expect(formSrc).toContain("ngOnChanges(");
    expect(cancelFormSrc).toContain("@Input() onSubmit?:");
    expect(cancelFormSrc).toContain('[hideGiven]="true"');
    expect(recSrc).toContain("<mo-entity-record");
    expect(recSrc).toContain("ngOnChanges(");
    expect(gridSrc).toContain("<mo-entity-list");
    expect(gridSrc).toContain("ngOnChanges(");

    // Transpile and mount the ACTUAL generated Angular components in JSDOM + Angular TestBed!
    const { createRequire } = await import("node:module");
    const repoRoot = resolve(import.meta.dir, "../../../../..");
    const angularPkg = join(repoRoot, "client/web/packages/angular");
    const runtimeWebPkg = join(repoRoot, "client/web/packages/runtime-web");
    const reactPkg = join(repoRoot, "client/web/packages/react");
    const fromAngular = createRequire(join(angularPkg, "package.json"));
    const fromReact = createRequire(join(reactPkg, "package.json"));
    await import(join(angularPkg, "node_modules/@angular/compiler/fesm2022/compiler.mjs"));
    fromAngular("zone.js");

    const g = globalThis as Record<string, unknown>;
    if (g.document === undefined) {
      const { JSDOM } = fromReact("jsdom") as { JSDOM: new (html: string, opts?: Record<string, unknown>) => { window: Record<string, unknown> } };
      const dom = new JSDOM("<!DOCTYPE html><html><body></body></html>", { url: "http://localhost/" });
      g.window = dom.window;
      g.document = dom.window.document;
      for (const k of [
        "HTMLElement", "Element", "Node", "Event", "CustomEvent", "MouseEvent", "KeyboardEvent",
        "HTMLInputElement", "HTMLSelectElement", "HTMLTextAreaElement", "HTMLButtonElement",
        "HTMLAnchorElement", "DocumentFragment", "Text", "Comment", "MutationObserver",
        "DOMParser", "getComputedStyle", "NodeFilter", "navigator",
      ]) {
        if (g[k] === undefined && (dom.window as unknown as Record<string, unknown>)[k] !== undefined) {
          g[k] = (dom.window as unknown as Record<string, unknown>)[k];
        }
      }
    }

    const { TestBed } = await import(join(angularPkg, "node_modules/@angular/core/fesm2022/testing.mjs"));
    const { BrowserDynamicTestingModule, platformBrowserDynamicTesting } = await import(
      join(angularPkg, "node_modules/@angular/platform-browser-dynamic/fesm2022/testing.mjs")
    );
    try { TestBed.initTestEnvironment(BrowserDynamicTestingModule, platformBrowserDynamicTesting()); } catch { /* already init */ }

    const angularCoreUrl = join(angularPkg, "node_modules/@angular/core/fesm2022/core.mjs");
    const angularCommonUrl = join(angularPkg, "node_modules/@angular/common/fesm2022/common.mjs");
    const angularFormsUrl = join(angularPkg, "node_modules/@angular/forms/fesm2022/forms.mjs");
    const runtimeWebUrl = join(runtimeWebPkg, "src/index.ts");

    const dir = mkdtempSync(join(tmpdir(), "ng-gen-render-"));
    try {
      // Transpile `@metaobjectsdev/angular/src/*.ts` with legacy TypeScript decorators
      // (`experimentalDecorators: true`) so Angular 18 JIT works even when `bun test` runs
      // under `codegen-ts-angular/tsconfig.json` (which does not enable legacy decorators).
      const ngSrcDir = join(angularPkg, "src");
      const ngOutDir = join(dir, "_angular");
      mkdirSync(ngOutDir, { recursive: true });
      const ngSpecMap: Record<string, string> = {
        "@angular/core": angularCoreUrl,
        "@angular/common": angularCommonUrl,
        "@angular/forms": angularFormsUrl,
        "@metaobjectsdev/runtime-web": runtimeWebUrl,
      };
      const transpileAngularTs = (source: string, map: Record<string, string>): string => {
        let rewritten = source;
        for (const [pkg, target] of Object.entries(map)) {
          rewritten = rewritten.replaceAll(`from "${pkg}"`, `from ${JSON.stringify(target)}`);
        }
        rewritten = rewritten.replace(/from "(\.[^"]+?)(\.js)?"/g, (_, m: string) => `from "${m}.mjs"`);
        return ts.transpileModule(rewritten, {
          compilerOptions: {
            target: ts.ScriptTarget.ES2022,
            module: ts.ModuleKind.ESNext,
            experimentalDecorators: true,
            useDefineForClassFields: false,
          },
        }).outputText;
      };
      for (const name of readdirSync(ngSrcDir)) {
        if (!name.endsWith(".ts")) continue;
        const js = transpileAngularTs(readFileSync(join(ngSrcDir, name), "utf-8"), ngSpecMap);
        writeFileSync(join(ngOutDir, name.replace(/\.ts$/, ".mjs")), js, "utf-8");
      }

      const ngIndexUrl = join(ngOutDir, "index.mjs");
      const ngRuntime = await import(ngIndexUrl);
      const specMap: Record<string, string> = {
        ...ngSpecMap,
        "@metaobjectsdev/angular": ngIndexUrl,
      };

      for (const [rel, raw] of files) {
        if (!rel.endsWith(".ts")) continue;
        const js = transpileAngularTs(raw, specMap);
        const abs = join(dir, rel.replace(/\.ts$/, ".mjs"));
        mkdirSync(dirname(abs), { recursive: true });
        writeFileSync(abs, js, "utf-8");
      }

      const { OrderFormComponent } = await import(join(dir, "Order.form.component.mjs"));
      const { CancelInputFormComponent } = await import(join(dir, "CancelInput.form.component.mjs"));
      const { OrderRecordComponent } = await import(join(dir, "Order.record.component.mjs"));
      const { OrderGridComponent } = await import(join(dir, "Order.grid.component.mjs"));

      const calls: string[] = [];
      const fetcher = async (rawPath: string, init?: RequestInit) => {
        const path = decodeURIComponent(rawPath);
        calls.push(`${init?.method ?? "GET"} ${path}`);
        if (path.startsWith("/customers?")) return { rows: [{ id: 7, name: "Acme" }], total: 1 };
        if (path.startsWith("/orders?")) return { rows: [{ id: 1, orderNumber: "ORD-1", customerId: 7, status: "open", totalCents: 1200, dueOn: "2026-01-01", gift: false, secretNote: "x" }], total: 1 };
        if (path === "/orders/1") return { id: 1, orderNumber: "ORD-1", customerId: 7, status: "open", shipping: { city: "Boston", zip: "02101" }, lines: [{ sku: "A1", unitCents: 500 }] };
        if (path === "/orders/2") return { id: 2, orderNumber: "ORD-2", customerId: 7, status: "shipped", shipping: { city: "Austin", zip: "78701" }, lines: [] };
        return {};
      };
      const screens = ngRuntime.defineScreens({ fetcher, open: Object.assign(() => {}, { href: (p: string) => `#/${p}` }), grid: { rowActions: "all" } });

      // 1. Mount generated OrderFormComponent -> real input & picker controls rendered!
      TestBed.resetTestingModule();
      TestBed.configureTestingModule({ imports: [OrderFormComponent], providers: [ngRuntime.provideScreens(screens)] });
      const formFix = TestBed.createComponent(OrderFormComponent);
      formFix.detectChanges();
      const formEl = formFix.nativeElement as any;
      expect(formEl.querySelector('input[name="orderNumber"]')).not.toBeNull();
      expect(formEl.querySelector('[data-picker="customerId"] input[role="combobox"]')).not.toBeNull();

      // 2. Mount generated CancelInputFormComponent with given + onSubmit (review-5) -> hides orderId, submits reason!
      TestBed.resetTestingModule();
      TestBed.configureTestingModule({ imports: [CancelInputFormComponent], providers: [ngRuntime.provideScreens(screens)] });
      const cancelFix = TestBed.createComponent(CancelInputFormComponent);
      let submittedPayload: unknown;
      cancelFix.componentRef.setInput("given", { orderId: 1 });
      cancelFix.componentRef.setInput("onSubmit", (v: unknown) => { submittedPayload = v; return {}; });
      cancelFix.detectChanges();
      const cancelEl = cancelFix.nativeElement as any;
      expect(cancelEl.querySelector('input[name="orderId"]')).toBeNull();
      const reasonInput = cancelEl.querySelector('input[name="reason"]') as any;
      reasonInput.value = "duplicate";
      const WinEvent = (reasonInput.ownerDocument?.defaultView?.Event ?? Event) as typeof Event;
      reasonInput.dispatchEvent(new WinEvent("input", { bubbles: true }));
      cancelFix.detectChanges();
      await cancelFix.componentInstance.submit();
      expect(submittedPayload).toEqual({ orderId: 1, reason: "duplicate" });

      // 3. Mount generated OrderRecordComponent -> renders nested/repeated VOs & action buttons, updates on id change (review-7)!
      TestBed.resetTestingModule();
      TestBed.configureTestingModule({ imports: [OrderRecordComponent], providers: [ngRuntime.provideScreens(screens)] });
      const recFix = TestBed.createComponent(OrderRecordComponent);
      recFix.componentRef.setInput("id", 1);
      recFix.detectChanges();
      await new Promise((r) => setTimeout(r, 20));
      recFix.detectChanges();
      const recEl = recFix.nativeElement as any;
      expect(recEl.textContent).toContain("ORD-1");
      expect(recEl.textContent).toContain("Boston");
      expect(recEl.textContent).toContain("$5.00");
      expect(recEl.querySelector('[data-action="cancelOrder"]')).not.toBeNull();
      expect(calls.filter((c) => c === "GET /orders/1")).toHaveLength(1);
      recFix.componentRef.setInput("id", 2);
      recFix.detectChanges();
      await new Promise((r) => setTimeout(r, 20));
      recFix.detectChanges();
      expect(recEl.textContent).toContain("ORD-2");
      expect(recEl.textContent).toContain("Austin");
      expect(calls.filter((c) => c === "GET /orders/2")).toHaveLength(1);

      // 4. Mount generated OrderGridComponent -> renders search, filters, New, export CSV, row actions, reacts to refresh (review-7)!
      TestBed.resetTestingModule();
      TestBed.configureTestingModule({ imports: [OrderGridComponent], providers: [ngRuntime.provideScreens(screens)] });
      const gridFix = TestBed.createComponent(OrderGridComponent);
      gridFix.componentRef.setInput("exports", ["csv"]);
      gridFix.componentRef.setInput("refresh", 1);
      gridFix.detectChanges();
      await new Promise((r) => setTimeout(r, 20));
      gridFix.detectChanges();
      const gridEl = gridFix.nativeElement as any;
      expect(gridEl.querySelector('input[type="search"]')).not.toBeNull();
      expect(gridEl.querySelector('[data-filter-field="orderNumber"]')).not.toBeNull();
      expect(gridEl.querySelector('[data-action="export-csv"]')).not.toBeNull();
      expect(gridEl.querySelector('[data-action="recountOrders"]')).not.toBeNull();
      expect(gridEl.textContent).toContain("ORD-1");
      const beforeRefresh = calls.filter((c) => c.startsWith("GET /orders?")).length;
      gridFix.componentRef.setInput("refresh", 2);
      gridFix.detectChanges();
      await new Promise((r) => setTimeout(r, 20));
      expect(calls.filter((c) => c.startsWith("GET /orders?")).length).toBeGreaterThan(beforeRefresh);
      TestBed.resetTestingModule();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, COMPILE_TIMEOUT_MS);
});
