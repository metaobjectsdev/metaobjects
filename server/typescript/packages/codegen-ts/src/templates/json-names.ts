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
import { frag, importName, importType, type Frag, type TsImport } from "../writer/ts-fragment.js";
import { props, type Props, type TsWriter } from "../writer/ts-writer.js";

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
  const refs: ModuleTableRefs = {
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
  const refs: ModuleTableRefs = { document: table, subtype: ref, provided: table };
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

/** The tables each file has declared for itself, by the type they describe. */
const localTables = new WeakMap<TsWriter, Map<MetaObject, string>>();

/**
 * The name of `obj`'s table in a file that imports no generated table: declared above the body on
 * its first use, with the tables it points to. `type` is the table's type there. Undefined, and
 * nothing written, for an object with no renamed field.
 */
export function localJsonNames(w: TsWriter, obj: MetaObject | undefined, type: TsImport): string | undefined {
  const plan = obj === undefined ? undefined : generatedJsonNamesPlan(obj);
  if (obj === undefined || plan === undefined) return undefined;
  const declared = localTables.get(w) ?? new Map<MetaObject, string>();
  localTables.set(w, declared);
  const known = declared.get(obj);
  if (known !== undefined) return known;
  const same = [...declared.keys()].filter((o) => o.name === obj.name).length;
  const name = `${obj.name}${same === 0 ? "" : same + 1}${TABLE_SUFFIX}`;
  // Before the table is written: a type may hold itself.
  declared.set(obj, name);
  const table = (target: MetaObject): string => localJsonNames(w, target, type)!;
  w.first((section) => {
    writeTable(section, `const ${name}`, obj, plan, {
      document: (field) => table(renamedDocumentOf(field)!.target),
      subtype: table,
      type,
    });
  });
  return name;
}

/**
 * `{ jsonNames: <table> }`, to spread into the data of a generated descriptor, or `{}` when `obj`
 * has no renamed field. `json()` prints it as code. `member` names it otherwise.
 */
export function jsonNamesMember<K extends string = "jsonNames">(
  w: TsWriter, obj: MetaObject | undefined, type: TsImport, member: K = "jsonNames" as K,
): { readonly [P in K]?: Frag } {
  const names = localJsonNames(w, obj, type);
  return names === undefined ? {} : { [member]: frag(names) } as { readonly [P in K]?: Frag };
}

/** `{ input?, result? }`: the tables of what an action sends and answers; undefined when neither has one. */
export function actionJsonNames(
  w: TsWriter, input: MetaObject | undefined, result: MetaObject | undefined, type: TsImport,
): Props | undefined {
  const sent = localJsonNames(w, input, type);
  const answered = localJsonNames(w, result, type);
  if (sent === undefined && answered === undefined) return undefined;
  const out = props();
  if (sent !== undefined) out.set("input", sent);
  if (answered !== undefined) out.set("result", answered);
  return out;
}

/** How a table names the other tables it points to. */
interface TableRefs {
  /** The table of the document `field` holds. */
  readonly document: (field: MetaField) => TsImport | string;
  readonly subtype: (entity: MetaObject) => TsImport | string;
  /** The table's type, where that is not the converter's own. */
  readonly type?: TsImport;
}

/** The refs of a module that declares the tables of its `@provided` types. */
interface ModuleTableRefs extends TableRefs {
  /** The local const of the `@provided` type `field` holds. */
  readonly provided: (field: MetaField) => string;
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
function writeProvidedTables(w: TsWriter, holder: MetaObject, refs: ModuleTableRefs, seen: Set<MetaObject>): void {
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
  w.block(`${declaration}: ${w.useImport(refs.type ?? importType("JsonNames", JSON_NAMES_MODULE))} = {`, () => {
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
