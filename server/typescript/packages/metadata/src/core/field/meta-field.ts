// MetaField — concrete node class for type=field nodes.
//
// Extends MetaData directly: no model wrapper, no metaOf() indirection.
// Children are already concrete typed nodes; accessors filter by type constant.

import { MetaData, type AttrValue } from "../../shared/meta-data.js";
import {
  type DataType,
  type DataTypeAware,
  DATA_TYPE_STRING,
  DATA_TYPE_INT,
  DATA_TYPE_LONG,
  DATA_TYPE_DOUBLE,
  DATA_TYPE_BOOLEAN,
  DATA_TYPE_DATE,
  DATA_TYPE_OBJECT,
} from "../../data-type.js";
import { convertToDataType } from "../../data-converter.js";
import { TYPE_VALIDATOR, TYPE_VIEW, TYPE_ORIGIN, SUBTYPE_BASE } from "../../shared/base-types.js";
import {
  FIELD_SUBTYPE_STRING,
  FIELD_SUBTYPE_INT,
  FIELD_SUBTYPE_LONG,
  FIELD_SUBTYPE_CURRENCY,
  FIELD_SUBTYPE_DOUBLE,
  FIELD_SUBTYPE_FLOAT,
  FIELD_SUBTYPE_DECIMAL,
  FIELD_SUBTYPE_BOOLEAN,
  FIELD_SUBTYPE_DATE,
  FIELD_SUBTYPE_TIME,
  FIELD_SUBTYPE_TIMESTAMP,
  FIELD_SUBTYPE_OBJECT,
  FIELD_SUBTYPE_ENUM,
  FIELD_SUBTYPE_UUID,
  FIELD_SUBTYPE_URI,
  FIELD_SUBTYPE_INET,
  FIELD_SUBTYPE_DURATION,
  FIELD_ATTR_REQUIRED,
  FIELD_ATTR_UNIQUE,
  FIELD_ATTR_SECRET,
  FIELD_ATTR_JSON_NAME,
  FIELD_ATTR_DEFAULT,
  FIELD_ATTR_MAX_LENGTH,
  FIELD_ATTR_PRECISION,
  FIELD_ATTR_SCALE,
  FIELD_ATTR_OBJECT_REF,
  FIELD_ATTR_FILTERABLE,
  FIELD_ATTR_SORTABLE,
} from "./field-constants.js";
import { FIELD_ATTR_COLUMN } from "../../persistence/db/db-constants.js";
import { VALIDATOR_SUBTYPE_REQUIRED } from "../validator/validator-constants.js";
import type { MetaValidator } from "../validator/meta-validator.js";
import type { MetaView } from "../../presentation/view/meta-view.js";
import { ValueObject } from "../object/value-object.js";

/** Field subtype → DataType. Co-located with the class — a provider adding a
 *  field subtype supplies its own dataType the same way. */
const FIELD_DATA_TYPE: Readonly<Record<string, DataType>> = {
  [SUBTYPE_BASE]: DATA_TYPE_STRING,
  [FIELD_SUBTYPE_STRING]: DATA_TYPE_STRING,
  // field.uuid binds to TS `string` (no native UUID type) — DATA_TYPE_STRING.
  [FIELD_SUBTYPE_UUID]: DATA_TYPE_STRING,
  // ADR-0036/0037 Wave 3: field.uri / field.inet bind to TS `string` (no native
  // URI/IP type in TS). Other ports bind to their native URI/IP type.
  [FIELD_SUBTYPE_URI]: DATA_TYPE_STRING,
  [FIELD_SUBTYPE_INET]: DATA_TYPE_STRING,
  // field.duration binds to TS `string` (an ISO-8601 duration); other ports bind
  // to their native duration type.
  [FIELD_SUBTYPE_DURATION]: DATA_TYPE_STRING,
  [FIELD_SUBTYPE_INT]: DATA_TYPE_INT,
  [FIELD_SUBTYPE_LONG]: DATA_TYPE_LONG,
  [FIELD_SUBTYPE_CURRENCY]: DATA_TYPE_LONG,
  [FIELD_SUBTYPE_ENUM]: DATA_TYPE_STRING,
  [FIELD_SUBTYPE_DOUBLE]: DATA_TYPE_DOUBLE,
  [FIELD_SUBTYPE_FLOAT]: DATA_TYPE_DOUBLE,
  // field.decimal is precision-exact: the native TS binding is `string` (Drizzle
  // pg `numeric` infers as `string`; SP-H/ADR-0019), the DB column is numeric(p,s),
  // and the wire form is a STRING. Classifying it DATA_TYPE_DOUBLE would route
  // @default/coerce through toDouble() and silently round an exact decimal
  // (e.g. "12345678901234.5678"). DATA_TYPE_STRING keeps it lossless end-to-end.
  [FIELD_SUBTYPE_DECIMAL]: DATA_TYPE_STRING,
  [FIELD_SUBTYPE_BOOLEAN]: DATA_TYPE_BOOLEAN,
  [FIELD_SUBTYPE_DATE]: DATA_TYPE_DATE,
  [FIELD_SUBTYPE_TIME]: DATA_TYPE_DATE,
  [FIELD_SUBTYPE_TIMESTAMP]: DATA_TYPE_DATE,
  [FIELD_SUBTYPE_OBJECT]: DATA_TYPE_OBJECT,
};

export class MetaField extends MetaData implements DataTypeAware {
  /**
   * True only on the column a report's read model adds for the row's tenant (ADR-0072): the
   * generated route filters on it and leaves it out of the response, the filters and the sorts.
   * Never set on a declared field, so it is no vocabulary and is not serialized.
   */
  hiddenFromResponse = false;

  /** The coarse value-type classification for this field's subtype. */
  get dataType(): DataType {
    return FIELD_DATA_TYPE[this.subType] ?? this._dataType ?? DATA_TYPE_STRING;
  }

  /** Coerce a raw value toward this field's DataType (Java DataConverter parity). */
  coerce(raw: unknown): AttrValue {
    return convertToDataType(this.dataType, raw);
  }

  /** The target object name for an object-typed field (the `@objectRef` attr).
   *  ADR-0039: resolving — a concrete field.object may inherit @objectRef via extends. */
  get objectRef(): string | undefined {
    const v = this.attr(FIELD_ATTR_OBJECT_REF);
    return typeof v === "string" ? v : undefined;
  }

  /** Physical column name override (`@column` attr).
   *  ADR-0039: resolving — inheritable via extends. */
  get column(): string | undefined {
    const v = this.attr(FIELD_ATTR_COLUMN);
    return typeof v === "string" ? v : undefined;
  }

  /** ADR-0039: resolving — a concrete field may inherit @default from an abstract base. */
  get default(): unknown {
    return this.attr(FIELD_ATTR_DEFAULT);
  }

  /**
   * The default value for this field, converted to the field's own DataType.
   *
   * Java parity: MetaField.getDefaultValue() — reads the raw @default attr and
   * converts it via DataConverter.toTypeSafe(getDataType(), raw). This ensures
   * that even if the raw value was stored as a string (e.g. "@default": "false"
   * in YAML or string-keyed JSON), the returned value is the correctly-typed
   * boolean/number/string for this field's subtype.
   *
   * Returns undefined when @default is not set on this field.
   * Result is cached after freeze (same pattern as validators()/views()).
   */
  defaultValue(): AttrValue | undefined {
    return this.cached("defaultValue", () => {
      // ADR-0039: resolving — inherit @default from an abstract base via extends.
      const raw = this.attr(FIELD_ATTR_DEFAULT);
      if (raw === undefined) return undefined;
      return this.coerce(raw);
    });
  }

  /** ADR-0039: resolving — a concrete field inherits @maxLength from an abstract base. */
  get maxLength(): number | undefined {
    const v = this.attr(FIELD_ATTR_MAX_LENGTH);
    return typeof v === "number" ? v : undefined;
  }

  /** ADR-0039: resolving — inheritable via extends (abstract decimal base). */
  get precision(): number | undefined {
    const v = this.attr(FIELD_ATTR_PRECISION);
    return typeof v === "number" ? v : undefined;
  }

  /** ADR-0039: resolving — inheritable via extends (abstract decimal base). */
  get scale(): number | undefined {
    const v = this.attr(FIELD_ATTR_SCALE);
    return typeof v === "number" ? v : undefined;
  }

  /** True if `@unique: true` is the effective value on the field (column-level unique).
   *  ADR-0039: resolving — inheritable via extends. */
  get unique(): boolean {
    return this.attr(FIELD_ATTR_UNIQUE) === true;
  }

  /** True if `@secret: true` is the effective value on the field (credential / secret).
   *  ADR-0039: resolving — inheritable via extends. */
  get secret(): boolean {
    return this.attr(FIELD_ATTR_SECRET) === true;
  }

  /** Explicit JSON property name override (`@jsonName` attr, ADR-0079), or undefined when absent.
   *  ADR-0039: resolving — inheritable via extends. */
  get jsonName(): string | undefined {
    const v = this.attr(FIELD_ATTR_JSON_NAME);
    return typeof v === "string" && v.length > 0 ? v : undefined;
  }

  /** Effective JSON property name (`@jsonName` if declared or inherited, else `this.name`, ADR-0079).
   *  ADR-0039: resolving — inheritable via extends. */
  get effectiveJsonName(): string {
    return this.jsonName ?? this.name;
  }

  /**
   * True if the field is required (NOT NULL).
   *
   * Checks both `@required: true` attr and `validator.required` children —
   * matches the codegen-ts isRequired() semantics.
   * ADR-0039: resolving — both the @required attr and the validator set are the
   * effective (own + inherited) forms.
   */
  get isRequired(): boolean {
    if (this.attr(FIELD_ATTR_REQUIRED) === true) return true;
    return this.validators().some((v) => v.subType === VALIDATOR_SUBTYPE_REQUIRED);
  }

  /** All effective validators (own + inherited via extends). Java parity: MetaField.getValidators() / getChildren(MetaValidator.class, true). */
  validators(): MetaValidator[] {
    return this.cached("validators", () =>
      this.children().filter((c): c is MetaValidator => c.type === TYPE_VALIDATOR),
    );
  }

  /** Own validators only — excludes validators inherited via extends. Java parity: getChildren(Class, false). */
  ownValidators(): MetaValidator[] {
    return this.cached("ownValidators", () =>
      // ADR-0039: own-accessor definition — the deliberate own-only API twin of validators().
      this.ownChildren().filter((c): c is MetaValidator => c.type === TYPE_VALIDATOR),
    );
  }

  /** All effective views (own + inherited via extends). Java parity: MetaField.getViews() / getChildren(MetaView.class, true). */
  views(): MetaView[] {
    return this.cached("views", () =>
      this.children().filter((c): c is MetaView => c.type === TYPE_VIEW),
    );
  }

  /** Own views only — excludes views inherited via extends. */
  ownViews(): MetaView[] {
    return this.cached("ownViews", () =>
      // ADR-0039: own-accessor definition — the deliberate own-only API twin of views().
      this.ownChildren().filter((c): c is MetaView => c.type === TYPE_VIEW),
    );
  }

  /**
   * True when this field carries an `origin.*` child (passthrough / aggregate /
   * computed / first): its value is DERIVED from other data, not stored in the
   * object's own writable table. A derived field is read-only wherever it lives
   * (ADR-0028) — excluded from the write-table DDL, the ORM table def, and the
   * Insert/Update codecs; it exists only on the read (view) side. `origin.*` never
   * inherits (ADR-0029), so the check is own-only (category 4). */
  isDerived(): boolean {
    // ADR-0039 own (category 4): origin.* never inherits (ADR-0029) — own by policy.
    return this.ownChildren().some((c) => c.type === TYPE_ORIGIN);
  }

  /** The typed supertype field if `extends:` resolved, else undefined. */
  resolveSuper(): MetaField | undefined {
    return this.superData as MetaField | undefined;
  }

  /**
   * Array fields do not inherit `@filterable` or `@sortable` from an extended field:
   * a list column has no scalar filter-operator band or ordering, so only flags written
   * on the list itself take effect.
   */
  protected override inheritsAttr(name: string): boolean {
    if (
      (name === FIELD_ATTR_FILTERABLE || name === FIELD_ATTR_SORTABLE) &&
      this.resolvedIsArray()
    ) {
      return false;
    }
    return true;
  }

  // ---------------------------------------------------------------------------
  // Runtime value access (Java parity: MetaField.getObject / setObject by name).
  //
  // Minimal backing-object SPI: dispatch on the backing object's shape — a
  // ValueObject uses its map, any other object uses typed property access.
  // Nested OBJECT fields and arrays are driven by the CONSUMER (resolve the
  // child MetaObject via objectRef, newInstance, recurse); these methods read
  // and write whatever value (scalar, nested object, or array) the caller
  // supplies. No coercion here — coerce() is available separately.
  // ---------------------------------------------------------------------------

  /**
   * Read this field's value from a backing object. `name` defaults to the
   * field's own `name`; pass an override only to read a differently-keyed slot.
   */
  getValue(obj: object, name: string = this.name): unknown {
    if (obj instanceof ValueObject) {
      return obj.get(name);
    }
    // Typed property access — the unavoidable dynamic-property bridge.
    return (obj as Record<string, unknown>)[name];
  }

  /**
   * Write `value` into a backing object under `name` (defaults to this field's
   * own `name`). ValueObject → map set; any other object → typed property set.
   */
  setValue(obj: object, value: unknown, name: string = this.name): void {
    if (obj instanceof ValueObject) {
      obj.set(name, value);
      return;
    }
    (obj as Record<string, unknown>)[name] = value;
  }
}
