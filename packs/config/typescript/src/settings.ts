/**
 * What the model says about settings, read once for every generator in the pack.
 *
 * Accessors are the resolving ones (`attr`, `fields`, `children`; ADR-0039), so a setting
 * inherited through `extends` is read like one declared in place. Problems a loader cannot
 * see (a name collision across groups, a secret with a default) are collected and thrown
 * together, each naming the node, so one `meta gen` lists them all.
 */
import { isIP } from "node:net";
import {
  DOC_ATTR_DESCRIPTION,
  FIELD_ATTR_DEFAULT,
  TYPE_OBJECT,
  TYPE_VALIDATOR,
  isMetaObject,
  lookupReference,
  parseDurationLiteral,
  toSnakeCase,
  type AttrValue,
  type MetaData,
  type MetaField,
  type MetaObject,
  type ReferenceFacet,
} from "@metaobjectsdev/metadata";
import {
  APP_ATTR_SETTINGS,
  ENV_NAME_PATTERN,
  FIELD_ATTR_ENV_NAME,
  FIELD_ATTR_PHASE,
  FIELD_ATTR_SECRET,
  OBJECT_SUBTYPE_SETTINGS,
  PHASE_BUILD,
  PHASE_RUNTIME,
  type Phase,
} from "./constants.js";
import { CONFIG_DEFINITION } from "./config-definition.embedded.js";

const SETTINGS_FIELD_SUBTYPES: readonly string[] = (() => {
  const rule = CONFIG_DEFINITION.types
    .find((t) => t.type === TYPE_OBJECT && t.subType === OBJECT_SUBTYPE_SETTINGS)
    ?.children.find((c) => c.type === "field");
  return typeof rule?.subType === "string" ? [rule.subType] : (rule?.subType ?? []);
})();

const APP_SETTINGS_FACET: ReferenceFacet = {
  targetType: TYPE_OBJECT,
  targetSubTypes: [OBJECT_SUBTYPE_SETTINGS],
};

export interface Setting {
  /** The environment variable: `@envName`, else `<GROUP>_<FIELD>` in upper snake case. */
  readonly envName: string;
  /** `<group resolution key>.<field>`, the setting's name in the model. */
  readonly setting: string;
  /** The field subtype: string, int, boolean, ... */
  readonly type: string;
  readonly required: boolean;
  readonly secret: boolean;
  readonly phase: Phase;
  /** The `@default`, as the text an environment variable would hold. Never set on a secret. */
  readonly default?: string;
  readonly description?: string;
}

/** One setting attached to an application via `app @settings`, carrying its group and field nodes. */
export interface AppSetting extends Setting {
  readonly group: MetaObject;
  readonly field: MetaField;
}

export interface SettingsGroup {
  readonly name: string;
  readonly key: string;
  readonly description?: string;
  readonly settings: readonly Setting[];
}

/** Thrown with every problem found, one per line, each naming its node. */
export class ConfigModelError extends Error {
  constructor(readonly problems: readonly string[]) {
    super(`config pack: ${problems.length} problem(s) in the model:\n${problems.map((p) => `  - ${p}`).join("\n")}`);
    this.name = "ConfigModelError";
  }
}

export function isSettings(o: MetaData): boolean {
  return o.typeId.type === TYPE_OBJECT && o.typeId.subType === OBJECT_SUBTYPE_SETTINGS;
}

function text(v: AttrValue | undefined): string | undefined {
  return typeof v === "string" ? v : undefined;
}

/** An attribute or setting value as the text an environment variable holds. */
export function settingEnvText(v: AttrValue): string {
  return typeof v === "string" || typeof v === "number" || typeof v === "boolean" ? String(v) : JSON.stringify(v);
}

/** `Database` + `poolSize` → `DATABASE_POOL_SIZE`. */
export function deriveEnvName(group: string, field: string): string {
  return `${toSnakeCase(group)}_${toSnakeCase(field)}`.toUpperCase();
}

/**
 * The one rule deciding a setting's environment variable name across every pack:
 * the field's `@envName` when declared, else `<GROUP>_<FIELD>` in upper snake case.
 */
export function settingEnvName(group: MetaData, field: MetaData): string {
  return text(field.attr(FIELD_ATTR_ENV_NAME)) ?? deriveEnvName(group.name, field.name);
}

/**
 * The concrete `object.settings` groups `app` names via `@settings`, in declared order,
 * deduplicated. Uses the loader's resolving lookup so inherited `@settings` and package-relative
 * names resolve the same way as at load time.
 */
export function appSettingsGroups(app: MetaData): MetaObject[] {
  const raw = app.attr(APP_ATTR_SETTINGS);
  const refs =
    typeof raw === "string"
      ? raw === ""
        ? []
        : [raw]
      : Array.isArray(raw)
        ? raw.filter((v): v is string => typeof v === "string" && v !== "")
        : [];
  const out: MetaObject[] = [];
  for (const ref of refs) {
    const target = lookupReference(app, APP_ATTR_SETTINGS, ref, APP_SETTINGS_FACET).path?.at(-1);
    if (target !== undefined && isMetaObject(target) && isSettings(target) && !target.isAbstract && !out.includes(target)) {
      out.push(target);
    }
  }
  return out;
}

/**
 * Every setting of every group `app` names via `@settings`, in group then field order,
 * using the single {@link settingEnvName} rule.
 */
export function readAppSettings(app: MetaData): AppSetting[] {
  const out: AppSetting[] = [];
  for (const group of appSettingsGroups(app)) {
    const key = group.resolutionKey();
    for (const f of group.fields()) {
      const secret = f.attr(FIELD_ATTR_SECRET) === true;
      const def = f.attr(FIELD_ATTR_DEFAULT);
      const description = text(f.attr(DOC_ATTR_DESCRIPTION));
      out.push({
        envName: settingEnvName(group, f),
        setting: `${key}.${f.name}`,
        group,
        field: f,
        type: f.typeId.subType,
        required: f.isRequired,
        secret,
        phase: f.attr(FIELD_ATTR_PHASE) === PHASE_BUILD ? PHASE_BUILD : PHASE_RUNTIME,
        ...(def !== undefined && !secret ? { default: settingEnvText(def) } : {}),
        ...(description !== undefined ? { description } : {}),
      });
    }
  }
  return out;
}

/**
 * Every settings group among `objects`, in model order, with its settings in declared
 * order. Throws a {@link ConfigModelError} listing every problem.
 */
export function readSettings(objects: readonly MetaObject[]): SettingsGroup[] {
  const problems: string[] = [];
  const seen = new Map<string, string>();
  const groups: SettingsGroup[] = [];
  for (const o of objects) {
    if (!isSettings(o)) continue;
    const key = o.resolutionKey();
    const settings: Setting[] = [];
    for (const f of o.fields()) {
      const where = `${key}.${f.name}`;
      const declared = text(f.attr(FIELD_ATTR_ENV_NAME));
      const envName = settingEnvName(o, f);
      if (!ENV_NAME_PATTERN.test(envName)) {
        problems.push(
          declared !== undefined
            ? `${where}: @envName "${declared}" is not an environment variable name (upper case letters, digits and _, not starting with a digit)`
            : `${where}: the derived environment variable name "${envName}" is not valid (upper case letters, digits and _, not starting with a digit); set @envName`,
        );
      }
      if (!o.isAbstract) {
        const other = seen.get(envName);
        if (other !== undefined) problems.push(`${where}: environment variable ${envName} is also ${other}`);
        else seen.set(envName, where);
      }
      if (!SETTINGS_FIELD_SUBTYPES.includes(f.typeId.subType)) {
        problems.push(`${where}: a setting is a scalar; field.${f.typeId.subType} is not one of ${SETTINGS_FIELD_SUBTYPES.join(", ")}`);
      }
      if (f.resolvedIsArray()) problems.push(`${where}: a setting holds one value; @isArray is not supported`);
      const secret = f.attr(FIELD_ATTR_SECRET) === true;
      const def = f.attr(FIELD_ATTR_DEFAULT);
      if (secret && def !== undefined) problems.push(`${where}: a @secret setting may not declare @default (its value belongs in the vault)`);
      const description = text(f.attr(DOC_ATTR_DESCRIPTION));
      settings.push({
        envName,
        setting: where,
        type: f.typeId.subType,
        required: f.isRequired,
        secret,
        phase: f.attr(FIELD_ATTR_PHASE) === PHASE_BUILD ? PHASE_BUILD : PHASE_RUNTIME,
        ...(def !== undefined && !secret ? { default: settingEnvText(def) } : {}),
        ...(description !== undefined ? { description } : {}),
      });
    }
    const description = text(o.attr(DOC_ATTR_DESCRIPTION));
    // An abstract group is a base other groups extend: checked here, listed under its extenders.
    if (!o.isAbstract) groups.push({ name: o.name, key, ...(description !== undefined ? { description } : {}), settings });
  }
  if (problems.length > 0) throw new ConfigModelError(problems);
  return groups;
}

/**
 * Where a model puts `@envName` or `@phase` on a field of something other than a
 * settings group: they load there (every field subtype carries them) and nothing reads them.
 * `@secret` is core vocabulary read on entities, projections, reports and settings alike, so
 * it is valid on any object's field and is not flagged here.
 */
export function misplacedSettingAttrs(objects: readonly MetaObject[]): string[] {
  const out: string[] = [];
  for (const o of objects) {
    if (isSettings(o)) continue;
    for (const f of o.fields()) {
      const names = [FIELD_ATTR_ENV_NAME, FIELD_ATTR_PHASE].filter((a) => f.attr(a) !== undefined);
      if (names.length > 0) out.push(`${o.resolutionKey()}.${f.name}: ${names.map((a) => `@${a}`).join(", ")} only mean something on a field of an object.settings; here nothing reads them`);
    }
  }
  return out;
}

// ── Value validation against field subtype and validators ───────────────────

const INT32_MIN = -2_147_483_648;
const INT32_MAX = 2_147_483_647;
const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const TIME_RE = /^([01]\d|2[0-3]):([0-5]\d)(?::([0-5]\d)(?:\.\d+)?)?$/;
const TIMESTAMP_RE = /^(\d{4})-(\d{2})-(\d{2})T([01]\d|2[0-3]):([0-5]\d)(?::([0-5]\d)(?:\.\d+)?)?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DECIMAL_STRING_RE = /^[+-]?\d+(?:\.\d+)?$/;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const HOSTNAME_RE = /^(?=.{1,253}$)(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.)*[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?$/;

function isValidCalendarDate(year: number, month: number, day: number): boolean {
  if (month < 1 || month > 12 || day < 1 || day > 31) return false;
  const d = new Date(Date.UTC(year, month - 1, day));
  return d.getUTCFullYear() === year && d.getUTCMonth() === month - 1 && d.getUTCDate() === day;
}

/**
 * Check a plain settings value against `field`'s subtype, format attributes and field-level
 * validators (`required`, `length`, `regex`, `numeric`). Returns one message per violation.
 */
export function validateSettingValue(field: MetaField, value: unknown): string[] {
  const subType = field.typeId.subType;
  const validators = field.validators();
  const problems: string[] = [];
  let numericValue: number | undefined;
  let stringValue: string | undefined;

  switch (subType) {
    case "string": {
      if (typeof value !== "string") return [`expected a string for field.string, got ${typeof value} (${JSON.stringify(value)})`];
      stringValue = value;
      const allowsEmpty = validators.some((v) => v.subType === "length" && v.attr("min") === 0);
      if (field.isRequired && value === "" && !allowsEmpty) {
        problems.push("required string setting must not be empty");
      }
      const maxLength = field.attr("maxLength");
      if (typeof maxLength === "number" && value.length > maxLength) {
        problems.push(`length ${value.length} exceeds @maxLength ${maxLength}`);
      }
      const format = text(field.attr("stringFormat"));
      if (format === "email" && !EMAIL_RE.test(value)) {
        problems.push(`value ${JSON.stringify(value)} is not a valid email address (@stringFormat: email)`);
      } else if (format === "hostname" && !HOSTNAME_RE.test(value)) {
        problems.push(`value ${JSON.stringify(value)} is not a valid hostname (@stringFormat: hostname)`);
      }
      break;
    }
    case "int": {
      if (typeof value !== "number" || !Number.isInteger(value) || value < INT32_MIN || value > INT32_MAX) {
        return [`expected a 32-bit integer for field.int, got ${JSON.stringify(value)}`];
      }
      numericValue = value;
      break;
    }
    case "long": {
      if (typeof value !== "number" || !Number.isInteger(value) || !Number.isSafeInteger(value)) {
        return [`expected an integer for field.long, got ${JSON.stringify(value)}`];
      }
      numericValue = value;
      break;
    }
    case "double":
    case "float": {
      if (typeof value !== "number" || !Number.isFinite(value)) {
        return [`expected a number for field.${subType}, got ${JSON.stringify(value)}`];
      }
      numericValue = value;
      break;
    }
    case "decimal": {
      if (typeof value === "number" && Number.isFinite(value)) {
        numericValue = value;
      } else if (typeof value === "string" && DECIMAL_STRING_RE.test(value)) {
        numericValue = Number(value);
      } else {
        return [`expected a decimal number for field.decimal, got ${JSON.stringify(value)}`];
      }
      break;
    }
    case "boolean": {
      if (typeof value !== "boolean") {
        return [`expected a boolean for field.boolean, got ${typeof value} (${JSON.stringify(value)})`];
      }
      break;
    }
    case "enum": {
      if (typeof value !== "string") {
        return [`expected a string enum member for field.enum, got ${typeof value} (${JSON.stringify(value)})`];
      }
      stringValue = value;
      const allowed = field.attr("values");
      if (Array.isArray(allowed) && allowed.length > 0 && !allowed.includes(value)) {
        problems.push(`value ${JSON.stringify(value)} is not one of the allowed enum values (${allowed.map((x) => JSON.stringify(x)).join(", ")})`);
      }
      break;
    }
    case "date": {
      if (typeof value !== "string") return [`expected an ISO date string (YYYY-MM-DD) for field.date, got ${JSON.stringify(value)}`];
      const m = DATE_RE.exec(value);
      if (m === null || !isValidCalendarDate(Number(m[1]), Number(m[2]), Number(m[3]))) {
        return [`value ${JSON.stringify(value)} is not a valid ISO-8601 date (YYYY-MM-DD)`];
      }
      stringValue = value;
      break;
    }
    case "time": {
      if (typeof value !== "string" || !TIME_RE.test(value)) {
        return [`value ${JSON.stringify(value)} is not a valid ISO-8601 time (HH:MM[:SS])`];
      }
      stringValue = value;
      break;
    }
    case "timestamp": {
      if (typeof value !== "string") return [`expected an ISO-8601 timestamp string for field.timestamp, got ${JSON.stringify(value)}`];
      const m = TIMESTAMP_RE.exec(value);
      if (m === null || !isValidCalendarDate(Number(m[1]), Number(m[2]), Number(m[3])) || Number.isNaN(Date.parse(value))) {
        return [`value ${JSON.stringify(value)} is not a valid ISO-8601 timestamp`];
      }
      stringValue = value;
      break;
    }
    case "uuid": {
      if (typeof value !== "string" || !UUID_RE.test(value)) {
        return [`value ${JSON.stringify(value)} is not a valid UUID`];
      }
      stringValue = value;
      break;
    }
    case "uri": {
      if (typeof value !== "string") return [`expected a URI string for field.uri, got ${JSON.stringify(value)}`];
      const lenient = field.attr("lenient") === true;
      if (!lenient && !URL.canParse(value)) {
        return [`value ${JSON.stringify(value)} is not a valid URI`];
      }
      stringValue = value;
      break;
    }
    case "inet": {
      if (typeof value !== "string") return [`expected an IP address string for field.inet, got ${JSON.stringify(value)}`];
      const lenient = field.attr("lenient") === true;
      if (!lenient && isIP(value) === 0) {
        return [`value ${JSON.stringify(value)} is not a valid IPv4 or IPv6 address`];
      }
      stringValue = value;
      break;
    }
    case "duration": {
      if (typeof value !== "string" || parseDurationLiteral(value) === undefined) {
        return [`value ${JSON.stringify(value)} is not a valid ISO-8601 duration (e.g. PT30S, P7D)`];
      }
      stringValue = value;
      break;
    }
    default:
      break;
  }

  for (const v of validators) {
    const min = v.attr("min");
    const max = v.attr("max");
    if (v.subType === "length" && stringValue !== undefined) {
      if (typeof min === "number" && stringValue.length < min) {
        problems.push(`length ${stringValue.length} is less than validator.length @min ${min}`);
      }
      if (typeof max === "number" && stringValue.length > max) {
        problems.push(`length ${stringValue.length} exceeds validator.length @max ${max}`);
      }
    } else if (v.subType === "regex" && stringValue !== undefined) {
      const pattern = text(v.attr("pattern"));
      if (pattern !== undefined) {
        try {
          if (!new RegExp(pattern).test(stringValue)) {
            problems.push(`value ${JSON.stringify(stringValue)} does not match validator.regex @pattern ${JSON.stringify(pattern)}`);
          }
        } catch {
          problems.push(`validator.regex has invalid @pattern ${JSON.stringify(pattern)}`);
        }
      }
      if (typeof min === "number" && stringValue.length < min) {
        problems.push(`length ${stringValue.length} is less than validator.regex @min ${min}`);
      }
      if (typeof max === "number" && stringValue.length > max) {
        problems.push(`length ${stringValue.length} exceeds validator.regex @max ${max}`);
      }
    } else if (v.subType === "numeric" && numericValue !== undefined) {
      if (typeof min === "number" && numericValue < min) {
        problems.push(`value ${numericValue} is less than validator.numeric @min ${min}`);
      }
      if (typeof max === "number" && numericValue > max) {
        problems.push(`value ${numericValue} exceeds validator.numeric @max ${max}`);
      }
    }
  }

  return problems;
}

function matchesEquals(actual: unknown, expected: unknown): boolean {
  if (actual === undefined) return false;
  if (typeof actual === "bigint" && typeof expected === "bigint") return actual === expected;
  if (typeof actual === "number" && typeof expected === "number") return actual === expected;
  return String(actual) === String(expected);
}

function compareValues(left: unknown, op: string, right: unknown): boolean {
  if ((typeof left === "number" && typeof right === "number") || (typeof left === "bigint" && typeof right === "bigint")) {
    switch (op) {
      case "gt": return left > right;
      case "gte": return left >= right;
      case "lt": return left < right;
      case "lte": return left <= right;
      case "eq": return left === right;
      case "ne": return left !== right;
      default: return true;
    }
  }
  const l = String(left);
  const r = String(right);
  switch (op) {
    case "gt": return l > r;
    case "gte": return l >= r;
    case "lt": return l < r;
    case "lte": return l <= r;
    case "eq": return l === r;
    case "ne": return l !== r;
    default: return true;
  }
}

/**
 * Check group-level cross-field validators (`comparison`, `requiredWhen`, `presentIff`,
 * `atLeastOne`, `exactlyOne`) declared on `group` against an environment's resolved field values.
 * `presentSecrets` lists field names known to be configured via a secret-store key (presence known,
 * value unknown). `unknownPresence` lists fields whose presence is not known from the settings file
 * (such as `@secret` fields): a rule reports a violation only when it holds regardless of whether
 * those fields are set or unset.
 */
export function validateSettingsGroup(
  group: MetaObject,
  values: ReadonlyMap<string, unknown>,
  presentSecrets: ReadonlySet<string> = new Set(),
  unknownPresence: ReadonlySet<string> = new Set(),
): string[] {
  const problems: string[] = [];
  const knownPresent = (name: string): boolean => values.has(name) || presentSecrets.has(name);
  const isUnknown = (name: string): boolean => !knownPresent(name) && unknownPresence.has(name);
  const knownAbsent = (name: string): boolean => !knownPresent(name) && !isUnknown(name);
  const valueUnknown = (name: string): boolean => !values.has(name) && (presentSecrets.has(name) || unknownPresence.has(name));
  const subTypes = new Map(group.fields().map((f) => [f.name, f.typeId.subType]));
  const typed = (name: string, value: unknown): unknown => {
    if (typeof value !== "string") return value;
    const subType = subTypes.get(name);
    if (subType === "decimal" && DECIMAL_STRING_RE.test(value)) return Number(value);
    if (subType === "time" && TIME_RE.test(value)) return Date.parse(`1970-01-01T${value}Z`);
    if (subType === "timestamp" && TIMESTAMP_RE.test(value)) return Date.parse(value);
    if (subType === "duration") {
      const micros = parseDurationLiteral(value);
      if (micros !== undefined) return micros;
    }
    return value;
  };
  for (const v of group.children().filter((c) => c.type === TYPE_VALIDATOR)) {
    if (v.subType === "comparison") {
      const left = text(v.attr("left"));
      const op = text(v.attr("op"));
      const right = text(v.attr("right"));
      if (left !== undefined && op !== undefined && right !== undefined && values.has(left) && values.has(right)) {
        const lv = values.get(left);
        const rv = values.get(right);
        if (!compareValues(typed(left, lv), op, typed(right, rv))) {
          problems.push(`validator.comparison "${v.name}": ${left} (${JSON.stringify(lv)}) must be ${op} ${right} (${JSON.stringify(rv)})`);
        }
      }
    } else if (v.subType === "requiredWhen") {
      const target = text(v.attr("field"));
      const when = text(v.attr("when"));
      const equals = text(v.attr("equals"));
      if (
        target !== undefined &&
        when !== undefined &&
        equals !== undefined &&
        !valueUnknown(when) &&
        matchesEquals(typed(when, values.get(when)), typed(when, equals)) &&
        knownAbsent(target)
      ) {
        problems.push(`validator.requiredWhen "${v.name}": ${target} is required when ${when} equals ${JSON.stringify(equals)}`);
      }
    } else if (v.subType === "presentIff") {
      const target = text(v.attr("field"));
      const when = text(v.attr("when"));
      const equals = text(v.attr("equals"));
      if (target !== undefined && when !== undefined && equals !== undefined && !valueUnknown(when)) {
        const cond = matchesEquals(typed(when, values.get(when)), typed(when, equals));
        if (cond && knownAbsent(target)) {
          problems.push(`validator.presentIff "${v.name}": ${target} must be set when ${when} equals ${JSON.stringify(equals)}`);
        } else if (!cond && knownPresent(target)) {
          problems.push(`validator.presentIff "${v.name}": ${target} must not be set unless ${when} equals ${JSON.stringify(equals)}`);
        }
      }
    } else if (v.subType === "atLeastOne" || v.subType === "exactlyOne") {
      const raw = v.attr("fields");
      const fields = Array.isArray(raw) ? raw.filter((x): x is string => typeof x === "string") : [];
      const minCount = fields.filter(knownPresent).length;
      const maxCount = minCount + fields.filter(isUnknown).length;
      if (v.subType === "atLeastOne" && maxCount < 1) {
        problems.push(`validator.atLeastOne "${v.name}": at least one of ${fields.join(", ")} must be set`);
      } else if (v.subType === "exactlyOne") {
        if (minCount > 1) {
          problems.push(`validator.exactlyOne "${v.name}": exactly one of ${fields.join(", ")} must be set (got ${minCount})`);
        } else if (maxCount < 1) {
          problems.push(`validator.exactlyOne "${v.name}": exactly one of ${fields.join(", ")} must be set (got 0)`);
        }
      }
    }
  }
  return problems;
}

