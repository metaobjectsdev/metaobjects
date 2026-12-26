// Runtime hook and reference picker for whole generated React forms (build 12).
//
// Keeps all form orchestration out of generated code so every `<Entity>.form.tsx` stays
// concise and readable while both `<Entity>Form` and its headless `use<Entity>Form()` data
// hook share the exact same behavior:
//   - defaults cascade (`@default` -> parent key -> `initialValues` -> `draft`)
//   - `form.draft` persistence and `form.warnUnsaved` `beforeunload` warning
//   - dependent fields (`validator.presentIff` and `validator.requiredWhen`), never sending
//     a hidden field's old value
//   - related-record picker (`search=<typed>&limit=20`, drawn with `choice`)
//   - joined record sections (§5.6, B): separate GET/PATCH per changed record, own `If-Match`,
//     read-only when not permitted, `"none"` when missing, partial-save reporting
//   - `If-Match` lock header and 409 `stale_write` conflict keeping typed edits + reload
//   - server validation issues mapped onto fields and refusal sentences from `words`

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ComponentType,
  type ReactElement,
  type ReactNode,
} from "react";
import {
  useForm,
  type DefaultValues,
  type FieldErrors,
  type FieldValues,
  type Path,
  type Resolver,
  type SubmitHandler,
  type UseFormRegisterReturn,
  type UseFormReturn,
} from "react-hook-form";
import type { ZodTypeAny } from "zod";
import {
  buildIfMatchHeaders,
  diffChangedFields,
  evaluateDependentFields,
  extractListRows,
  extractServerFormError,
  formatChoiceLabel,
  formatChoiceOption,
  isFormValueEqual,
  joinBaseUrl,
  lookupWordOverride,
  mergeFormDefaults,
  partStateFromError,
  stripHiddenDependentValues,
  type DependentFieldRule,
  type DrawRenderer,
  type EntityFetcher,
  type FormDraftAdapter,
  type ScreenDraw,
  type ScreensConfig,
  type ServerFormError,
  type UiChoiceOption,
  type UiInputMode,
  type WordsTable,
} from "@metaobjectsdev/runtime-web";
import { useOptionalScreens } from "./screens-context.js";
import {
  defaultComponents,
  type ReactUiCatalogProps,
} from "./ui-components.js";
import {
  numberValueAs,
  type BoundInputProps,
  type EntityFieldMeta,
  type EntityMeta,
  type InputAccessor,
} from "./use-entity-form.js";

// ---------------------------------------------------------------------------
// Reference picker (item 5: `search=<typed>&limit=20`, drawn with `choice`)
// ---------------------------------------------------------------------------

export interface ReferencePickerFieldProps {
  readonly name: string;
  readonly label: string;
  readonly value: unknown;
  readonly onChange: (value: unknown) => void;
  readonly onBlur?: (() => void) | undefined;
  readonly targetPath: string;
  readonly pkField: string;
  readonly choiceFields: readonly string[];
  readonly numericKey: boolean;
  readonly isEdit: boolean;
  readonly required?: boolean | undefined;
  readonly disabled?: boolean | undefined;
  readonly placeholder?: string | undefined;
  readonly fetcher: EntityFetcher;
  readonly baseUrl?: string | undefined;
  readonly ChoicePicker?: ComponentType<ReactUiCatalogProps["ChoicePicker"]> | undefined;
}

/** Related-record picker backed by the target entity's ordinary list route (`search=<typed>&limit=20`). */
export function ReferencePickerField(props: ReferencePickerFieldProps): ReactElement {
  const {
    name,
    label,
    value,
    onChange,
    onBlur,
    targetPath,
    pkField,
    choiceFields,
    numericKey,
    isEdit,
    required,
    disabled,
    placeholder,
    fetcher,
    baseUrl,
  } = props;

  const Picker = props.ChoicePicker ?? defaultComponents.ChoicePicker;
  const [search, setSearch] = useState("");
  const [options, setOptions] = useState<readonly UiChoiceOption[]>([]);
  const [selectedLabel, setSelectedLabel] = useState<string | undefined>(undefined);
  const [isLoading, setIsLoading] = useState(false);
  const reqSeqRef = useRef(0);
  const firstRunRef = useRef(true);

  const stringValue = value == null || value === "" ? undefined : String(value);
  const choiceKey = choiceFields.join(",");
  const fields = useMemo(() => choiceKey.split(","), [choiceKey]);

  useEffect(() => {
    let cancelled = false;
    const seq = ++reqSeqRef.current;
    const delay = firstRunRef.current ? 0 : 120;
    firstRunRef.current = false;

    const timer = setTimeout(() => {
      setIsLoading(true);
      const qs = `search=${encodeURIComponent(search)}&limit=20`;
      const sep = targetPath.includes("?") ? "&" : "?";
      const url = joinBaseUrl(baseUrl, `${targetPath}${sep}${qs}`);
      fetcher<unknown>(url)
        .then((res) => {
          if (cancelled || seq !== reqSeqRef.current) return;
          const rows = extractListRows(res);
          const next = rows.map((row) => formatChoiceOption(row, pkField, fields));
          setOptions(next);
        })
        .catch(() => {
          if (cancelled || seq !== reqSeqRef.current) return;
          setOptions([]);
        })
        .finally(() => {
          if (!cancelled && seq === reqSeqRef.current) setIsLoading(false);
        });
    }, delay);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [search, targetPath, baseUrl, fetcher, pkField, fields]);

  // If the current value is not in the loaded page of 20 options, fetch the record once so
  // `selectedLabel` displays its `choice` rather than its raw key.
  useEffect(() => {
    if (stringValue === undefined) {
      setSelectedLabel(undefined);
      return;
    }
    const hit = options.find((o) => o.value === stringValue);
    if (hit !== undefined) {
      setSelectedLabel(hit.detail !== undefined ? `${hit.label} — ${hit.detail}` : hit.label);
      return;
    }
    let cancelled = false;
    const url = joinBaseUrl(baseUrl, `${targetPath}/${encodeURIComponent(stringValue)}`);
    fetcher<unknown>(url)
      .then((res) => {
        if (cancelled) return;
        if (typeof res === "object" && res !== null) {
          const text = formatChoiceLabel(res as Record<string, unknown>, pkField, fields);
          if (text) setSelectedLabel(text);
        }
      })
      .catch(() => {
        // Keep raw value fallback when the target record cannot be read.
      });
    return () => {
      cancelled = true;
    };
  }, [stringValue, options, targetPath, baseUrl, fetcher, pkField, fields]);

  const handleSelect = useCallback(
    (next: string | undefined) => {
      if (next === undefined || next === "") {
        onChange(isEdit ? null : undefined);
        return;
      }
      if (numericKey) {
        const parsed = Number(next);
        onChange(Number.isNaN(parsed) ? next : parsed);
      } else {
        onChange(next);
      }
    },
    [onChange, numericKey, isEdit],
  );

  return (
    <Picker
      name={name}
      value={stringValue}
      selectedLabel={selectedLabel}
      search={search}
      onSearchChange={setSearch}
      options={options}
      onSelect={handleSelect}
      {...(onBlur !== undefined ? { onBlur } : {})}
      placeholder={placeholder}
      disabled={disabled}
      isLoading={isLoading}
      clearable={!required}
      aria-label={label}
    />
  );
}

// ---------------------------------------------------------------------------
// Whole-form configuration, section hooks, and data hook (`useWholeEntityForm`)
// ---------------------------------------------------------------------------

/** Context passed to a custom `sections` hook renderer. */
export interface FormSectionContext<TValues = Record<string, unknown>> {
  readonly key: string;
  readonly title: string;
  readonly mode: "create" | "update";
  readonly values: TValues;
  readonly readOnly: boolean;
  readonly defaultContent: ReactNode;
  readonly joined?: JoinedSectionState | undefined;
}

export type FormSectionRenderer<TValues = Record<string, unknown>> = (
  context: FormSectionContext<TValues>,
) => ReactNode;

/** Static metadata emitted by codegen for one joined to-one `relationship.group` section (§5.6, B). */
export interface JoinedSectionConfig {
  readonly key: string;
  readonly relationship: string;
  readonly fkField: string;
  readonly targetEntity: string;
  readonly targetPath: string;
  readonly targetPkField: string;
  readonly targetChoiceFields: readonly string[];
  readonly targetLockField?: string | undefined;
  readonly targetUpdatePermission: string;
  readonly title: string;
  readonly editableFields: readonly string[];
  readonly blankFields: readonly string[];
  readonly updateSchema?: ZodTypeAny | undefined;
  readonly fieldLabels?: Readonly<Record<string, string>> | undefined;
  readonly dependentRules?: readonly DependentFieldRule[] | undefined;
}

/** Static metadata emitted by codegen for one entity / operation-input whole form. */
export interface WholeFormConfig {
  readonly entityName: string;
  readonly entityPath?: string | undefined;
  readonly pkField?: string | undefined;
  readonly lockField?: string | undefined;
  readonly editable: boolean;
  readonly modelDefaults?: Readonly<Record<string, unknown>> | undefined;
  readonly dependentRules?: readonly DependentFieldRule[] | undefined;
  readonly createEditableFields: readonly string[];
  readonly updateEditableFields: readonly string[];
  readonly createBlankFields: readonly string[];
  readonly updateBlankFields: readonly string[];
  readonly fieldLabels?: Readonly<Record<string, string>> | undefined;
  readonly joinedSections?: readonly JoinedSectionConfig[] | undefined;
}

/** Shared props accepted by both `<Entity>Form` and `use<Entity>Form()`. */
export interface WholeFormOptions<TRow = Record<string, unknown>> {
  readonly mode?: "create" | "update" | undefined;
  readonly id?: string | number | undefined;
  readonly defaultValues?: Partial<TRow> | undefined;
  /** Parent record key values when opened from a related list (takes precedence over `@default`, under `initialValues`). */
  readonly parent?: Partial<TRow> | undefined;
  /** Caller-supplied starting values (takes precedence over `@default` and `parent`). */
  readonly initialValues?: Partial<TRow> | undefined;
  readonly onSubmit?: SubmitHandler<Partial<TRow>> | undefined;
  /** Called once all changed records (parent + any changed joined sections) have been saved. */
  readonly onDone?: ((saved: TRow) => void) | undefined;
  /** Optional custom reload callback used when the user reloads after a 409 conflict. */
  readonly onReload?: (() => Promise<Partial<TRow> | undefined> | Partial<TRow> | undefined) | undefined;
  /** Explicit optimistic-concurrency lock value sent as `If-Match` (defaults to `defaultValues[lockField]`). */
  readonly lockValue?: string | number | undefined;
  /** Override `screens.form.draft` (`false` disables drafts for this form instance). */
  readonly draft?: FormDraftAdapter | false | undefined;
  /** Explicit storage key for `form.draft`. */
  readonly draftKey?: string | undefined;
  /** Override `screens.form.warnUnsaved`. */
  readonly warnUnsaved?: boolean | undefined;
  /** Override `screens.words` for this form instance. */
  readonly words?: WordsTable<string, Record<string, unknown>> | undefined;
  /** Override `screens.fetcher` for this form instance. */
  readonly fetcher?: EntityFetcher | undefined;
  /** Override `screens.baseUrl` for this form instance. */
  readonly baseUrl?: string | undefined;
  readonly draw?: ScreenDraw<string, DrawRenderer<any, ReactNode>> | undefined;
  /** Preloaded joined records keyed by section entry text (`"customer.contact"`). `null` represents a missing row. */
  readonly joinedValues?: Readonly<Record<string, Readonly<Record<string, unknown>> | null | undefined>> | undefined;
  /** Per-joined-section update permission overrides (defaults to `screens.can(targetUpdatePermission)`). */
  readonly canUpdateJoined?: Readonly<Record<string, boolean | undefined>> | undefined;
  readonly submitLabel?: string | undefined;
  readonly className?: string | undefined;
}

/** Live state of one joined record section (`relationship.group` in `update`). */
export interface JoinedSectionState {
  readonly key: string;
  readonly targetEntity: string;
  readonly status: "none" | "loading" | "ready" | "failed";
  readonly heading: string;
  readonly readOnly: boolean;
  readonly record: Readonly<Record<string, unknown>> | null;
  readonly values: Readonly<Record<string, unknown>>;
  readonly errors: Readonly<Record<string, string>>;
  readonly dirty: boolean;
  readonly lockValue: unknown;
  readonly refusal?: string | undefined;
  readonly isConflict?: boolean | undefined;
  readonly isVisible: (field: string) => boolean;
  readonly isRequired: (field: string) => boolean;
  readonly setValue: (field: string, value: unknown) => void;
  readonly reload: () => Promise<void>;
}

/** Banner state when one record saved and a subsequent joined record was refused (§5.6, B). */
export interface PartialSaveState {
  readonly saved: readonly string[];
  readonly failedKey: string;
  readonly failedLabel: string;
  readonly message: string;
  readonly isConflict: boolean;
}

/** Banner state on a 409 `stale_write` optimistic concurrency conflict (§5.5). */
export interface FormConflictState {
  readonly code: string;
  readonly message: string;
}

/** Return value of `useWholeEntityForm` and every generated `use<Entity>Form()` data hook. */
export interface WholeEntityFormResult<
  TValues extends FieldValues,
  TEntity extends EntityMeta,
> {
  readonly form: UseFormReturn<TValues> & { input: InputAccessor<TEntity> };
  readonly mode: "create" | "update";
  readonly isEdit: boolean;
  readonly isDirty: boolean;
  readonly isSubmitting: boolean;
  readonly hasDraft: boolean;
  readonly hiddenFields: ReadonlySet<string>;
  readonly requiredFields: ReadonlySet<string>;
  readonly isVisible: (field: string) => boolean;
  readonly isRequired: (field: string) => boolean;
  readonly error?: ServerFormError | undefined;
  readonly conflict?: FormConflictState | undefined;
  readonly partialSave?: PartialSaveState | undefined;
  /** The latest loaded/saved record baseline (updates on save and reload). */
  readonly record: Readonly<Record<string, unknown>> | undefined;
  readonly joined: Readonly<Record<string, JoinedSectionState>>;
  readonly words?: WordsTable<string, Record<string, unknown>> | undefined;
  readonly draw?: ScreenDraw<string, DrawRenderer<any, ReactNode>> | undefined;
  readonly fetcher?: EntityFetcher | undefined;
  readonly baseUrl: string;
  readonly word: (key: string, fallback: string, record?: unknown) => string;
  readonly optionalWord: (key: string, record?: unknown) => string | undefined;
  readonly reload: () => Promise<void>;
  readonly discardDraft: () => void;
  readonly handleSubmit: (event?: unknown) => Promise<void>;
}

interface InternalJoinedRecord {
  status: "none" | "loading" | "ready" | "failed";
  record: Readonly<Record<string, unknown>> | null;
  baseline: Readonly<Record<string, unknown>> | null;
  values: Record<string, unknown>;
  errors: Record<string, string>;
  lockValue: unknown;
  refusal?: string | undefined;
  isConflict?: boolean | undefined;
}

function isNumberFieldMeta(field: EntityFieldMeta): boolean {
  return field.htmlType === "number" || field.currency !== undefined;
}

function normalizeBlanks(
  values: Readonly<Record<string, unknown>>,
  blankFields: readonly string[],
  isEdit: boolean,
): Record<string, unknown> {
  if (blankFields.length === 0) return { ...values };
  const out: Record<string, unknown> = { ...values };
  for (const key of blankFields) {
    if (!(key in out)) continue;
    const v = out[key];
    if (v !== "" && (isEdit || v !== undefined)) continue;
    if (isEdit) {
      out[key] = null;
    } else {
      delete out[key];
    }
  }
  return out;
}

function pickKeys(values: Readonly<Record<string, unknown>>, keys: readonly string[]): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const k of keys) {
    if (k in values) out[k] = values[k];
  }
  return out;
}

interface JoinedDraft {
  readonly id: unknown;
  readonly values: Record<string, unknown>;
  readonly base: Record<string, unknown>;
}

/** Drafted values whose stored value has not changed since the draft was made. */
function draftedStillCurrent(
  drafted: Readonly<Record<string, unknown>>,
  base: Readonly<Record<string, unknown>>,
  current: Readonly<Record<string, unknown>>,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(drafted)) {
    const now = current[key] === undefined ? undefined : (JSON.parse(JSON.stringify(current[key])) as unknown);
    if (isFormValueEqual(base[key], now)) out[key] = value;
  }
  return out;
}

function draftedJoinedValues(
  drafted: JoinedDraft | undefined,
  sec: JoinedSectionConfig,
  row: Readonly<Record<string, unknown>>,
): Record<string, unknown> {
  if (drafted === undefined || String(drafted.id) !== String(row[sec.targetPkField])) return {};
  return draftedStillCurrent(drafted.values, drafted.base, row);
}

function setNestedError(
  errors: Record<string, unknown>,
  path: readonly (string | number)[],
  message: string,
  type = "validation",
): void {
  if (path.length === 0) return;
  let cursor: Record<string, unknown> = errors;
  for (let i = 0; i < path.length - 1; i += 1) {
    const seg = String(path[i]);
    if (typeof cursor[seg] !== "object" || cursor[seg] === null) {
      cursor[seg] = {};
    }
    cursor = cursor[seg] as Record<string, unknown>;
  }
  const leaf = String(path[path.length - 1]);
  if (cursor[leaf] === undefined) {
    cursor[leaf] = { type, message };
  }
}

function runSafeParse(
  schema: ZodTypeAny | undefined,
  data: Record<string, unknown>,
): { ok: true; data: Record<string, unknown> } | { ok: false; issues: ReadonlyArray<{ path: readonly (string | number)[]; message: string; code?: string }> } {
  if (schema === undefined) return { ok: true, data };
  // Both Zod 3 and Zod 4 expose `safeParse(value)` returning `{ success, data }` or `{ success: false, error: { issues } }`.
  const parsed = (schema as { safeParse: (v: unknown) => any }).safeParse(data);
  if (parsed.success) {
    return { ok: true, data: (parsed.data ?? data) as Record<string, unknown> };
  }
  const issues = Array.isArray(parsed.error?.issues)
    ? parsed.error.issues.map((it: any) => ({
        path: Array.isArray(it.path) ? it.path : [],
        message: typeof it.message === "string" ? it.message : "Invalid value",
        code: typeof it.code === "string" ? it.code : undefined,
      }))
    : [];
  return { ok: false, issues };
}

/**
 * Headless runtime powering every generated whole `<Entity>Form` and `use<Entity>Form()`.
 * Draws no DOM; a hand-written page can call `use<Entity>Form()` directly for custom layouts.
 */
export function useWholeEntityForm<
  TEntity extends EntityMeta,
  TRow extends FieldValues = FieldValues,
>(
  entity: TEntity,
  createSchema: ZodTypeAny,
  updateSchema: ZodTypeAny | undefined,
  config: WholeFormConfig,
  props: WholeFormOptions<TRow> = {},
  appScreens?: ScreensConfig<any> | undefined,
): WholeEntityFormResult<Partial<TRow>, TEntity> {
  const ctxScreens = useOptionalScreens();
  const screens = ctxScreens ?? appScreens;
  const mode: "create" | "update" = !config.editable
    ? "create"
    : (props.mode ?? (props.defaultValues !== undefined ? "update" : "create"));
  const isEdit = mode === "update";

  const fetcher = props.fetcher ?? screens?.fetcher;
  const baseUrl = props.baseUrl ?? screens?.baseUrl ?? "";
  const words = props.words ?? (screens?.words as WordsTable<string, Record<string, unknown>> | undefined);
  const draw = props.draw ?? (screens?.draw as ScreenDraw<string, DrawRenderer<any, ReactNode>> | undefined);
  const draft = props.draft === false ? undefined : (props.draft ?? screens?.form?.draft);
  const warnUnsaved = props.warnUnsaved ?? screens?.form?.warnUnsaved ?? false;
  const can = screens?.can;

  const pkField = config.pkField;
  const defaultRec = props.defaultValues as Record<string, unknown> | undefined;
  const recordId = props.id ?? (pkField !== undefined ? (defaultRec?.[pkField] as string | number | undefined) : undefined);
  const draftKey = props.draftKey ?? (isEdit ? `${config.entityName}:update:${recordId ?? "current"}` : `${config.entityName}:create`);

  const editableFields = isEdit ? config.updateEditableFields : config.createEditableFields;
  const blankFields = isEdit ? config.updateBlankFields : config.createBlankFields;
  const activeSchema = isEdit ? (updateSchema ?? createSchema) : createSchema;
  const dependentRules = config.dependentRules ?? [];
  const joinedConfigs = isEdit ? (config.joinedSections ?? []) : [];

  // Snapshot initial baseline and any saved draft once per form identity (`mode` + `draftKey`).
  const initState = useMemo(() => {
    const rawDraft = draft?.load(draftKey);
    const baseValues = isEdit
      ? { ...(props.defaultValues as Record<string, unknown> | undefined), ...(props.initialValues as Record<string, unknown> | undefined) }
      : mergeFormDefaults(
          config.modelDefaults,
          props.parent as Record<string, unknown> | undefined,
          props.initialValues as Record<string, unknown> | undefined,
          undefined,
        );
    const { __joined, __base, ...rest } = rawDraft ?? {};
    const draftMain = isEdit
      ? draftedStillCurrent(rest, (__base ?? {}) as Record<string, unknown>, baseValues)
      : rest;
    const draftJoined = __joined as Record<string, JoinedDraft> | undefined;
    return {
      baseValues,
      startingValues: mergeFormDefaults(baseValues, undefined, undefined, draftMain),
      draftJoined,
      hasDraft: isEdit
        ? Object.keys(draftMain).length > 0 || draftJoined !== undefined
        : rawDraft !== undefined,
    };
    // Intentionally keyed on form identity so typing does not re-seed defaults.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isEdit, draftKey]);

  const baselineRef = useRef<Record<string, unknown>>(initState.baseValues);
  const suppressDraftSaveRef = useRef(false);
  const lockValueRef = useRef<unknown>(
    props.lockValue ?? (config.lockField !== undefined ? initState.baseValues[config.lockField] : undefined),
  );
  const lockPropRef = useRef(props.lockValue);
  if (lockPropRef.current !== props.lockValue) {
    lockPropRef.current = props.lockValue;
    if (props.lockValue !== undefined) lockValueRef.current = props.lockValue;
  }
  const joinedDraftRef = useRef(initState.draftJoined);
  const joinedSeqRef = useRef<Record<string, number>>({});

  const [currentRecord, setCurrentRecord] = useState<Readonly<Record<string, unknown>> | undefined>(
    Object.keys(initState.baseValues).length > 0 ? initState.baseValues : undefined,
  );
  const [hasDraft, setHasDraft] = useState<boolean>(initState.hasDraft);
  const [error, setError] = useState<ServerFormError | undefined>(undefined);
  const [conflict, setConflict] = useState<FormConflictState | undefined>(undefined);
  const [partialSave, setPartialSave] = useState<PartialSaveState | undefined>(undefined);
  const [submitting, setSubmitting] = useState(false);

  // Resolver enforcing: hidden dependent fields stripped, blank tristate normalized,
  // Zod + view validators checked, and `requiredWhen`/`presentIff` required fields checked.
  const resolver = useMemo<Resolver<Partial<TRow>>>(() => {
    return async (rawValues) => {
      const rawObj = (rawValues ?? {}) as Record<string, unknown>;
      const mergedForDeps = { ...baselineRef.current, ...rawObj };
      const depEval = evaluateDependentFields(dependentRules, mergedForDeps);

      const withoutHidden = stripHiddenDependentValues(rawObj, depEval.hidden, isEdit, baselineRef.current);
      const normalized = normalizeBlanks(withoutHidden, blankFields, isEdit);
      // On edit, validate only the fields this form can edit so unrelated keys in defaultValues never fail validation.
      const toValidate = isEdit ? pickKeys(normalized, editableFields) : normalized;

      const parsed = runSafeParse(activeSchema, toValidate);
      const fieldErrors: Record<string, unknown> = {};

      if (!parsed.ok) {
        for (const issue of parsed.issues) {
          const top = issue.path[0];
          if (typeof top === "string" && depEval.hidden.has(top)) continue;
          const path = issue.path.length > 0 ? issue.path : ["root"];
          setNestedError(fieldErrors, path, issue.message, issue.code ?? "validation");
        }
      }

      for (const reqField of depEval.required) {
        if (!editableFields.includes(reqField)) continue;
        const val = toValidate[reqField];
        if (val == null || val === "") {
          const label = config.fieldLabels?.[reqField] ?? reqField;
          setNestedError(fieldErrors, [reqField], `${label} is required`, "required");
        }
      }

      if (Object.keys(fieldErrors).length > 0) {
        return {
          values: {} as Record<string, never>,
          errors: fieldErrors as FieldErrors<Partial<TRow>>,
        };
      }
      return {
        values: (parsed.ok ? parsed.data : toValidate) as Partial<TRow>,
        errors: {},
      };
    };
  }, [activeSchema, blankFields, config.fieldLabels, dependentRules, editableFields, isEdit]);

  const rhf = useForm<Partial<TRow>>({
    resolver,
    defaultValues: initState.startingValues as DefaultValues<Partial<TRow>>,
  });

  // Build `.input` accessor (same contract as `useEntityForm`).
  const input = useMemo(() => {
    const acc: Record<string, BoundInputProps> = {};
    for (const [key, value] of Object.entries(entity)) {
      if (key.startsWith("$")) continue;
      if (!value || typeof value !== "object" || !("name" in value)) continue;
      const field = value as EntityFieldMeta;
      const rules = isNumberFieldMeta(field)
        ? { ...field.rules, setValueAs: numberValueAs(isEdit) }
        : (field.rules ?? {});
      // biome-ignore lint/suspicious/noExplicitAny: structural rules pass through to RHF
      const registered = rhf.register(field.name as Path<Partial<TRow>>, rules as any) as unknown as UseFormRegisterReturn;
      const boundProps: BoundInputProps = { ...registered, "aria-label": field.label };
      if (field.htmlType !== undefined) boundProps.type = field.htmlType;
      if (field.step !== undefined) boundProps.step = field.step;
      if (field.inputMode !== undefined) boundProps.inputMode = field.inputMode as UiInputMode;
      if (field.placeholder !== undefined) boundProps.placeholder = field.placeholder;
      acc[key] = boundProps;
    }
    return acc as InputAccessor<TEntity>;
    // `rhf.register` is stable across renders; keying on `rhf` would recreate `ref`
    // callbacks on every render and detach uncontrolled inputs from `rhf.reset()`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rhf.register, entity, isEdit]);

  const form = useMemo(() => Object.assign(rhf, { input }), [rhf, input]);

  // Watch form values when dependent rules, joined sections, or drafts are active.
  const watchedAll = (dependentRules.length > 0 || joinedConfigs.length > 0)
    ? (rhf.watch() as Record<string, unknown>)
    : initState.startingValues;

  const depEval = useMemo(() => {
    if (dependentRules.length === 0) {
      return { hidden: new Set<string>(), required: new Set<string>() };
    }
    return evaluateDependentFields(dependentRules, { ...baselineRef.current, ...watchedAll });
  }, [dependentRules, watchedAll]);

  // Clear validation errors on any field that becomes hidden.
  const hiddenSig = [...depEval.hidden].sort().join(",");
  useEffect(() => {
    if (depEval.hidden.size === 0) return;
    for (const field of depEval.hidden) {
      rhf.clearErrors(field as Path<Partial<TRow>>);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hiddenSig]);

  // ---------------------------------------------------------------------------
  // Joined record sections (§5.6, B)
  // ---------------------------------------------------------------------------
  const [joinedRecords, setJoinedRecords] = useState<Record<string, InternalJoinedRecord>>(() => {
    const map: Record<string, InternalJoinedRecord> = {};
    for (const sec of joinedConfigs) {
      const provided = props.joinedValues && Object.prototype.hasOwnProperty.call(props.joinedValues, sec.key)
        ? props.joinedValues[sec.key]
        : undefined;
      if (provided === null) {
        map[sec.key] = { status: "none", record: null, baseline: null, values: {}, errors: {}, lockValue: undefined };
      } else if (provided !== undefined) {
        map[sec.key] = {
          status: "ready",
          record: provided,
          baseline: provided,
          values: { ...provided, ...draftedJoinedValues(joinedDraftRef.current?.[sec.key], sec, provided) },
          errors: {},
          lockValue: sec.targetLockField !== undefined ? provided[sec.targetLockField] : undefined,
        };
      } else {
        const fkVal = initState.startingValues[sec.fkField] ?? initState.baseValues[sec.fkField];
        map[sec.key] = {
          status: fkVal == null || fkVal === "" ? "none" : fetcher ? "loading" : "none",
          record: null,
          baseline: null,
          values: {},
          errors: {},
          lockValue: undefined,
        };
      }
    }
    return map;
  });

  const joinedKeySig = joinedConfigs
    .map((sec) => {
      const hasProp = props.joinedValues && Object.prototype.hasOwnProperty.call(props.joinedValues, sec.key);
      const fk = watchedAll[sec.fkField] ?? baselineRef.current[sec.fkField];
      return `${sec.key}:${hasProp ? "prop" : String(fk ?? "")}`;
    })
    .join("|");

  const loadJoinedSection = useCallback(
    async (sec: JoinedSectionConfig, fkValue: unknown, applyDraft: boolean): Promise<void> => {
      const seq = (joinedSeqRef.current[sec.key] ?? 0) + 1;
      joinedSeqRef.current[sec.key] = seq;
      if (fkValue == null || fkValue === "") {
        setJoinedRecords((prev) => ({
          ...prev,
          [sec.key]: { status: "none", record: null, baseline: null, values: {}, errors: {}, lockValue: undefined },
        }));
        return;
      }
      if (!fetcher) {
        setJoinedRecords((prev) => ({
          ...prev,
          [sec.key]: { status: "none", record: null, baseline: null, values: {}, errors: {}, lockValue: undefined },
        }));
        return;
      }
      setJoinedRecords((prev) => ({
        ...prev,
        [sec.key]: {
          ...(prev[sec.key] ?? { record: null, baseline: null, values: {}, errors: {}, lockValue: undefined }),
          status: "loading",
        },
      }));
      try {
        const url = joinBaseUrl(baseUrl, `${sec.targetPath}/${encodeURIComponent(String(fkValue))}`);
        const row = await fetcher<Record<string, unknown> | null>(url);
        if (joinedSeqRef.current[sec.key] !== seq) return;
        if (!row || typeof row !== "object") {
          setJoinedRecords((prev) => ({
            ...prev,
            [sec.key]: { status: "none", record: null, baseline: null, values: {}, errors: {}, lockValue: undefined },
          }));
          return;
        }
        const draftOverlay = applyDraft ? draftedJoinedValues(joinedDraftRef.current?.[sec.key], sec, row) : {};
        setJoinedRecords((prev) => ({
          ...prev,
          [sec.key]: {
            status: "ready",
            record: row,
            baseline: row,
            values: { ...row, ...draftOverlay },
            errors: {},
            lockValue: sec.targetLockField !== undefined ? row[sec.targetLockField] : undefined,
            refusal: undefined,
            isConflict: false,
          },
        }));
      } catch (err) {
        if (joinedSeqRef.current[sec.key] !== seq) return;
        const ps = partStateFromError(err);
        if (ps.status === "gone") {
          setJoinedRecords((prev) => ({
            ...prev,
            [sec.key]: { status: "none", record: null, baseline: null, values: {}, errors: {}, lockValue: undefined },
          }));
        } else {
          setJoinedRecords((prev) => ({
            ...prev,
            [sec.key]: {
              status: "failed",
              record: null,
              baseline: null,
              values: {},
              errors: {},
              lockValue: undefined,
              refusal: ps.message ?? "Could not load related record.",
            },
          }));
        }
      }
    },
    [baseUrl, fetcher],
  );

  useEffect(() => {
    if (!isEdit || joinedConfigs.length === 0) return;
    for (const sec of joinedConfigs) {
      if (props.joinedValues && Object.prototype.hasOwnProperty.call(props.joinedValues, sec.key)) {
        const provided = props.joinedValues[sec.key];
        joinedSeqRef.current[sec.key] = (joinedSeqRef.current[sec.key] ?? 0) + 1;
        setJoinedRecords((prev) => {
          const cur = prev[sec.key];
          if (provided === null) {
            return { ...prev, [sec.key]: { status: "none", record: null, baseline: null, values: {}, errors: {}, lockValue: undefined } };
          }
          if (provided !== undefined && cur?.baseline !== provided) {
            return {
              ...prev,
              [sec.key]: {
                status: "ready",
                record: provided,
                baseline: provided,
                values: { ...provided, ...draftedJoinedValues(joinedDraftRef.current?.[sec.key], sec, provided) },
                errors: {},
                lockValue: sec.targetLockField !== undefined ? provided[sec.targetLockField] : undefined,
              },
            };
          }
          return prev;
        });
        continue;
      }
      const fkVal = watchedAll[sec.fkField] ?? baselineRef.current[sec.fkField];
      void loadJoinedSection(sec, fkVal, true);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isEdit, joinedKeySig, fetcher, baseUrl]);

  const joined = useMemo(() => {
    const out: Record<string, JoinedSectionState> = {};
    for (const sec of joinedConfigs) {
      const rec = joinedRecords[sec.key] ?? {
        status: "none" as const,
        record: null,
        baseline: null,
        values: {},
        errors: {},
        lockValue: undefined,
      };
      const allowed = props.canUpdateJoined?.[sec.key] ?? (can ? can(sec.targetUpdatePermission) : true);
      const readOnly = !allowed;
      const heading = rec.status === "ready" && rec.record !== null
        ? (formatChoiceLabel(rec.record, sec.targetPkField, sec.targetChoiceFields) || sec.title)
        : sec.title;
      const rules = evaluateDependentFields(sec.dependentRules ?? [], { ...rec.baseline, ...rec.values });
      const dirty = rec.status === "ready" && rec.baseline !== null && !readOnly
        ? Object.keys(diffChangedFields(rec.values, rec.baseline, sec.editableFields)).length > 0
        : false;
      out[sec.key] = {
        key: sec.key,
        targetEntity: sec.targetEntity,
        status: rec.status,
        heading,
        readOnly,
        record: rec.record,
        values: rec.values,
        errors: rec.errors,
        dirty,
        lockValue: rec.lockValue,
        refusal: rec.refusal,
        isConflict: rec.isConflict,
        isVisible: (field: string) => !rules.hidden.has(field),
        isRequired: (field: string) => rules.required.has(field),
        setValue: (field: string, value: unknown) => {
          setJoinedRecords((prev) => {
            const cur = prev[sec.key];
            if (!cur) return prev;
            const nextErrors = { ...cur.errors };
            delete nextErrors[field];
            return {
              ...prev,
              [sec.key]: {
                ...cur,
                values: { ...cur.values, [field]: value },
                errors: nextErrors,
                refusal: undefined,
                isConflict: false,
              },
            };
          });
        },
        reload: async () => {
          const fkVal = rhf.getValues()[sec.fkField as keyof Partial<TRow>] ?? baselineRef.current[sec.fkField];
          await loadJoinedSection(sec, fkVal, false);
        },
      };
    }
    return out;
  }, [can, joinedConfigs, joinedRecords, loadJoinedSection, props.canUpdateJoined, rhf]);

  const rhfIsDirty = rhf.formState.isDirty;
  const anyJoinedDirty = Object.values(joined).some((j) => j.dirty);
  const isDirty = rhfIsDirty || hasDraft || anyJoinedDirty;

  // ---------------------------------------------------------------------------
  // Draft persistence (`form.draft`) & unsaved-changes guard (`form.warnUnsaved`)
  // ---------------------------------------------------------------------------
  const saveDraftSnapshot = useCallback(
    (mainValues: Record<string, unknown>, joinedMap: Record<string, InternalJoinedRecord>) => {
      if (!draft) return;
      const payload: Record<string, unknown> = isEdit
        ? diffChangedFields(mainValues, baselineRef.current, editableFields)
        : pickKeys(mainValues, editableFields);
      if (isEdit && Object.keys(payload).length > 0) {
        payload.__base = pickKeys(baselineRef.current, Object.keys(payload));
      }
      const joinedDrafts: Record<string, JoinedDraft> = {};
      for (const sec of joinedConfigs) {
        const cur = joinedMap[sec.key];
        if (!cur || cur.status !== "ready" || !cur.baseline) continue;
        const diff = diffChangedFields(cur.values, cur.baseline, sec.editableFields);
        if (Object.keys(diff).length === 0) continue;
        joinedDrafts[sec.key] = {
          id: cur.baseline[sec.targetPkField],
          values: diff,
          base: pickKeys(cur.baseline, Object.keys(diff)),
        };
      }
      if (Object.keys(joinedDrafts).length > 0) {
        payload.__joined = joinedDrafts;
      }
      if (isEdit && Object.keys(payload).length === 0) {
        draft.clear(draftKey);
        setHasDraft(false);
        return;
      }
      draft.save(draftKey, payload);
      setHasDraft(true);
    },
    [draft, draftKey, editableFields, isEdit, joinedConfigs],
  );

  const joinedRecordsRef = useRef(joinedRecords);
  joinedRecordsRef.current = joinedRecords;

  useEffect(() => {
    if (!draft) return;
    const sub = rhf.watch((vals, info) => {
      if (suppressDraftSaveRef.current) return;
      if (info.type !== "change" && info.name === undefined) return;
      saveDraftSnapshot(vals as Record<string, unknown>, joinedRecordsRef.current);
    });
    return () => sub.unsubscribe();
  }, [draft, rhf, saveDraftSnapshot]);

  useEffect(() => {
    if (!draft || !anyJoinedDirty) return;
    saveDraftSnapshot(rhf.getValues() as Record<string, unknown>, joinedRecords);
  }, [anyJoinedDirty, draft, joinedRecords, rhf, saveDraftSnapshot]);

  useEffect(() => {
    if (!warnUnsaved || !isDirty || typeof window === "undefined") return;
    const handler = (e: BeforeUnloadEvent): void => {
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", handler);
    return () => window.removeEventListener("beforeunload", handler);
  }, [warnUnsaved, isDirty]);

  // ---------------------------------------------------------------------------
  // Word lookup helpers
  // ---------------------------------------------------------------------------
  const optionalWord = useCallback(
    (key: string, record?: unknown): string | undefined => lookupWordOverride(words, key, record),
    [words],
  );

  const word = useCallback(
    (key: string, fallback: string, record?: unknown): string => lookupWordOverride(words, key, record) ?? fallback,
    [words],
  );

  // ---------------------------------------------------------------------------
  // Reload (after 409 conflict) & discardDraft
  // ---------------------------------------------------------------------------
  const reload = useCallback(async () => {
    let fresh: Record<string, unknown> | undefined;
    try {
      if (props.onReload) {
        const res = await props.onReload();
        if (res && typeof res === "object") fresh = res as Record<string, unknown>;
      } else if (fetcher && config.entityPath && recordId !== undefined) {
        const url = joinBaseUrl(baseUrl, `${config.entityPath}/${encodeURIComponent(String(recordId))}`);
        const res = await fetcher<Record<string, unknown>>(url);
        if (res && typeof res === "object") fresh = res;
      }
    } catch (err) {
      const parsed = extractServerFormError(err, {
        entity: config.entityName,
        action: "update",
        words,
        record: baselineRef.current,
      });
      setError(parsed);
      setConflict((prev) => (prev === undefined ? prev : { ...prev, message: parsed.message }));
      return;
    }
    if (fresh !== undefined) {
      baselineRef.current = fresh;
      setCurrentRecord(fresh);
      if (config.lockField !== undefined) {
        lockValueRef.current = fresh[config.lockField];
      }
      suppressDraftSaveRef.current = true;
      try {
        rhf.reset(fresh as DefaultValues<Partial<TRow>>, { keepFieldsRef: true });
      } finally {
        suppressDraftSaveRef.current = false;
      }
      joinedDraftRef.current = undefined;
      draft?.clear(draftKey);
      setHasDraft(false);
      setConflict(undefined);
      setError(undefined);
      setPartialSave(undefined);
    }
  }, [baseUrl, config.entityName, config.entityPath, config.lockField, draft, draftKey, fetcher, props, recordId, rhf, words]);

  const discardDraft = useCallback(() => {
    suppressDraftSaveRef.current = true;
    try {
      rhf.reset(baselineRef.current as DefaultValues<Partial<TRow>>, { keepFieldsRef: true });
    } finally {
      suppressDraftSaveRef.current = false;
    }
    joinedDraftRef.current = undefined;
    draft?.clear(draftKey);
    setHasDraft(false);
    setJoinedRecords((prev) => {
      const next: Record<string, InternalJoinedRecord> = {};
      for (const [k, v] of Object.entries(prev)) {
        next[k] = v.baseline ? { ...v, values: { ...v.baseline }, errors: {}, refusal: undefined, isConflict: false } : v;
      }
      return next;
    });
  }, [draft, draftKey, rhf]);

  // ---------------------------------------------------------------------------
  // Submit orchestration (single record + §5.6(B) joined records + If-Match + issues)
  // ---------------------------------------------------------------------------
  const applyMainServerError = useCallback(
    (err: unknown, submittedValues: Record<string, unknown>) => {
      const parsed = extractServerFormError(err, {
        entity: config.entityName,
        action: isEdit ? "update" : "create",
        words,
        record: submittedValues,
      });
      setError(parsed);
      for (const issue of parsed.fieldIssues) {
        rhf.setError(issue.field as Path<Partial<TRow>>, {
          type: "server",
          message: issue.message,
        });
      }
      if (parsed.isConflict) {
        setConflict({
          code: parsed.code ?? "stale_write",
          message: parsed.message,
        });
      }
    },
    [config.entityName, isEdit, rhf, words],
  );

  const refuseToSend = useCallback((message: string) => {
    setError({
      state: { status: "failed", error: new Error(message), message },
      message,
      isConflict: false,
      fieldIssues: [],
    });
  }, []);

  const onValidSubmit = useCallback(
    async (validatedValues: Partial<TRow>, event?: unknown): Promise<void> => {
      setError(undefined);
      setConflict(undefined);
      setPartialSave(undefined);

      const mainValues = validatedValues as Record<string, unknown>;

      // 1. Validate all changed writable joined sections BEFORE sending any request.
      const joinedPatches: Array<{
        sec: JoinedSectionConfig;
        state: JoinedSectionState;
        id: unknown;
        patch: Record<string, unknown>;
      }> = [];
      let joinedValidationFailed = false;

      for (const sec of joinedConfigs) {
        const jState = joined[sec.key];
        const jRec = joinedRecordsRef.current[sec.key];
        if (!jState || !jRec || jState.status !== "ready" || jState.readOnly || !jRec.baseline) continue;
        const { hidden, required } = evaluateDependentFields(sec.dependentRules ?? [], { ...jRec.baseline, ...jRec.values });
        const withoutHidden = stripHiddenDependentValues(jRec.values, hidden, true, jRec.baseline);
        const normalized = normalizeBlanks(withoutHidden, sec.blankFields, true);
        const patch = diffChangedFields(normalized, jRec.baseline, sec.editableFields);
        if (Object.keys(patch).length === 0) continue;

        const parsed = runSafeParse(sec.updateSchema, patch);
        const nextErrors: Record<string, string> = {};
        if (!parsed.ok) {
          for (const issue of parsed.issues) {
            const key = issue.path.length > 0 ? String(issue.path[0]) : "_section";
            if (!hidden.has(key) && !nextErrors[key]) nextErrors[key] = issue.message;
          }
        }
        for (const field of required) {
          if (!sec.editableFields.includes(field)) continue;
          if (normalized[field] == null || normalized[field] === "") {
            nextErrors[field] = `${sec.fieldLabels?.[field] ?? field} is required`;
          }
        }
        if (Object.keys(nextErrors).length > 0) {
          joinedValidationFailed = true;
          setJoinedRecords((prev) => ({
            ...prev,
            [sec.key]: { ...prev[sec.key]!, errors: nextErrors },
          }));
          continue;
        }
        joinedPatches.push({
          sec,
          state: jState,
          id: jRec.baseline[sec.targetPkField],
          patch: parsed.ok ? parsed.data : patch,
        });
      }

      if (joinedValidationFailed) return;

      setSubmitting(true);
      try {
        // 2. If caller passed an explicit `onSubmit`, honour it directly (and also save joined sections if any changed).
        if (props.onSubmit) {
          if (joinedPatches.length > 0 && !fetcher) {
            refuseToSend("Not saved: no fetcher is configured to save the related record.");
            return;
          }
          let savedParent: unknown;
          const parentPatch = isEdit
            ? diffChangedFields(mainValues, baselineRef.current, editableFields)
            : mainValues;
          const shouldCallParent = !isEdit || joinedConfigs.length === 0 || Object.keys(parentPatch).length > 0;
          const savedParts: string[] = [];

          if (shouldCallParent) {
            try {
              savedParent = await props.onSubmit(mainValues as Partial<TRow>, event as never);
              const nextBaseline = (typeof savedParent === "object" && savedParent !== null)
                ? (savedParent as Record<string, unknown>)
                : { ...baselineRef.current, ...mainValues };
              baselineRef.current = nextBaseline;
              setCurrentRecord(nextBaseline);
              if (config.lockField !== undefined && nextBaseline[config.lockField] !== undefined) {
                lockValueRef.current = nextBaseline[config.lockField];
              }
              savedParts.push(word(`${config.entityName}.view.title`, config.entityName, nextBaseline));
              if (joinedPatches.length > 0) saveDraftSnapshot(nextBaseline, joinedRecordsRef.current);
            } catch (err) {
              applyMainServerError(err, mainValues);
              return;
            }
          }

          if (joinedPatches.length > 0 && fetcher) {
            const ok = await saveJoinedPatches(fetcher, joinedPatches, savedParts);
            if (!ok) return;
          }

          suppressDraftSaveRef.current = true;
          try {
            rhf.reset(baselineRef.current as DefaultValues<Partial<TRow>>, { keepFieldsRef: true });
          } finally {
            suppressDraftSaveRef.current = false;
          }
          joinedDraftRef.current = undefined;
          draft?.clear(draftKey);
          setHasDraft(false);
          if (props.onDone) {
            props.onDone((savedParent ?? baselineRef.current) as TRow);
          }
          return;
        }

        // 3. Standard screens submission through `fetcher`: one request per changed record.
        if (!fetcher || !config.entityPath) {
          refuseToSend("Not saved: this form has nowhere to send its values.");
          return;
        }

        if (!isEdit) {
          try {
            const url = joinBaseUrl(baseUrl, config.entityPath);
            const created = await fetcher<TRow>(url, {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify(mainValues),
            });
            if (typeof created === "object" && created !== null) {
              baselineRef.current = created as Record<string, unknown>;
              setCurrentRecord(created as Record<string, unknown>);
              if (config.lockField !== undefined) {
                lockValueRef.current = (created as Record<string, unknown>)[config.lockField];
              }
            }
            suppressDraftSaveRef.current = true;
            try {
              rhf.reset(baselineRef.current as DefaultValues<Partial<TRow>>, { keepFieldsRef: true });
            } finally {
              suppressDraftSaveRef.current = false;
            }
            joinedDraftRef.current = undefined;
            draft?.clear(draftKey);
            setHasDraft(false);
            props.onDone?.(created);
          } catch (err) {
            applyMainServerError(err, mainValues);
          }
          return;
        }

        // Update mode: send parent PATCH only if parent fields changed; then send one PATCH per changed joined record.
        const parentPatch = diffChangedFields(mainValues, baselineRef.current, editableFields);
        const savedParts: string[] = [];
        let latestParent: Record<string, unknown> = baselineRef.current;

        if (Object.keys(parentPatch).length > 0) {
          if (recordId === undefined) {
            throw new Error(`${config.entityName}Form: update requires an id (pass \`id\` or include the key in \`defaultValues\`).`);
          }
          try {
            const url = joinBaseUrl(baseUrl, `${config.entityPath}/${encodeURIComponent(String(recordId))}`);
            const updated = await fetcher<Record<string, unknown>>(url, {
              method: "PATCH",
              headers: buildIfMatchHeaders(lockValueRef.current),
              body: JSON.stringify(parentPatch),
            });
            latestParent = (updated && typeof updated === "object")
              ? updated
              : { ...baselineRef.current, ...parentPatch };
            baselineRef.current = latestParent;
            setCurrentRecord(latestParent);
            if (config.lockField !== undefined && latestParent[config.lockField] !== undefined) {
              lockValueRef.current = latestParent[config.lockField];
            }
            suppressDraftSaveRef.current = true;
            try {
              rhf.reset(latestParent as DefaultValues<Partial<TRow>>, { keepFieldsRef: true });
            } finally {
              suppressDraftSaveRef.current = false;
            }
            savedParts.push(word(`${config.entityName}.view.title`, config.entityName, latestParent));
            if (joinedPatches.length > 0) saveDraftSnapshot(latestParent, joinedRecordsRef.current);
          } catch (err) {
            applyMainServerError(err, mainValues);
            return;
          }
        }

        if (joinedPatches.length > 0) {
          const ok = await saveJoinedPatches(fetcher, joinedPatches, savedParts);
          if (!ok) return;
        }

        joinedDraftRef.current = undefined;
        draft?.clear(draftKey);
        setHasDraft(false);
        props.onDone?.(latestParent as TRow);
      } finally {
        setSubmitting(false);
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [
      applyMainServerError,
      baseUrl,
      config.entityName,
      config.entityPath,
      config.lockField,
      draft,
      draftKey,
      editableFields,
      fetcher,
      isEdit,
      joined,
      joinedConfigs,
      props.onDone,
      props.onSubmit,
      recordId,
      refuseToSend,
      rhf,
      saveDraftSnapshot,
      word,
    ],
  );

  async function saveJoinedPatches(
    send: EntityFetcher,
    patches: ReadonlyArray<{
      sec: JoinedSectionConfig;
      state: JoinedSectionState;
      id: unknown;
      patch: Record<string, unknown>;
    }>,
    savedParts: string[],
  ): Promise<boolean> {
    for (const item of patches) {
      const { sec, state: jState, id, patch } = item;
      const url = joinBaseUrl(baseUrl, `${sec.targetPath}/${encodeURIComponent(String(id))}`);
      try {
        const updated = await send<Record<string, unknown>>(url, {
          method: "PATCH",
          headers: buildIfMatchHeaders(jState.lockValue),
          body: JSON.stringify(patch),
        });
        const nextRow = (updated && typeof updated === "object")
          ? updated
          : { ...(jState.record ?? {}), ...patch };
        setJoinedRecords((prev) => ({
          ...prev,
          [sec.key]: {
            ...prev[sec.key]!,
            status: "ready",
            record: nextRow,
            baseline: nextRow,
            values: { ...nextRow },
            errors: {},
            lockValue: sec.targetLockField !== undefined ? nextRow[sec.targetLockField] : prev[sec.key]!.lockValue,
            refusal: undefined,
            isConflict: false,
          },
        }));
        savedParts.push(jState.heading);
      } catch (err) {
        const parsed = extractServerFormError(err, {
          entity: sec.targetEntity,
          action: "update",
          words,
          record: jState.values,
        });
        const fieldErrors: Record<string, string> = {};
        for (const issue of parsed.fieldIssues) {
          fieldErrors[issue.field] = issue.message;
        }
        setJoinedRecords((prev) => ({
          ...prev,
          [sec.key]: {
            ...prev[sec.key]!,
            errors: fieldErrors,
            refusal: parsed.message,
            isConflict: parsed.isConflict,
          },
        }));
        const summary = savedParts.length > 0
          ? `${savedParts.join(", ")} saved, but ${jState.heading} was not saved: ${parsed.message}`
          : `${jState.heading} was not saved: ${parsed.message}`;
        setPartialSave({
          saved: [...savedParts],
          failedKey: sec.key,
          failedLabel: jState.heading,
          message: summary,
          isConflict: parsed.isConflict,
        });
        return false;
      }
    }
    return true;
  }

  const handleSubmit = useCallback(
    (event?: unknown): Promise<void> => {
      return rhf.handleSubmit(
        (vals, ev) => onValidSubmit(vals, ev),
      )(event as never);
    },
    [onValidSubmit, rhf],
  );

  const isVisible = useCallback((field: string) => !depEval.hidden.has(field), [depEval.hidden]);
  const isRequired = useCallback((field: string) => depEval.required.has(field), [depEval.required]);

  return {
    form,
    mode,
    isEdit,
    isDirty,
    isSubmitting: submitting || rhf.formState.isSubmitting,
    hasDraft,
    hiddenFields: depEval.hidden,
    requiredFields: depEval.required,
    isVisible,
    isRequired,
    error,
    conflict,
    partialSave,
    record: currentRecord,
    joined,
    words,
    draw,
    fetcher,
    baseUrl,
    word,
    optionalWord,
    reload,
    discardDraft,
    handleSubmit,
  };
}
