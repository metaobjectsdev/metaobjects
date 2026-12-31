/**
 * Zero-dependency record codec emitter (`@metaobjectsdev/pack-files`, ADR-0069).
 *
 * Writes one shared `_codec.ts` at the target root (importing nothing) and one
 * `<Name>.codec.ts` per selected object (importing only `_codec.ts` and sibling
 * `<Target>.codec.ts` modules). Honors `@fileKey`, per-subtype `@fileFormat`,
 * `@fileListFormat`, and the generator's `keys` casing rule on both decode and encode.
 */
import {
  type MetaField,
  type MetaObject,
  type MetaRoot,
  WIRE_DECIMALS_STRING,
  WIRE_DURATIONS_ISO,
  type WireFormat,
  wireFormatOf,
} from "@metaobjectsdev/metadata";
import {
  DB_COLUMN_TYPE_JSONB,
  FIELD_ATTR_DB_COLUMN_TYPE,
  FIELD_ATTR_DEFAULT,
  FIELD_ATTR_LENIENT,
  FIELD_ATTR_LOCAL_TIME,
  FIELD_ATTR_MAX_LENGTH,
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
  FIELD_SUBTYPE_STRING,
  FIELD_SUBTYPE_TIME,
  FIELD_SUBTYPE_TIMESTAMP,
  FIELD_SUBTYPE_URI,
  FIELD_SUBTYPE_UUID,
  GENERATION_INCREMENT,
  GENERATION_UUID,
  IDENTITY_ATTR_GENERATION,
  OBJECT_ATTR_DISCRIMINATOR,
  OBJECT_ATTR_DISCRIMINATOR_VALUE,
  OBJECT_SUBTYPE_ENTITY,
  STRING_FORMAT_EMAIL,
  STRING_FORMAT_HOSTNAME,
  VALIDATOR_ATTR_MAX,
  VALIDATOR_ATTR_MIN,
  VALIDATOR_ATTR_PATTERN,
  VALIDATOR_SUBTYPE_ARRAY,
  VALIDATOR_SUBTYPE_LENGTH,
  VALIDATOR_SUBTYPE_NUMERIC,
  VALIDATOR_SUBTYPE_REGEX,
} from "@metaobjectsdev/metadata/constants";
import {
  GENERATED_EDIT_NOTE,
  GENERATED_HEADER,
  TsWriter,
  arr,
  contractSpecifier,
  effectivePackage,
  entityOutputPath,
  enumValues,
  flatSurfaceFields,
  isAbstract,
  isRequired,
  key,
  objectRefTarget,
  str,
  toPascalCase,
  toSnakeCase,
  tphDiscriminatorPin,
  type ExtStyle,
  type OutputLayout,
} from "@metaobjectsdev/codegen-ts/engine";
import {
  FIELD_ATTR_FILE_FORMAT,
  FIELD_ATTR_FILE_KEY,
  FIELD_ATTR_FILE_LIST_FORMAT,
  type BooleanFileFormat,
  type DateFileFormat,
  type FileKeyStyle,
  type FileListFormat,
  type StringFileFormat,
  type TimestampFileFormat,
} from "./constants.js";

/** Error raised by `recordCodecFile()` when file codec metadata is invalid (e.g. `@fileListFormat` on a scalar). */
export class FilesCodecError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "FilesCodecError";
  }
}

/** The shared runtime helper written once per target beside the per-object codec modules. */
export const RECORD_CODEC_RUNTIME_FILE = "_codec.ts";

/** Suffix for each object's codec module (`<Name>.codec.ts`). */
export const RECORD_CODEC_SUFFIX = ".codec.ts";

/** Default key casing or custom function when a field has no `@fileKey`. */
export type FileKeyResolver = FileKeyStyle | ((field: MetaField, obj: MetaObject) => string);

const IDENTIFIER_RE = /^[A-Za-z_$][A-Za-z0-9_$]*$/;

/** Access property `name` on expression `target`, quoting when `name` is not a JS identifier. */
function propAccess(target: string, name: string): string {
  return IDENTIFIER_RE.test(name) ? `${target}.${name}` : `${target}[${str(name)}]`;
}

/** Resolve the serialized file key for `field` on `obj`: `@fileKey` -> `keys` rule -> literal `field.name`. */
export function resolveFileKey(field: MetaField, obj: MetaObject, keys: FileKeyResolver = "literal"): string {
  const explicit = field.attr(FIELD_ATTR_FILE_KEY);
  if (typeof explicit === "string" && explicit.length > 0) return explicit;
  if (typeof keys === "function") return keys(field, obj);
  switch (keys) {
    case "snake_case":
      return toSnakeCase(field.name);
    case "kebab-case":
      return toSnakeCase(field.name).replaceAll("_", "-");
    case "upper_snake":
      return toSnakeCase(field.name).toUpperCase();
    case "pascal":
      return toPascalCase(field.name);
    default:
      return field.name;
  }
}

interface LocalTphSubtype {
  readonly entity: MetaObject;
  readonly value: string;
}

interface LocalTphPlan {
  readonly discriminatorField: string;
  readonly subtypes: readonly LocalTphSubtype[];
}

/** Public-API TPH plan over `root` (works identically against core >=1.3.0 without internal imports). */
function localTphPlan(base: MetaObject, root: MetaRoot): LocalTphPlan | null {
  const discField = base.ownAttr(OBJECT_ATTR_DISCRIMINATOR);
  if (typeof discField !== "string" || discField === "") return null;
  const subtypes: LocalTphSubtype[] = [];
  for (const obj of root.objects()) {
    if (obj.subType !== OBJECT_SUBTYPE_ENTITY || obj.isAbstract === true || obj === base) continue;
    const value = obj.ownAttr(OBJECT_ATTR_DISCRIMINATOR_VALUE);
    if (typeof value !== "string" || value === "") continue;
    let cursor = obj.superResolved;
    let found = false;
    while (cursor !== undefined) {
      if (cursor === base) {
        found = true;
        break;
      }
      cursor = cursor.superResolved;
    }
    if (found) subtypes.push({ entity: obj, value });
  }
  if (subtypes.length === 0) return null;
  subtypes.sort((a, b) => a.entity.name.localeCompare(b.entity.name));
  return { discriminatorField: discField, subtypes };
}

/** Where `obj`'s codec module lands under `layout`. */
export function recordCodecPath(layout: OutputLayout, obj: MetaObject): string {
  return entityOutputPath(layout, effectivePackage(obj), `${obj.name}${RECORD_CODEC_SUFFIX}`);
}

/**
 * Every object that needs a `<Name>.codec.ts`: the selected concrete objects and TPH bases, plus
 * every TPH subtype and every `@objectRef` target they reach transitively, so no generated import
 * ever dangles when `filter` narrows the selection.
 */
export function recordCodecObjects(selected: readonly MetaObject[], root: MetaRoot): MetaObject[] {
  const queued = new Map<string, MetaObject>();
  const enqueue = (obj: MetaObject): void => {
    if (isAbstract(obj) && localTphPlan(obj, root) === null) return;
    const id = obj.resolutionKey();
    if (!queued.has(id)) queued.set(id, obj);
  };
  for (const obj of selected) enqueue(obj);

  for (const obj of queued.values()) {
    const plan = localTphPlan(obj, root);
    if (plan !== null) {
      for (const sub of plan.subtypes) enqueue(sub.entity);
      continue;
    }
    for (const field of flatSurfaceFields(obj)) {
      if (field.subType === FIELD_SUBTYPE_OBJECT || field.subType === FIELD_SUBTYPE_MAP) {
        const ref = field.attr(FIELD_ATTR_OBJECT_REF);
        if (typeof ref === "string" && ref.length > 0) {
          const target = objectRefTarget(field);
          if (target !== undefined) enqueue(target);
        }
      }
    }
  }
  return [...queued.values()];
}

// ---------------------------------------------------------------------------
// Shared _codec.ts runtime helper (imports nothing)
// ---------------------------------------------------------------------------

/** Render the shared `_codec.ts` module: pure TypeScript helpers, zero imports. */
export function renderCodecRuntime(): string {
  const w = new TsWriter();
  w.header(
    `// ${GENERATED_HEADER} — ${GENERATED_EDIT_NOTE}`,
    "// Shared zero-dependency record codec helpers (@metaobjectsdev/pack-files; no external imports).",
  );
  w.text(`
    export type CodecIssueCode =
      | "bad_type"
      | "required"
      | "bad_value"
      | "bad_format"
      | "too_short"
      | "too_long"
      | "too_small"
      | "too_large"
      | "bad_pattern"
      | "unknown_variant"
      | "bad_json"
      | "bad_line"
      | "duplicate_key";

    export interface CodecIssue {
      readonly path: string;
      readonly code: CodecIssueCode;
      readonly message: string;
    }

    export type DecodeResult<T> =
      | { readonly ok: true; readonly value: T }
      | { readonly ok: false; readonly issues: readonly CodecIssue[] };

    export interface KeyValueResult<T> {
      readonly ok: boolean;
      readonly value: T;
      readonly issues: readonly CodecIssue[];
    }

    export type KeyValuePartialResult<T> =
      | { readonly ok: true; readonly value: T; readonly issues: readonly CodecIssue[] }
      | { readonly ok: false; readonly value: Partial<T>; readonly issues: readonly CodecIssue[] };

    export interface LineIssue extends CodecIssue {
      readonly line: number;
    }

    export interface DecodeLinesResult<T> {
      readonly records: T[];
      readonly issues: LineIssue[];
      readonly rest: string;
    }

    export interface DecodeLinesOptions {
      /** Skip lines whose only issue is \`unknown_variant\` instead of adding them to \`issues\`. Default: false. */
      readonly skipUnknownVariants?: boolean;
      /** Starting 1-based line number (useful when tailing a growing file). Default: 1. */
      readonly startLine?: number;
      /** Treat a non-empty trailing segment with no final newline as a complete line. Default: false. */
      readonly eof?: boolean;
      /**
       * Policy for a key repeated inside one record's JSON object. Default: \`"last"\` — the last
       * occurrence wins, which is what \`JSON.parse\` does. \`"first"\` keeps the first occurrence;
       * \`"refuse"\` rejects the line with a \`duplicate_key\` issue naming the line and the key.
       */
      readonly duplicateKeys?: "last" | "first" | "refuse";
    }

    export type BooleanFileFormat = "trueFalse" | "onOff" | "yesNo" | "oneZero";
    export type StringFileFormat = "auto" | "quoted" | "singleQuoted" | "raw";
    export type FileListFormat = "comma" | "space" | "colon" | "json";

    export interface StringCheckOpts {
      readonly minLength?: number;
      readonly maxLength?: number;
      readonly pattern?: RegExp;
      readonly format?:
        | "date"
        | "time"
        | "timestamp"
        | "localTimestamp"
        | "uuid"
        | "uri"
        | "inet"
        | "email"
        | "hostname"
        | "duration";
    }

    export interface NumberCheckOpts {
      readonly int32?: boolean;
      readonly min?: number;
      readonly max?: number;
    }

    export interface DecimalCheckOpts {
      readonly acceptNumber?: boolean;
      readonly precision?: number;
      readonly scale?: number;
    }

    export interface ArrayCheckOpts {
      readonly minItems?: number;
      readonly maxItems?: number;
    }

    const DAY_IN_MONTH =
      "(?:(?:0[13578]|1[02])-(?:0[1-9]|[12]\\\\d|3[01])|(?:0[469]|11)-(?:0[1-9]|[12]\\\\d|30)|02-(?:0[1-9]|1\\\\d|2[0-8]))";
    const LEAP_YEAR = "(?:\\\\d{2}(?:0[48]|[2468][048]|[13579][26])|(?:[02468][048]|[13579][26])00)";
    const CALENDAR_DATE = \`(?:\\\\d{4}-\${DAY_IN_MONTH}|\${LEAP_YEAR}-02-29)\`;
    const CLOCK_TIME = "(?:[01]\\\\d|2[0-3]):[0-5]\\\\d:[0-5]\\\\d(?:\\\\.\\\\d+)?";
    const OFFSET = "(?:[Zz]|[+-](?:[01]\\\\d|2[0-3]):[0-5]\\\\d)";

    const DATE_RE = new RegExp(\`^\${CALENDAR_DATE}$\`);
    const BASIC_DATE_RE = /^[0-9]{8}$/;
    const TIME_RE = new RegExp(\`^\${CLOCK_TIME}$\`);
    const TIMESTAMP_RE = new RegExp(\`^\${CALENDAR_DATE}T\${CLOCK_TIME}\${OFFSET}$\`);
    const LOCAL_TIMESTAMP_RE = new RegExp(\`^\${CALENDAR_DATE}T\${CLOCK_TIME}$\`);
    const UUID_RE = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;
    const EMAIL_RE = /^[^\\s@]+@[^\\s@]+\\.[^\\s@]+$/;
    const HOSTNAME_RE = /^(?=.{1,253}$)([a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)(?:\\.[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)*$/;
    const IPV4_RE = /^(?:(?:25[0-5]|2[0-4][0-9]|1[0-9][0-9]|[1-9][0-9]|[0-9])\\.){3}(?:25[0-5]|2[0-4][0-9]|1[0-9][0-9]|[1-9][0-9]|[0-9])$/;
    const IPV6_RE = /^(([0-9a-fA-F]{1,4}:){7}[0-9a-fA-F]{1,4}|([0-9a-fA-F]{1,4}:){1,7}:|([0-9a-fA-F]{1,4}:){1,6}:[0-9a-fA-F]{1,4}|([0-9a-fA-F]{1,4}:){1,5}(:[0-9a-fA-F]{1,4}){1,2}|([0-9a-fA-F]{1,4}:){1,4}(:[0-9a-fA-F]{1,4}){1,3}|([0-9a-fA-F]{1,4}:){1,3}(:[0-9a-fA-F]{1,4}){1,4}|([0-9a-fA-F]{1,4}:){1,2}(:[0-9a-fA-F]{1,4}){1,5}|[0-9a-fA-F]{1,4}:((:[0-9a-fA-F]{1,4}){1,6})|:((:[0-9a-fA-F]{1,4}){1,7}|:)|::(ffff(:0{1,4})?:)?((25[0-5]|(2[0-4]|1?[0-9])?[0-9])\\.){3}(25[0-5]|(2[0-4]|1?[0-9])?[0-9])|([0-9a-fA-F]{1,4}:){1,4}:((25[0-5]|(2[0-4]|1?[0-9])?[0-9])\\.){3}(25[0-5]|(2[0-4]|1?[0-9])?[0-9]))$/;
    const DURATION_RE = /^[-+]?P(([0-9]+W([0-9]+D)?|[0-9]+D)(T([0-9]+H([0-9]+M)?([0-9]+(\\.[0-9]+)?S)?|[0-9]+M([0-9]+(\\.[0-9]+)?S)?|[0-9]+(\\.[0-9]+)?S))?|T([0-9]+H([0-9]+M)?([0-9]+(\\.[0-9]+)?S)?|[0-9]+M([0-9]+(\\.[0-9]+)?S)?|[0-9]+(\\.[0-9]+)?S))$/;
    const DECIMAL_RE = /^(-?)(0|[1-9][0-9]*)(?:\\.([0-9]+))?(?:[eE]([+-]?[0-9]+))?$/;
    const INT_STR_RE = /^-?[0-9]+$/;

    export function isPlainObject(v: unknown): v is Record<string, unknown> {
      return typeof v === "object" && v !== null && !Array.isArray(v);
    }

    export function joinPath(prefix: string, segment: string | number): string {
      if (typeof segment === "number") return \`\${prefix}[\${segment}]\`;
      if (prefix === "") return segment;
      if (segment === "") return prefix;
      return segment.startsWith("[") ? \`\${prefix}\${segment}\` : \`\${prefix}.\${segment}\`;
    }

    export function prefixIssues(issues: readonly CodecIssue[], prefix: string): CodecIssue[] {
      return issues.map((issue) => ({
        path: joinPath(prefix, issue.path),
        code: issue.code,
        message: issue.message,
      }));
    }

    function isValidUri(v: string): boolean {
      try {
        new URL(v);
        return true;
      } catch {
        return false;
      }
    }

    function checkStringFormat(v: string, format: NonNullable<StringCheckOpts["format"]>): string | undefined {
      switch (format) {
        case "date": return DATE_RE.test(v) ? undefined : "must be an ISO date (YYYY-MM-DD)";
        case "time": return TIME_RE.test(v) ? undefined : "must be a time of day (HH:MM:SS[.fff])";
        case "timestamp": return TIMESTAMP_RE.test(v) ? undefined : "must be an ISO-8601 timestamp with offset";
        case "localTimestamp": return LOCAL_TIMESTAMP_RE.test(v) ? undefined : "must be a local timestamp (YYYY-MM-DDTHH:MM:SS[.fff]) without offset";
        case "uuid": return UUID_RE.test(v) ? undefined : "must be a UUID";
        case "uri": return isValidUri(v) ? undefined : "must be a valid URI";
        case "inet": return IPV4_RE.test(v) || IPV6_RE.test(v) ? undefined : "must be an IPv4 or IPv6 address";
        case "email": return EMAIL_RE.test(v) ? undefined : "must be an email address";
        case "hostname": return HOSTNAME_RE.test(v) ? undefined : "must be a valid hostname";
        case "duration": return DURATION_RE.test(v) ? undefined : "must be an ISO-8601 duration";
      }
    }

    export function checkString(v: unknown, path: string, issues: CodecIssue[], opts?: StringCheckOpts): string | undefined {
      if (typeof v !== "string") {
        issues.push({ path, code: "bad_type", message: \`\${path} must be a string\` });
        return undefined;
      }
      let ok = true;
      if (opts?.minLength !== undefined && v.length < opts.minLength) {
        issues.push({ path, code: "too_short", message: \`\${path} must be at least \${opts.minLength} character(s)\` });
        ok = false;
      }
      if (opts?.maxLength !== undefined && v.length > opts.maxLength) {
        issues.push({ path, code: "too_long", message: \`\${path} must be at most \${opts.maxLength} character(s)\` });
        ok = false;
      }
      if (opts?.pattern !== undefined && !opts.pattern.test(v)) {
        issues.push({ path, code: "bad_pattern", message: \`\${path} does not match required pattern\` });
        ok = false;
      }
      if (opts?.format !== undefined) {
        const msg = checkStringFormat(v, opts.format);
        if (msg !== undefined) {
          issues.push({ path, code: "bad_format", message: \`\${path} \${msg}\` });
          ok = false;
        }
      }
      return ok ? v : undefined;
    }

    export function checkInt(v: unknown, path: string, issues: CodecIssue[], opts?: NumberCheckOpts): number | undefined {
      if (typeof v !== "number" || !Number.isInteger(v) || !Number.isSafeInteger(v)) {
        issues.push({ path, code: "bad_type", message: \`\${path} must be an integer\` });
        return undefined;
      }
      let ok = true;
      if (opts?.int32 === true && (v < -2147483648 || v > 2147483647)) {
        issues.push({ path, code: v < -2147483648 ? "too_small" : "too_large", message: \`\${path} must fit in a 32-bit signed integer\` });
        ok = false;
      }
      if (opts?.min !== undefined && v < opts.min) {
        issues.push({ path, code: "too_small", message: \`\${path} must be at least \${opts.min}\` });
        ok = false;
      }
      if (opts?.max !== undefined && v > opts.max) {
        issues.push({ path, code: "too_large", message: \`\${path} must be at most \${opts.max}\` });
        ok = false;
      }
      return ok ? v : undefined;
    }

    export function checkNumber(v: unknown, path: string, issues: CodecIssue[], opts?: NumberCheckOpts): number | undefined {
      if (typeof v !== "number" || !Number.isFinite(v)) {
        issues.push({ path, code: "bad_type", message: \`\${path} must be a finite number\` });
        return undefined;
      }
      let ok = true;
      if (opts?.min !== undefined && v < opts.min) {
        issues.push({ path, code: "too_small", message: \`\${path} must be at least \${opts.min}\` });
        ok = false;
      }
      if (opts?.max !== undefined && v > opts.max) {
        issues.push({ path, code: "too_large", message: \`\${path} must be at most \${opts.max}\` });
        ok = false;
      }
      return ok ? v : undefined;
    }

    export function checkBoolean(v: unknown, path: string, issues: CodecIssue[]): boolean | undefined {
      if (typeof v !== "boolean") {
        issues.push({ path, code: "bad_type", message: \`\${path} must be a boolean\` });
        return undefined;
      }
      return v;
    }

    export function checkFormattedBoolean(
      v: unknown,
      path: string,
      format: BooleanFileFormat,
      issues: CodecIssue[],
    ): boolean | undefined {
      if (format === "trueFalse") return checkBoolean(v, path, issues);
      if (format === "oneZero") {
        if (v === 1) return true;
        if (v === 0) return false;
        issues.push({ path, code: "bad_value", message: \`\${path} must be 1 or 0\` });
        return undefined;
      }
      if (typeof v !== "string") {
        issues.push({ path, code: "bad_type", message: \`\${path} must be a string\` });
        return undefined;
      }
      return parseKvBoolean(v, path, issues, format);
    }

    export function encodeFormattedBoolean(v: boolean, format: BooleanFileFormat): boolean | string | number {
      switch (format) {
        case "trueFalse": return v;
        case "onOff": return v ? "on" : "off";
        case "yesNo": return v ? "yes" : "no";
        case "oneZero": return v ? 1 : 0;
      }
    }

    function toCanonicalIso(ms: number, path: string, issues: CodecIssue[]): string | undefined {
      const d = new Date(ms);
      if (Number.isNaN(d.getTime())) {
        issues.push({ path, code: "bad_value", message: \`\${path} is out of timestamp range\` });
        return undefined;
      }
      return d.toISOString().replace(/\\.000Z$/, "Z");
    }

    export function checkUnixTimestamp(
      v: unknown,
      path: string,
      unit: "unixSeconds" | "unixMillis",
      issues: CodecIssue[],
    ): string | undefined {
      if (typeof v !== "number" || !Number.isInteger(v) || !Number.isSafeInteger(v)) {
        issues.push({ path, code: "bad_type", message: \`\${path} must be an integer (\${unit})\` });
        return undefined;
      }
      return toCanonicalIso(unit === "unixSeconds" ? v * 1000 : v, path, issues);
    }

    export function parseKvUnixTimestamp(
      raw: string,
      path: string,
      unit: "unixSeconds" | "unixMillis",
      issues: CodecIssue[],
    ): string | undefined {
      if (!INT_STR_RE.test(raw)) {
        issues.push({ path, code: "bad_type", message: \`\${path} must be an integer (\${unit})\` });
        return undefined;
      }
      return checkUnixTimestamp(Number(raw), path, unit, issues);
    }

    export function encodeUnixTimestamp(iso: string, unit: "unixSeconds" | "unixMillis"): number {
      const ms = Date.parse(iso);
      return unit === "unixSeconds" ? Math.trunc(ms / 1000) : ms;
    }

    export function checkBasicDate(v: unknown, path: string, issues: CodecIssue[]): string | undefined {
      if (typeof v !== "string") {
        issues.push({ path, code: "bad_type", message: \`\${path} must be a string\` });
        return undefined;
      }
      if (!BASIC_DATE_RE.test(v)) {
        issues.push({ path, code: "bad_format", message: \`\${path} must be a basic ISO date (YYYYMMDD)\` });
        return undefined;
      }
      const iso = \`\${v.slice(0, 4)}-\${v.slice(4, 6)}-\${v.slice(6, 8)}\`;
      if (!DATE_RE.test(iso)) {
        issues.push({ path, code: "bad_format", message: \`\${path} must be a valid calendar date (YYYYMMDD)\` });
        return undefined;
      }
      return iso;
    }

    export function encodeBasicDate(iso: string): string {
      return iso.replaceAll("-", "");
    }

    export function checkDecimal(v: unknown, path: string, issues: CodecIssue[], opts?: DecimalCheckOpts): string | undefined {
      const acceptNumber = opts?.acceptNumber === true;
      let text: string;
      if (typeof v === "string") {
        text = v;
      } else if (acceptNumber && typeof v === "number" && Number.isFinite(v)) {
        text = String(v);
      } else {
        issues.push({ path, code: "bad_type", message: acceptNumber ? \`\${path} must be a decimal string or number\` : \`\${path} must be a decimal string\` });
        return undefined;
      }
      const m = DECIMAL_RE.exec(text);
      const exp = m === null || m[4] === undefined ? 0 : Number(m[4]);
      if (m === null || !Number.isSafeInteger(exp) || Math.abs(exp) > 1000) {
        issues.push({ path, code: "bad_format", message: \`\${path} must be a valid decimal\` });
        return undefined;
      }
      if (opts?.precision !== undefined) {
        const scale = opts.scale ?? 0;
        const whole = m[2] ?? "";
        let digits = whole + (m[3] ?? "");
        let point = whole.length + exp;
        const lead = digits.length - digits.replace(/^0+/, "").length;
        digits = digits.slice(lead).replace(/0+$/, "");
        point -= lead;
        if (digits.length > 0) {
          const fraction = point >= digits.length ? 0 : digits.length - Math.max(point, 0) + Math.max(-point, 0);
          const integer = Math.max(point, 0);
          if (fraction > scale || integer > opts.precision - scale) {
            issues.push({ path, code: "bad_value", message: \`\${path} exceeds decimal(\${opts.precision}, \${scale})\` });
            return undefined;
          }
        }
      }
      return text;
    }

    export function checkEnum<T extends string>(v: unknown, path: string, values: readonly T[], issues: CodecIssue[]): T | undefined {
      if (typeof v !== "string") {
        issues.push({ path, code: "bad_type", message: \`\${path} must be a string\` });
        return undefined;
      }
      if (!(values as readonly string[]).includes(v)) {
        issues.push({ path, code: "bad_value", message: \`\${path} must be one of \${values.join(", ")}\` });
        return undefined;
      }
      return v as T;
    }

    export function checkArray<T>(
      v: unknown,
      path: string,
      issues: CodecIssue[],
      decodeItem: (item: unknown, itemPath: string, issues: CodecIssue[]) => T | undefined,
      opts?: ArrayCheckOpts,
    ): T[] | undefined {
      if (!Array.isArray(v)) {
        issues.push({ path, code: "bad_type", message: \`\${path} must be an array\` });
        return undefined;
      }
      const before = issues.length;
      if (opts?.minItems !== undefined && v.length < opts.minItems) {
        issues.push({ path, code: "too_short", message: \`\${path} must have at least \${opts.minItems} item(s)\` });
      }
      if (opts?.maxItems !== undefined && v.length > opts.maxItems) {
        issues.push({ path, code: "too_long", message: \`\${path} must have at most \${opts.maxItems} item(s)\` });
      }
      const out: T[] = [];
      for (let i = 0; i < v.length; i++) {
        const item = decodeItem(v[i], joinPath(path, i), issues);
        if (item !== undefined) out.push(item);
      }
      return issues.length === before ? out : undefined;
    }

    export function checkDelimitedList<T>(
      v: unknown,
      path: string,
      format: Exclude<FileListFormat, "json">,
      issues: CodecIssue[],
      parseItem: (raw: string, itemPath: string, issues: CodecIssue[]) => T | undefined,
      opts?: ArrayCheckOpts,
    ): T[] | undefined {
      if (typeof v !== "string") {
        issues.push({ path, code: "bad_type", message: \`\${path} must be a string\` });
        return undefined;
      }
      return parseKvList(v, path, format, issues, parseItem, opts);
    }

    export function parseKvList<T>(
      raw: string,
      path: string,
      format: FileListFormat,
      issues: CodecIssue[],
      parseItem: (item: string, itemPath: string, issues: CodecIssue[]) => T | undefined,
      opts?: ArrayCheckOpts,
      decodeJsonItem?: (item: unknown, itemPath: string, issues: CodecIssue[]) => T | undefined,
    ): T[] | undefined {
      if (format === "json") {
        let parsed: unknown;
        try {
          parsed = JSON.parse(raw);
        } catch {
          issues.push({
            path,
            code: "bad_json",
            message: \`\${path} must be a JSON array\`,
          });
          return undefined;
        }
        return checkArray(
          parsed,
          path,
          issues,
          decodeJsonItem ?? ((item, p, i) => (typeof item === "string" ? parseItem(item, p, i) : parseItem(String(item), p, i))),
          opts,
        );
      }
      const trimmed = raw.trim();
      const parts =
        trimmed === ""
          ? []
          : format === "space"
            ? trimmed.split(/\\s+/)
            : format === "colon"
              ? trimmed.split(":").map((s) => s.trim())
              : trimmed.split(",").map((s) => s.trim());
      const before = issues.length;
      if (opts?.minItems !== undefined && parts.length < opts.minItems) {
        issues.push({ path, code: "too_short", message: \`\${path} must have at least \${opts.minItems} item(s)\` });
      }
      if (opts?.maxItems !== undefined && parts.length > opts.maxItems) {
        issues.push({ path, code: "too_long", message: \`\${path} must have at most \${opts.maxItems} item(s)\` });
      }
      const out: T[] = [];
      for (let i = 0; i < parts.length; i++) {
        const item = parseItem(parts[i] ?? "", joinPath(path, i), issues);
        if (item !== undefined) out.push(item);
      }
      return issues.length === before ? out : undefined;
    }

    export function formatDelimitedList(items: readonly (string | number | boolean)[], format: FileListFormat): string {
      if (format === "json") return JSON.stringify(items);
      const sep = format === "space" ? " " : format === "colon" ? ":" : ",";
      return items.map((item) => String(item)).join(sep);
    }

    export function checkMap<T>(
      v: unknown,
      path: string,
      issues: CodecIssue[],
      decodeValue: (val: unknown, valPath: string, issues: CodecIssue[]) => T | undefined,
    ): Record<string, T> | undefined {
      if (!isPlainObject(v)) {
        issues.push({ path, code: "bad_type", message: \`\${path} must be an object\` });
        return undefined;
      }
      const before = issues.length;
      const out: Record<string, T> = {};
      for (const [k, val] of Object.entries(v)) {
        const decoded = decodeValue(val, joinPath(path, k), issues);
        if (decoded !== undefined) out[k] = decoded;
      }
      return issues.length === before ? out : undefined;
    }

    const JSON_WS = /[ \\t\\r\\n]/;
    const JSON_NUMBER_CHAR = /[0-9eE+.\\-]/;

    function skipJsonWs(text: string, i: number): number {
      let j = i;
      while (j < text.length && JSON_WS.test(text[j] ?? "")) j++;
      return j;
    }

    /** Start points at the opening quote; returns the index just past the closing quote (escape-aware). */
    function skipJsonString(text: string, start: number): number {
      let i = start + 1;
      for (;;) {
        const q = text.indexOf('"', i);
        if (q === -1) return text.length;
        let backslashes = 0;
        let j = q - 1;
        while (j > start && text[j] === "\\\\") {
          backslashes++;
          j--;
        }
        if (backslashes % 2 === 0) return q + 1;
        i = q + 1;
      }
    }

    function skipJsonNumber(text: string, i: number): number {
      let j = i;
      while (j < text.length && JSON_NUMBER_CHAR.test(text[j] ?? "")) j++;
      return j;
    }

    /** Decode the escape sequences in a JSON string body (the text between the quotes) so two spellings of one key compare equal. */
    function decodeJsonStringBody(raw: string): string {
      if (!raw.includes("\\\\")) return raw;
      let out = "";
      let i = 0;
      while (i < raw.length) {
        const c = raw[i] ?? "";
        if (c !== "\\\\") {
          out += c;
          i++;
          continue;
        }
        const e = raw[i + 1];
        i += 2;
        switch (e) {
          case "b": out += "\\b"; break;
          case "f": out += "\\f"; break;
          case "n": out += "\\n"; break;
          case "r": out += "\\r"; break;
          case "t": out += "\\t"; break;
          case "u": {
            const code = Number.parseInt(raw.slice(i, i + 4), 16);
            out += Number.isNaN(code) ? (e ?? "") : String.fromCharCode(code);
            i += 4;
            break;
          }
          default: out += e ?? "";
        }
      }
      return out;
    }

    interface DuplicatePair {
      /** The decoded key text. */
      readonly key: string;
      /** Dotted wire-key path to the key. */
      readonly path: string;
      /** Position of the separator comma before the pair. */
      readonly start: number;
      /** Index just past the pair's value. */
      readonly end: number;
    }

    /**
     * Walk a JSON line's text and find every key repeated inside the same object, at any depth,
     * comparing decoded key text so two spellings of one key (\`a\` and \`\\u0061\`) count as the
     * same key. Strings and escapes are tracked, so structure characters inside strings are never
     * mistaken for syntax. \`text\` must already have passed \`JSON.parse\`.
     */
    function findDuplicateKeys(text: string): DuplicatePair[] {
      const dups: DuplicatePair[] = [];

      function scanValue(i: number, path: string): number {
        i = skipJsonWs(text, i);
        const c = text[i] ?? "";
        if (c === '"') return skipJsonString(text, i);
        if (c === "{") return scanObject(i, path);
        if (c === "[") return scanArray(i, path);
        if (c === "t" || c === "n") return i + 4;
        if (c === "f") return i + 5;
        return skipJsonNumber(text, i);
      }

      function scanArray(i: number, path: string): number {
        let j = skipJsonWs(text, i + 1);
        for (let idx = 0; text[j] !== "]"; idx++) {
          const elemPath = path === "" ? \`[\${idx}]\` : \`\${path}[\${idx}]\`;
          j = skipJsonWs(text, scanValue(j, elemPath));
          if (text[j] === ",") j = skipJsonWs(text, j + 1);
        }
        return j + 1;
      }

      function scanObject(i: number, path: string): number {
        const seen = new Set<string>();
        let j = skipJsonWs(text, i + 1);
        let comma: number | undefined;
        while (text[j] !== "}") {
          const keyEnd = skipJsonString(text, j);
          const key = decodeJsonStringBody(text.slice(j + 1, keyEnd - 1));
          const keyPath = path === "" ? key : \`\${path}.\${key}\`;
          const valueEnd = scanValue(skipJsonWs(text, keyEnd) + 1, keyPath);
          if (comma !== undefined && seen.has(key)) dups.push({ key, path: keyPath, start: comma, end: valueEnd });
          seen.add(key);
          j = skipJsonWs(text, valueEnd);
          if (text[j] === ",") {
            comma = j;
            j = skipJsonWs(text, j + 1);
          }
        }
        return j + 1;
      }

      scanValue(0, "");
      return dups;
    }

    /**
     * Remove every duplicate pair from a line's text so \`JSON.parse\` keeps the first occurrence:
     * each pair is deleted together with the separator comma before it. Ranges are applied front
     * to back with a cursor, so a pair nested inside another duplicate pair's value is simply
     * covered by the outer deletion.
     */
    function removeDuplicatePairs(text: string, dups: readonly DuplicatePair[]): string {
      let out = "";
      let cursor = 0;
      for (const d of [...dups].sort((a, b) => a.start - b.start)) {
        if (d.start < cursor) continue;
        out += text.slice(cursor, d.start);
        cursor = d.end;
      }
      return out + text.slice(cursor);
    }

    /**
     * Decode newline-delimited JSON records from a string chunk. Blank lines are skipped, each issue
     * carries its 1-based line number, and an unfinished trailing line with no newline is returned
     * untouched in \`rest\` (unless \`options.eof\` is true) so a file watcher never parses a torn line.
     */
    export function decodeLines<T>(
      text: string,
      decode: (raw: unknown) => DecodeResult<T>,
      options?: DecodeLinesOptions,
    ): DecodeLinesResult<T> {
      const records: T[] = [];
      const issues: LineIssue[] = [];
      const skipUnknown = options?.skipUnknownVariants === true;
      const eof = options?.eof === true;
      const dupPolicy = options?.duplicateKeys ?? "last";
      let lineNo = options?.startLine ?? 1;
      let pos = 0;

      while (pos < text.length) {
        const nl = text.indexOf("\\n", pos);
        if (nl === -1) {
          if (!eof) return { records, issues, rest: text.slice(pos) };
          const rawLine = text.slice(pos).replace(/\\r$/, "");
          pos = text.length;
          if (rawLine.trim() !== "") {
            decodeOneLine(rawLine, lineNo, decode, skipUnknown, records, issues, dupPolicy);
          }
          break;
        }
        const rawLine = text.slice(pos, nl).replace(/\\r$/, "");
        pos = nl + 1;
        if (rawLine.trim() !== "") {
          decodeOneLine(rawLine, lineNo, decode, skipUnknown, records, issues, dupPolicy);
        }
        lineNo++;
      }

      return { records, issues, rest: "" };
    }

    function decodeOneLine<T>(
      rawLine: string,
      lineNo: number,
      decode: (raw: unknown) => DecodeResult<T>,
      skipUnknown: boolean,
      records: T[],
      issues: LineIssue[],
      dupPolicy: "last" | "first" | "refuse",
    ): void {
      let parsed: unknown;
      try {
        parsed = JSON.parse(rawLine);
      } catch {
        issues.push({
          line: lineNo,
          path: "",
          code: "bad_json",
          message: "invalid JSON",
        });
        return;
      }
      if (dupPolicy !== "last") {
        const dups = findDuplicateKeys(rawLine);
        if (dups.length > 0) {
          if (dupPolicy === "refuse") {
            for (const d of new Map(dups.map((dup) => [dup.path, dup])).values()) {
              issues.push({ line: lineNo, path: d.path, code: "duplicate_key", message: \`duplicate key \"\${d.key}\"\` });
            }
            return;
          }
          parsed = JSON.parse(removeDuplicatePairs(rawLine, dups));
        }
      }
      const res = decode(parsed);
      if (res.ok) {
        records.push(res.value);
        return;
      }
      if (!("issues" in res)) return;
      if (skipUnknown && res.issues.length > 0 && res.issues.every((i) => i.code === "unknown_variant")) {
        return;
      }
      for (const issue of res.issues) {
        issues.push({ line: lineNo, path: issue.path, code: issue.code, message: issue.message });
      }
    }

    export interface AppendOnlyReadResult<T> {
      readonly records: T[];
      readonly issues: LineIssue[];
      /** The byte position to pass as \`fromByte\` on the next read. */
      readonly nextByte: number;
      /** The line number to pass as \`startLine\` on the next read. */
      readonly nextLine: number;
    }

    export interface AppendOnlyReadOptions {
      /** Starting 1-based line number for issue reports. Default: 1. */
      readonly startLine?: number;
      /** Skip lines whose only issue is \`unknown_variant\` instead of adding them to \`issues\`. Default: false. */
      readonly skipUnknownVariants?: boolean;
      /** Repeated-key policy for a record. Default: \`"last"\`. */
      readonly duplicateKeys?: "last" | "first" | "refuse";
    }

    /**
     * Read the complete newline-delimited JSON records a file gained after byte \`fromByte\` —
     * \`bytes\` is the file's current content (for example, what \`readFile\` returned). An
     * unfinished trailing line with no final newline is left for the next read: \`nextByte\`
     * stops at the last consumed newline and counts UTF-8 bytes, not characters. A \`fromByte\`
     * past the end of the file means the file was truncated or rotated, and reading restarts at
     * the beginning, at line 1. \`fromByte\` must be a position a previous read returned (or 0): a position
     * inside a multi-byte character decodes as replacement characters and fails as bad JSON.
     */
    export function readAppendOnly<T>(
      bytes: Uint8Array,
      fromByte: number,
      decode: (raw: unknown) => DecodeResult<T>,
      options?: AppendOnlyReadOptions,
    ): AppendOnlyReadResult<T> {
      const restart = fromByte > bytes.length || fromByte < 0;
      const start = restart ? 0 : fromByte;
      const startLine = restart ? 1 : (options?.startLine ?? 1);
      const text = new TextDecoder().decode(bytes.subarray(start));
      const res = decodeLines(text, decode, {
        startLine,
        ...(options?.skipUnknownVariants !== undefined && { skipUnknownVariants: options.skipUnknownVariants }),
        ...(options?.duplicateKeys !== undefined && { duplicateKeys: options.duplicateKeys }),
      });
      const lastNewline = bytes.lastIndexOf(0x0a);
      return {
        records: res.records,
        issues: res.issues,
        nextByte: lastNewline >= start ? lastNewline + 1 : start,
        nextLine: startLine + text.split("\\n").length - 1,
      };
    }

    export interface KeyValueEntry {
      /** Value with one pair of matching surrounding quotes removed. */
      readonly value: string;
      /** Trimmed value as written on the line, before quote stripping (for \`@fileFormat: "raw"\`). */
      readonly raw: string;
      readonly line: number;
    }

    /** Parse flat \`key=value\` text: blank lines and \`#\` comments skipped, last duplicate wins, one pair of surrounding quotes removed. */
    export function parseKeyValueLines(text: string): {
      readonly entries: Map<string, KeyValueEntry>;
      readonly issues: CodecIssue[];
    } {
      const entries = new Map<string, KeyValueEntry>();
      const issues: CodecIssue[] = [];
      const lines = text.split(/\\r?\\n/);
      for (let i = 0; i < lines.length; i++) {
        const lineNo = i + 1;
        const trimmed = (lines[i] ?? "").trim();
        if (trimmed === "" || trimmed.startsWith("#")) continue;
        const eq = trimmed.indexOf("=");
        if (eq <= 0) {
          issues.push({ path: "", code: "bad_line", message: \`line \${lineNo}: expected key=value\` });
          continue;
        }
        const k = trimmed.slice(0, eq).trim();
        if (k === "") {
          issues.push({ path: "", code: "bad_line", message: \`line \${lineNo}: empty key\` });
          continue;
        }
        const raw = trimmed.slice(eq + 1).trim();
        let value = raw;
        if (value.length >= 2 && value[0] === '"' && value[value.length - 1] === '"') {
          try {
            const unescaped: unknown = JSON.parse(value);
            value = typeof unescaped === "string" ? unescaped : value.slice(1, -1);
          } catch {
            value = value.slice(1, -1);
          }
        } else if (value.length >= 2 && value[0] === "'" && value[value.length - 1] === "'") {
          value = value.slice(1, -1);
        }
        entries.set(k, { value, raw, line: lineNo });
      }
      return { entries, issues };
    }

    export function parseKvInt(raw: string, path: string, issues: CodecIssue[], opts?: NumberCheckOpts): number | undefined {
      if (!INT_STR_RE.test(raw)) {
        issues.push({ path, code: "bad_type", message: \`\${path} must be an integer\` });
        return undefined;
      }
      return checkInt(Number(raw), path, issues, opts);
    }

    export function parseKvNumber(raw: string, path: string, issues: CodecIssue[], opts?: NumberCheckOpts): number | undefined {
      if (raw === "") {
        issues.push({ path, code: "bad_type", message: \`\${path} must be a finite number\` });
        return undefined;
      }
      return checkNumber(Number(raw), path, issues, opts);
    }

    export function parseKvBoolean(
      raw: string,
      path: string,
      issues: CodecIssue[],
      format: BooleanFileFormat = "trueFalse",
    ): boolean | undefined {
      const lower = raw.toLowerCase();
      switch (format) {
        case "trueFalse":
          if (lower === "true") return true;
          if (lower === "false") return false;
          issues.push({ path, code: "bad_value", message: \`\${path} must be true or false\` });
          return undefined;
        case "onOff":
          if (lower === "on") return true;
          if (lower === "off") return false;
          issues.push({ path, code: "bad_value", message: \`\${path} must be on or off\` });
          return undefined;
        case "yesNo":
          if (lower === "yes") return true;
          if (lower === "no") return false;
          issues.push({ path, code: "bad_value", message: \`\${path} must be yes or no\` });
          return undefined;
        case "oneZero":
          if (raw === "1") return true;
          if (raw === "0") return false;
          issues.push({ path, code: "bad_value", message: \`\${path} must be 1 or 0\` });
          return undefined;
      }
    }

    export function formatKvBoolean(v: boolean, format: BooleanFileFormat = "trueFalse"): string {
      switch (format) {
        case "trueFalse": return v ? "true" : "false";
        case "onOff": return v ? "on" : "off";
        case "yesNo": return v ? "yes" : "no";
        case "oneZero": return v ? "1" : "0";
      }
    }

    export function formatKvLine(
      k: string,
      value: string | number | boolean,
      stringFormat: StringFileFormat = "auto",
    ): string {
      if (typeof value !== "string") return \`\${k}=\${String(value)}\`;
      if (stringFormat === "raw") return \`\${k}=\${value}\`;
      if (stringFormat === "quoted") {
        return !/["\\\\\\r\\n]/.test(value) ? \`\${k}="\${value}"\` : \`\${k}=\${JSON.stringify(value)}\`;
      }
      if (stringFormat === "singleQuoted") {
        return !value.includes("'") && !/[\\r\\n]/.test(value) ? \`\${k}='\${value}'\` : \`\${k}=\${JSON.stringify(value)}\`;
      }
      const needsQuotes =
        value === "" ||
        /^\\s|\\s$/.test(value) ||
        value.includes("#") ||
        value.includes("=") ||
        value.startsWith('"') ||
        value.startsWith("'") ||
        /[\\r\\n]/.test(value);
      if (!needsQuotes) return \`\${k}=\${value}\`;
      if (!/["\\\\\\r\\n]/.test(value)) return \`\${k}="\${value}"\`;
      if (!value.includes("'") && !/[\\r\\n]/.test(value)) return \`\${k}='\${value}'\`;
      return \`\${k}=\${JSON.stringify(value)}\`;
    }

    export function joinKvLines(lines: readonly string[]): string {
      return lines.length === 0 ? "" : \`\${lines.join("\\n")}\\n\`;
    }

    export interface MarkdownListResult {
      readonly items: string[];
      readonly issues: CodecIssue[];
    }

    /**
     * Parse a flat Markdown list: lines starting with \`- \` are items (their content is trimmed),
     * blank lines are skipped, and every other non-blank line is a \`bad_line\` issue naming its
     * line number. Nested lists, \`*\`/\`+\` bullets, numbered lists and headings are not part of
     * the format: the file is a flat list, full stop.
     */
    export function parseMarkdownList(text: string): MarkdownListResult {
      const items: string[] = [];
      const issues: CodecIssue[] = [];
      const lines = text.split(/\\r?\\n/);
      for (let i = 0; i < lines.length; i++) {
        const line = lines[i] ?? "";
        if (line.trim() === "") continue;
        if (line.startsWith("- ")) {
          items.push(line.slice(2).trim());
          continue;
        }
        issues.push({ path: "", code: "bad_line", message: \`line \${i + 1}: expected a "- " list item\` });
      }
      return { items, issues };
    }

    /** Format items as a flat Markdown list: one \`- item\` line each with a trailing newline. Items must be single-line. */
    export function formatMarkdownList(items: readonly string[]): string {
      return items.length === 0 ? "" : \`\${items.map((item) => \`- \${item}\`).join("\\n")}\\n\`;
    }
  `);
  return w.toString();
}

// ---------------------------------------------------------------------------
// Per-object `<Name>.codec.ts` emitter
// ---------------------------------------------------------------------------

/** The `@default` spellings metadata reads as a database expression. A file has no database, so
 *  they fill nothing. Listed here because the pack accepts a metadata release without the export. */
export const SQL_EXPR_DEFAULTS: ReadonlySet<string> = new Set([
  "now",
  "now()",
  "current_timestamp",
  "current_date",
  "current_time",
  "gen_random_uuid()",
]);

function isJsonbBag(field: MetaField): boolean {
  return field.subType === FIELD_SUBTYPE_STRING && field.attr(FIELD_ATTR_DB_COLUMN_TYPE) === DB_COLUMN_TYPE_JSONB;
}

function isScalarField(field: MetaField): boolean {
  return field.subType !== FIELD_SUBTYPE_OBJECT && field.subType !== FIELD_SUBTYPE_MAP && !isJsonbBag(field);
}

/** Whether `obj` is eligible for `parse<Name>KeyValue` / `format<Name>KeyValue` (every field is a scalar or scalar array). */
export function isKeyValueEligible(obj: MetaObject): boolean {
  const fields = flatSurfaceFields(obj);
  if (fields.length === 0) return false;
  for (const field of fields) {
    if (!isScalarField(field)) return false;
  }
  return true;
}

interface FieldBounds {
  readonly minLength?: number;
  readonly maxLength?: number;
  readonly pattern?: string;
  readonly min?: number;
  readonly max?: number;
  readonly minItems?: number;
  readonly maxItems?: number;
}

function boundsOf(field: MetaField): FieldBounds {
  let minLength: number | undefined;
  let maxLength: number | undefined;
  let pattern: string | undefined;
  let min: number | undefined;
  let max: number | undefined;
  let minItems: number | undefined;
  let maxItems: number | undefined;

  const attrMaxLength = field.attr(FIELD_ATTR_MAX_LENGTH);
  if (typeof attrMaxLength === "number") maxLength = attrMaxLength;

  for (const v of field.validators()) {
    const vMin = v.attr(VALIDATOR_ATTR_MIN);
    const vMax = v.attr(VALIDATOR_ATTR_MAX);
    if (v.subType === VALIDATOR_SUBTYPE_LENGTH) {
      if (typeof vMin === "number") minLength = vMin;
      if (typeof vMax === "number") maxLength = maxLength === undefined ? vMax : Math.min(maxLength, vMax);
    } else if (v.subType === VALIDATOR_SUBTYPE_REGEX) {
      const p = v.attr(VALIDATOR_ATTR_PATTERN);
      if (typeof p === "string") pattern = p;
    } else if (v.subType === VALIDATOR_SUBTYPE_NUMERIC) {
      if (typeof vMin === "number") min = vMin;
      if (typeof vMax === "number") max = vMax;
    } else if (v.subType === VALIDATOR_SUBTYPE_ARRAY) {
      if (typeof vMin === "number") minItems = vMin;
      if (typeof vMax === "number") maxItems = vMax;
    }
  }
  return {
    ...(minLength !== undefined && { minLength }),
    ...(maxLength !== undefined && { maxLength }),
    ...(pattern !== undefined && { pattern }),
    ...(min !== undefined && { min }),
    ...(max !== undefined && { max }),
    ...(minItems !== undefined && { minItems }),
    ...(maxItems !== undefined && { maxItems }),
  };
}

function literalDefaultExpr(field: MetaField): string | undefined {
  const raw = field.attr(FIELD_ATTR_DEFAULT);
  if (raw === undefined || raw === null) return undefined;
  if (field.subType !== FIELD_SUBTYPE_ENUM && typeof raw === "string" && SQL_EXPR_DEFAULTS.has(raw.toLowerCase())) return undefined;
  if (field.resolvedIsArray()) {
    if (Array.isArray(raw)) return JSON.stringify(raw);
    return undefined;
  }
  if (field.subType === FIELD_SUBTYPE_OBJECT || field.subType === FIELD_SUBTYPE_MAP) return undefined;

  const typed = field.defaultValue() ?? raw;
  switch (field.subType) {
    case FIELD_SUBTYPE_INT:
    case FIELD_SUBTYPE_LONG:
    case FIELD_SUBTYPE_CURRENCY:
    case FIELD_SUBTYPE_DOUBLE:
    case FIELD_SUBTYPE_FLOAT: {
      const n = typeof typed === "number" ? typed : typeof typed === "string" ? Number(typed) : Number.NaN;
      return Number.isFinite(n) ? String(n) : undefined;
    }
    case FIELD_SUBTYPE_BOOLEAN: {
      if (typeof typed === "boolean") return String(typed);
      if (typed === "true" || typed === "false") return typed;
      return undefined;
    }
    case FIELD_SUBTYPE_ENUM: {
      if (typeof typed !== "string") return undefined;
      const values = enumValues(field);
      if (values !== undefined && values.length > 0 && !values.includes(typed)) return undefined;
      return str(typed);
    }
    case FIELD_SUBTYPE_DECIMAL: {
      if (typeof typed === "string") return str(typed);
      if (typeof typed === "number" && Number.isFinite(typed)) return str(String(typed));
      return undefined;
    }
    default:
      return typeof typed === "string" ? str(typed) : undefined;
  }
}

const SCALAR_TS: Record<string, string> = {
  [FIELD_SUBTYPE_STRING]: "string",
  [FIELD_SUBTYPE_UUID]: "string",
  [FIELD_SUBTYPE_URI]: "string",
  [FIELD_SUBTYPE_INET]: "string",
  [FIELD_SUBTYPE_DURATION]: "string",
  [FIELD_SUBTYPE_INT]: "number",
  [FIELD_SUBTYPE_LONG]: "number",
  [FIELD_SUBTYPE_DOUBLE]: "number",
  [FIELD_SUBTYPE_FLOAT]: "number",
  [FIELD_SUBTYPE_DECIMAL]: "string",
  [FIELD_SUBTYPE_CURRENCY]: "number",
  [FIELD_SUBTYPE_BOOLEAN]: "boolean",
  [FIELD_SUBTYPE_DATE]: "string",
  [FIELD_SUBTYPE_TIME]: "string",
  [FIELD_SUBTYPE_TIMESTAMP]: "string",
};

interface EnumDecl {
  readonly alias: string;
  readonly valuesConst: string;
  readonly values: readonly string[];
}

function collectEnumDecls(obj: MetaObject, fields: readonly MetaField[]): Map<string, EnumDecl> {
  const byField = new Map<string, EnumDecl>();
  const used = new Set<string>();
  for (const field of fields) {
    if (field.subType !== FIELD_SUBTYPE_ENUM) continue;
    const values = enumValues(field);
    if (values === undefined || values.length === 0) continue;
    let alias = `${obj.name}${toPascalCase(field.name)}`;
    if (used.has(alias)) {
      let n = 2;
      while (used.has(`${alias}${n}`)) n++;
      alias = `${alias}${n}`;
    }
    used.add(alias);
    byField.set(field.name, { alias, valuesConst: `${alias}Values`, values });
  }
  return byField;
}

function importedLocalName(target: MetaObject, usedTargets: Map<string, MetaObject>): string {
  const existing = usedTargets.get(target.name);
  if (existing === undefined || existing === target) {
    usedTargets.set(target.name, target);
    return target.name;
  }
  const pkg = effectivePackage(target);
  const qualified = pkg === undefined ? target.name : `${pkg.split("::").map(toPascalCase).join("")}${target.name}`;
  usedTargets.set(qualified, target);
  return qualified;
}

function fileFormatOf(field: MetaField): string | undefined {
  const raw = field.attr(FIELD_ATTR_FILE_FORMAT);
  return typeof raw === "string" && raw.length > 0 ? raw : undefined;
}

function fileListFormatOf(obj: MetaObject, field: MetaField): FileListFormat | undefined {
  const raw = field.attr(FIELD_ATTR_FILE_LIST_FORMAT);
  if (raw === undefined || raw === null) return undefined;
  if (!field.resolvedIsArray()) {
    throw new FilesCodecError(
      `${obj.name}.${field.name}: @${FIELD_ATTR_FILE_LIST_FORMAT} is only allowed on isArray: true fields`,
    );
  }
  if (!isScalarField(field) && raw !== "json") {
    throw new FilesCodecError(
      `${obj.name}.${field.name}: @${FIELD_ATTR_FILE_LIST_FORMAT} "${String(raw)}" requires a scalar array field`,
    );
  }
  return raw as FileListFormat;
}

function timestampFormatOf(field: MetaField): TimestampFileFormat {
  const fmt = fileFormatOf(field);
  return fmt === "unixSeconds" || fmt === "unixMillis" ? fmt : "iso8601";
}

function dateFormatOf(field: MetaField): DateFileFormat {
  return fileFormatOf(field) === "basicDate" ? "basicDate" : "isoDate";
}

function booleanFormatOf(field: MetaField): BooleanFileFormat {
  const fmt = fileFormatOf(field);
  return fmt === "onOff" || fmt === "yesNo" || fmt === "oneZero" ? fmt : "trueFalse";
}

function stringFormatStyleOf(field: MetaField): StringFileFormat {
  const fmt = fileFormatOf(field);
  return fmt === "quoted" || fmt === "singleQuoted" || fmt === "raw" ? fmt : "auto";
}

function stringFormatOf(field: MetaField, wire: WireFormat): string | undefined {
  const lenient = field.attr(FIELD_ATTR_LENIENT) === true;
  switch (field.subType) {
    case FIELD_SUBTYPE_DATE: return "date";
    case FIELD_SUBTYPE_TIME: return "time";
    case FIELD_SUBTYPE_TIMESTAMP: return field.attr(FIELD_ATTR_LOCAL_TIME) === true ? "localTimestamp" : "timestamp";
    case FIELD_SUBTYPE_UUID: return "uuid";
    case FIELD_SUBTYPE_URI: return lenient ? undefined : "uri";
    case FIELD_SUBTYPE_INET: return lenient ? undefined : "inet";
    case FIELD_SUBTYPE_DURATION: return wire.durations === WIRE_DURATIONS_ISO ? "duration" : undefined;
    case FIELD_SUBTYPE_STRING: {
      const fmt = field.attr(FIELD_ATTR_STRING_FORMAT);
      if (fmt === STRING_FORMAT_EMAIL) return "email";
      if (fmt === STRING_FORMAT_HOSTNAME) return "hostname";
      return undefined;
    }
    default:
      return undefined;
  }
}

function stringOptsExpr(field: MetaField, bounds: FieldBounds, wire: WireFormat): string | undefined {
  const parts: string[] = [];
  if (bounds.minLength !== undefined) parts.push(`minLength: ${bounds.minLength}`);
  if (bounds.maxLength !== undefined) parts.push(`maxLength: ${bounds.maxLength}`);
  if (bounds.pattern !== undefined) parts.push(`pattern: new RegExp(${str(`^(?:${bounds.pattern})$`)})`);
  const fmt = stringFormatOf(field, wire);
  if (fmt !== undefined) parts.push(`format: ${str(fmt)}`);
  return parts.length === 0 ? undefined : `{ ${parts.join(", ")} }`;
}

function numberOptsExpr(subType: string, bounds: FieldBounds): string | undefined {
  const parts: string[] = [];
  if (subType === FIELD_SUBTYPE_INT) parts.push("int32: true");
  if (bounds.min !== undefined) parts.push(`min: ${bounds.min}`);
  if (bounds.max !== undefined) parts.push(`max: ${bounds.max}`);
  return parts.length === 0 ? undefined : `{ ${parts.join(", ")} }`;
}

function decimalOptsExpr(field: MetaField, wire: WireFormat): string | undefined {
  const parts: string[] = [];
  if (wire.decimals !== WIRE_DECIMALS_STRING) parts.push("acceptNumber: true");
  const precision = field.attr(FIELD_ATTR_PRECISION);
  const scale = field.attr(FIELD_ATTR_SCALE);
  if (typeof precision === "number") {
    parts.push(`precision: ${precision}`);
    if (typeof scale === "number") parts.push(`scale: ${scale}`);
  }
  return parts.length === 0 ? undefined : `{ ${parts.join(", ")} }`;
}

function arrayOptsExpr(bounds: FieldBounds): string | undefined {
  const parts: string[] = [];
  if (bounds.minItems !== undefined) parts.push(`minItems: ${bounds.minItems}`);
  if (bounds.maxItems !== undefined) parts.push(`maxItems: ${bounds.maxItems}`);
  return parts.length === 0 ? undefined : `{ ${parts.join(", ")} }`;
}

/** Render a TPH discriminator base's `<Base>.codec.ts`: union type, guards, `decode<Base>`, `encode<Base>`. */
function renderTphBaseCodec(
  obj: MetaObject,
  root: MetaRoot,
  layout: OutputLayout,
  extStyle: ExtStyle,
  keys: FileKeyResolver,
): string {
  const plan = localTphPlan(obj, root)!;
  const selfPath = recordCodecPath(layout, obj);
  const runtimeSpec = contractSpecifier(selfPath, RECORD_CODEC_RUNTIME_FILE, extStyle);
  const discFieldObj = flatSurfaceFields(obj).find((f) => f.name === plan.discriminatorField);
  const discWireKey = discFieldObj !== undefined ? resolveFileKey(discFieldObj, obj, keys) : plan.discriminatorField;

  const w = new TsWriter();
  w.header(
    `// ${GENERATED_HEADER} — ${GENERATED_EDIT_NOTE}`,
    `// Source metadata: ${obj.name} (${obj.fqn()}) — polymorphic record codec`,
  );

  const DecodeResult = w.useType("DecodeResult", runtimeSpec);
  const isPlainObject = w.use("isPlainObject", runtimeSpec);
  const usedTargets = new Map<string, MetaObject>();
  const subs = plan.subtypes.map((sub) => {
    const spec = contractSpecifier(selfPath, recordCodecPath(layout, sub.entity), extStyle);
    const local = importedLocalName(sub.entity, usedTargets);
    return {
      value: sub.value,
      entity: sub.entity,
      typeName: w.useType(sub.entity.name, spec, local),
      decodeFn: w.use(`decode${sub.entity.name}`, spec, `decode${local}`),
      encodeFn: w.use(`encode${sub.entity.name}`, spec, `encode${local}`),
    };
  });

  w.line(`export type ${obj.name} = ${subs.map((s) => s.typeName).join(" | ")};`);

  for (const sub of subs) {
    w.blank();
    w.doc(`True when value is a ${sub.entity.name} (${plan.discriminatorField} === ${str(sub.value)}).`);
    w.block(`export function is${sub.entity.name}(value: ${obj.name}): value is ${sub.typeName} {`, () => {
      w.line(`return ${propAccess("value", plan.discriminatorField)} === ${str(sub.value)};`);
    });
  }

  w.blank();
  w.doc(
    `Decode \`${obj.name}\`, dispatching on \`${discWireKey}\`.`,
    "An unrecognized discriminator value returns an issue with code `unknown_variant`.",
  );
  w.block(`export function decode${obj.name}(raw: unknown): ${DecodeResult}<${obj.name}> {`, () => {
    w.block(`if (!${isPlainObject}(raw)) {`, () => {
      w.line(`return { ok: false, issues: [{ path: "", code: "bad_type", message: "expected an object" }] };`);
    });
    w.line(`const disc = ${propAccess("raw", discWireKey)};`);
    w.block("if (disc === undefined || disc === null) {", () => {
      w.line(
        `return { ok: false, issues: [{ path: ${str(discWireKey)}, code: "required", message: ${str(`${discWireKey} is required`)} }] };`,
      );
    });
    w.block('if (typeof disc !== "string") {', () => {
      w.line(
        `return { ok: false, issues: [{ path: ${str(discWireKey)}, code: "bad_type", message: ${str(`${discWireKey} must be a string`)} }] };`,
      );
    });
    w.block("switch (disc) {", () => {
      for (const sub of subs) {
        w.line(`case ${str(sub.value)}: return ${sub.decodeFn}(raw);`);
      }
      w.line(
        `default: return { ok: false, issues: [{ path: ${str(discWireKey)}, code: "unknown_variant", message: \`unknown ${discWireKey} "\${disc}"\` }] };`,
      );
    });
  });

  w.blank();
  w.doc(`Encode \`${obj.name}\` to a plain JSON-ready object.`);
  w.block(`export function encode${obj.name}(value: ${obj.name}): Record<string, unknown> {`, () => {
    w.block(`switch (${propAccess("value", plan.discriminatorField)}) {`, () => {
      for (const sub of subs) {
        w.line(`case ${str(sub.value)}: return ${sub.encodeFn}(value);`);
      }
    });
  });

  return w.toString();
}

export interface RenderRecordCodecOptions {
  /** How to handle database-generated primary keys. */
  readonly databaseKeys?: "include" | "omit";
  /** How to handle optional fields without defaults. */
  readonly optionalFields?: "null" | "omit";
}

/** Render `<Name>.codec.ts` for one selected object. */
export function renderRecordCodec(
  obj: MetaObject,
  root: MetaRoot,
  layout: OutputLayout,
  extStyle: ExtStyle,
  keys: FileKeyResolver = "literal",
  options: RenderRecordCodecOptions = {},
): string {
  if (localTphPlan(obj, root) !== null) return renderTphBaseCodec(obj, root, layout, extStyle, keys);

  const selfPath = recordCodecPath(layout, obj);
  const runtimeSpec = contractSpecifier(selfPath, RECORD_CODEC_RUNTIME_FILE, extStyle);
  const allFields = flatSurfaceFields(obj);
  const fields = filterFieldsForCodec(obj, allFields, options);
  const pk = new Set<string>(obj.primaryIdentity()?.fields ?? []);
  const pin = tphDiscriminatorPin(obj);
  const wire = wireFormatOf(root);
  const enums = collectEnumDecls(obj, fields);
  const usedTargets = new Map<string, MetaObject>();
  const kvEligible = isKeyValueEligible(obj);
  const optionalFieldsMode = options.optionalFields ?? "null";

  const w = new TsWriter();
  w.header(
    `// ${GENERATED_HEADER} — ${GENERATED_EDIT_NOTE}`,
    `// Source metadata: ${obj.name} (${obj.fqn()}) — zero-dependency record codec`,
  );

  const targetImport = (target: MetaObject) => {
    const spec = contractSpecifier(selfPath, recordCodecPath(layout, target), extStyle);
    const local = importedLocalName(target, usedTargets);
    return {
      typeName: w.useType(target.name, spec, local),
      decodeFn: w.use(`decode${target.name}`, spec, `decode${local}`),
      encodeFn: w.use(`encode${target.name}`, spec, `encode${local}`),
    };
  };

  const elementTsType = (field: MetaField): string => {
    if (isJsonbBag(field)) return "unknown";
    if (field.subType === FIELD_SUBTYPE_ENUM) {
      return enums.get(field.name)?.alias ?? "string";
    }
    if (field.subType === FIELD_SUBTYPE_OBJECT) {
      const ref = field.attr(FIELD_ATTR_OBJECT_REF);
      const target = typeof ref === "string" && ref.length > 0 ? objectRefTarget(field) : undefined;
      if (target !== undefined) return targetImport(target).typeName;
      return "Record<string, unknown>";
    }
    if (field.subType === FIELD_SUBTYPE_MAP) {
      const ref = field.attr(FIELD_ATTR_OBJECT_REF);
      const target = typeof ref === "string" && ref.length > 0 ? objectRefTarget(field) : undefined;
      if (target !== undefined) return `Record<string, ${targetImport(target).typeName}>`;
      const vt = field.attr(FIELD_ATTR_VALUE_TYPE);
      const scalar = (typeof vt === "string" ? SCALAR_TS[vt] : undefined) ?? "string";
      return `Record<string, ${scalar}>`;
    }
    return SCALAR_TS[field.subType] ?? "unknown";
  };

  interface FieldPlan {
    readonly field: MetaField;
    readonly idx: number;
    readonly wireKey: string;
    readonly isPin: boolean;
    readonly required: boolean;
    readonly defaultExpr: string | undefined;
    readonly nullable: boolean;
    readonly optionalOmit: boolean;
    readonly tsType: string;
    readonly bounds: FieldBounds;
    readonly listFormat: FileListFormat | undefined;
  }

  const seenWireKeys = new Map<string, string>();
  const plans: FieldPlan[] = fields.map((field, idx) => {
    const wireKey = resolveFileKey(field, obj, keys);
    const prev = seenWireKeys.get(wireKey);
    if (prev !== undefined) {
      throw new FilesCodecError(
        `${obj.name}: fields "${prev}" and "${field.name}" both map to file key "${wireKey}"`,
      );
    }
    seenWireKeys.set(wireKey, field.name);

    const listFormat = fileListFormatOf(obj, field);
    const isPin = pin !== undefined && field.name === pin.fieldName;
    const required = isPin || pk.has(field.name) || isRequired(field);
    const defaultExpr = isPin ? undefined : literalDefaultExpr(field);
    const base = isPin ? str(pin.value) : elementTsType(field);
    const full = !isPin && field.resolvedIsArray() ? (base.includes("|") ? `(${base})[]` : `${base}[]`) : base;
    const optional = !isPin && !required && defaultExpr === undefined;
    const nullable = optional && full !== "unknown";
    const optionalOmit = optionalFieldsMode === "omit" && optional;
    const tsType = nullable && !optionalOmit ? `${full} | null` : full;
    return { field, idx, wireKey, isPin, required, defaultExpr, nullable, optionalOmit, tsType, bounds: boundsOf(field), listFormat };
  });

  // 1. Enum constants & literal union types.
  for (const decl of enums.values()) {
    w.line("export const ", decl.valuesConst, " = ", arr(decl.values.map(str)), " as const;");
    w.line(`export type ${decl.alias} = (typeof ${decl.valuesConst})[number];`);
    w.blank();
  }

  // 2. Interface (logical camelCase field names).
  w.block(`export interface ${obj.name} {`, () => {
    for (const p of plans) {
      const fieldMarker = p.optionalOmit ? "?" : "";
      w.line(`${key(p.field.name)}${fieldMarker}: ${p.tsType};`);
    }
  });

  const singleValueCheckExpr = (
    field: MetaField,
    bounds: FieldBounds,
    valExpr: string,
    pathExpr: string,
  ): string => {
    if (isJsonbBag(field)) return valExpr;
    switch (field.subType) {
      case FIELD_SUBTYPE_INT:
      case FIELD_SUBTYPE_LONG:
      case FIELD_SUBTYPE_CURRENCY: {
        const fn = w.use("checkInt", runtimeSpec);
        const opts = numberOptsExpr(field.subType, bounds);
        return opts === undefined ? `${fn}(${valExpr}, ${pathExpr}, issues)` : `${fn}(${valExpr}, ${pathExpr}, issues, ${opts})`;
      }
      case FIELD_SUBTYPE_DOUBLE:
      case FIELD_SUBTYPE_FLOAT: {
        const fn = w.use("checkNumber", runtimeSpec);
        const opts = numberOptsExpr(field.subType, bounds);
        return opts === undefined ? `${fn}(${valExpr}, ${pathExpr}, issues)` : `${fn}(${valExpr}, ${pathExpr}, issues, ${opts})`;
      }
      case FIELD_SUBTYPE_BOOLEAN: {
        const boolFmt = booleanFormatOf(field);
        if (boolFmt !== "trueFalse") {
          const fn = w.use("checkFormattedBoolean", runtimeSpec);
          return `${fn}(${valExpr}, ${pathExpr}, ${str(boolFmt)}, issues)`;
        }
        const fn = w.use("checkBoolean", runtimeSpec);
        return `${fn}(${valExpr}, ${pathExpr}, issues)`;
      }
      case FIELD_SUBTYPE_TIMESTAMP: {
        const tsFmt = timestampFormatOf(field);
        if (tsFmt !== "iso8601") {
          const fn = w.use("checkUnixTimestamp", runtimeSpec);
          return `${fn}(${valExpr}, ${pathExpr}, ${str(tsFmt)}, issues)`;
        }
        const fn = w.use("checkString", runtimeSpec);
        const opts = stringOptsExpr(field, bounds, wire);
        return opts === undefined ? `${fn}(${valExpr}, ${pathExpr}, issues)` : `${fn}(${valExpr}, ${pathExpr}, issues, ${opts})`;
      }
      case FIELD_SUBTYPE_DATE: {
        if (dateFormatOf(field) === "basicDate") {
          const fn = w.use("checkBasicDate", runtimeSpec);
          return `${fn}(${valExpr}, ${pathExpr}, issues)`;
        }
        const fn = w.use("checkString", runtimeSpec);
        const opts = stringOptsExpr(field, bounds, wire);
        return opts === undefined ? `${fn}(${valExpr}, ${pathExpr}, issues)` : `${fn}(${valExpr}, ${pathExpr}, issues, ${opts})`;
      }
      case FIELD_SUBTYPE_DECIMAL: {
        const fn = w.use("checkDecimal", runtimeSpec);
        const opts = decimalOptsExpr(field, wire);
        return opts === undefined ? `${fn}(${valExpr}, ${pathExpr}, issues)` : `${fn}(${valExpr}, ${pathExpr}, issues, ${opts})`;
      }
      case FIELD_SUBTYPE_ENUM: {
        const decl = enums.get(field.name);
        if (decl !== undefined) {
          const fn = w.use("checkEnum", runtimeSpec);
          return `${fn}(${valExpr}, ${pathExpr}, ${decl.valuesConst}, issues)`;
        }
        const fn = w.use("checkString", runtimeSpec);
        return `${fn}(${valExpr}, ${pathExpr}, issues)`;
      }
      case FIELD_SUBTYPE_OBJECT: {
        const ref = field.attr(FIELD_ATTR_OBJECT_REF);
        const target = typeof ref === "string" && ref.length > 0 ? objectRefTarget(field) : undefined;
        if (target !== undefined) {
          const imp = targetImport(target);
          const prefix = w.use("prefixIssues", runtimeSpec);
          return `((_v) => { const _r = ${imp.decodeFn}(_v); if (_r.ok) return _r.value; issues.push(...${prefix}(_r.issues, ${pathExpr})); return undefined; })(${valExpr})`;
        }
        const isObj = w.use("isPlainObject", runtimeSpec);
        return `(${isObj}(${valExpr}) ? ${valExpr} : (issues.push({ path: ${pathExpr}, code: "bad_type", message: \`\${${pathExpr}} must be an object\` }), undefined))`;
      }
      case FIELD_SUBTYPE_MAP: {
        const checkMap = w.use("checkMap", runtimeSpec);
        const ref = field.attr(FIELD_ATTR_OBJECT_REF);
        const target = typeof ref === "string" && ref.length > 0 ? objectRefTarget(field) : undefined;
        if (target !== undefined) {
          const imp = targetImport(target);
          const prefix = w.use("prefixIssues", runtimeSpec);
          return `${checkMap}(${valExpr}, ${pathExpr}, issues, (_v, _p, _i) => { const _r = ${imp.decodeFn}(_v); if (_r.ok) return _r.value; _i.push(...${prefix}(_r.issues, _p)); return undefined; })`;
        }
        const vt = field.attr(FIELD_ATTR_VALUE_TYPE);
        const scalarSubType = typeof vt === "string" ? vt : FIELD_SUBTYPE_STRING;
        const inner = scalarMapCheckExpr(scalarSubType, "_v", "_p", "_i");
        return `${checkMap}(${valExpr}, ${pathExpr}, issues, (_v, _p, _i) => ${inner})`;
      }
      default: {
        const fn = w.use("checkString", runtimeSpec);
        const opts = stringOptsExpr(field, bounds, wire);
        return opts === undefined ? `${fn}(${valExpr}, ${pathExpr}, issues)` : `${fn}(${valExpr}, ${pathExpr}, issues, ${opts})`;
      }
    }
  };

  const scalarMapCheckExpr = (subType: string, valExpr: string, pathExpr: string, issuesExpr: string): string => {
    switch (subType) {
      case FIELD_SUBTYPE_INT:
        return `${w.use("checkInt", runtimeSpec)}(${valExpr}, ${pathExpr}, ${issuesExpr}, { int32: true })`;
      case FIELD_SUBTYPE_LONG:
      case FIELD_SUBTYPE_CURRENCY:
        return `${w.use("checkInt", runtimeSpec)}(${valExpr}, ${pathExpr}, ${issuesExpr})`;
      case FIELD_SUBTYPE_DOUBLE:
      case FIELD_SUBTYPE_FLOAT:
        return `${w.use("checkNumber", runtimeSpec)}(${valExpr}, ${pathExpr}, ${issuesExpr})`;
      case FIELD_SUBTYPE_BOOLEAN:
        return `${w.use("checkBoolean", runtimeSpec)}(${valExpr}, ${pathExpr}, ${issuesExpr})`;
      case FIELD_SUBTYPE_DECIMAL: {
        const opts = wire.decimals !== WIRE_DECIMALS_STRING ? ", { acceptNumber: true }" : "";
        return `${w.use("checkDecimal", runtimeSpec)}(${valExpr}, ${pathExpr}, ${issuesExpr}${opts})`;
      }
      case FIELD_SUBTYPE_DATE:
        return `${w.use("checkString", runtimeSpec)}(${valExpr}, ${pathExpr}, ${issuesExpr}, { format: "date" })`;
      case FIELD_SUBTYPE_TIME:
        return `${w.use("checkString", runtimeSpec)}(${valExpr}, ${pathExpr}, ${issuesExpr}, { format: "time" })`;
      case FIELD_SUBTYPE_TIMESTAMP:
        return `${w.use("checkString", runtimeSpec)}(${valExpr}, ${pathExpr}, ${issuesExpr}, { format: "timestamp" })`;
      case FIELD_SUBTYPE_UUID:
        return `${w.use("checkString", runtimeSpec)}(${valExpr}, ${pathExpr}, ${issuesExpr}, { format: "uuid" })`;
      case FIELD_SUBTYPE_URI:
        return `${w.use("checkString", runtimeSpec)}(${valExpr}, ${pathExpr}, ${issuesExpr}, { format: "uri" })`;
      case FIELD_SUBTYPE_INET:
        return `${w.use("checkString", runtimeSpec)}(${valExpr}, ${pathExpr}, ${issuesExpr}, { format: "inet" })`;
      case FIELD_SUBTYPE_DURATION: {
        const opts = wire.durations === WIRE_DURATIONS_ISO ? ', { format: "duration" }' : "";
        return `${w.use("checkString", runtimeSpec)}(${valExpr}, ${pathExpr}, ${issuesExpr}${opts})`;
      }
      default:
        return `${w.use("checkString", runtimeSpec)}(${valExpr}, ${pathExpr}, ${issuesExpr})`;
    }
  };

  // 3. decode<Name>(raw: unknown): DecodeResult<Name>
  const DecodeResult = w.useType("DecodeResult", runtimeSpec);
  const CodecIssue = w.useType("CodecIssue", runtimeSpec);
  const isPlainObject = w.use("isPlainObject", runtimeSpec);

  w.blank();
  w.doc(`Decode an unknown JSON value into \`${obj.name}\`. Unknown members are ignored.`);
  w.block(`export function decode${obj.name}(raw: unknown): ${DecodeResult}<${obj.name}> {`, () => {
    w.block(`if (!${isPlainObject}(raw)) {`, () => {
      w.line(`return { ok: false, issues: [{ path: "", code: "bad_type", message: "expected an object" }] };`);
    });
    w.line(`const issues: ${CodecIssue}[] = [];`);
    for (const p of plans) {
      const f = p.field;
      const rVar = `r_${p.idx}`;
      const vVar = `v_${p.idx}`;
      const pathLit = str(p.wireKey);
      w.line(`const ${rVar} = ${propAccess("raw", p.wireKey)};`);
      if (p.isPin && pin !== undefined) {
        w.line(`const ${vVar}: ${p.tsType} = ${str(pin.value)};`);
        w.open(`if (${rVar} === undefined || ${rVar} === null) {`);
        w.line(`issues.push({ path: ${pathLit}, code: "required", message: ${str(`${p.wireKey} is required`)} });`);
        w.reopen(`} else if (typeof ${rVar} !== "string") {`);
        w.line(`issues.push({ path: ${pathLit}, code: "bad_type", message: ${str(`${p.wireKey} must be a string`)} });`);
        w.reopen(`} else if (${rVar} !== ${str(pin.value)}) {`);
        w.line(`issues.push({ path: ${pathLit}, code: "bad_value", message: ${str(`${p.wireKey} must be "${pin.value}"`)} });`);
        w.close("}");
        continue;
      }

      const decodeExpr = f.resolvedIsArray()
        ? p.listFormat !== undefined && p.listFormat !== "json"
          ? (() => {
              const fn = w.use("checkDelimitedList", runtimeSpec);
              const itemExpr = kvScalarCheckExpr(w, f, p.bounds, wire, runtimeSpec, enums, "_item", "_itemPath", "_issues");
              const opts = arrayOptsExpr(p.bounds);
              return opts === undefined
                ? `${fn}(${rVar}, ${pathLit}, ${str(p.listFormat)}, issues, (_item, _itemPath, _issues) => ${itemExpr})`
                : `${fn}(${rVar}, ${pathLit}, ${str(p.listFormat)}, issues, (_item, _itemPath, _issues) => ${itemExpr}, ${opts})`;
            })()
          : (() => {
              const checkArray = w.use("checkArray", runtimeSpec);
              const itemExpr = singleValueCheckExpr(f, p.bounds, "_item", "_itemPath");
              const opts = arrayOptsExpr(p.bounds);
              return opts === undefined
                ? `${checkArray}(${rVar}, ${pathLit}, issues, (_item, _itemPath) => ${itemExpr})`
                : `${checkArray}(${rVar}, ${pathLit}, issues, (_item, _itemPath) => ${itemExpr}, ${opts})`;
            })()
        : singleValueCheckExpr(f, p.bounds, rVar, pathLit);

      w.line(`let ${vVar}: ${p.tsType} | undefined;`);
      if (p.defaultExpr !== undefined) {
        if (p.required) {
          w.open(`if (${rVar} === undefined) {`);
          w.line(`${vVar} = ${p.defaultExpr};`);
          w.reopen(`} else if (${rVar} === null) {`);
          w.line(`issues.push({ path: ${pathLit}, code: "required", message: ${str(`${p.wireKey} is required`)} });`);
          w.reopen("} else {");
          w.line(`${vVar} = ${decodeExpr};`);
          w.close("}");
        } else {
          w.open(`if (${rVar} === undefined || ${rVar} === null) {`);
          w.line(`${vVar} = ${p.defaultExpr};`);
          w.reopen("} else {");
          w.line(`${vVar} = ${decodeExpr};`);
          w.close("}");
        }
      } else if (p.required) {
        w.open(`if (${rVar} === undefined || ${rVar} === null) {`);
        w.line(`issues.push({ path: ${pathLit}, code: "required", message: ${str(`${p.wireKey} is required`)} });`);
        w.reopen("} else {");
        w.line(`${vVar} = ${decodeExpr};`);
        w.close("}");
      } else if (p.optionalOmit) {
        // When optionalFields: "omit", leave the value undefined instead of setting to null
        w.open(`if (${rVar} === undefined || ${rVar} === null) {`);
        w.line(`${vVar} = undefined;`);
        w.reopen("} else {");
        w.line(`${vVar} = ${decodeExpr};`);
        w.close("}");
      } else {
        w.open(`if (${rVar} === undefined || ${rVar} === null) {`);
        w.line(`${vVar} = null;`);
        w.reopen("} else {");
        w.line(`${vVar} = ${decodeExpr};`);
        w.close("}");
      }
    }
    w.line("if (issues.length > 0) return { ok: false, issues };");
    w.block("return {", () => {
      w.line("ok: true,");
      w.block("value: {", () => {
        for (const p of plans) {
          if (p.optionalOmit) {
            // When optionalFields: "omit", only include the field if it has a value
            w.line(`...v_${p.idx} !== undefined ? { ${key(p.field.name)}: v_${p.idx} as ${p.tsType} } : {},`);
          } else {
            w.line(`${key(p.field.name)}: v_${p.idx} as ${p.tsType},`);
          }
        }
      }, "},");
    }, "};");
  });

  // 4. encode<Name>(value: Name): Record<string, unknown>
  w.blank();
  const encodeDoc = optionalFieldsMode === "omit"
    ? `Encode \`${obj.name}\` to a plain JSON-ready object in model order (absent optional fields omitted).`
    : `Encode \`${obj.name}\` to a plain JSON-ready object in model order (optional fields written as null).`;
  w.doc(encodeDoc);
  w.block(`export function encode${obj.name}(value: ${obj.name}): Record<string, unknown> {`, () => {
    w.block("return {", () => {
      for (const p of plans) {
        const f = p.field;
        if (p.isPin && pin !== undefined) {
          w.line(`${key(p.wireKey)}: ${str(pin.value)},`);
          continue;
        }
        const acc = propAccess("value", f.name);
        if (p.optionalOmit) {
          // When optionalFields: "omit", only include the field if it has a value
          w.line(`...${acc} !== undefined && ${acc} !== null ? { ${key(p.wireKey)}: ${encodeFieldExpr(w, runtimeSpec, f, acc, false, p.listFormat, targetImport)} } : {},`);
        } else {
          const expr = encodeFieldExpr(w, runtimeSpec, f, acc, p.nullable, p.listFormat, targetImport);
          w.line(`${key(p.wireKey)}: ${expr},`);
        }
      }
    }, "};");
  });

  // 4b. rewrite<Name>(raw, changes?): a faithful rewrite — every source member survives as
  // written (nested objects included) unless `changes` replaces it, and nothing is null-filled.
  const clearable = plans.filter((p) => p.optionalOmit);
  const changesType = clearable.length === 0
    ? `Partial<${obj.name}>`
    : `Omit<Partial<${obj.name}>, ${clearable.map((p) => str(p.field.name)).join(" | ")}> & { ${clearable.map((p) => `${key(p.field.name)}?: ${p.tsType} | null`).join("; ")} }`;
  w.blank();
  w.doc(
    `Rewrite a raw \`${obj.name}\` record: validate the source, apply \`changes\`, and return the record to write back.`,
    "",
    "Members that `changes` leaves unset (or `undefined`) are kept exactly as the source holds them, unknown ones",
    `included, and declared members the source does not carry are not added. The source is validated; \`changes\``,
    `are applied as given, so validate untrusted changes with \`decode${obj.name}\` first.`,
    ...(clearable.length === 0 ? [] : ["A `null` change to an optional field takes its key out of the record."]),
  );
  w.block(
    `export function rewrite${obj.name}(raw: unknown, changes?: ${changesType}): ${DecodeResult}<Record<string, unknown>> {`,
    () => {
      w.line(`const dec = decode${obj.name}(raw);`);
      // `=== false`, not `!dec.ok`: under a non-strict consumer tsconfig, negation does not
      // narrow a named-interface union member, and the emitted code must compile under both.
      w.line(`if (dec.ok === false) return dec;`);
      w.line(`const changed = changes ?? ({} as ${changesType});`);
      w.line(`const out: Record<string, unknown> = { ...(raw as Record<string, unknown>) };`);
      for (const p of plans) {
        if (p.isPin && pin !== undefined) continue;
        const f = p.field;
        const cVar = `c_${p.idx}`;
        // When optionalFields: "omit", don't null-fill in rewrite either
        const nullableForEncode = p.optionalOmit ? false : p.nullable;
        const encChanged = encodeFieldExpr(w, runtimeSpec, f, cVar, nullableForEncode, p.listFormat, targetImport);
        w.line(`const ${cVar} = ${propAccess("changed", f.name)};`);
        const assign = `if (${cVar} !== undefined) out[${str(p.wireKey)}] = ${encChanged};`;
        if (p.optionalOmit) {
          w.line(`if (${cVar} === null) delete out[${str(p.wireKey)}];`);
          w.line(`else ${assign}`);
        } else {
          w.line(assign);
        }
      }
      w.line(`return { ok: true, value: out };`);
    },
  );

  // 5. Key=value text codec for objects whose fields are all scalars or scalar arrays.
  if (kvEligible) {
    const allHaveFallback = plans.every((p) => p.isPin || p.defaultExpr !== undefined || p.nullable);
    const kvReturnType = allHaveFallback
      ? `${w.useType("KeyValueResult", runtimeSpec)}<${obj.name}>`
      : `${w.useType("KeyValuePartialResult", runtimeSpec)}<${obj.name}>`;
    const parseKeyValueLines = w.use("parseKeyValueLines", runtimeSpec);

    w.blank();
    w.doc(
      `Parse flat \`key=value\` text into \`${obj.name}\`. Blank lines and \`#\` comments are skipped,`,
      "the last duplicate key wins, one pair of surrounding quotes is stripped (unless `@fileFormat: \"raw\"`), and a bad value falls back to its `@default`.",
    );
    w.block(`export function parse${obj.name}KeyValue(text: string): ${kvReturnType} {`, () => {
      w.line(`const { entries, issues } = ${parseKeyValueLines}(text);`);
      for (const p of plans) {
        const f = p.field;
        const eVar = `e_${p.idx}`;
        const vVar = `v_${p.idx}`;
        const pathLit = str(p.wireKey);
        w.line(`const ${eVar} = entries.get(${pathLit});`);

        if (p.isPin && pin !== undefined) {
          w.line(`const ${vVar}: ${p.tsType} = ${str(pin.value)};`);
          w.block(`if (${eVar} !== undefined && ${eVar}.value !== ${str(pin.value)}) {`, () => {
            w.line(`issues.push({ path: ${pathLit}, code: "bad_value", message: ${str(`${p.wireKey} must be "${pin.value}"`)} });`);
          });
          continue;
        }

        const isRawString = !f.resolvedIsArray() && f.subType === FIELD_SUBTYPE_STRING && stringFormatStyleOf(f) === "raw";
        const entryValExpr = isRawString ? `${eVar}.raw` : `${eVar}.value`;
        const kvCheck = f.resolvedIsArray()
          ? (() => {
              const fn = w.use("parseKvList", runtimeSpec);
              const listFmt = p.listFormat ?? "comma";
              const itemExpr = kvScalarCheckExpr(w, f, p.bounds, wire, runtimeSpec, enums, "_item", "_itemPath", "_issues");
              const opts = arrayOptsExpr(p.bounds);
              if (listFmt === "json") {
                const jsonItemExpr = singleValueCheckExpr(f, p.bounds, "_jItem", "_jPath");
                return `${fn}(${entryValExpr}, ${pathLit}, "json", issues, (_item, _itemPath, _issues) => ${itemExpr}, ${opts ?? "undefined"}, (_jItem, _jPath) => ${jsonItemExpr})`;
              }
              return opts === undefined
                ? `${fn}(${entryValExpr}, ${pathLit}, ${str(listFmt)}, issues, (_item, _itemPath, _issues) => ${itemExpr})`
                : `${fn}(${entryValExpr}, ${pathLit}, ${str(listFmt)}, issues, (_item, _itemPath, _issues) => ${itemExpr}, ${opts})`;
            })()
          : kvScalarCheckExpr(w, f, p.bounds, wire, runtimeSpec, enums, entryValExpr, pathLit, "issues");

        const fallback = p.defaultExpr ?? (p.nullable && !p.optionalOmit ? "null" : undefined);
        if (fallback !== undefined || p.optionalOmit) {
          w.line(fallback !== undefined ? `let ${vVar}: ${p.tsType} = ${fallback};` : `let ${vVar}: ${p.tsType} | undefined;`);
          w.block(`if (${eVar} !== undefined) {`, () => {
            w.line(`const parsed = ${kvCheck};`);
            w.line(`if (parsed !== undefined) ${vVar} = parsed;`);
          });
        } else {
          w.line(`let ${vVar}: ${p.tsType} | undefined;`);
          w.open(`if (${eVar} === undefined) {`);
          w.line(`issues.push({ path: ${pathLit}, code: "required", message: ${str(`${p.wireKey} is required`)} });`);
          w.reopen("} else {");
          w.line(`${vVar} = ${kvCheck};`);
          w.close("}");
        }
      }

      if (allHaveFallback) {
        w.block("return {", () => {
          w.line("ok: issues.length === 0,");
          w.block("value: {", () => {
            for (const p of plans) {
              if (p.optionalOmit) {
                w.line(`...v_${p.idx} !== undefined ? { ${key(p.field.name)}: v_${p.idx} } : {},`);
              } else {
                w.line(`${key(p.field.name)}: v_${p.idx},`);
              }
            }
          }, "},");
          w.line("issues,");
        }, "};");
      } else {
        w.line(`const partial: Partial<${obj.name}> = {};`);
        for (const p of plans) {
          w.line(`if (v_${p.idx} !== undefined) ${propAccess("partial", p.field.name)} = v_${p.idx};`);
        }
        w.line(`if (issues.length > 0) return { ok: false, value: partial, issues };`);
        w.line(`return { ok: true, value: partial as ${obj.name}, issues };`);
      }
    });

    const formatKvLine = w.use("formatKvLine", runtimeSpec);
    const joinKvLines = w.use("joinKvLines", runtimeSpec);
    w.blank();
    w.doc(`Format \`${obj.name}\` as flat \`key=value\` text in model order.`);
    w.block(`export function format${obj.name}KeyValue(value: ${obj.name}): string {`, () => {
      w.line("const lines: string[] = [];");
      for (const p of plans) {
        const f = p.field;
        if (p.isPin && pin !== undefined) {
          w.line(`lines.push(${formatKvLine}(${str(p.wireKey)}, ${str(pin.value)}));`);
          continue;
        }
        const acc = propAccess("value", f.name);
        const formatted = formatKvFieldExpr(w, runtimeSpec, f, acc, p.listFormat);
        const strStyle = !f.resolvedIsArray() && f.subType === FIELD_SUBTYPE_STRING ? stringFormatStyleOf(f) : "auto";
        const lineCall =
          strStyle === "auto"
            ? `${formatKvLine}(${str(p.wireKey)}, ${formatted})`
            : `${formatKvLine}(${str(p.wireKey)}, ${formatted}, ${str(strStyle)})`;
        if (p.nullable) {
          w.block(`if (${acc} !== null && ${acc} !== undefined) {`, () => {
            w.line(`lines.push(${lineCall});`);
          });
        } else {
          w.line(`lines.push(${lineCall});`);
        }
      }
      w.line(`return ${joinKvLines}(lines);`);
    });
  }

  return w.toString();
}

function encodeScalarExpr(w: TsWriter, runtimeSpec: string, field: MetaField, expr: string): string {
  if (field.subType === FIELD_SUBTYPE_TIMESTAMP) {
    const tsFmt = timestampFormatOf(field);
    if (tsFmt !== "iso8601") {
      return `${w.use("encodeUnixTimestamp", runtimeSpec)}(${expr}, ${str(tsFmt)})`;
    }
  } else if (field.subType === FIELD_SUBTYPE_DATE) {
    if (dateFormatOf(field) === "basicDate") {
      return `${w.use("encodeBasicDate", runtimeSpec)}(${expr})`;
    }
  } else if (field.subType === FIELD_SUBTYPE_BOOLEAN) {
    const boolFmt = booleanFormatOf(field);
    if (boolFmt !== "trueFalse") {
      return `${w.use("encodeFormattedBoolean", runtimeSpec)}(${expr}, ${str(boolFmt)})`;
    }
  }
  return expr;
}

function encodeFieldExpr(
  w: TsWriter,
  runtimeSpec: string,
  field: MetaField,
  acc: string,
  nullable: boolean,
  listFormat: FileListFormat | undefined,
  targetImport: (target: MetaObject) => { readonly typeName: string; readonly decodeFn: string; readonly encodeFn: string },
): string {
  if (isJsonbBag(field)) return `${acc} ?? null`;

  if (field.subType === FIELD_SUBTYPE_OBJECT) {
    const ref = field.attr(FIELD_ATTR_OBJECT_REF);
    const target = typeof ref === "string" && ref.length > 0 ? objectRefTarget(field) : undefined;
    if (target !== undefined) {
      const imp = targetImport(target);
      if (field.resolvedIsArray()) {
        return nullable
          ? `${acc} === null ? null : ${acc}.map((_item) => ${imp.encodeFn}(_item))`
          : `${acc}.map((_item) => ${imp.encodeFn}(_item))`;
      }
      return nullable ? `${acc} === null ? null : ${imp.encodeFn}(${acc})` : `${imp.encodeFn}(${acc})`;
    }
    if (field.resolvedIsArray()) {
      return nullable ? `${acc} === null ? null : [...${acc}]` : `[...${acc}]`;
    }
    return nullable ? `${acc} ?? null` : `{ ...${acc} }`;
  }

  if (field.subType === FIELD_SUBTYPE_MAP) {
    const ref = field.attr(FIELD_ATTR_OBJECT_REF);
    const target = typeof ref === "string" && ref.length > 0 ? objectRefTarget(field) : undefined;
    const isArray = field.resolvedIsArray();
    const item = isArray ? "_m" : acc;
    let mapExpr = `{ ...${item} }`;
    if (target !== undefined) {
      const imp = targetImport(target);
      mapExpr = `Object.fromEntries(Object.entries(${item}).map(([_k, _v]) => [_k, ${imp.encodeFn}(_v)]))`;
    }
    const expr = isArray ? `${acc}.map((_m) => (${mapExpr}))` : mapExpr;
    return nullable ? `${acc} === null ? null : ${expr}` : expr;
  }

  if (field.resolvedIsArray()) {
    const itemEncoded = encodeScalarExpr(w, runtimeSpec, field, "_item");
    const mapped = itemEncoded === "_item" ? `[...${acc}]` : `${acc}.map((_item) => ${itemEncoded})`;
    if (listFormat !== undefined && listFormat !== "json") {
      const fmtFn = w.use("formatDelimitedList", runtimeSpec);
      const expr = `${fmtFn}(${mapped}, ${str(listFormat)})`;
      return nullable ? `${acc} === null ? null : ${expr}` : expr;
    }
    return nullable ? `${acc} === null ? null : ${mapped}` : mapped;
  }

  const encoded = encodeScalarExpr(w, runtimeSpec, field, acc);
  if (encoded === acc) return nullable ? `${acc} ?? null` : acc;
  return nullable ? `${acc} === null ? null : ${encoded}` : encoded;
}

function formatKvScalarExpr(w: TsWriter, runtimeSpec: string, field: MetaField, expr: string): string {
  if (field.subType === FIELD_SUBTYPE_TIMESTAMP) {
    const tsFmt = timestampFormatOf(field);
    if (tsFmt !== "iso8601") {
      return `${w.use("encodeUnixTimestamp", runtimeSpec)}(${expr}, ${str(tsFmt)})`;
    }
  } else if (field.subType === FIELD_SUBTYPE_DATE) {
    if (dateFormatOf(field) === "basicDate") {
      return `${w.use("encodeBasicDate", runtimeSpec)}(${expr})`;
    }
  } else if (field.subType === FIELD_SUBTYPE_BOOLEAN) {
    const boolFmt = booleanFormatOf(field);
    if (boolFmt !== "trueFalse") {
      return `${w.use("formatKvBoolean", runtimeSpec)}(${expr}, ${str(boolFmt)})`;
    }
  }
  return expr;
}

function formatKvFieldExpr(
  w: TsWriter,
  runtimeSpec: string,
  field: MetaField,
  acc: string,
  listFormat: FileListFormat | undefined,
): string {
  if (field.resolvedIsArray()) {
    const listFmt = listFormat ?? "comma";
    const fmtFn = w.use("formatDelimitedList", runtimeSpec);
    const itemExpr =
      listFmt === "json"
        ? encodeScalarExpr(w, runtimeSpec, field, "_item")
        : formatKvScalarExpr(w, runtimeSpec, field, "_item");
    const items = itemExpr === "_item" ? acc : `${acc}.map((_item) => ${itemExpr})`;
    return `${fmtFn}(${items}, ${str(listFmt)})`;
  }
  return formatKvScalarExpr(w, runtimeSpec, field, acc);
}

function kvScalarCheckExpr(
  w: TsWriter,
  field: MetaField,
  bounds: FieldBounds,
  wire: WireFormat,
  runtimeSpec: string,
  enums: ReadonlyMap<string, EnumDecl>,
  rawExpr: string,
  pathExpr: string,
  issuesExpr: string,
): string {
  switch (field.subType) {
    case FIELD_SUBTYPE_INT:
    case FIELD_SUBTYPE_LONG:
    case FIELD_SUBTYPE_CURRENCY: {
      const fn = w.use("parseKvInt", runtimeSpec);
      const opts = numberOptsExpr(field.subType, bounds);
      return opts === undefined ? `${fn}(${rawExpr}, ${pathExpr}, ${issuesExpr})` : `${fn}(${rawExpr}, ${pathExpr}, ${issuesExpr}, ${opts})`;
    }
    case FIELD_SUBTYPE_DOUBLE:
    case FIELD_SUBTYPE_FLOAT: {
      const fn = w.use("parseKvNumber", runtimeSpec);
      const opts = numberOptsExpr(field.subType, bounds);
      return opts === undefined ? `${fn}(${rawExpr}, ${pathExpr}, ${issuesExpr})` : `${fn}(${rawExpr}, ${pathExpr}, ${issuesExpr}, ${opts})`;
    }
    case FIELD_SUBTYPE_BOOLEAN: {
      const fn = w.use("parseKvBoolean", runtimeSpec);
      const boolFmt = booleanFormatOf(field);
      return boolFmt === "trueFalse"
        ? `${fn}(${rawExpr}, ${pathExpr}, ${issuesExpr})`
        : `${fn}(${rawExpr}, ${pathExpr}, ${issuesExpr}, ${str(boolFmt)})`;
    }
    case FIELD_SUBTYPE_TIMESTAMP: {
      const tsFmt = timestampFormatOf(field);
      if (tsFmt !== "iso8601") {
        const fn = w.use("parseKvUnixTimestamp", runtimeSpec);
        return `${fn}(${rawExpr}, ${pathExpr}, ${str(tsFmt)}, ${issuesExpr})`;
      }
      const fn = w.use("checkString", runtimeSpec);
      const opts = stringOptsExpr(field, bounds, wire);
      return opts === undefined ? `${fn}(${rawExpr}, ${pathExpr}, ${issuesExpr})` : `${fn}(${rawExpr}, ${pathExpr}, ${issuesExpr}, ${opts})`;
    }
    case FIELD_SUBTYPE_DATE: {
      if (dateFormatOf(field) === "basicDate") {
        const fn = w.use("checkBasicDate", runtimeSpec);
        return `${fn}(${rawExpr}, ${pathExpr}, ${issuesExpr})`;
      }
      const fn = w.use("checkString", runtimeSpec);
      const opts = stringOptsExpr(field, bounds, wire);
      return opts === undefined ? `${fn}(${rawExpr}, ${pathExpr}, ${issuesExpr})` : `${fn}(${rawExpr}, ${pathExpr}, ${issuesExpr}, ${opts})`;
    }
    case FIELD_SUBTYPE_DECIMAL: {
      const fn = w.use("checkDecimal", runtimeSpec);
      const opts = decimalOptsExpr(field, { ...wire, decimals: WIRE_DECIMALS_STRING });
      return opts === undefined ? `${fn}(${rawExpr}, ${pathExpr}, ${issuesExpr})` : `${fn}(${rawExpr}, ${pathExpr}, ${issuesExpr}, ${opts})`;
    }
    case FIELD_SUBTYPE_ENUM: {
      const decl = enums.get(field.name);
      if (decl !== undefined) {
        const fn = w.use("checkEnum", runtimeSpec);
        return `${fn}(${rawExpr}, ${pathExpr}, ${decl.valuesConst}, ${issuesExpr})`;
      }
      const fn = w.use("checkString", runtimeSpec);
      return `${fn}(${rawExpr}, ${pathExpr}, ${issuesExpr})`;
    }
    default: {
      const fn = w.use("checkString", runtimeSpec);
      const opts = stringOptsExpr(field, bounds, wire);
      return opts === undefined ? `${fn}(${rawExpr}, ${pathExpr}, ${issuesExpr})` : `${fn}(${rawExpr}, ${pathExpr}, ${issuesExpr}, ${opts})`;
    }
  }
}

/** The codec's fields; `databaseKeys: "omit"` drops a primary key the database makes (`increment` or `uuid`). */
function filterFieldsForCodec(
  obj: MetaObject,
  fields: readonly MetaField[],
  options: RenderRecordCodecOptions,
): readonly MetaField[] {
  if (options.databaseKeys !== "omit") return fields;
  const primary = obj.primaryIdentity();
  const generation = primary?.attr(IDENTITY_ATTR_GENERATION);
  if (generation !== GENERATION_INCREMENT && generation !== GENERATION_UUID) return fields;
  const made = new Set<string>(primary?.fields ?? []);
  return fields.filter((field) => !made.has(field.name));
}
