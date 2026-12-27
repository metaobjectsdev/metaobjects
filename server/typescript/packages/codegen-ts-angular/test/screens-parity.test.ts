import { describe, expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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
  angularRecordFile,
  angularServiceFile,
  barrel,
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

async function generateAll(yaml: string) {
  const root = await loadYaml(yaml);
  const out = new Map<string, string>();
  const dir = mkdtempSync(join(tmpdir(), "ng-screens-"));
  try {
    const res = await runGen({
      config: defineConfig({
        outDir: dir, extStyle: "none", dbImport: "../db", outputLayout: "flat", dialect: "postgres",
        generators: [entityFile(), angularServiceFile(), angularFormFile(), angularRecordFile(), barrel()],
      }),
      metadata: root,
    });
    for (const f of res.files) out.set(relative(dir, f.path), readFileSync(f.path, "utf-8"));
    return out;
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
    const files = await generateAll(MODEL_GROUPED);

    const orderForm = files.get("Order.form.component.ts")!;
    expect(orderForm).toBeDefined();
    expect(orderForm).toContain("export type OrderFormFieldKey =");
    expect(orderForm).toContain("export type OrderFormSectionKey =");
    expect(orderForm).toContain('"meta"');
    expect(orderForm).toContain('"customer.contact"');
    expect(orderForm).toContain('"lockField": "updatedAt"');
    // Lifecycle state `status` is moved by actions, so not in updateEditableFields; writeOnce `orderNumber` is create-only.
    expect(orderForm).toMatch(/"createEditableFields":\s*\[\s*"orderNumber",\s*"customerId",\s*"notes",?\s*\]/);
    expect(orderForm).toMatch(/"updateEditableFields":\s*\[\s*"customerId",\s*"notes",?\s*\]/);
    // Repeat field `orderNumber` marked readOnly/duplicate or non-input, joined section carries Customer's view regex validator!
    expect(orderForm).toContain('^[^@ ]+@[^@ ]+$');
    expect(orderForm).toContain("export const orderFormPickers =");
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
    const files = await generateAll(MODEL_GROUPED);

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
    const files = await generateAll(MODEL_GROUPED);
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

  test("generated Angular artifacts for grouped model compile cleanly under strict TypeScript", async () => {
    const files = await generateAll(MODEL_GROUPED);
    const dir = mkdtempSync(join(tmpdir(), "ng-tsc-"));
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
      const options: ts.CompilerOptions = {
        target: ts.ScriptTarget.ES2023,
        module: ts.ModuleKind.ESNext,
        moduleResolution: ts.ModuleResolutionKind.Bundler,
        strict: true,
        noEmit: true,
        skipLibCheck: true,
        experimentalDecorators: true,
        baseUrl: dir,
        paths: {
          "@metaobjectsdev/angular": [join(angularPkg, "dist/index.d.ts")],
          "@metaobjectsdev/runtime-web": [join(runtimeWebPkg, "dist/index.d.ts")],
          "@metaobjectsdev/runtime-ts/*": [join(runtimeTsPkg, "dist/*")],
          "@angular/*": [join(angularNm, "@angular/*")],
          zod: [join(codegenNm, "zod")],
          "drizzle-orm": [join(codegenNm, "drizzle-orm")],
          "drizzle-orm/*": [join(codegenNm, "drizzle-orm/*")],
        },
      };
      const prog = ts.createProgram(entryFiles, options);
      const diags = ts.getPreEmitDiagnostics(prog).filter((d) => d.file?.fileName.startsWith(dir));
      const formatted = diags.map((d) => `${d.file?.fileName}:${ts.flattenDiagnosticMessageText(d.messageText, "\n")}`);
      expect(formatted).toEqual([]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
