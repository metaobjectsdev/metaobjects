// Entity-constants template — emits an `<Entity>` const with all the
// metadata-derived strings consumers should use INSTEAD of magic strings.
//
// Shape (each non-$-prefixed key is a per-field object):
//
//   export const Subscriber = {
//     $entity: "Subscriber",
//     $fullName: "acme::crm::Subscriber",
//     $table:  "subscribers",
//     $path:   "/subscribers",
//
//     email: {
//       name:        "email",
//       label:       "Email Address",      // @title on the surface's view, else @title on the field, else humanized field name
//       view:        "text",                // MetaView subtype
//       htmlType:    "email",               // optional; only when the view maps to a real HTML input type
//       rules: {                             // optional; derived from validator children
//         required:  "Email is required",
//         maxLength: { value: 255, message: "Must be 255 characters or fewer" },
//         pattern:   { value: /.../, message: "Invalid email" },
//       },
//     },
//     // ...
//   } as const;
//
// Consumers spread `form.input.email` from useEntityForm and never touch
// per-attribute access (placeholder, rules, etc.) by hand — the helper
// picks them up from this object automatically.

import type { Frag } from "@metaobjectsdev/codegen-ts/engine";
import { key as tsKey, TsWriter } from "@metaobjectsdev/codegen-ts/engine";
import { MetaObject } from "@metaobjectsdev/metadata";
import { resolveTableName } from "@metaobjectsdev/metadata";
import { fullNameExpr, physicalNameExpr } from "@metaobjectsdev/codegen-ts/engine";
import {
  buildEntityUiDescriptor,
  buildUiGroupDescriptors,
  resourcePath,
  type UiFieldDescriptor,
  type UiGroupDescriptor,
  type UiGroupEntryDescriptor,
  type UiRule,
} from "@metaobjectsdev/codegen-ts/engine";

// `resourcePath` moved to entity-ui-descriptor.ts with the rest of the form derivation.
// Re-exported here because it is part of this module's published surface (the package
// barrel re-exports it from this path, and api-model.ts imports it from here).
export { resourcePath };

/**
 * Render one rule entry as the RHF-shaped code fragment the descriptor emits.
 *
 * Order is the descriptor's, which is declaration order — see the ordering note in
 * entity-ui-descriptor.ts for why that is not incidental.
 */
function renderRule(r: UiRule): string {
  switch (r.kind) {
    case "required":
      return `required: ${JSON.stringify(r.message)}`;
    case "minLength":
      return `minLength: { value: ${r.value}, message: ${JSON.stringify(r.message)} }`;
    case "maxLength":
      return `maxLength: { value: ${r.value}, message: ${JSON.stringify(r.message)} }`;
    case "pattern": {
      // Emit as a RegExp literal /.../ — `as const` preserves the value-ref. The
      // descriptor carries the RAW pattern; forward-slash and backslash are escaped
      // HERE, because closing a TypeScript regex literal is an emission concern.
      const safe = r.pattern.replace(/\\/g, "\\\\").replace(/\//g, "\\/");
      return `pattern: { value: /${safe}/, message: ${JSON.stringify(r.message)} }`;
    }
  }
}

/** Deduplicate rules by `kind` so a field + view pair never emits duplicate object keys (TS1117). */
function uniqueRulesForObject(rules: readonly UiRule[]): UiRule[] {
  const byKind = new Map<UiRule["kind"], number>();
  const out: UiRule[] = [];
  for (const r of rules) {
    const idx = byKind.get(r.kind);
    if (idx === undefined) {
      byKind.set(r.kind, out.length);
      out.push(r);
      continue;
    }
    const prev = out[idx]!;
    if (r.kind === "minLength" && prev.kind === "minLength") {
      if (r.value > prev.value) out[idx] = r;
    } else if (r.kind === "maxLength" && prev.kind === "maxLength") {
      if (r.value < prev.value) out[idx] = r;
    } else if (r.kind === "pattern") {
      out[idx] = r;
    }
  }
  return out;
}

/** The members of one nested field object: `name`, `label`, `view`, then what the field has. */
function fieldEntryMembers(f: UiFieldDescriptor): string[] {
  const entries: string[] = [
    `name: ${JSON.stringify(f.jsonName ?? f.name)}`,
    `label: ${JSON.stringify(f.label)}`,
    `view: ${JSON.stringify(f.view)}`,
  ];
  if (f.htmlType !== undefined) entries.push(`htmlType: ${JSON.stringify(f.htmlType)}`);
  if (f.step !== undefined) entries.push(`step: ${JSON.stringify(f.step)}`);
  if (f.inputMode !== undefined) entries.push(`inputMode: ${JSON.stringify(f.inputMode)}`);
  const rules = uniqueRulesForObject(f.rules);
  if (rules.length > 0) entries.push(`rules: { ${rules.map(renderRule).join(", ")} }`);

  // A `field.enum`'s member symbols. Emitted whenever the field has them, because the
  // descriptor reports `view: "dropdown"` for an enum and a dropdown without options is
  // a promise the descriptor cannot keep.
  if (f.options !== undefined && f.options.length > 0) {
    entries.push(`options: [${f.options.map((v) => JSON.stringify(v)).join(", ")}] as const`);
  }

  // Currency-specific keys: only emitted for currency-subtype fields.
  if (f.currency !== undefined) {
    entries.push(`currency: ${JSON.stringify(f.currency.currency)}`);
    entries.push(`locale: ${JSON.stringify(f.currency.locale)}`);
  }
  return entries;
}

/** Write one nested field-object entry like `email: { name, label, ... },`. */
function writeFieldEntry(w: TsWriter, f: UiFieldDescriptor): void {
  w.block(`${f.name}: {`, () => {
    for (const e of fieldEntryMembers(f)) w.line(e, ",");
  }, "},");
}

function groupEntryMembers(e: UiGroupEntryDescriptor): string[] {
  const members: string[] = [
    `key: ${JSON.stringify(e.key)}`,
    `field: ${JSON.stringify(e.field)}`,
    `view: ${JSON.stringify(e.view)}`,
  ];
  if (e.viewName !== undefined) members.push(`viewName: ${JSON.stringify(e.viewName)}`);
  members.push(`label: ${JSON.stringify(e.label)}`);
  if (e.htmlType !== undefined) members.push(`htmlType: ${JSON.stringify(e.htmlType)}`);
  if (e.step !== undefined) members.push(`step: ${JSON.stringify(e.step)}`);
  if (e.inputMode !== undefined) members.push(`inputMode: ${JSON.stringify(e.inputMode)}`);
  const rules = uniqueRulesForObject(e.rules);
  if (rules.length > 0) members.push(`rules: { ${rules.map(renderRule).join(", ")} }`);
  if (e.options !== undefined && e.options.length > 0) {
    members.push(`options: [${e.options.map((v) => JSON.stringify(v)).join(", ")}] as const`);
  }
  if (e.currency !== undefined) {
    members.push(`currency: ${JSON.stringify(e.currency.currency)}`);
    members.push(`locale: ${JSON.stringify(e.currency.locale)}`);
  }
  return members;
}

/**
 * Emit `$groups: { ... },` inside an entity/projection/VO descriptor constant when the
 * object declares or inherits at least one `group.views`. Emits nothing when `groups` is
 * empty so objects without groups stay byte-for-byte identical.
 */
export function writeGroupsMember(w: TsWriter, groups: readonly UiGroupDescriptor[]): void {
  if (groups.length === 0) return;
  w.block("$groups: {", () => {
    for (const g of groups) {
      w.block(`${tsKey(g.name)}: {`, () => {
        w.line(`name: ${JSON.stringify(g.name)},`);
        if (g.title !== undefined) w.line(`title: ${JSON.stringify(g.title)},`);
        if (g.description !== undefined) w.line(`description: ${JSON.stringify(g.description)},`);
        w.line(`order: [${g.order.map((k) => JSON.stringify(k)).join(", ")}],`);
        if (g.entries.length === 0) {
          w.line("entries: {},");
        } else {
          w.block("entries: {", () => {
            for (const entry of g.entries) {
              w.block(`${tsKey(entry.key)}: {`, () => {
                for (const m of groupEntryMembers(entry)) w.line(m, ",");
              }, "},");
            }
          }, "},");
        }
      }, "},");
    }
  }, "},");
}

/**
 * Emit typed group-name and per-group entry-key unions beside an object's descriptor const
 * when the object has at least one `group.views`.
 */
export function writeGroupTypes(w: TsWriter, entityName: string, groups: readonly UiGroupDescriptor[]): void {
  if (groups.length === 0) return;
  w.blank();
  w.line(`export type ${entityName}GroupName = keyof typeof ${entityName}.$groups;`);
  w.line(
    `export type ${entityName}GroupEntryKey<G extends ${entityName}GroupName = ${entityName}GroupName> = ` +
      `(typeof ${entityName}.$groups)[G]["order"][number];`,
  );
}

/**
 * The field-rules constant of an `object.value`: `export const <VO> = { $entity, $fullName, <field>: { name,
 * label, view, rules, ... } } as const`. The same per-field shape an entity's constant carries,
 * minus `$table` and `$path` — a value object has no source and no route — so a caller reads a
 * limit as `<VO>.<field>.rules.maxLength.value` instead of reaching through the Zod schema's
 * getters. Emitted for the value subtype only (see `renderValueObjectFile`).
 */
export function renderValueObjectConstants(obj: MetaObject, emittedName?: string): Frag {
  const w = new TsWriter();
  writeValueObjectConstants(w, obj, emittedName);
  return w.toFrag();
}

/** Write {@link renderValueObjectConstants}'s constant into `w`. */
export function writeValueObjectConstants(w: TsWriter, obj: MetaObject, emittedName?: string): void {
  const descriptor = buildEntityUiDescriptor(obj);
  const groups = buildUiGroupDescriptors(obj);
  // The emitted name (collision-qualified, ADR-0044) matches the value object's interface.
  const name = emittedName ?? descriptor.entity;
  w.blank();
  w.text(`
    /**
     * Metadata constants for the value object ${name}: each field's name, label, view and the
     * validation rules derived from its validator children (e.g. \`${name}.<field>.rules.maxLength.value\`).
     */
  `);
  w.block(`export const ${name} = {`, () => {
    w.line(`$entity: ${JSON.stringify(descriptor.entity)},`);
    // The literal, not the names constant: an ejected names generator may write no names
    // file for an object with no table.
    w.line("$fullName: ", fullNameExpr(undefined, obj), ",");
    writeGroupsMember(w, groups);
    for (const f of descriptor.fields) writeFieldEntry(w, f);
  }, "} as const;");
  writeGroupTypes(w, name, groups);
}

export function renderEntityConstants(
  obj: MetaObject,
  /**
   * @deprecated Accepted and IGNORED. The API base URL left the descriptor: generated
   * client artifacts emit entity-relative paths and the base is supplied once at the
   * client provider (`baseUrl`), because where the browser sends a request is a
   * deployment fact rather than something to freeze at `meta gen` time.
   *
   * It must STAY in the signature: `src/reference/entity.ts` is copied verbatim into
   * adopter repos (ADR-0034) and calls this positionally, so removing the parameter
   * would fail to compile in every ejected copy. Removal is a separate later break.
   */
  _apiPrefix = "",
  // §A6. OPTIONAL, and it must stay optional: `src/reference/entity.ts` is copied
  // verbatim into adopter repos by ADR-0034 scaffold-and-own and calls this with two
  // arguments. A required parameter would fail to compile in every ejected copy.
  names?: { readonly name: string; readonly symbol: Frag } | undefined,
): Frag {
  const w = new TsWriter();
  writeEntityConstants(w, obj, names);
  return w.toFrag();
}

/** Write {@link renderEntityConstants}'s `<Entity>` constant into `w`. */
export function writeEntityConstants(
  w: TsWriter,
  obj: MetaObject,
  names?: { readonly name: string; readonly symbol: Frag } | undefined,
): void {
  // ONE derivation of the form surface, shared with the `agent/ui.md` docs page — see
  // entity-ui-descriptor.ts. The descriptor already walks the RESOLVING fields(), so
  // inherited fields (from extends:/super:) appear here as they always have.
  const descriptor = buildEntityUiDescriptor(obj);
  const groups = buildUiGroupDescriptors(obj);
  const entityName = descriptor.entity;
  const tableName = resolveTableName(obj);
  const exampleField = descriptor.fields[0]?.name ?? "fieldName";

  w.blank();
  w.text(`
    /**
     * Metadata constants for ${entityName}.
     *
     * Use these instead of magic strings so TS catches typos and refactors stay
     * coherent. Each non-dollar-prefixed key is a per-field object carrying
     * name, label, view, an htmlType where the field's view maps to one, and the
     * RHF-shaped validation rules derived from the field's validator children.
     *
     * placeholder and helpText are NOT emitted — no provider registers an attribute
     * for them, so nothing here could derive one. (htmlType is emitted, but derived
     * from the view subtype; the @htmlType override was removed for the same reason.)
     * useEntityForm still honours a placeholder. Add it in a module of your own, not
     * here, and pass that object to the form:
     *
     *   const ${entityName}Ui = { ...${entityName}, ${exampleField}: { ...${entityName}.${exampleField}, placeholder: '…' } };
     *
     * Typical usage with the metaobjects React form helper:
     *
     *   import { useEntityForm } from '@metaobjectsdev/react';
     *   const form = useEntityForm(${entityName}, ${entityName}InsertSchema);
     *   <input {...form.input.${exampleField}} />
     */
  `);
  w.block(`export const ${entityName} = {`, () => {
    w.line(`$entity: ${JSON.stringify(entityName)},`);
    w.line("$fullName: ", fullNameExpr(names, obj), ",");
    // A6/B2 — reference the constant whenever the artifact is in the run. No equality
    // guard: primaryRdbSource (@metaobjectsdev/metadata) refuses any object whose
    // @role: primary sources disagree on a physical name, and both the constant and the
    // literal resolve through it, so a reference here is the single spelling. `physicalNameExpr` accepts
    // any `{ symbol }`-shaped value, so it works with this function's `{ name, symbol }`
    // parameter as well as `namesRef`'s own `{ resolved, symbol }`.
    w.line("$table: ", physicalNameExpr(names, tableName, obj), ",");
    w.line(`$path: ${JSON.stringify(descriptor.path)},`);
    writeGroupsMember(w, groups);
    for (const f of descriptor.fields) writeFieldEntry(w, f);
  }, "} as const;");
  writeGroupTypes(w, entityName, groups);
}
