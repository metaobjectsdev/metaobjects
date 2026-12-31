// The plain contracts: an interface and a `parse<Name>()` per shape, in modules that import
// nothing at run time but each other. For a project whose shipped package may not take a
// dependency on a validation library.
//
// The rules are the Zod schemas' own. What a field requires is read by the functions the Zod
// emitter reads it with (`insertSchemaFields`, `updateSchemaFields`, `fieldBounds`,
// `crossFieldRefinement`, the wire formats), and test/plain-contracts.test.ts
// holds the two outputs to the same verdict on the same input.

import {
  DB_COLUMN_TYPE_JSONB,
  FIELD_ATTR_DB_COLUMN_TYPE,
  FIELD_ATTR_LENIENT,
  FIELD_ATTR_LOCAL_TIME,
  FIELD_ATTR_OBJECT_REF,
  FIELD_ATTR_PRECISION,
  FIELD_ATTR_SCALE,
  FIELD_ATTR_STRING_FORMAT,
  FIELD_ATTR_VALUE_TYPE,
  FIELD_SUBTYPE_BOOLEAN,
  FIELD_SUBTYPE_CURRENCY,
  FIELD_SUBTYPE_DATE,
  FIELD_SUBTYPE_DECIMAL,
  FIELD_SUBTYPE_DOUBLE,
  FIELD_SUBTYPE_DURATION,
  FIELD_SUBTYPE_ENUM,
  FIELD_SUBTYPE_FLOAT,
  FIELD_SUBTYPE_INET,
  FIELD_SUBTYPE_INT,
  FIELD_SUBTYPE_LONG,
  FIELD_SUBTYPE_MAP,
  FIELD_SUBTYPE_OBJECT,
  FIELD_SUBTYPE_TIME,
  FIELD_SUBTYPE_TIMESTAMP,
  FIELD_SUBTYPE_URI,
  FIELD_SUBTYPE_UUID,
  OBJECT_SUBTYPE_VALUE,
  STRING_FORMAT_EMAIL,
  STRING_FORMAT_HOSTNAME,
  WIRE_NULL_MEMBERS_EMIT,
  WIRE_NULL_MEMBERS_OMIT,
  isMetaObject,
  type MetaField,
  type MetaObject,
  type MetaValidator,
  wireFormatOf,
} from "@metaobjectsdev/metadata";
import { isRequired, mapColumnType } from "../column-mapper.js";
import { GENERATED_EDIT_NOTE, GENERATED_HEADER } from "../constants.js";
import {
  PLAIN_CONTRACT_ENUMS_FILE,
  PLAIN_CONTRACT_READERS_FILE,
  contractSpecifier,
  plainContractPath,
} from "../contract-walk.js";
import {
  isProvidedValueObject,
  providedEnumImportSpecifier,
  providedValueObjectImportSpecifier,
} from "../enum-import.js";
import { effectivePackage } from "../docs-paths.js";
import { enumValues } from "../enum-meta.js";
import { sharedEnumForField, type SharedEnum } from "../enum-shared.js";
import { entityTypeNames } from "../entity-type-names.js";
import { flatSurfaceFields } from "../flattened.js";
import { isProjection } from "../projection/projection-detector.js";
import type { RenderContext } from "../render-context.js";
import { hasAnyRdbSource } from "../source-detect.js";
import { isTphSubtype, tphDiscriminatorPin, tphStorageObject } from "../tph.js";
import { TsWriter, key, str } from "../writer/ts-writer.js";
import {
  DATE_REGEX_LITERAL,
  TIMESTAMP_REGEX_LITERAL,
  TIME_NO_OFFSET_REGEX_LITERAL,
  TIME_REGEX_LITERAL,
  UTC_TIMESTAMP_HELPER,
  writeUtcTimestampHelper,
} from "./date-time-regex.js";
import { DECIMAL_WRITE_HELPER, writeDecimalWriteHelper } from "./decimal-wire-helper.js";
import { DURATION_REGEX_LITERAL, DURATION_WRITE_HELPER, writeDurationWriteHelper } from "./duration-wire-helper.js";
import { sharedEnumZodConstName } from "./enums-file.js";
import { enumUnionAliasName, enumUnionString } from "./inferred-types.js";
import { writeDocsFor } from "./jsdoc.js";
import { IPV4_REGEX_LITERAL, IPV6_REGEX_LITERAL } from "./net-regex.js";
import { tphConcreteSubtypes } from "./tph-discriminator.js";
import {
  HOSTNAME_REGEX_LITERAL,
  UUID_REGEX_LITERAL,
  crossFieldRefinement,
  fieldBounds,
  fieldWillBeOptional,
  createTakesNull,
  insertSchemaFields,
  isTphReadNullTolerant,
  primaryIdentityFieldNames,
  requiredByView,
  resolveWriteGroup,
  updateSchemaFields,
  writeRefinementBody,
  type SchemaFieldShape,
} from "./zod-validators.js";

/** Every member any of an object's shapes has: flattened for what is sent, nested for what is read. */
function memberFields(obj: MetaObject): MetaField[] {
  return [...new Map([...obj.fields(), ...flatSurfaceFields(obj)].map((f) => [f.name, f])).values()];
}

/** The shared enums `objects` use that this run declares (a `@provided` one is the adopter's). */
export function plainSharedEnums(objects: readonly MetaObject[]): SharedEnum[] {
  const out = new Map<string, SharedEnum>();
  for (const f of objects.flatMap(memberFields)) {
    const shared = sharedEnumForField(f);
    if (shared !== undefined && !shared.provided) out.set(shared.name, shared);
  }
  return [...out.values()].sort((a, b) => (a.name < b.name ? -1 : 1));
}

/**
 * Which rules a value is read by:
 *   - `write`: everything the model declares, and the wire rewrites (decimal, UTC, duration);
 *   - `document`: the same, for an object that is read, so a value object in it is read too;
 *   - `row`: a subtype's row, whose formats are not checked again but whose bounds are;
 *   - `view`: a stored object's row, which carries types and formats only.
 */
type Rules = "write" | "document" | "row" | "view";

interface Value { readonly type: string; readonly read: string }

interface Member extends Value {
  readonly field: MetaField;
  readonly optional: boolean;
}

/** Reader options as an object literal, without the ones not set; `""` when none is. */
function options(entries: Record<string, string | number | undefined>): string {
  const set = Object.entries(entries).filter(([, v]) => v !== undefined);
  return set.length === 0 ? "" : `{ ${set.map(([k, v]) => `${k}: ${typeof v === "string" ? str(v) : v}`).join(", ")} }`;
}

/** The create shape that also takes an explicit null. */
function createWithNullsName(obj: MetaObject): string {
  return `${entityTypeNames(obj).create}WithNulls`;
}

/** Writes one object's module. */
class PlainContractModule {
  private readonly w = new TsWriter();
  private readonly path: string;
  /** The readers module, as a namespace: no declared name can collide with one of its own. */
  private readonly c: string;
  /** The enums this module declares, by type name. */
  private readonly enums = new Map<string, readonly string[]>();
  /** True when at least one text field carries more than one regex pattern (field + view). */
  private usesExtraPatterns = false;
  /** Local readers for `@provided` value objects referenced by this module, keyed by `fqn\0mode`. */
  private readonly providedReaders = new Map<
    string,
    { readonly name: string; readonly type: string; readonly obj: MetaObject; readonly mode: "write" | "document" }
  >();

  constructor(
    private readonly obj: MetaObject,
    private readonly ctx: RenderContext,
  ) {
    this.path = plainContractPath(ctx.outputLayout, obj);
    this.c = this.w.useNamespace("c", this.specifier(PLAIN_CONTRACT_READERS_FILE));
    this.w.header(
      `// ${GENERATED_HEADER} — ${GENERATED_EDIT_NOTE}`,
      `// Source metadata: ${obj.name} (${obj.fqn()}) — plain contract, no run-time dependency`,
    );
  }

  render(): string {
    const { obj, ctx } = this;
    const { create, patch } = entityTypeNames(obj);
    const subtypes = tphConcreteSubtypes(obj, ctx.loadedRoot);
    const isValue = obj.subType === OBJECT_SUBTYPE_VALUE;
    const sends = !isValue && !isProjection(obj);
    if (subtypes.length > 0) {
      this.union(obj.name, subtypes, (s) => s.name);
      if (sends) this.union(create, subtypes, (s) => entityTypeNames(s).create);
      if (sends && subtypes.some(createTakesNull)) {
        this.union(createWithNullsName(obj), subtypes, (s) => createTakesNull(s) ? createWithNullsName(s) : entityTypeNames(s).create);
      }
      return this.w.toString();
    }
    const inserted = insertSchemaFields(obj);
    const shapes: { name: string; members: Member[]; crossField: boolean; doc?: string }[] = [
      { name: obj.name, members: this.recordMembers(), crossField: !this.isStored() },
    ];
    if (isValue) {
      shapes.push({
        name: create,
        members: this.sentMembers(inserted),
        crossField: true,
        doc: `${obj.name} as a caller sends it: a member with no value is left out.`,
      });
    }
    if (sends) {
      shapes.push(
        { name: create, members: this.sentMembers(inserted), crossField: true, doc: `What a caller sends to create ${obj.name}.` },
        ...(createTakesNull(obj)
          ? [{
              name: createWithNullsName(obj),
              members: this.sentMembers(inserted, true),
              crossField: true,
              doc: `What a create of ${obj.name} accepts: ${create}, and an explicit null where the column may hold none.`,
            }]
          : []),
        {
          name: patch,
          members: this.patchMembers(),
          crossField: false,
          doc: `What a caller sends to change ${obj.name}: every member may be left out, and null clears one that may be empty.`,
        },
      );
    }
    for (const [name, values] of this.enums) writeEnum(this.w, name, values);
    if (this.usesExtraPatterns) {
      this.w.blank().text(`
        function withPatterns(read: ${this.c}.Read<string>, patterns: readonly string[]): ${this.c}.Read<string> {
          const compiled = patterns.map((p) => [p, new RegExp(p)] as const);
          return (value, path, problems) => {
            const before = problems.length;
            const out = read(value, path, problems);
            if (problems.length === before) {
              for (const [src, re] of compiled) {
                if (!re.test(out)) problems.push({ path, message: \`must match \${src}\` });
              }
            }
            return out;
          };
        }
      `);
    }
    for (const s of shapes) this.shape(s.name, s.members, s.crossField, s.doc);
    this.emitProvidedReaders();
    return this.w.toString();
  }

  private specifier(file: string): string {
    return contractSpecifier(this.path, file, this.ctx.extStyle);
  }

  private isStored(): boolean {
    return isProjection(this.obj) || (this.obj.subType !== OBJECT_SUBTYPE_VALUE && hasAnyRdbSource(tphStorageObject(this.obj)));
  }

  /** The members of `<Name>` itself. A stored object's are its row's, as contractTypes() reads one;
   *  a value object's are its document's; an entity with no store has every member. */
  private recordMembers(): Member[] {
    const { obj, ctx } = this;
    if (obj.subType === OBJECT_SUBTYPE_VALUE) return flatSurfaceFields(obj).map((f) => this.documentMember(f));
    const keys = new Set(primaryIdentityFieldNames(obj));
    if (!this.isStored()) {
      return flatSurfaceFields(obj).map((f) =>
        this.pinned(f) ?? this.member(f, this.value(f, "document"), !keys.has(f.name) && (fieldWillBeOptional(f) || f.isDerived())));
    }
    if (isTphSubtype(obj)) {
      return flatSurfaceFields(obj).map((f) =>
        this.pinned(f) ?? this.member(f, this.value(f, "row"), f.isDerived(), isTphReadNullTolerant(obj, f)));
    }
    return obj.fields().map((f) => {
      const notNull = keys.has(f.name) ||
        mapColumnType(f, ctx.dialect, ctx.columnNamingStrategy, ctx.timestampMode).modifiers.includes(".notNull()");
      return this.member(f, this.value(f, "view"), false, !notNull);
    });
  }

  /** A member of a value object as it is read. One with no value follows the project's
   *  `wire.nullMembers`, as in the JSON Schema of the same shape (contract/object-schema.ts). */
  private documentMember(field: MetaField): Member {
    const value = this.value(field, "document");
    if (isRequired(field)) return this.member(field, value, false);
    const { nullMembers } = wireFormatOf(this.obj);
    return this.member(field, value, nullMembers !== WIRE_NULL_MEMBERS_EMIT, nullMembers !== WIRE_NULL_MEMBERS_OMIT);
  }

  private sentMembers(fields: readonly SchemaFieldShape[], withNulls = false): Member[] {
    const viewVals = resolveWriteGroup(this.obj, "create").viewValidatorsByField;
    return this.fieldsOf(fields).map(([f, s]) =>
      this.pinned(f) ?? this.member(f, s.autoSet ? this.stamp() : this.value(f, "write", this.obj, viewVals.get(f.name)), s.optional, withNulls && s.nullable));
  }

  private patchMembers(): Member[] {
    const viewVals = resolveWriteGroup(this.obj, "update").viewValidatorsByField;
    return this.fieldsOf(updateSchemaFields(this.obj)).map(([f, s]) => {
      const extra = viewVals.get(f.name);
      const v = s.autoSet ? this.stamp() : this.value(f, "write", this.obj, extra);
      const clears = !s.autoSet && !isRequired(f) && !requiredByView(extra);
      return { field: f, optional: true, ...this.optional(clears ? this.nullable(v) : v) };
    });
  }

  private fieldsOf(shapes: readonly SchemaFieldShape[]): [MetaField, SchemaFieldShape][] {
    const byName = new Map(flatSurfaceFields(this.obj).map((f) => [f.name, f]));
    return shapes.map((s) => [byName.get(s.name)!, s]);
  }

  /** The discriminator of a subtype, held to its own value. */
  private pinned(field: MetaField): Member | undefined {
    const pin = tphDiscriminatorPin(this.obj);
    if (pin === undefined || pin.fieldName !== field.name) return undefined;
    return { field, optional: false, type: str(pin.value), read: `${this.c}.literal(${str(pin.value)})` };
  }

  private member(field: MetaField, value: Value, optional: boolean, nullable = false): Member {
    const v = nullable ? this.nullable(value) : value;
    return { field, optional, ...(optional ? this.optional(v) : v) };
  }

  private optional(v: Value): Value {
    return { type: v.type, read: `${this.c}.optional(${v.read})` };
  }

  private nullable(v: Value): Value {
    return { type: `${v.type} | null`, read: `${this.c}.nullable(${v.read})` };
  }

  /** An `@autoSet` member a caller may send and the store overwrites: any text, as Zod takes it. */
  private stamp(): Value {
    return this.ctx.timestampMode === "date"
      ? { type: "Date", read: `${this.c}.instantDate()` }
      : { type: "string", read: `${this.c}.text()` };
  }

  private value(
    field: MetaField,
    rules: Rules,
    owner: MetaObject = this.obj,
    extraValidators?: readonly MetaValidator[],
  ): Value {
    const item = this.element(field, rules, owner, extraValidators);
    if (!field.resolvedIsArray()) return item;
    const b = fieldBounds(field, extraValidators);
    const bounds = rules === "view" ? "" : options({ min: b.arrMin, max: b.arrMax });
    return {
      type: /^[\w.]+$/.test(item.type) ? `${item.type}[]` : `(${item.type})[]`,
      read: `${this.c}.list(${item.read}${bounds === "" ? "" : `, ${bounds}`})`,
    };
  }

  /** One value of `field`: the whole of a scalar, an element of an array. */
  private element(
    field: MetaField,
    rules: Rules,
    owner: MetaObject = this.obj,
    extraValidators?: readonly MetaValidator[],
  ): Value {
    const { c } = this;
    const unknown: Value = { type: "unknown", read: `${c}.unknown()` };
    const checked = rules === "write" || rules === "document";
    const b = fieldBounds(field, extraValidators);
    const text = (format?: string): Value => {
      const baseRead = `${c}.text(${rules === "view" ? options({ format }) : options({ format, min: b.minLen, max: b.maxLen, pattern: b.pattern })})`;
      if (rules !== "view" && b.patterns.length > 1) {
        this.usesExtraPatterns = true;
        return {
          type: "string",
          read: `withPatterns(${baseRead}, [${b.patterns.slice(1).map(str).join(", ")}])`,
        };
      }
      return { type: "string", read: baseRead };
    };
    if (field.attr(FIELD_ATTR_DB_COLUMN_TYPE) === DB_COLUMN_TYPE_JSONB) return unknown;

    switch (field.subType) {
      case FIELD_SUBTYPE_OBJECT:
        return this.reference(field, rules) ?? unknown;
      case FIELD_SUBTYPE_MAP: {
        if (rules === "view") return unknown;
        const valueType = field.attr(FIELD_ATTR_VALUE_TYPE);
        const v = this.reference(field, rules) ?? this.scalar(typeof valueType === "string" ? valueType : "");
        return { type: `Record<string, ${v.type}>`, read: `${c}.map(${v.read})` };
      }
      case FIELD_SUBTYPE_INT:
      case FIELD_SUBTYPE_LONG:
      case FIELD_SUBTYPE_CURRENCY:
      case FIELD_SUBTYPE_DOUBLE:
      case FIELD_SUBTYPE_FLOAT:
        return this.scalar(field.subType, rules === "view" ? "" : options({ min: b.numMin, max: b.numMax }));
      case FIELD_SUBTYPE_BOOLEAN:
        return this.scalar(field.subType);
      case FIELD_SUBTYPE_DATE:
        return text(checked ? "date" : undefined);
      case FIELD_SUBTYPE_TIME: {
        // A MySQL TIME column refuses an offset; a value object's member is JSON, which does not.
        const column = this.ctx.dialect === "mysql" && owner.subType !== OBJECT_SUBTYPE_VALUE;
        return text(!checked ? undefined : column ? "timeNoOffset" : "time");
      }
      case FIELD_SUBTYPE_TIMESTAMP:
        if (this.ctx.timestampMode === "date" && owner.subType !== OBJECT_SUBTYPE_VALUE) {
          return { type: "Date", read: `${c}.instantDate()` };
        }
        if (!checked) return text();
        // A wall clock (@localTime) is kept as written; an instant is rewritten to UTC.
        return field.attr(FIELD_ATTR_LOCAL_TIME) === true ? text("timestamp") : { type: "string", read: `${c}.instant()` };
      case FIELD_SUBTYPE_ENUM:
        return this.enumValue(field, owner) ?? text();
      case FIELD_SUBTYPE_URI:
        return text(field.attr(FIELD_ATTR_LENIENT) === true ? undefined : "url");
      case FIELD_SUBTYPE_INET:
        return text(field.attr(FIELD_ATTR_LENIENT) === true ? undefined : "ip");
      case FIELD_SUBTYPE_DURATION:
        return checked ? { type: "string", read: `${c}.duration()` } : text("duration");
      case FIELD_SUBTYPE_UUID:
        return text(checked ? "uuid" : undefined);
      case FIELD_SUBTYPE_DECIMAL: {
        if (!checked) return text();
        const precision = field.attr(FIELD_ATTR_PRECISION);
        const scale = field.attr(FIELD_ATTR_SCALE);
        const args = typeof precision === "number" ? `${precision}, ${typeof scale === "number" ? scale : 0}` : "";
        return { type: "string", read: `${c}.decimal(${args})` };
      }
      default: {
        const format = field.attr(FIELD_ATTR_STRING_FORMAT);
        return text(format === STRING_FORMAT_EMAIL ? "email" : format === STRING_FORMAT_HOSTNAME ? "hostname" : undefined);
      }
    }
  }

  /** A scalar by subtype alone: a number field, or a map's `@valueType`. */
  private scalar(subType: string, bounds = ""): Value {
    const { c } = this;
    switch (subType) {
      case FIELD_SUBTYPE_INT:
      case FIELD_SUBTYPE_LONG:
      case FIELD_SUBTYPE_CURRENCY:
        return { type: "number", read: `${c}.integer(${bounds})` };
      case FIELD_SUBTYPE_DOUBLE:
      case FIELD_SUBTYPE_FLOAT:
        return { type: "number", read: `${c}.number(${bounds})` };
      case FIELD_SUBTYPE_BOOLEAN:
        return { type: "boolean", read: `${c}.boolean()` };
      case FIELD_SUBTYPE_DATE:
      case FIELD_SUBTYPE_TIME:
      case FIELD_SUBTYPE_TIMESTAMP:
        return { type: "string", read: `${c}.text(${options({ format: subType })})` };
      default:
        return { type: "string", read: `${c}.text()` };
    }
  }

  /** The object `field` refers to, imported from its own module; undefined when it names none.
   *  An entity is taken in the shape it is sent in, as its Zod schema takes it; a value object
   *  only inside something that is itself sent. */
  private reference(field: MetaField, rules: Rules): Value | undefined {
    if (typeof field.attr(FIELD_ATTR_OBJECT_REF) !== "string") return undefined;
    const target = this.ctx.resolveValueObject(field);
    if (target === undefined || !isMetaObject(target)) return undefined;
    if (isProvidedValueObject(target)) {
      const from = providedValueObjectImportSpecifier(this.ctx, target, effectivePackage(this.obj));
      const local = this.ctx.resolveValueObjectName(field);
      const type = this.w.useType(target.name, from, local);
      const mode: "write" | "document" = rules === "write" ? "write" : "document";
      const readerName = mode === "write" ? `read${local}Write` : `read${local}`;
      const cacheKey = `${target.resolutionKey()}\0${mode}`;
      if (!this.providedReaders.has(cacheKey)) {
        this.providedReaders.set(cacheKey, { name: readerName, type, obj: target, mode });
      }
      return { type, read: readerName };
    }
    const sent = (name: string): string => target.subType === OBJECT_SUBTYPE_VALUE && rules !== "write" ? name : `${name}Create`;
    if (target === this.obj) return { type: sent(target.name), read: `read${sent(target.name)}` };
    const from = this.specifier(plainContractPath(this.ctx.outputLayout, target));
    const local = sent(this.ctx.resolveValueObjectName(field));
    return {
      type: this.w.useType(sent(target.name), from, local),
      read: this.w.use(`read${sent(target.name)}`, from, `read${local}`),
    };
  }

  private emitProvidedReaders(): void {
    const emitted = new Set<string>();
    const { w, c } = this;
    while (true) {
      const next = [...this.providedReaders.entries()].find(([k]) => !emitted.has(k));
      if (next === undefined) break;
      const [cacheKey, { name, type, obj: target, mode }] = next;
      emitted.add(cacheKey);
      const members: Member[] = mode === "write"
        ? insertSchemaFields(target).map((s) => {
            const f = flatSurfaceFields(target).find((x) => x.name === s.name)!;
            return this.member(f, s.autoSet ? this.stamp() : this.value(f, "write", target), s.optional, false);
          })
        : flatSurfaceFields(target).map((f) => {
            const v = this.value(f, "document", target);
            if (isRequired(f)) return this.member(f, v, false);
            const { nullMembers } = wireFormatOf(target);
            return this.member(f, v, nullMembers !== WIRE_NULL_MEMBERS_EMIT, nullMembers !== WIRE_NULL_MEMBERS_OMIT);
          });
      w.blank();
      w.block(`const ${name}Members: Record<string, ${c}.Read<unknown>> = {`, () => {
        for (const m of members) w.line(`${key(m.field.effectiveJsonName)}: ${m.read},`);
      }, "};");
      const refinement = crossFieldRefinement(target);
      w.blank();
      w.block(`function ${name}(value: unknown, path: ${c}.Path, problems: ${c}.Problem[]): ${type} {`, () => {
        if (refinement.rules.length === 0) {
          w.line(`return ${c}.object<${type}>(value, path, problems, ${name}Members as ${c}.Members<${type}>);`);
          return;
        }
        w.line(`const result = ${c}.object<${type}>(value, path, problems, ${name}Members as ${c}.Members<${type}>);`);
        w.line("if (result === undefined) return result;");
        w.line("const row = result as unknown as Record<string, unknown>;");
        w.line(`const ctx = ${c}.issues(path, problems);`);
        writeRefinementBody(w, refinement);
        w.line("return result;");
      });
    }
  }

  private enumValue(field: MetaField, owner: MetaObject = this.obj): Value | undefined {
    const values = enumValues(field);
    if (values === undefined) return undefined;
    const { c } = this;
    const list = `[${values.map(str).join(", ")}]`;
    const shared = sharedEnumForField(field);
    if (shared !== undefined) {
      if (shared.provided) {
        const type = this.w.useType(
          shared.name,
          providedEnumImportSpecifier(this.ctx, shared.name, shared.package),
        );
        return { type, read: `${c}.oneOf<${type}>(${list})` };
      }
      const from = this.specifier(PLAIN_CONTRACT_ENUMS_FILE);
      const type = this.w.useType(shared.name, from);
      return { type, read: `${c}.oneOf(${this.w.use(sharedEnumZodConstName(shared.name), from)})` };
    }
    if (owner !== this.obj) {
      return { type: enumUnionString(values), read: `${c}.oneOf(${list})` };
    }
    const type = enumUnionAliasName(this.obj.name, field);
    const declared = this.enums.get(type);
    // Two members may share an alias (both extend one field) and still list different members.
    if (declared !== undefined && declared.join("\0") !== values.join("\0")) {
      return { type: enumUnionString(values), read: `${c}.oneOf(${list})` };
    }
    this.enums.set(type, values);
    return { type, read: `${c}.oneOf(${sharedEnumZodConstName(type)})` };
  }

  /** One shape: its interface, its reader and its parser. */
  private shape(name: string, members: readonly Member[], crossField: boolean, doc: string | undefined): void {
    const { w, c, obj } = this;
    w.blank();
    if (doc === undefined) writeDocsFor(w, obj);
    else w.doc(doc);
    w.block(`export interface ${name} {`, () => {
      for (const m of members) {
        writeDocsFor(w, m.field);
        w.line(`${key(m.field.effectiveJsonName)}${m.optional ? "?" : ""}: ${m.type};`);
      }
    });
    w.blank();
    w.block(`const ${name}Members: ${c}.Members<${name}> = {`, () => {
      for (const m of members) w.line(`${key(m.field.effectiveJsonName)}: ${m.read},`);
    }, "};");
    const refinement = crossField ? crossFieldRefinement(obj) : undefined;
    this.reader(name, () => {
      if (refinement === undefined || refinement.rules.length === 0) {
        w.line(`return ${c}.object(value, path, problems, ${name}Members);`);
        return;
      }
      w.line(`const result = ${c}.object(value, path, problems, ${name}Members);`);
      // As in Zod, the rules between members are asked once every member is itself valid.
      w.line("if (result === undefined) return result;");
      w.line(`const row = result as unknown as Record<string, unknown>;`);
      w.line(`const ctx = ${c}.issues(path, problems);`);
      writeRefinementBody(w, refinement);
      w.line("return result;");
    });
  }

  /** A discriminator base: one of its subtypes, told apart by the discriminator. */
  private union(name: string, subtypes: readonly MetaObject[], shapeOf: (s: MetaObject) => string): void {
    const { w, c } = this;
    const from = (s: MetaObject): string => this.specifier(plainContractPath(this.ctx.outputLayout, s));
    const cases = subtypes.map((s) => [
      tphDiscriminatorPin(s)!,
      w.useType(shapeOf(s), from(s)),
      w.use(`read${shapeOf(s)}`, from(s)),
    ] as const);
    w.blank();
    if (name === this.obj.name) writeDocsFor(w, this.obj);
    w.line(`export type ${name} = ${cases.map(([, type]) => type).join(" | ")};`);
    this.reader(name, () => {
      const discModelName = cases[0]![0].fieldName;
      const discWire = flatSurfaceFields(this.obj).find((f) => f.name === discModelName)?.effectiveJsonName ?? discModelName;
      w.block(`return ${c}.union<${name}>(value, path, problems, ${str(discWire)}, {`, () => {
        for (const [pin, , read] of cases) w.line(`${key(pin.value)}: ${read},`);
      }, "});");
    });
  }

  private reader(name: string, body: () => void): void {
    const { w, c } = this;
    w.blank().doc(`Read ${/^[AEIOU]/.test(name) ? "an" : "a"} ${name} found at \`path\`, adding what is wrong with it to \`problems\`.`);
    w.block(`export function read${name}(value: unknown, path: ${c}.Path, problems: ${c}.Problem[]): ${name} {`, body);
    w.blank().doc(`Check \`input\` against the rules ${this.obj.name} declares, listing every problem with its path.`);
    w.block(`export function parse${name}(input: unknown): ${c}.Parsed<${name}> {`, () => w.line(`return ${c}.parse(read${name}, input);`));
  }
}

/** An enum's member list and its type. */
function writeEnum(w: TsWriter, name: string, values: readonly string[]): void {
  const list = sharedEnumZodConstName(name);
  w.blank().line(`export const ${list} = [${values.map(str).join(", ")}] as const;`);
  w.line(`export type ${name} = (typeof ${list})[number];`);
}

/** The text of `<Name>.plain.ts`. */
export function renderPlainContract(obj: MetaObject, ctx: RenderContext): string {
  return new PlainContractModule(obj, ctx).render();
}

/** The text of `enums.plain.ts`: the shared enums, each a member list and a type. */
export function renderPlainEnums(enums: readonly SharedEnum[]): string {
  const w = new TsWriter();
  w.header(
    `// ${GENERATED_HEADER} — ${GENERATED_EDIT_NOTE}`,
    "// The enums more than one object shares — plain contracts, no run-time dependency",
  );
  for (const e of enums) writeEnum(w, e.name, e.values);
  return w.toString();
}

/** The text of `plain-contracts.ts`: the readers every plain contract is built from. */
export function renderPlainContractReaders(): string {
  const w = new TsWriter();
  w.header(
    `// ${GENERATED_HEADER} — ${GENERATED_EDIT_NOTE}`,
    "// The readers the plain contracts are built from. This module imports nothing.",
  );
  w.text(`
    /** Where a value is: the member names and array indexes that lead to it. */
    export type Path = readonly (string | number)[];

    /** One thing wrong with the input. */
    export interface Problem {
      readonly path: Path;
      readonly message: string;
    }

    /** What a parser returns: the value, or every problem found. */
    export type Parsed<T> =
      | { readonly ok: true; readonly value: T }
      | { readonly ok: false; readonly problems: readonly Problem[] };

    /** Checks one value. What it returns counts only when it added no problem. */
    export type Read<T> = (value: unknown, path: Path, problems: Problem[]) => T;

    /** A reader for each member of T; one that may be left out takes undefined. */
    export type Members<T> = {
      readonly [K in keyof T]-?: Read<object extends Pick<T, K> ? T[K] | undefined : T[K]>;
    };

    interface Bounds {
      readonly min?: number;
      readonly max?: number;
    }

    /** Run \`read\` over a whole input. */
    export function parse<T>(read: Read<T>, input: unknown): Parsed<T> {
      const problems: Problem[] = [];
      const value = read(input, [], problems);
      return problems.length === 0 ? { ok: true, value } : { ok: false, problems };
    }

    function kindOf(value: unknown): string {
      return value === null ? "null" : Array.isArray(value) ? "an array" : typeof value;
    }

    function refuse(value: unknown, path: Path, problems: Problem[], expected: string): never {
      const message = value === undefined ? \`is required (\${expected})\` : \`must be \${expected}, not \${kindOf(value)}\`;
      problems.push({ path, message });
      return undefined as never;
    }

    function isRecord(value: unknown): value is Record<string, unknown> {
      return typeof value === "object" && value !== null && !Array.isArray(value);
    }

    /** Read the declared members of an object; the others are ignored. Undefined when one is wrong. */
    export function object<T>(value: unknown, path: Path, problems: Problem[], members: Members<T>): T {
      if (!isRecord(value)) {
        return refuse(value, path, problems, "an object");
      }
      const before = problems.length;
      const out: Record<string, unknown> = {};
      for (const [name, read] of Object.entries(members) as [string, Read<unknown>][]) {
        const member = read(value[name], [...path, name], problems);
        if (member !== undefined) {
          out[name] = member;
        }
      }
      return (problems.length === before ? out : undefined) as T;
    }

    /** Read one of several objects, told apart by the member \`on\`. */
    export function union<T>(
      value: unknown,
      path: Path,
      problems: Problem[],
      on: string,
      cases: Readonly<Record<string, Read<T>>>,
    ): T {
      if (!isRecord(value)) {
        return refuse(value, path, problems, "an object");
      }
      const tag = value[on];
      const read = typeof tag === "string" && Object.prototype.hasOwnProperty.call(cases, tag) ? cases[tag] : undefined;
      if (read === undefined) {
        problems.push({ path: [...path, on], message: \`must be one of \${Object.keys(cases).join(", ")}\` });
        return undefined as T;
      }
      return read(value, path, problems);
    }

    /** Where a rule between members reports; each path starts at the object the rule belongs to. */
    export function issues(at: Path, problems: Problem[]): { addIssue(issue: { code: string; path?: Path; message: string }): void } {
      return {
        addIssue: ({ path = [], message }) => {
          problems.push({ path: [...at, ...path], message });
        },
      };
    }

    /** The member may be left out. */
    export function optional<T>(read: Read<T>): Read<T | undefined> {
      return (value, path, problems) => (value === undefined ? undefined : read(value, path, problems));
    }

    /** The value may be null. */
    export function nullable<T>(read: Read<T>): Read<T | null> {
      return (value, path, problems) => (value === null ? null : read(value, path, problems));
    }

    /** Any value at all. */
    export function unknown(): Read<unknown> {
      return (value) => value;
    }

    export function literal<const T extends string>(only: T): Read<T> {
      return oneOf([only]);
    }

    export function oneOf<const T extends string>(values: readonly T[]): Read<T> {
      return (value, path, problems) => {
        if (typeof value !== "string") {
          return refuse(value, path, problems, "a string");
        }
        if (!(values as readonly string[]).includes(value)) {
          problems.push({ path, message: \`must be one of \${values.join(", ")}\` });
        }
        return value as T;
      };
    }

    export function boolean(): Read<boolean> {
      return (value, path, problems) => (typeof value === "boolean" ? value : refuse(value, path, problems, "true or false"));
    }

    function within({ min, max }: Bounds, size: number, path: Path, problems: Problem[], unit: string): void {
      if (min !== undefined && size < min) {
        problems.push({ path, message: \`must be at least \${min}\${unit}\` });
      }
      if (max !== undefined && size > max) {
        problems.push({ path, message: \`must be at most \${max}\${unit}\` });
      }
    }

    export function number(bounds: Bounds = {}): Read<number> {
      return (value, path, problems) => {
        if (typeof value !== "number" || !Number.isFinite(value)) {
          return refuse(value, path, problems, "a number");
        }
        within(bounds, value, path, problems, "");
        return value;
      };
    }

    export function integer(bounds: Bounds = {}): Read<number> {
      const read = number(bounds);
      return (value, path, problems) => {
        if (typeof value === "number" && Number.isFinite(value) && !Number.isInteger(value)) {
          problems.push({ path, message: "must be a whole number" });
        }
        return read(value, path, problems);
      };
    }

    export function list<T>(read: Read<T>, bounds: Bounds = {}): Read<T[]> {
      return (value, path, problems) => {
        if (!Array.isArray(value)) {
          return refuse(value, path, problems, "an array");
        }
        within(bounds, value.length, path, problems, " items long");
        return Array.from(value as unknown[], (item, i) => read(item, [...path, i], problems));
      };
    }

    /** An object whose keys are data and whose values share one shape. */
    export function map<T>(read: Read<T>): Read<Record<string, T>> {
      return (value, path, problems) => {
        if (!isRecord(value)) {
          return refuse(value, path, problems, "an object");
        }
        const out: Record<string, T> = {};
        for (const [name, item] of Object.entries(value)) {
          if (name !== "__proto__") {
            out[name] = read(item, [...path, name], problems);
          }
        }
        return out;
      };
    }

    // Reached through globalThis, so the module compiles without the DOM or Node type libraries.
    const { URL: ParsedUrl } = globalThis as unknown as { URL: new (text: string) => unknown };

    function isUrl(text: string): boolean {
      try {
        return new ParsedUrl(text) !== undefined;
      } catch {
        return false;
      }
    }
  `);
  w.blank();
  // One line per format: its test, then how a problem names it.
  w.block("const FORMATS = {", () => {
    const format = (name: string, test: string, called: string) => w.line(`${name}: [(t: string): boolean => ${test}, ${str(called)}],`);
    const matches = (literal: string): string => `${literal}.test(t)`;
    format("email", matches(EMAIL_REGEX_LITERAL), "an email address");
    format("hostname", matches(HOSTNAME_REGEX_LITERAL), "a host name");
    format("url", "isUrl(t)", "a URL");
    format("ip", `${matches(IPV4_REGEX_LITERAL)} || ${matches(IPV6_REGEX_LITERAL)}`, "an IP address");
    format("uuid", matches(UUID_REGEX_LITERAL), "a UUID");
    format("date", matches(DATE_REGEX_LITERAL), "a date (YYYY-MM-DD)");
    format("time", matches(TIME_REGEX_LITERAL), "a time (HH:MM:SS)");
    format("timeNoOffset", matches(TIME_NO_OFFSET_REGEX_LITERAL), "a time (HH:MM:SS) with no offset");
    format("timestamp", matches(TIMESTAMP_REGEX_LITERAL), "a timestamp (YYYY-MM-DDTHH:MM:SS)");
    format("duration", matches(DURATION_REGEX_LITERAL), "a duration (such as PT1H30M)");
  }, "} as const;");
  w.blank();
  w.text(`
    export interface TextRules extends Bounds {
      readonly format?: keyof typeof FORMATS;
      /** A regular expression the whole text matches. */
      readonly pattern?: string;
    }

    export function text(rules: TextRules = {}): Read<string> {
      const pattern = rules.pattern === undefined ? undefined : new RegExp(rules.pattern);
      return (value, path, problems) => {
        if (typeof value !== "string") {
          return refuse(value, path, problems, "a string");
        }
        if (rules.format !== undefined) {
          const [test, called] = FORMATS[rules.format];
          if (!test(value)) {
            problems.push({ path, message: \`must be \${called}\` });
          }
        }
        within(rules, value.length, path, problems, " characters long");
        if (pattern !== undefined && !pattern.test(value)) {
          problems.push({ path, message: \`must match \${rules.pattern}\` });
        }
        return value;
      };
    }

    /** Text in \`format\`, rewritten once it is known to be valid. */
    function rewritten(format: keyof typeof FORMATS, rewrite: (text: string) => string): Read<string> {
      const read = text({ format });
      return (value, path, problems) => {
        const before = problems.length;
        const valid = read(value, path, problems);
        return problems.length === before ? rewrite(valid) : valid;
      };
    }

    /** A point in time, rewritten to UTC. */
    export function instant(): Read<string> {
      return rewritten("timestamp", ${UTC_TIMESTAMP_HELPER});
    }

    /** A length of time, rewritten to its canonical form. */
    export function duration(): Read<string> {
      return rewritten("duration", ${DURATION_WRITE_HELPER});
    }

    /** A point in time as a Date, from a Date or anything the Date constructor takes. */
    export function instantDate(): Read<Date> {
      return (value, path, problems) => {
        const date = new Date(value as string);
        return Number.isNaN(date.getTime()) ? refuse(value, path, problems, "a date") : date;
      };
    }

    /** A decimal as text or a number, rewritten to its canonical text. */
    export function decimal(precision?: number, scale = 0): Read<string> {
      return (value, path, problems) =>
        typeof value === "string" || typeof value === "number"
          ? ${DECIMAL_WRITE_HELPER}(value, issues(path, problems), precision, scale)
          : refuse(value, path, problems, "a decimal");
    }
  `);
  w.blank();
  writeDecimalWriteHelper(w, { ctxType: "{ addIssue(issue: { code: string; message: string }): void }", refused: str("") });
  w.blank();
  writeUtcTimestampHelper(w);
  w.blank();
  writeDurationWriteHelper(w);
  return w.toString();
}

/** The address check of Zod's own `.email()`, which the Zod contracts call. */
const EMAIL_REGEX_LITERAL =
  "/^(?!\\.)(?!.*\\.\\.)([A-Za-z0-9_'+\\-\\.]*)[A-Za-z0-9_+-]@([A-Za-z0-9][A-Za-z0-9\\-]*\\.)+[A-Za-z]{2,}$/";
