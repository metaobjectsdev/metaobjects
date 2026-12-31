// The names table a generated module carries, and the column codec built on it (ADR-0079).
//
// Every type with a renamed field exports `<Type>JsonNames` from its own module. The routes, the
// readers and the screens convert with it at their door; the code between the doors never sees a
// JSON name. A type with no renamed field has no table, and its generated code is unchanged.

import {
  FIELD_ATTR_OBJECT_REF,
  FIELD_SUBTYPE_MAP,
  isMetaObject,
  jsonNamesPlanOf,
  refTarget,
  type JsonNamesPlan,
  type MetaField,
  type MetaObject,
} from "@metaobjectsdev/metadata";
import { isProvidedValueObject } from "../enum-import.js";
import { flatSurfaceFields } from "../flattened.js";
import { crossEntitySpecifier, valueObjectFieldImport } from "../import-path.js";
import { effectivePackage } from "../docs-paths.js";
import { valueObjectImport } from "./value-object-import.js";
import type { RenderContext } from "../render-context.js";
import { frag, importName, type Frag, type TsImport } from "../writer/ts-fragment.js";
import type { TsWriter } from "../writer/ts-writer.js";

/** The browser-safe module that holds the converter. */
export const JSON_NAMES_MODULE = "@metaobjectsdev/metadata/json-names";

const TABLE_SUFFIX = "JsonNames";

/** The exported name of an object's table. */
export function jsonNamesConst(obj: MetaObject): string {
  return `${obj.name}${TABLE_SUFFIX}`;
}

/** What the generated table of `obj` says, or undefined when it needs none. */
export function generatedJsonNamesPlan(obj: MetaObject): JsonNamesPlan<MetaObject> | undefined {
  return jsonNamesPlanOf(obj, flatSurfaceFields);
}

/** True when `obj`'s module exports a names table. */
export function hasJsonNames(obj: MetaObject): boolean {
  return generatedJsonNamesPlan(obj) !== undefined;
}

/** The renamed document a field holds: its type, and whether the field is a map of them. */
export function renamedDocumentOf(field: MetaField): { readonly target: MetaObject; readonly map: boolean } | undefined {
  const target = refTarget(field, FIELD_ATTR_OBJECT_REF);
  if (target === undefined || !isMetaObject(target) || !hasJsonNames(target)) return undefined;
  return { target, map: field.subType === FIELD_SUBTYPE_MAP };
}

/** Write `obj`'s names table; nothing when no name in it is changed. */
export function writeJsonNames(w: TsWriter, obj: MetaObject, ctx: RenderContext | undefined): void {
  if (ctx === undefined) return;
  const plan = generatedJsonNamesPlan(obj);
  if (plan === undefined) return;
  const pkg = effectivePackage(obj);
  const refs: TableRefs = {
    document: (field) => documentNamesRef(ctx, field, pkg, obj),
    subtype: (entity) => siblingJsonNames(ctx, entity, pkg),
    provided: (field) => `${ctx.resolveValueObjectName(field)}${TABLE_SUFFIX}`,
  };
  writeProvidedTables(w, obj, refs, new Set([obj]));
  w.blank();
  w.doc(`The JSON name of each field of ${obj.name}. Code uses the field names; a door converts.`);
  writeTable(w, `export const ${jsonNamesConst(obj)}`, obj, plan, refs);
}

/**
 * Declare the names table of each `@provided` type of `objs`, and of the `@provided` types they
 * hold, in a module outside the entity modules' directory; `ref` imports a generated type's table.
 */
export function writeProvidedJsonNames(w: TsWriter, objs: readonly MetaObject[], ref: (obj: MetaObject) => string): void {
  const table = (field: MetaField): string => {
    const { target } = renamedDocumentOf(field)!;
    return isProvidedValueObject(target) ? jsonNamesConst(target) : ref(target);
  };
  const refs: TableRefs = { document: table, subtype: ref, provided: table };
  const seen = new Set<MetaObject>();
  for (const obj of objs) {
    if (seen.has(obj) || !isProvidedValueObject(obj) || !hasJsonNames(obj)) continue;
    seen.add(obj);
    writeProvidedTables(w, obj, refs, seen);
    writeTable(w, `const ${jsonNamesConst(obj)}`, obj, generatedJsonNamesPlan(obj)!, refs);
    w.blank();
  }
}

/**
 * The local name of `vo`'s table in a template-tier file emitted at `fromPath`, imported from the
 * value object's module, or declared here for a `@provided` type. Undefined when it has none.
 */
export function templateJsonNames(w: TsWriter, ctx: RenderContext | undefined, vo: MetaObject, fromPath: string): string | undefined {
  if (!hasJsonNames(vo)) return undefined;
  const ref = (obj: MetaObject): string => {
    const { name, specifier } = valueObjectImport(ctx, obj, fromPath);
    return w.use(jsonNamesConst(obj), specifier, `${name}${TABLE_SUFFIX}`);
  };
  if (!isProvidedValueObject(vo)) return ref(vo);
  writeProvidedJsonNames(w, [vo], ref);
  return jsonNamesConst(vo);
}

/**
 * Declare the names table of every renamed value object of `types` (by the name the module gives
 * it), for a module that imports no other generated type. `type` is the table's type there.
 */
export function writeLocalJsonNames(w: TsWriter, types: ReadonlyMap<string, MetaObject>, type: () => string): void {
  const nameOf = new Map([...types].map(([name, obj]) => [obj, name]));
  const table = (field: MetaField): string => localJsonNamesConst(nameOf.get(renamedDocumentOf(field)!.target)!);
  for (const [name, obj] of types) {
    const plan = generatedJsonNamesPlan(obj);
    if (plan === undefined) continue;
    w.blank();
    writeTable(w, `const ${localJsonNamesConst(name)}`, obj, plan, { document: table, subtype: jsonNamesConst, provided: table, type });
  }
}

/** The table {@link writeLocalJsonNames} declares for the type the module calls `name`. */
export function localJsonNamesConst(name: string): string {
  return `${name}${TABLE_SUFFIX}`;
}

/** How a table names the other tables it points to. */
interface TableRefs {
  /** The table of the document `field` holds. */
  readonly document: (field: MetaField) => TsImport | string;
  readonly subtype: (entity: MetaObject) => TsImport | string;
  /** The local const of the `@provided` type `field` holds. */
  readonly provided: (field: MetaField) => string;
  /** The table's type, where that is not the converter's own. */
  readonly type?: () => string;
}

/**
 * The expression for the names table of `field`'s document type, in a module of package `fromPkg`:
 * an import of the type's module, or the local table when the type is declared here or `@provided`.
 */
export function documentNamesRef(ctx: RenderContext, field: MetaField, fromPkg: string | undefined, self?: MetaObject): TsImport | string {
  const target = refTarget(field, FIELD_ATTR_OBJECT_REF);
  const symbol = valueObjectFieldImport(ctx, field, fromPkg, TABLE_SUFFIX, false);
  return target === self || (target !== undefined && isMetaObject(target) && isProvidedValueObject(target)) ? symbol.local : symbol;
}

/** The import of `<obj>JsonNames` in a module of package `fromPkg` in the entity modules' own directory. */
export function siblingJsonNames(ctx: RenderContext, obj: MetaObject, fromPkg: string | undefined): TsImport {
  return importName(jsonNamesConst(obj), crossEntitySpecifier(ctx.outputLayout, fromPkg, effectivePackage(obj), obj.name, ctx.extStyle));
}

/**
 * The options that give a mount its names: `jsonNames`, the table of what it serves, and, for the
 * bodies of a single-table subtype, `hierarchyJsonNames`, the table of its base. `ref` imports the
 * table of an object. No line when the JSON has the model's names.
 */
export function jsonNamesMembers(obj: MetaObject, ref: (obj: MetaObject) => string, base?: MetaObject): string[] {
  if (!hasJsonNames(obj)) return [];
  return [`jsonNames: ${ref(obj)},`, ...(base === undefined ? [] : [`hierarchyJsonNames: ${ref(base)},`])];
}

/** A `@provided` value object has no generated module, so the module that holds it declares its table. */
function writeProvidedTables(w: TsWriter, holder: MetaObject, refs: TableRefs, seen: Set<MetaObject>): void {
  for (const field of holder.fields()) {
    const document = renamedDocumentOf(field);
    if (document === undefined || seen.has(document.target) || !isProvidedValueObject(document.target)) continue;
    seen.add(document.target);
    writeProvidedTables(w, document.target, refs, seen);
    w.blank();
    writeTable(w, `const ${refs.provided(field)}`, document.target, generatedJsonNamesPlan(document.target)!, refs);
  }
}

function writeTable(w: TsWriter, declaration: string, obj: MetaObject, plan: JsonNamesPlan<MetaObject>, refs: TableRefs): void {
  const fieldNamed = new Map(flatSurfaceFields(obj).map((f) => [f.name, f]));
  w.block(`${declaration}: ${refs.type?.() ?? w.useType("JsonNames", JSON_NAMES_MODULE)} = {`, () => {
    w.block("fields: {", () => {
      for (const { name, jsonName } of plan.fields) w.line(`${name}: ${JSON.stringify(jsonName)},`);
    }, "},");
    if (plan.nested.length > 0) {
      w.block("nested: {", () => {
        for (const { name, map } of plan.nested) {
          w.line(`${name}: `, nestedNames(refs.document(fieldNamed.get(name)!), map), ",");
        }
      }, "},");
    }
    if (plan.hierarchy !== undefined) {
      const { discriminator, subtypes } = plan.hierarchy;
      w.line(`discriminator: ${JSON.stringify(discriminator)},`);
      w.block("subtypes: {", () => {
        for (const { value, entity } of subtypes) w.line(`${JSON.stringify(value)}: `, refs.subtype(entity), ",");
      }, "},");
    }
  }, "};");
}

/** `{ names: () => InnerJsonNames }`, the converter's description of one document field. */
export function nestedNames(names: TsImport | string, map: boolean): Frag {
  return frag("{ names: () => ", names, map ? ", map: true }" : " }");
}

/** A JSON column holding documents with renamed fields: the stored text has JSON names. */
export interface JsonDocumentCodec {
  /** The local const the column line calls. */
  readonly fnConstName: string;
  readonly names: TsImport | string;
  readonly map: boolean;
  /** The column's type in the DDL. */
  readonly dataType: string;
}

/** The codec of a JSON column whose documents of `names` are stored in JSON names. */
export function jsonDocumentCodec(names: TsImport | string, map: boolean, dataType: string): JsonDocumentCodec {
  const type = String(names).slice(0, -TABLE_SUFFIX.length);
  const fnConstName = `${type.charAt(0).toLowerCase()}${type.slice(1)}Json${map ? "Map" : ""}`;
  return { fnConstName, names, map, dataType };
}

/** Declare the codec: model names in the row, JSON names in the column (ADR-0079, stored documents). */
export function writeJsonDocumentCodec(w: TsWriter, codec: JsonDocumentCodec, importModule: string): void {
  const names = nestedNames(codec.names, codec.map);
  w.blank();
  w.block([`const ${codec.fnConstName} = `, importName("customType", importModule), "<{ data: unknown; driverData: unknown }>({"], () => {
    w.line(`dataType: () => ${JSON.stringify(codec.dataType)},`);
    w.line("toDriver: (value) => JSON.stringify(", importName("documentToJson", JSON_NAMES_MODULE), "(", names, ", value)),");
    w.line("fromDriver: (value) =>");
    w.indented(() => {
      w.line(importName("documentFromJson", JSON_NAMES_MODULE), "(", names, ', typeof value === "string" ? JSON.parse(value) : value),');
    });
  }, "});");
}
