// The text of the audit hook (`auditEvents()`): `audit/entry.ts`, which holds the options and the one
// insert every package shares, and each package's `audit/events.ts`, which says what a row records of
// each object and joins the insert to the package's write hook. Which objects and fields is
// `audit-events-walk.ts`'s.

import type { MetaObject } from "@metaobjectsdev/metadata";
import {
  AUDIT_ENTRY_PATH,
  AUDIT_ORGANISATION_FIELD,
  type AuditedObject,
  type AuditEventsModel,
  type AuditPackage,
  type AuditShape,
} from "../audit-events-walk.js";
import { mapColumnType } from "../column-mapper.js";
import { GENERATED_EDIT_NOTE, GENERATED_HEADER } from "../constants.js";
import { contractSpecifier, contractValuePath } from "../contract-walk.js";
import { writeDbType } from "../dialect-module.js";
import type { RenderContext } from "../render-context.js";
import { hasJsonNames, JSON_NAMES_MODULE, jsonNamesConst } from "./json-names.js";
import { runtimeSpecifierFrom, servicePath } from "../service-walk.js";
import { str, TsWriter } from "../writer/ts-writer.js";

const header = (w: TsWriter, source: string): void => {
  w.header(`// ${GENERATED_HEADER} — ${GENERATED_EDIT_NOTE}`, `// Source metadata: ${source}`);
};

/** `audit/entry.ts`: the options, what a row records of a write, and the insert. */
export function renderAuditEntry(model: AuditEventsModel, ctx: RenderContext): string {
  const w = new TsWriter();
  header(w, `${model.entry.resolutionKey()} — how an audit row is written`);
  const entityFile = contractValuePath(ctx.outputLayout, model.entry);
  const table = w.use(ctx.collectionName(model.entry), contractSpecifier(AUDIT_ENTRY_PATH, entityFile, ctx.extStyle));
  const event = w.useType("WriteEvent", runtimeSpecifierFrom(AUDIT_ENTRY_PATH, "service", ctx));

  const renamed = model.packages.some((p) => [...p.objects.values(), ...p.operations.values()].some((o) => hasJsonNames(o.obj)));

  w.doc("The connection of the write, with its transaction open.");
  writeDbType(w, ctx.dialect);

  w.blank().doc("Who made a change: `kind` says what sort of actor (`user`, `job`), `id` which one.");
  w.block("export interface AuditActor {", () => {
    w.line("readonly kind: string;");
    w.line("readonly id?: string | undefined;");
  });

  w.blank().doc("What the application supplies. A function that throws undoes the change it was asked about.");
  w.block("export interface AuditOptions<A> {", () => {
    w.doc("Names the actor of a write, which is undefined when the caller passed none.");
    w.line("actor(actor: A | undefined): AuditActor | Promise<AuditActor>;");
    w.doc("Why the change was made, when somebody said.");
    w.line(`reason?(event: ${event}<A>): string | undefined | Promise<string | undefined>;`);
    if (!model.tenancy) {
      w.doc("The organisation the change was made in, when there is one.");
      w.line(`organisation?(event: ${event}<A>): ${model.organisation} | undefined | Promise<${model.organisation} | undefined>;`);
    }
  });

  w.blank().doc("The recorded members of a stored value object, when one of its members is left out.");
  w.block("export interface AuditShape {", () => {
    w.line("readonly map?: true;");
    w.line("readonly members: { readonly [member: string]: AuditShape | true };");
  });

  w.blank().doc("What a row records of one object. A field that is not in `recorded` is never written to a row.");
  w.block("export interface AuditedObject {", () => {
    w.line("readonly name: string;");
    w.line("readonly recorded: readonly string[];");
    w.doc("Stored, and never recorded: a change to one leaves a row that does not say which.");
    w.line("readonly leftOut?: readonly string[];");
    w.doc("Stamped by every update, so on their own they are no change.");
    w.line("readonly stamps?: readonly string[];");
    w.line("readonly nested?: { readonly [field: string]: AuditShape };");
    if (renamed) {
      w.doc("The JSON names of its fields: a row is a stored document, so its values are kept under them.");
      w.line(`readonly jsonNames?: ${w.useType("JsonNames", JSON_NAMES_MODULE)};`);
    }
  });

  w.blank();
  w.line("type Values = Record<string, unknown>;");
  w.line("type Recorded = { readonly before?: Values; readonly after?: Values };");

  w.blank().doc(
    "Write the audit row of `event` through the write's own transaction, so neither is kept without",
    "the other. An update that changed nothing writes no row.",
  );
  const org = `organisation: ${model.organisation} | undefined`;
  w.block(`export async function writeAuditEntry<A>(options: AuditOptions<A>, object: AuditedObject | undefined, event: ${event}<A>, tx: Db${model.tenancy ? `, ${org}` : ""}): Promise<void> {`, () => {
    if (model.tenancy) {
      w.line("// Only a declared command can run for no organisation, and its row would belong to nobody.");
      w.line("if (organisation === undefined && event.kind === \"command\") return;");
      w.line("if (organisation === undefined) throw new Error(`audit: a ${event.kind} of ${event.entity} has no organisation`);");
    }
    w.line("const values = recordedValues(object, event);");
    w.line("if (values === undefined) return;");
    w.line("const { kind, id } = await options.actor(event.actor);");
    w.line("const reason = await options.reason?.(event);");
    if (!model.tenancy) w.line("const organisation = await options.organisation?.(event);");
    w.block(`await tx.insert(${table}).values({`, () => {
      w.line(`occurredAt: event.at${takesDate(model, ctx) ? "" : ".toISOString()"},`);
      w.line("actorKind: kind,");
      w.line("actorId: id,");
      w.line(`${AUDIT_ORGANISATION_FIELD}: organisation,`);
      w.line("objectName: object?.name,");
      w.line("recordKey: event.key === undefined || event.key === null ? undefined : String(event.key),");
      w.line("action: event.kind,");
      w.line("operation: \"operation\" in event ? event.operation : undefined,");
      w.line("valuesBefore: values.before,");
      w.line("valuesAfter: values.after,");
      w.line("reason,");
    }, "});");
  });

  w.blank().doc("What a row says of `event`, or undefined when nothing changed.");
  w.block(`function recordedValues<A>(object: AuditedObject | undefined, event: ${event}<A>): Recorded | undefined {`, () => {
    w.line("if (event.kind === \"command\") return {};");
    w.line("if (object === undefined) throw new Error(`audit: no fields are known for ${event.entity}; run meta gen`);");
    w.block("switch (event.kind) {", () => {
      w.line("case \"create\": return { after: pick(object, event.row, object.recorded) };");
      w.line("case \"delete\": return { before: pick(object, event.row, object.recorded) };");
      w.block("case \"transition\": {", () => {
        w.line("if (!object.recorded.includes(event.lifecycle)) return { before: {}, after: {} };");
        if (renamed) {
          w.line("const moved = (state: unknown) => named(object, {}, { [event.lifecycle]: state });");
          w.line("return { before: moved(event.from), after: moved(event.to) };");
        } else {
          w.line("return { before: { [event.lifecycle]: event.from }, after: { [event.lifecycle]: event.to } };");
        }
      });
      w.line("case \"update\": return changedValues(object, event.previous as Values, event.row as Values);");
    });
  });

  w.blank().doc("The recorded fields an update changed, or undefined when it changed none, recorded or not.");
  w.block("function changedValues(object: AuditedObject, previous: Values, row: Values): Recorded | undefined {", () => {
    w.block("const changed = (fields: readonly string[]) =>", () => {
      w.line("fields.filter((f) => f in previous && f in row && canonical(plain(previous[f])) !== canonical(plain(row[f])));");
    }, "");
    w.line("const recorded = changed(object.recorded);");
    w.line("const real = [...recorded, ...changed(object.leftOut ?? [])].filter((f) => !object.stamps?.includes(f));");
    w.line("if (real.length === 0) return undefined;");
    w.line("return { before: pick(object, previous, recorded), after: pick(object, row, recorded) };");
  });

  w.blank();
  w.block("function pick(object: AuditedObject, row: unknown, fields: readonly string[]): Values {", () => {
    w.line("const out: Values = {};");
    w.block("for (const f of fields) {", () => {
      w.line("const value = plain((row as Values)[f]);");
      w.line("if (value !== undefined) out[f] = shaped(value, object.nested?.[f]);");
    });
    w.line(renamed ? "return named(object, row as Values, out);" : "return out;");
  });

  if (renamed) {
    w.blank().doc("`values` of `row` under the JSON names of its own type.");
    w.block("function named(object: AuditedObject, row: Values, values: Values): Values {", () => {
      w.line("const names = object.jsonNames;");
      w.line("if (names === undefined) return values;");
      w.line(`const own = names.discriminator === undefined ? names : ${w.use("subtypeNames", JSON_NAMES_MODULE)}(names, row[names.discriminator]);`);
      w.line(`return ${w.use("toJson", JSON_NAMES_MODULE)}(own, values) as unknown as Values;`);
    });
  }

  w.blank().doc("`value` as JSON holds it: a date as its ISO text, a bigint as digits.");
  w.block("function plain(value: unknown): unknown {", () => {
    w.line("if (value === undefined) return undefined;");
    w.line("return JSON.parse(JSON.stringify(value, (_key, v: unknown) => (typeof v === \"bigint\" ? v.toString() : v)));");
  });

  w.blank().doc("The members of a stored value object that `shape` records, and no other.");
  w.block("function shaped(value: unknown, shape: AuditShape | true | undefined): unknown {", () => {
    w.line("if (shape === undefined || shape === true || value === null || typeof value !== \"object\") return value;");
    w.line("if (Array.isArray(value)) return value.map((v) => shaped(v, shape));");
    w.line("if (shape.map) return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, shaped(v, { members: shape.members })]));");
    w.line("return Object.fromEntries(Object.entries(value).filter(([k]) => Object.hasOwn(shape.members, k)).map(([k, v]) => [k, shaped(v, shape.members[k])]));");
  });

  w.blank().doc("`value` as text with its keys in order, so the order a store kept them in is no change.");
  w.block("function canonical(value: unknown): string {", () => {
    w.block("return JSON.stringify(value, (_key, v: unknown) =>", () => {
      w.line("v !== null && typeof v === \"object\" && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : 1))) : v,");
    }, ") ?? \"\";");
  });
  return w.toString();
}

/** Whether the column of `occurredAt` binds a Date, rather than its ISO text. */
function takesDate(model: AuditEventsModel, ctx: RenderContext): boolean {
  const field = model.entry.fields().find((f) => f.name === "occurredAt");
  return field !== undefined && mapColumnType(field, ctx.dialect, ctx.columnNamingStrategy, ctx.timestampMode).fnOptions?.["mode"] === "date";
}

/** `<package>/audit/events.ts`: the package's write hook. */
export function renderAuditEvents(pkg: AuditPackage, model: AuditEventsModel, ctx: RenderContext): string {
  const w = new TsWriter();
  header(w, `package ${pkg.package === "" ? "(root)" : pkg.package} — the audit rows of its writes`);
  const entry = contractSpecifier(pkg.path, AUDIT_ENTRY_PATH, ctx.extStyle);
  const events = w.useType(`${pkg.stem}Events`, contractSpecifier(pkg.path, servicePath(pkg.package, "index.ts"), ctx.extStyle));
  const audited = w.useType("AuditedObject", entry);
  const options = w.useType("AuditOptions", entry);
  const write = w.use("writeAuditEntry", entry);

  const jsonNames = (obj: MetaObject): string =>
    w.use(jsonNamesConst(obj), contractSpecifier(pkg.path, contractValuePath(ctx.outputLayout, obj), ctx.extStyle));

  w.doc("What an audit row records of each object, by the name its events carry.");
  w.block(`const OBJECTS: { readonly [entity: string]: ${audited} } = {`, () => {
    for (const [name, object] of pkg.objects) writeObject(w, name, object, jsonNames);
  }, "};");
  if (pkg.operations.size > 0) {
    w.blank().doc("The commands that act on another package's object.");
    w.block(`const OPERATIONS: { readonly [operation: string]: ${audited} } = {`, () => {
      for (const [name, object] of pkg.operations) writeObject(w, name, object, jsonNames);
    }, "};");
  }

  w.blank().doc(
    `The \`events\` of \`create${pkg.stem}Service\`: writes one audit row for each write, in its transaction. \`own\` is the`,
    "application's own hook, which runs first; when either fails, the change is undone.",
  );
  w.block(`export function audit${pkg.stem}Events<A>(options: ${options}<A>, own?: ${events}<A>): ${events}<A> {`, () => {
    w.block("return {", () => {
      w.block("async onWrite(event, ctx) {", () => {
        w.line("await own?.onWrite(event, ctx);");
        if (pkg.operations.size > 0) {
          w.line("const elsewhere = \"operation\" in event ? OPERATIONS[event.operation] : undefined;");
          w.line("const object = elsewhere ?? (event.entity === undefined ? undefined : OBJECTS[event.entity]);");
        } else {
          w.line("const object = event.entity === undefined ? undefined : OBJECTS[event.entity];");
        }
        w.line(`await ${write}(options, object, event, ctx.tx${model.tenancy ? ", ctx.tenant" : ""});`);
      }, "},");
    }, "};");
  });
  return w.toString();
}

function writeObject(w: TsWriter, key: string, object: AuditedObject, jsonNames: (obj: MetaObject) => string): void {
  w.block(`${str(key)}: {`, () => {
    w.line(`name: ${str(object.name)},`);
    w.line(`recorded: ${names(object.recorded)},`);
    if (object.leftOut.length > 0) w.line(`leftOut: ${names(object.leftOut)},`);
    if (object.stamps.length > 0) w.line(`stamps: ${names(object.stamps)},`);
    const nested = Object.entries(object.nested);
    if (nested.length > 0) w.line(`nested: { ${nested.map(([f, s]) => `${str(f)}: ${shapeText(s)}`).join(", ")} },`);
    if (hasJsonNames(object.obj)) w.line(`jsonNames: ${jsonNames(object.obj)},`);
  }, "},");
}

const names = (list: readonly string[]): string => `[${list.map((n) => str(n)).join(", ")}]`;

function shapeText(shape: AuditShape): string {
  const members = Object.entries(shape.members).map(([m, s]) => `${str(m)}: ${s === undefined ? "true" : shapeText(s)}`);
  return `{ ${shape.map ? "map: true, " : ""}members: { ${members.join(", ")} } }`;
}
