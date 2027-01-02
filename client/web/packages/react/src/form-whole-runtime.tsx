// Runtime hook and reference picker for whole generated React forms (build 12).
//
// Keeps all form orchestration out of generated code so every `<Entity>.form.tsx` stays
// concise and readable while both `<Entity>Form` and its headless `use<Entity>Form()` data
// hook share the exact same behavior, backed by a single `FormState` reducer from
// `@metaobjectsdev/runtime-web`:
//   - defaults cascade (`@default` -> parent key -> `initialValues` -> `draft`)
//   - `form.draft` persistence (versioned edits-only) and `form.warnUnsaved` guard
//   - dependent fields (`validator.presentIff` and `validator.requiredWhen`), never sending
//     a hidden field's old value
//   - related-record picker (`search=<typed>&limit=20`, drawn with `choice`)
//   - joined record sections (§5.6, B): separate GET/PATCH per changed record, own `If-Match`,
//     read-only when not permitted, `"none"` when missing, partial-save reporting
//   - `If-Match` lock header derived from baseline; 409 `stale_write` conflict keeping edits
//     and rebasing on reload with overwrite notices
//   - server validation issues mapped onto fields and refusal sentences from `words`

import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useReducer,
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
  type RegisterOptions,
  type Resolver,
  type SubmitHandler,
  type UseFormRegisterReturn,
  type UseFormReturn,
} from "react-hook-form";
import type { ZodTypeAny } from "zod";
import {
  applyDraft,
  buildIfMatchHeaders,
  edit,
  evaluateDependentFields,
  formSentence,
  extractListRows,
  extractServerFormError,
  forgetSaved,
  formatChoiceLabel,
  formatChoiceOption,
  hasFormDraft,
  isFormDirty,
  isSlotDirty,
  joinBaseUrl,
  jsonFetcher,
  lookupWordOverride,
  mergeFormDefaults,
  normalizeFormBlanks,
  openSlot,
  parseStoredDraft,
  partStateFromError,
  patchOf,
  rebase,
  runSave,
  saved,
  slotValues,
  stripHiddenDependentValues,
  toStoredDraft,
  type AnyWordsTable,
  type DependentFieldRule,
  type DrawRenderer,
  type EntityFetcher,
  type JsonNames,
  type FormIssueLike,
  type FormMoneyFormat,
  type FormTestId,
  type FormTestIdPart,
  type FormDraftAdapter,
  type FormState,
  type RecordSlot,
  type RecordSlotStatus,
  type SaveRequest,
  type SaveRun,
  type SaveStep,
  type ScreenDraw,
  type ScreenFormConfig,
  type ServerFormError,
  type SlotDraft,
  type StoredDraft,
  type UiChoiceOption,
  type UiInputMode,
} from "@metaobjectsdev/runtime-web";
import { useOptionalScreens } from "./screens-context.js";
import {
  defaultComponents,
  type ReactUiCatalogProps,
} from "./ui-components.js";
import {
  isNumberField,
  numberValueAs,
  typedValues,
  type BoundInputProps,
  type EntityFieldMeta,
  type EntityMeta,
  type InputAccessor,
} from "./use-entity-form.js";
import {
  controlAttributes, controlErrorId, focusControl, formNaming, guidedIssueMessage, guidedLabel, guidedProblemMessage, listFormErrors,
  type FormControlAttributes, type FormFieldAttributes, type FormGuide, type FormMessageSource, type FormProblem,
} from "./form-guide.js";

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
  /** The target list route's row cap, when the server configures one. */
  readonly maxLimit?: number | undefined;
  readonly isEdit: boolean;
  readonly required?: boolean | undefined;
  readonly disabled?: boolean | undefined;
  readonly placeholder?: string | undefined;
  readonly id?: string | undefined;
  readonly "data-testid"?: string | undefined;
  readonly "aria-invalid"?: boolean | undefined;
  readonly "aria-describedby"?: string | undefined;
  readonly fetcher: EntityFetcher;
  readonly baseUrl?: string | undefined;
  /** The target's names table, when a field of it has a JSON name of its own. */
  readonly jsonNames?: JsonNames | undefined;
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
    maxLimit,
    isEdit,
    required,
    disabled,
    placeholder,
    baseUrl,
    jsonNames,
  } = props;
  const fetcher = useMemo(() => jsonFetcher(props.fetcher, jsonNames), [props.fetcher, jsonNames]);

  const Picker = props.ChoicePicker ?? defaultComponents.ChoicePicker;
  const [search, setSearch] = useState("");
  const [options, setOptions] = useState<readonly UiChoiceOption[]>([]);
  const [selectedLabel, setSelectedLabel] = useState<string | undefined>(undefined);
  const [labelError, setLabelError] = useState<string | undefined>(undefined);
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
      const qs = `search=${encodeURIComponent(search)}&limit=${Math.min(20, maxLimit ?? 20)}`;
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
  }, [search, targetPath, baseUrl, fetcher, pkField, fields, maxLimit]);

  // If the current value is not in the loaded page of 20 options, fetch the record once so
  // `selectedLabel` displays its `choice` rather than its raw key; report an error if unreadable.
  useEffect(() => {
    if (stringValue === undefined) {
      setSelectedLabel(undefined);
      setLabelError(undefined);
      return;
    }
    const hit = options.find((o) => o.value === stringValue);
    if (hit !== undefined) {
      setSelectedLabel(hit.detail !== undefined ? `${hit.label} — ${hit.detail}` : hit.label);
      setLabelError(undefined);
      return;
    }
    let cancelled = false;
    setLabelError(undefined);
    setSelectedLabel(undefined);
    const url = joinBaseUrl(baseUrl, `${targetPath}/${encodeURIComponent(stringValue)}`);
    fetcher<unknown>(url)
      .then((res) => {
        if (cancelled) return;
        if (typeof res === "object" && res !== null) {
          const text = formatChoiceLabel(res as Record<string, unknown>, pkField, fields);
          if (text) setSelectedLabel(text);
        }
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        const ps = partStateFromError(err);
        setLabelError(ps.message ?? "Could not load selected record.");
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
    <>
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
        {...(props.id !== undefined
          ? {
              id: props.id,
              "data-testid": props["data-testid"],
              "aria-invalid": props["aria-invalid"],
              "aria-describedby": props["aria-describedby"],
            }
          : {})}
      />
      {labelError !== undefined && (
        <span className="metaobjects-field-error" role="alert" data-picker-error={name}>
          {labelError}
        </span>
      )}
    </>
  );
}

// ---------------------------------------------------------------------------
// Whole-form configuration, section hooks, and data hook (`useWholeEntityForm`)
// ---------------------------------------------------------------------------

/** Structural subset of `ScreensConfig` consumed by forms, accepting any narrow `ScreenModelSpec`. */
export interface FormScreensSource {
  readonly fetcher?: EntityFetcher | undefined;
  readonly baseUrl?: string | undefined;
  readonly can?: ((permission: never) => boolean) | undefined;
  readonly draw?: Readonly<Record<string, unknown>> | undefined;
  readonly form?: ScreenFormConfig | undefined;
  readonly words?: Readonly<Record<string, unknown>> | undefined;
}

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
  /** The target's names table, when a field of it has a JSON name of its own. */
  readonly targetJsonNames?: JsonNames | undefined;
  readonly targetPkField: string;
  readonly targetChoiceFields: readonly string[];
  readonly targetLockField?: string | undefined;
  readonly targetUpdatePermission: string;
  readonly title: string;
  readonly editableFields: readonly string[];
  readonly blankFields: readonly string[];
  readonly updateSchema?: ZodTypeAny | SafeParseableSchema | undefined;
  readonly fieldLabels?: Readonly<Record<string, string>> | undefined;
  /** How the limits of money fields are written, by field path. */
  readonly money?: Readonly<Record<string, FormMoneyFormat>> | undefined;
  readonly dependentRules?: readonly DependentFieldRule[] | undefined;
}

/** Static metadata emitted by codegen for one entity / operation-input whole form. */
export interface WholeFormConfig {
  readonly entityName: string;
  readonly entityPath?: string | undefined;
  /** The entity's names table, when a field of it has a JSON name of its own. */
  readonly jsonNames?: JsonNames | undefined;
  readonly pkField?: string | undefined;
  readonly lockField?: string | undefined;
  readonly editable: boolean;
  /** True when this form is built from an operation input value object (`@inputRef` or `formFile({ inputs })`). */
  readonly operationInput?: boolean | undefined;
  /** True when the model's command(s) for this input object use HTTP `PATCH` or `PUT`. */
  readonly operationUpdate?: boolean | undefined;
  readonly modelDefaults?: Readonly<Record<string, unknown>> | undefined;
  readonly dependentRules?: readonly DependentFieldRule[] | undefined;
  readonly createEditableFields: readonly string[];
  readonly updateEditableFields: readonly string[];
  readonly createBlankFields: readonly string[];
  readonly updateBlankFields: readonly string[];
  /** Scalar boolean fields required in general (e.g. `@dbDefault`) that stay optional on create. */
  readonly createOptionalBooleans?: readonly string[] | undefined;
  readonly fieldLabels?: Readonly<Record<string, string>> | undefined;
  /** How the limits of money fields are written, by field path. */
  readonly money?: Readonly<Record<string, FormMoneyFormat>> | undefined;
  /** Whether this form guides the person filling it in, unless the page or `screens.form` says. */
  readonly guided?: boolean | undefined;
  readonly joinedSections?: readonly JoinedSectionConfig[] | undefined;
}

/** Shared props accepted by both `<Entity>Form` and `use<Entity>Form()`. */
export interface WholeFormOptions<TRow = Record<string, unknown>> {
  readonly mode?: "create" | "update" | undefined;
  readonly id?: string | number | undefined;
  readonly defaultValues?: Partial<TRow> | undefined;
  /** Parent record key values when opened from a related list (takes precedence over `@default`, under `initialValues`). */
  readonly parent?: Partial<TRow> | undefined;
  /** Caller-supplied starting values (create defaults or update starting edits). */
  readonly initialValues?: Partial<TRow> | undefined;
  /** Values the caller already has: sent with the form over `initialValues`, and not asked for by
   *  the generated form of an operation's input. */
  readonly given?: Partial<TRow> | undefined;
  readonly onSubmit?: SubmitHandler<Partial<TRow>> | undefined;
  /** Called once all changed records (parent + any changed joined sections) have been saved. */
  readonly onDone?: ((saved: TRow) => void) | undefined;
  /** Optional custom reload callback used when the user reloads after a 409 conflict. */
  readonly onReload?: (() => Promise<Partial<TRow> | undefined> | Partial<TRow> | undefined) | undefined;
  /** Override `screens.form.draft` (`false` disables drafts for this form instance). */
  readonly draft?: FormDraftAdapter | false | undefined;
  /** Explicit storage key for `form.draft`. */
  readonly draftKey?: string | undefined;
  /** Override `screens.form.warnUnsaved`. */
  readonly warnUnsaved?: boolean | undefined;
  /** Override `screens.words` for this form instance. */
  readonly words?: AnyWordsTable | undefined;
  /** Override `screens.fetcher` for this form instance. */
  readonly fetcher?: EntityFetcher | undefined;
  /** Override `screens.baseUrl` for this form instance. */
  readonly baseUrl?: string | undefined;
  readonly draw?: ScreenDraw<string, DrawRenderer<unknown, ReactNode>> | undefined;
  /** Preloaded joined records keyed by section entry text (`"customer.contact"`). `null` represents a missing row. */
  readonly joinedValues?: Readonly<Record<string, Readonly<Record<string, unknown>> | null | undefined>> | undefined;
  /** Per-joined-section update permission overrides (defaults to `screens.can(targetUpdatePermission)`). */
  readonly canUpdateJoined?: Readonly<Record<string, boolean | undefined>> | undefined;
  readonly submitLabel?: string | undefined;
  readonly className?: string | undefined;
  /** Draw a cancel button that calls this. A saved draft is kept; call `discardDraft` to drop it. */
  readonly onCancel?: (() => void) | undefined;
  /** Override `screens.form.guided`. */
  readonly guided?: boolean | undefined;
  /** Override `screens.form.testId`. */
  readonly testId?: FormTestId | undefined;
  /** Override `screens.form.optionalMark`. */
  readonly optionalMark?: boolean | undefined;
}

/** Live state of one joined record section (`relationship.group` in `update`). */
export interface JoinedSectionState {
  readonly key: string;
  readonly targetEntity: string;
  readonly status: RecordSlotStatus;
  readonly heading: string;
  readonly readOnly: boolean;
  readonly record: Readonly<Record<string, unknown>> | null;
  readonly values: Readonly<Record<string, unknown>>;
  readonly overwrites: readonly string[];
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
  readonly status: RecordSlotStatus;
  readonly isEdit: boolean;
  readonly isDirty: boolean;
  readonly isSubmitting: boolean;
  /** True from the first request of a save until the main and every joined request has settled. */
  readonly isSaving: boolean;
  readonly hasDraft: boolean;
  readonly overwrites: readonly string[];
  readonly hiddenFields: ReadonlySet<string>;
  readonly requiredFields: ReadonlySet<string>;
  readonly isVisible: (field: string) => boolean;
  readonly isRequired: (field: string) => boolean;
  readonly error?: ServerFormError | undefined;
  readonly conflict?: FormConflictState | undefined;
  readonly partialSave?: PartialSaveState | undefined;
  /** Resolved `<Entity>.<mode>.done` wording after a successful save, when configured in `words`. */
  readonly savedNotice?: string | undefined;
  /** The latest loaded/saved record baseline (updates on save and reload). */
  readonly record: Readonly<Record<string, unknown>> | undefined;
  readonly joined: Readonly<Record<string, JoinedSectionState>>;
  readonly words?: AnyWordsTable | undefined;
  readonly draw?: ScreenDraw<string, DrawRenderer<unknown, ReactNode>> | undefined;
  readonly fetcher?: EntityFetcher | undefined;
  readonly baseUrl: string;
  readonly word: (key: string, fallback: string, record?: unknown) => string;
  readonly optionalWord: (key: string, record?: unknown) => string | undefined;
  readonly reload: () => Promise<void>;
  readonly discardDraft: () => void;
  readonly handleSubmit: (event?: unknown) => Promise<void>;
  /** Whether the form guides the person filling it in: plain messages, a problem list, changed fields only. */
  readonly guided: boolean;
  /** Every field that needs a fix, in the form's order, each with a way to it. */
  readonly problems: readonly FormProblem[];
  /** The sentence above {@link problems}, with their number. */
  readonly problemsTitle: string;
  /** Set when a guided form was submitted with nothing changed: nothing was sent. */
  readonly unchanged?: string | undefined;
  /** The attributes that tie a field's control to its label, its message and its test id. */
  readonly control: (name: string) => FormControlAttributes;
  /** The same for the `Field` around it: where its label points, its message, its optional mark. */
  readonly fieldProps: (name: string, required?: boolean) => FormFieldAttributes;
  /** The id a test finds a part by, when `testId` is set. */
  readonly testId: (part: FormTestIdPart["part"], name?: string) => string | undefined;
  /** The word beside a field that may be left empty, when the app asked for one. */
  readonly optionalMark: (required: boolean) => string | undefined;
  readonly cancelLabel: string;
  /** The page's `onCancel`. */
  readonly cancel?: (() => void) | undefined;
}

// ---------------------------------------------------------------------------
// Internal helpers (zero `any`)
// ---------------------------------------------------------------------------

function pickKeys(values: Readonly<Record<string, unknown>>, keys: readonly string[]): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const k of keys) {
    if (k in values) out[k] = values[k];
  }
  return out;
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
  const at = cursor[leaf] as Record<string, unknown> | undefined;
  if (typeof at?.["message"] !== "string") {
    cursor[leaf] = { ...at, type, message };
  }
}

interface SafeParseIssueLike {
  readonly path?: readonly unknown[] | undefined;
  readonly message?: unknown;
  readonly code?: unknown;
}

interface SafeParseResultLike {
  readonly success: boolean;
  readonly data?: unknown;
  readonly error?: { readonly issues?: readonly SafeParseIssueLike[] | undefined } | undefined;
}

export interface SafeParseableSchema {
  safeParse(value: unknown): SafeParseResultLike;
}

function runSafeParse(
  schema: ZodTypeAny | SafeParseableSchema | undefined,
  data: Record<string, unknown>,
):
  | { readonly ok: true; readonly data: Record<string, unknown> }
  | { readonly ok: false; readonly issues: ReadonlyArray<{ readonly path: readonly (string | number)[]; readonly message: string; readonly code?: string | undefined; readonly raw: FormIssueLike }> } {
  if (schema === undefined) return { ok: true, data };
  const parsed = (schema as unknown as SafeParseableSchema).safeParse(data);
  if (parsed.success) {
    return {
      ok: true,
      data: typeof parsed.data === "object" && parsed.data !== null && !Array.isArray(parsed.data)
        ? (parsed.data as Record<string, unknown>)
        : data,
    };
  }
  const rawIssues = parsed.error?.issues;
  const issues = Array.isArray(rawIssues)
    ? rawIssues.map((it) => ({
        path: Array.isArray(it.path)
          ? it.path.filter((p: unknown): p is string | number => typeof p === "string" || typeof p === "number")
          : [],
        message: typeof it.message === "string" ? it.message : "Invalid value",
        code: typeof it.code === "string" ? it.code : undefined,
        raw: it as FormIssueLike,
      }))
    : [];
  return { ok: false, issues };
}

function joinedMessages(sec: JoinedSectionConfig, words: AnyWordsTable | undefined): FormMessageSource {
  return { entity: sec.targetEntity, mode: "update", labels: sec.fieldLabels, money: sec.money, words };
}

function toIdString(value: unknown): string | undefined {
  if (value === null || value === undefined || value === "") return undefined;
  return String(value);
}

// ---------------------------------------------------------------------------
// FormState reducer
// ---------------------------------------------------------------------------

type FormAction =
  | { readonly type: "RESET_IDENTITY"; readonly state: FormState }
  | { readonly type: "MAIN_EDIT"; readonly values: Readonly<Record<string, unknown>>; readonly editable: readonly string[] }
  | { readonly type: "MAIN_LOAD_START"; readonly id: string; readonly token: number }
  | { readonly type: "MAIN_LOADED"; readonly slot: RecordSlot; readonly appliedDraft: boolean; readonly joinedUpdates?: Readonly<Record<string, RecordSlot>> | undefined }
  | { readonly type: "MAIN_LOAD_NONE"; readonly token: number }
  | { readonly type: "MAIN_LOAD_FAILED"; readonly token: number; readonly refusal: string }
  | { readonly type: "MAIN_RELOAD_START"; readonly token: number }
  | { readonly type: "MAIN_REBASED"; readonly fresh: Readonly<Record<string, unknown>> }
  | { readonly type: "MAIN_RELOAD_FAILED"; readonly refusal: string }
  | { readonly type: "MAIN_SAVED"; readonly replaces: boolean; readonly fields: readonly string[]; readonly answer: unknown; readonly patch: Readonly<Record<string, unknown>>; readonly typed: Readonly<Record<string, unknown>>; readonly savedLabel: string }
  | { readonly type: "MAIN_SAVE_FAILED"; readonly errors: Readonly<Record<string, string>>; readonly refusal: string; readonly isConflict: boolean }
  | { readonly type: "JOINED_REOPEN"; readonly key: string; readonly slot: RecordSlot }
  | { readonly type: "JOINED_LOAD_START"; readonly key: string; readonly id: string; readonly token: number }
  | { readonly type: "JOINED_LOADED"; readonly key: string; readonly slot: RecordSlot; readonly appliedDraft: boolean }
  | { readonly type: "JOINED_LOAD_NONE"; readonly key: string; readonly token: number }
  | { readonly type: "JOINED_LOAD_FAILED"; readonly key: string; readonly token: number; readonly refusal: string }
  | { readonly type: "JOINED_RELOAD_START"; readonly key: string; readonly token: number }
  | { readonly type: "JOINED_REBASED"; readonly key: string; readonly fresh: Readonly<Record<string, unknown>> }
  | { readonly type: "JOINED_RELOAD_FAILED"; readonly key: string; readonly refusal: string }
  | { readonly type: "JOINED_EDIT"; readonly key: string; readonly field: string; readonly value: unknown; readonly editable: readonly string[] }
  | { readonly type: "JOINED_SET_ERRORS"; readonly errorsByKey: Readonly<Record<string, Readonly<Record<string, string>>>> }
  | { readonly type: "JOINED_SAVED"; readonly replaces: boolean; readonly key: string; readonly id: string | undefined; readonly answer: unknown; readonly patch: Readonly<Record<string, unknown>>; readonly typed: Readonly<Record<string, unknown>>; readonly savedLabel: string }
  | { readonly type: "JOINED_SAVE_FAILED"; readonly key: string; readonly id: string | undefined; readonly errors: Readonly<Record<string, string>>; readonly refusal: string; readonly isConflict: boolean; readonly summary: string; readonly savedLabels: readonly string[] }
  | { readonly type: "SAVE_START"; readonly token: number }
  | { readonly type: "SAVE_DONE"; readonly reopenCreateDefaults?: Readonly<Record<string, unknown>> | undefined }
  | { readonly type: "DISCARD" };

function formReducer(state: FormState, action: FormAction): FormState {
  switch (action.type) {
    case "RESET_IDENTITY":
      return action.state;

    case "MAIN_EDIT": {
      const nextMain = edit(state.main, action.values, action.editable);
      return { ...state, main: nextMain };
    }

    case "MAIN_LOAD_START": {
      const pendingDraft = state.main.pendingDraft?.id === action.id ? state.main.pendingDraft : undefined;
      return {
        ...state,
        main: {
          ...openSlot(action.id, undefined, action.token),
          pendingDraft,
        },
      };
    }

    case "MAIN_LOADED":
      return {
        ...state,
        main: action.slot,
        joined: action.joinedUpdates !== undefined ? { ...state.joined, ...action.joinedUpdates } : state.joined,
        draftApplied: state.draftApplied || action.appliedDraft,
      };

    case "MAIN_LOAD_NONE":
      if (state.main.token !== action.token) return state;
      return {
        ...state,
        main: { ...openSlot(state.main.id, null, action.token), pendingDraft: undefined },
      };

    case "MAIN_LOAD_FAILED":
      if (state.main.token !== action.token) return state;
      return {
        ...state,
        main: {
          ...state.main,
          status: "failed",
          baseline: null,
          refusal: action.refusal,
          isConflict: false,
        },
      };

    case "MAIN_RELOAD_START":
      return {
        ...state,
        main: { ...state.main, token: action.token },
      };

    case "MAIN_REBASED": {
      const hadPending = state.main.pendingDraft !== undefined;
      const nextMain = rebase(state.main, action.fresh);
      return {
        ...state,
        main: nextMain,
        draftApplied: state.draftApplied || (hadPending && Object.keys(nextMain.edits).length > 0),
      };
    }

    case "MAIN_RELOAD_FAILED":
      return {
        ...state,
        main: { ...state.main, refusal: action.refusal },
      };

    case "MAIN_SAVED":
      return {
        ...state,
        main: saved(state.main, action.answer, action.patch, action.typed, action.replaces, action.fields),
        save: {
          phase: "saving",
          saved: [...state.save.saved, action.savedLabel],
        },
      };

    case "MAIN_SAVE_FAILED":
      return {
        ...state,
        main: {
          ...state.main,
          errors: action.errors,
          refusal: action.refusal,
          isConflict: action.isConflict,
        },
        save: { phase: "idle", saved: [] },
      };

    case "JOINED_REOPEN":
      return {
        ...state,
        joined: { ...state.joined, [action.key]: action.slot },
      };

    case "JOINED_LOAD_START": {
      const cur = state.joined[action.key];
      const pendingDraft = cur?.pendingDraft?.id === action.id ? cur.pendingDraft : undefined;
      return {
        ...state,
        joined: {
          ...state.joined,
          [action.key]: {
            ...openSlot(action.id, undefined, action.token),
            pendingDraft,
          },
        },
      };
    }

    case "JOINED_LOADED":
      return {
        ...state,
        joined: { ...state.joined, [action.key]: action.slot },
        draftApplied: state.draftApplied || action.appliedDraft,
      };

    case "JOINED_LOAD_NONE": {
      const cur = state.joined[action.key];
      if (!cur || cur.token !== action.token) return state;
      return {
        ...state,
        joined: {
          ...state.joined,
          [action.key]: { ...openSlot(cur.id, null, action.token), pendingDraft: undefined },
        },
      };
    }

    case "JOINED_LOAD_FAILED": {
      const cur = state.joined[action.key];
      if (!cur || cur.token !== action.token) return state;
      return {
        ...state,
        joined: {
          ...state.joined,
          [action.key]: {
            ...cur,
            status: "failed",
            baseline: null,
            refusal: action.refusal,
            isConflict: false,
          },
        },
      };
    }

    case "JOINED_RELOAD_START": {
      const cur = state.joined[action.key];
      if (!cur) return state;
      return {
        ...state,
        joined: { ...state.joined, [action.key]: { ...cur, token: action.token } },
      };
    }

    case "JOINED_REBASED": {
      const cur = state.joined[action.key];
      if (!cur) return state;
      const hadPending = cur.pendingDraft !== undefined;
      const nextSlot = rebase(cur, action.fresh);
      return {
        ...state,
        joined: { ...state.joined, [action.key]: nextSlot },
        draftApplied: state.draftApplied || (hadPending && Object.keys(nextSlot.edits).length > 0),
      };
    }

    case "JOINED_RELOAD_FAILED": {
      const cur = state.joined[action.key];
      if (!cur) return state;
      return {
        ...state,
        joined: { ...state.joined, [action.key]: { ...cur, refusal: action.refusal } },
      };
    }

    case "JOINED_EDIT": {
      const cur = state.joined[action.key];
      if (!cur || cur.status !== "ready") return state;
      const merged = { ...slotValues(cur), [action.field]: action.value };
      const edited = edit(cur, merged, action.editable);
      return {
        ...state,
        joined: {
          ...state.joined,
          [action.key]: {
            ...edited,
            refusal: cur.isConflict ? cur.refusal : undefined,
          },
        },
      };
    }

    case "JOINED_SET_ERRORS": {
      const nextJoined: Record<string, RecordSlot> = { ...state.joined };
      for (const [k, errs] of Object.entries(action.errorsByKey)) {
        const cur = nextJoined[k];
        if (cur) nextJoined[k] = { ...cur, errors: errs };
      }
      return { ...state, joined: nextJoined };
    }

    case "JOINED_SAVED": {
      const cur = state.joined[action.key];
      if (!cur) return state;
      const matchesTarget = cur.status === "ready" && cur.id === action.id;
      return {
        ...state,
        joined: matchesTarget
          ? { ...state.joined, [action.key]: saved(cur, action.answer, action.patch, action.typed, action.replaces) }
          : state.joined,
        save: {
          phase: "saving",
          saved: [...state.save.saved, action.savedLabel],
        },
      };
    }

    case "JOINED_SAVE_FAILED": {
      const cur = state.joined[action.key];
      if (!cur) return state;
      const matchesTarget = cur.id === action.id;
      return {
        ...state,
        joined: matchesTarget
          ? {
              ...state.joined,
              [action.key]: {
                ...cur,
                errors: action.errors,
                refusal: action.refusal,
                isConflict: action.isConflict,
              },
            }
          : state.joined,
        save: {
          phase: "idle",
          saved: action.savedLabels,
          failedKey: action.key,
          message: action.summary,
          isConflict: action.isConflict,
        },
      };
    }

    case "SAVE_START": {
      const nextJoined: Record<string, RecordSlot> = {};
      for (const [k, slot] of Object.entries(state.joined)) {
        nextJoined[k] = slot.status === "ready"
          ? { ...slot, token: action.token, refusal: undefined, isConflict: false, errors: {} }
          : slot;
      }
      return {
        ...state,
        main: { ...state.main, token: action.token, refusal: undefined, isConflict: false, errors: {} },
        joined: nextJoined,
        save: { phase: "saving", saved: [] },
      };
    }

    case "SAVE_DONE":
      return {
        ...state,
        main: action.reopenCreateDefaults !== undefined
          ? edit(
              openSlot(undefined, action.reopenCreateDefaults, state.main.token),
              state.main.edits,
              Object.keys(state.main.edits),
            )
          : state.main,
        draftApplied: false,
        save: { phase: "idle", saved: [] },
      };

    case "DISCARD": {
      const nextJoined: Record<string, RecordSlot> = {};
      for (const [k, slot] of Object.entries(state.joined)) {
        nextJoined[k] = {
          ...slot,
          edits: {},
          overwrites: [],
          errors: {},
          refusal: undefined,
          isConflict: false,
          pendingDraft: undefined,
        };
      }
      return {
        ...state,
        main: {
          ...state.main,
          edits: {},
          overwrites: [],
          errors: {},
          refusal: undefined,
          isConflict: false,
          pendingDraft: undefined,
        },
        joined: nextJoined,
        draftApplied: false,
        save: { phase: "idle", saved: [] },
      };
    }
  }
}

interface BuildInitialArgs {
  readonly identity: string;
  readonly isEdit: boolean;
  readonly recordIdStr: string | undefined;
  readonly config: WholeFormConfig;
  readonly editableFields: readonly string[];
  readonly joinedConfigs: readonly JoinedSectionConfig[];
  readonly defaultValues: Readonly<Record<string, unknown>> | undefined;
  readonly parent: Readonly<Record<string, unknown>> | undefined;
  readonly initialValues: Readonly<Record<string, unknown>> | undefined;
  readonly given: Readonly<Record<string, unknown>> | undefined;
  readonly joinedValues: Readonly<Record<string, Readonly<Record<string, unknown>> | null | undefined>> | undefined;
  readonly canUpdateJoined: Readonly<Record<string, boolean | undefined>> | undefined;
  readonly can: ((permission: string) => boolean) | undefined;
  readonly fetcher: EntityFetcher | undefined;
  readonly draft: FormDraftAdapter | undefined;
  readonly draftKey: string;
  readonly baseToken: number;
}

interface BuiltInitial {
  readonly state: FormState;
  readonly rewriteDraftOnOpen: boolean;
}

function buildInitialState(args: BuildInitialArgs): BuiltInitial {
  const {
    identity,
    isEdit,
    recordIdStr,
    config,
    editableFields,
    joinedConfigs,
    defaultValues,
    parent,
    initialValues,
    given,
    joinedValues,
    canUpdateJoined,
    can,
    fetcher,
    draft,
    draftKey,
    baseToken,
  } = args;

  let main: RecordSlot;
  if (!isEdit) {
    const opening = initialValues !== undefined || given !== undefined
      ? { ...initialValues, ...given }
      : undefined;
    const createBaseline = mergeFormDefaults(config.modelDefaults, parent, opening, undefined);
    main = openSlot(undefined, createBaseline, baseToken);
  } else if (defaultValues !== undefined) {
    const seed = given !== undefined ? { ...defaultValues, ...given } : defaultValues;
    main = openSlot(recordIdStr, seed, baseToken);
    if (initialValues !== undefined) {
      main = edit(main, { ...slotValues(main), ...initialValues }, editableFields);
    }
  } else if (config.operationInput === true) {
    const opening = initialValues !== undefined || given !== undefined
      ? { ...initialValues, ...given }
      : undefined;
    const opBaseline = mergeFormDefaults(undefined, parent, opening, undefined);
    main = openSlot(recordIdStr, opBaseline, baseToken);
  } else if (recordIdStr !== undefined && fetcher !== undefined && config.entityPath !== undefined) {
    main = openSlot(recordIdStr, undefined, baseToken);
  } else {
    main = openSlot(recordIdStr, null, baseToken);
  }

  const rawDraft = draft?.load(draftKey);
  const parsedDraft: StoredDraft | undefined = parseStoredDraft(rawDraft);
  let draftApplied = false;

  if (parsedDraft?.main !== undefined) {
    main = applyDraft(main, parsedDraft.main);
    if (main.status === "ready" && Object.keys(main.edits).length > 0) {
      draftApplied = true;
    }
  }

  const mainVals = slotValues(main);
  const joined: Record<string, RecordSlot> = {};
  for (const sec of joinedConfigs) {
    const allowed = canUpdateJoined?.[sec.key] ?? (can ? can(sec.targetUpdatePermission) : true);
    const hasSeed = joinedValues !== undefined && Object.prototype.hasOwnProperty.call(joinedValues, sec.key);
    const seed = hasSeed ? joinedValues[sec.key] : undefined;
    const fkStr = toIdString(mainVals[sec.fkField]);

    let slot: RecordSlot;
    if (hasSeed && seed === null) {
      slot = openSlot(fkStr, null, baseToken);
    } else if (hasSeed && seed !== undefined && seed !== null) {
      const rowId = toIdString(seed[sec.targetPkField]) ?? fkStr;
      slot = openSlot(rowId, seed, baseToken);
    } else if (main.status === "loading") {
      // Main record hasn't loaded yet, so the joined FK is unknown; hold any stored draft until main resolves.
      slot = openSlot(undefined, null, baseToken);
      const pending = allowed ? parsedDraft?.joined?.[sec.key] : undefined;
      if (pending !== undefined) {
        slot = { ...slot, pendingDraft: pending };
      }
    } else if (fkStr !== undefined && fetcher !== undefined) {
      slot = openSlot(fkStr, undefined, baseToken);
    } else {
      slot = openSlot(fkStr, null, baseToken);
    }

    const jDraft: SlotDraft | undefined = allowed ? parsedDraft?.joined?.[sec.key] : undefined;
    if (jDraft !== undefined && (main.status !== "loading" || slot.status === "ready")) {
      slot = applyDraft(slot, jDraft);
      if (slot.status === "ready" && Object.keys(slot.edits).length > 0) {
        draftApplied = true;
      }
    }
    joined[sec.key] = slot;
  }

  const state: FormState = {
    identity,
    main,
    joined,
    draftApplied,
    save: { phase: "idle", saved: [] },
  };

  const nextStored = toStoredDraft(state);
  const rewriteDraftOnOpen =
    rawDraft !== undefined &&
    (parsedDraft === undefined ||
      nextStored === undefined ||
      JSON.stringify(nextStored) !== JSON.stringify(parsedDraft));

  return { state, rewriteDraftOnOpen };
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
  createSchema: ZodTypeAny | SafeParseableSchema,
  updateSchema: ZodTypeAny | SafeParseableSchema | undefined,
  config: WholeFormConfig,
  asked: WholeFormOptions<TRow> = {},
  appScreens?: FormScreensSource | undefined,
): WholeEntityFormResult<Partial<TRow>, TEntity> {
  const typedParent = asked.parent === undefined
    ? undefined
    : (typedValues(entity, asked.parent) as Partial<TRow>);
  const typedInitial = asked.initialValues === undefined
    ? undefined
    : (typedValues(entity, asked.initialValues) as Partial<TRow>);
  const typedGiven = asked.given === undefined
    ? undefined
    : (typedValues(entity, asked.given) as Partial<TRow>);
  const mergedInitial = typedInitial === undefined && typedGiven === undefined
    ? undefined
    : ({ ...typedInitial, ...typedGiven } as Partial<TRow>);
  const props = mergedInitial === undefined && typedParent === undefined
    ? asked
    : {
        ...asked,
        ...(typedParent !== undefined ? { parent: typedParent } : {}),
        ...(mergedInitial !== undefined ? { initialValues: mergedInitial } : {}),
      };
  const ctxScreens = useOptionalScreens() as FormScreensSource | undefined;
  const screens = ctxScreens ?? appScreens;
  const mode: "create" | "update" = !config.editable
    ? "create"
    : (props.mode ??
        (props.defaultValues !== undefined || (config.operationUpdate === true && asked.initialValues !== undefined)
          ? "update"
          : "create"));
  const isEdit = mode === "update";

  const fetcher = props.fetcher ?? screens?.fetcher;
  const baseUrl = props.baseUrl ?? screens?.baseUrl ?? "";
  const words = props.words ?? (screens?.words as AnyWordsTable | undefined);
  const draw = props.draw ?? (screens?.draw as ScreenDraw<string, DrawRenderer<unknown, ReactNode>> | undefined);
  const draft = props.draft === false ? undefined : (props.draft ?? screens?.form?.draft);
  const warnUnsaved = props.warnUnsaved ?? screens?.form?.warnUnsaved ?? false;
  const guided = props.guided ?? screens?.form?.guided ?? config.guided ?? false;
  const can = screens?.can as ((permission: string) => boolean) | undefined;

  const pkField = config.pkField;
  const defaultRec = props.defaultValues as Record<string, unknown> | undefined;
  const rawRecordId = props.id ?? (pkField !== undefined ? defaultRec?.[pkField] : undefined);
  const recordIdStr = toIdString(rawRecordId);
  const identity = isEdit
    ? `${config.entityName}:update:${recordIdStr ?? ""}`
    : `${config.entityName}:create`;
  const draftKey = props.draftKey ?? (isEdit ? `${config.entityName}:update:${recordIdStr ?? "current"}` : `${config.entityName}:create`);

  const editableFields = isEdit ? config.updateEditableFields : config.createEditableFields;
  const blankFields = isEdit ? config.updateBlankFields : config.createBlankFields;
  const mainFields = useMemo(() => Object.keys(entity).filter((k) => !k.startsWith("$")), [entity]);
  const activeSchema = isEdit ? (updateSchema ?? createSchema) : createSchema;
  const dependentRules = config.dependentRules ?? [];
  const joinedConfigs = useMemo(() => (isEdit ? (config.joinedSections ?? []) : []), [isEdit, config.joinedSections]);

  const nextTokenRef = useRef(1);
  const startedLoadTokensRef = useRef<Record<string, number>>({});
  const rewriteDraftRef = useRef(false);
  const createdSinceLastEditRef = useRef(false);
  const propsRef = useRef(props);
  propsRef.current = props;
  const [syncSeq, setSyncSeq] = useState(0);
  const [savedRecord, setSavedRecord] = useState<Readonly<Record<string, unknown>> | undefined>(undefined);
  // Active save run owned by this form instance + identity. Emptied on identity change, unmount, or completion.
  const runRef = useRef<SaveRun | null>(null);
  useEffect(() => () => { runRef.current = null; }, []);

  const openForIdentity = (): BuiltInitial =>
    buildInitialState({
      identity,
      isEdit,
      recordIdStr,
      config,
      editableFields,
      joinedConfigs,
      defaultValues: defaultRec,
      parent: props.parent as Readonly<Record<string, unknown>> | undefined,
      initialValues: typedInitial as Readonly<Record<string, unknown>> | undefined,
      given: typedGiven as Readonly<Record<string, unknown>> | undefined,
      joinedValues: props.joinedValues,
      canUpdateJoined: props.canUpdateJoined,
      can,
      fetcher,
      draft,
      draftKey,
      baseToken: ++nextTokenRef.current,
    });

  const [state, dispatch] = useReducer(formReducer, undefined, () => {
    const built = openForIdentity();
    rewriteDraftRef.current = built.rewriteDraftOnOpen;
    return built.state;
  });

  // Identity change (finding E for headless hook too): rebuild state in the same render.
  let activeState = state;
  if (state.identity !== identity) {
    const built = openForIdentity();
    activeState = built.state;
    rewriteDraftRef.current = built.rewriteDraftOnOpen;
    createdSinceLastEditRef.current = false;
    runRef.current = null;
    setSavedRecord(undefined);
    dispatch({ type: "RESET_IDENTITY", state: built.state });
  }

  const stateRef = useRef<FormState>(activeState);
  stateRef.current = activeState;

  const applyAction = useCallback((action: FormAction): FormState => {
    const next = formReducer(stateRef.current, action);
    stateRef.current = next;
    dispatch(action);
    return next;
  }, []);

  const writeDraft = useCallback(
    (nextState: FormState) => {
      if (!draft) return;
      const stored = toStoredDraft(nextState);
      if (stored === undefined) {
        draft.clear(draftKey);
      } else {
        draft.save(draftKey, stored as unknown as Record<string, unknown>);
      }
    },
    [draft, draftKey],
  );

  const currentMainValues = useMemo(() => slotValues(activeState.main), [activeState.main]);

  // Word lookup helpers: when called with the main baseline, substitute live form values so
  // record-valued hints and titles reflect edits immediately.
  const liveRecord = useCallback(
    (record?: unknown): unknown =>
      record !== undefined && record === activeState.main.baseline ? currentMainValues : record,
    [activeState.main.baseline, currentMainValues],
  );

  const optionalWord = useCallback(
    (key: string, record?: unknown): string | undefined => lookupWordOverride(words, key, liveRecord(record)),
    [words, liveRecord],
  );

  const word = useCallback(
    (key: string, fallback: string, record?: unknown): string => lookupWordOverride(words, key, liveRecord(record)) ?? fallback,
    [words, liveRecord],
  );

  const messages = useMemo<FormMessageSource>(() => {
    const money: Record<string, FormMoneyFormat> = {};
    for (const field of Object.values(entity)) {
      if (typeof field !== "object" || field === null || !("name" in field)) continue;
      const { name, currency } = field as EntityFieldMeta;
      if (currency !== undefined) money[name] = { currency };
    }
    return { entity: config.entityName, mode, labels: config.fieldLabels, money: { ...money, ...config.money }, words };
  }, [entity, config.entityName, config.fieldLabels, config.money, mode, words]);

  const optionalBooleans = useMemo(() => {
    const extraCreate = !isEdit && config.createOptionalBooleans !== undefined
      ? new Set(config.createOptionalBooleans)
      : undefined;
    const createGroupEntries = entity.$groups?.create?.entries;
    const createViewRequired = new Set<string>();
    if (!isEdit && createGroupEntries !== undefined) {
      for (const entry of Object.values(createGroupEntries)) {
        if (entry.rules?.required) createViewRequired.add(entry.field);
      }
    }
    const out: string[] = [];
    for (const [key, value] of Object.entries(entity)) {
      if (key.startsWith("$") || !value || typeof value !== "object" || !("name" in value)) continue;
      const field = value as EntityFieldMeta;
      if (field.htmlType !== "checkbox") continue;
      if (isEdit) {
        out.push(field.name);
      } else if (extraCreate?.has(field.name) || (!field.rules?.required && !createViewRequired.has(field.name))) {
        out.push(field.name);
      }
    }
    return out;
  }, [entity, isEdit, config.createOptionalBooleans]);

  // Resolver enforcing: untouched optional checkboxes omitted/preserved, hidden dependent fields
  // stripped, blank tristate normalized, Zod + view validators checked, and
  // `requiredWhen`/`presentIff` required fields checked.
  const resolver = useMemo<Resolver<Partial<TRow>>>(() => {
    return async (rawValues) => {
      const rawObj = (rawValues ?? {}) as Record<string, unknown>;
      const baseObj = stateRef.current.main.baseline ?? {};
      const editsObj = stateRef.current.main.edits;
      let cleanedRaw = rawObj;
      if (optionalBooleans.length > 0) {
        let next: Record<string, unknown> | undefined;
        for (const key of optionalBooleans) {
          if (rawObj[key] !== false) continue;
          if (baseObj[key] != null) continue;
          if (key in editsObj) continue;
          next ??= { ...rawObj };
          if (isEdit && key in baseObj) next[key] = baseObj[key];
          else delete next[key];
        }
        if (next !== undefined) cleanedRaw = next;
      }
      const mergedForDeps = { ...baseObj, ...cleanedRaw };
      const depEval = evaluateDependentFields(dependentRules, mergedForDeps);

      const withoutHidden = stripHiddenDependentValues(cleanedRaw, depEval.hidden, isEdit, baseObj);
      const normalized = normalizeFormBlanks(withoutHidden, blankFields, isEdit);
      // On edit, validate only the fields this form can edit so unrelated keys in defaultValues never fail validation.
      const toValidate = isEdit ? pickKeys(normalized, editableFields) : normalized;

      const parsed = runSafeParse(activeSchema, toValidate);
      const fieldErrors: Record<string, unknown> = {};

      if (!parsed.ok) {
        for (const issue of parsed.issues) {
          const top = issue.path[0];
          if (typeof top === "string" && depEval.hidden.has(top)) continue;
          const path = issue.path.length > 0 ? issue.path : ["root"];
          const message = guided ? guidedIssueMessage(messages, issue.raw, issue.path, toValidate) : issue.message;
          setNestedError(fieldErrors, path, message, issue.code ?? "validation");
        }
      }

      for (const reqField of depEval.required) {
        if (!editableFields.includes(reqField)) continue;
        const val = toValidate[reqField];
        if (val == null || val === "") {
          const label = config.fieldLabels?.[reqField] ?? reqField;
          const message = guided ? guidedProblemMessage(messages, "required", reqField, mergedForDeps) : `${label} is required`;
          setNestedError(fieldErrors, [reqField], message, "required");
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
  }, [activeSchema, blankFields, config.fieldLabels, dependentRules, editableFields, guided, isEdit, messages, optionalBooleans]);

  const initialMainValues = useMemo(
    () => slotValues(activeState.main),
    // Seed RHF once per mount; later state changes flow through `syncInputs`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );

  const rhf = useForm<Partial<TRow>>({
    resolver,
    defaultValues: initialMainValues as DefaultValues<Partial<TRow>>,
  });

  // Single caller of `rhf.reset`; suppresses watch->edit dispatch during runtime-driven resets.
  const isSyncingInputsRef = useRef(false);
  const syncInputs = useCallback(
    (values: Record<string, unknown>) => {
      isSyncingInputsRef.current = true;
      try {
        rhf.reset(values as DefaultValues<Partial<TRow>>, { keepFieldsRef: true });
      } finally {
        isSyncingInputsRef.current = false;
      }
    },
    [rhf],
  );

  // Sync RHF inputs after identity switches, loads, rebases, saves, discards, and create re-opens.
  const mountedIdentityRef = useRef(activeState.identity);
  useEffect(() => {
    const identityChanged = mountedIdentityRef.current !== activeState.identity;
    mountedIdentityRef.current = activeState.identity;
    if (syncSeq === 0 && !identityChanged) return;
    if (activeState.main.status !== "ready") return;
    syncInputs(slotValues(stateRef.current.main));
  }, [syncSeq, activeState.identity, activeState.main.status, syncInputs]);

  // Rewrite/clear invalid or trimmed drafts detected during open.
  useEffect(() => {
    if (!rewriteDraftRef.current) return;
    rewriteDraftRef.current = false;
    writeDraft(stateRef.current);
  }, [activeState.identity, writeDraft]);

  // Build `.input` accessor (same contract as `useEntityForm`).
  const input = useMemo(() => {
    const acc: Record<string, BoundInputProps> = {};
    for (const [key, value] of Object.entries(entity)) {
      if (key.startsWith("$")) continue;
      if (!value || typeof value !== "object" || !("name" in value)) continue;
      const field = value as EntityFieldMeta;
      const rules = (isNumberField(field)
        ? { ...field.rules, setValueAs: numberValueAs(isEdit) }
        : (field.rules ?? {})) as RegisterOptions<Partial<TRow>, Path<Partial<TRow>>>;
      const registered = rhf.register(field.name as Path<Partial<TRow>>, rules) as unknown as UseFormRegisterReturn;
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

  // Watch RHF input buffer changes and dispatch `MAIN_EDIT` + write draft.
  useEffect(() => {
    const sub = rhf.watch((vals, info) => {
      if (isSyncingInputsRef.current) return;
      if (info.type !== "change" && info.name === undefined) return;
      if (stateRef.current.main.status !== "ready") return;
      createdSinceLastEditRef.current = false;

      const rawVals = vals as Record<string, unknown>;
      const current = slotValues(stateRef.current.main);
      const baseline = stateRef.current.main.baseline;
      const nextValues: Record<string, unknown> = { ...current };

      const changedName = typeof info.name === "string" ? info.name : undefined;
      const keysToApply = changedName !== undefined ? [changedName.split(".")[0]!] : editableFields;
      for (const key of keysToApply) {
        if (!editableFields.includes(key)) continue;
        let nextVal = rawVals[key];
        if (
          changedName === undefined &&
          optionalBooleans.includes(key) &&
          nextVal === false &&
          baseline?.[key] == null &&
          !(key in stateRef.current.main.edits)
        ) {
          continue;
        }
        if (isEdit && blankFields.includes(key) && nextVal === "") {
          nextVal = null;
        } else if (!isEdit && nextVal === "" && baseline?.[key] == null) {
          nextVal = undefined;
        }
        nextValues[key] = nextVal;
      }

      const nextState = applyAction({ type: "MAIN_EDIT", values: nextValues, editable: editableFields });
      setSavedRecord(undefined);
      writeDraft(nextState);
    });
    return () => sub.unsubscribe();
  }, [applyAction, blankFields, editableFields, isEdit, optionalBooleans, rhf, writeDraft]);

  const depEval = useMemo(() => {
    if (dependentRules.length === 0) {
      return { hidden: new Set<string>(), required: new Set<string>() };
    }
    return evaluateDependentFields(dependentRules, currentMainValues);
  }, [dependentRules, currentMainValues]);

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
  // Slot reader (shared by initial open, reference change, and reload)
  // ---------------------------------------------------------------------------
  const readSlot = useCallback(
    async (
      target:
        | { readonly kind: "main"; readonly mode: "load" | "reload"; readonly id: string | undefined }
        | { readonly kind: "joined"; readonly mode: "load" | "reload"; readonly sec: JoinedSectionConfig; readonly id: string },
    ): Promise<void> => {
      const startIdentity = stateRef.current.identity;
      const token = ++nextTokenRef.current;

      if (target.kind === "main") {
        if (target.mode === "load") {
          if (target.id === undefined || !fetcher || !config.entityPath) return;
          applyAction({ type: "MAIN_LOAD_START", id: target.id, token });
          try {
            const url = joinBaseUrl(baseUrl, `${config.entityPath}/${encodeURIComponent(target.id)}`);
            const row = await jsonFetcher(fetcher, config.jsonNames)<Record<string, unknown> | null>(url);
            if (
              stateRef.current.identity !== startIdentity ||
              stateRef.current.main.id !== target.id ||
              stateRef.current.main.token !== token
            ) {
              return;
            }
            if (!row || typeof row !== "object") {
              const nextState = applyAction({ type: "MAIN_LOAD_NONE", token });
              writeDraft(nextState);
              return;
            }
            const hadPending = stateRef.current.main.pendingDraft;
            let nextMain = openSlot(target.id, row, token);
            if (propsRef.current.initialValues !== undefined) {
              nextMain = edit(nextMain, { ...slotValues(nextMain), ...(propsRef.current.initialValues as Record<string, unknown>) }, editableFields);
            }
            let appliedDraft = false;
            if (hadPending !== undefined) {
              nextMain = applyDraft(nextMain, hadPending);
              if (Object.keys(nextMain.edits).length > 0) appliedDraft = true;
            }
            // Open any joined slots whose FK came from this newly loaded main record.
            const loadedMainVals = slotValues(nextMain);
            const joinedUpdates: Record<string, RecordSlot> = {};
            for (const sec of joinedConfigs) {
              const curJ = stateRef.current.joined[sec.key];
              const hasSeed = propsRef.current.joinedValues !== undefined && Object.prototype.hasOwnProperty.call(propsRef.current.joinedValues, sec.key);
              if (hasSeed) continue;
              const fkStr = toIdString(loadedMainVals[sec.fkField]);
              const pending = curJ?.pendingDraft;
              if (fkStr !== undefined && fetcher !== undefined) {
                const nextJ = openSlot(fkStr, undefined, token);
                joinedUpdates[sec.key] = pending !== undefined && pending.id === fkStr ? { ...nextJ, pendingDraft: pending } : nextJ;
              } else {
                joinedUpdates[sec.key] = openSlot(fkStr, null, token);
              }
            }
            const nextState = applyAction({
              type: "MAIN_LOADED",
              slot: nextMain,
              appliedDraft,
              joinedUpdates: Object.keys(joinedUpdates).length > 0 ? joinedUpdates : undefined,
            });
            setSyncSeq((n) => n + 1);
            if (hadPending !== undefined || Object.keys(joinedUpdates).length > 0) {
              writeDraft(nextState);
            }
          } catch (err) {
            if (
              stateRef.current.identity !== startIdentity ||
              stateRef.current.main.id !== target.id ||
              stateRef.current.main.token !== token
            ) {
              return;
            }
            const ps = partStateFromError(err);
            if (ps.status === "gone") {
              const nextState = applyAction({ type: "MAIN_LOAD_NONE", token });
              writeDraft(nextState);
            } else {
              const parsed = extractServerFormError(err, {
                entity: config.entityName,
                action: "update",
                words,
              });
              applyAction({ type: "MAIN_LOAD_FAILED", token, refusal: parsed.message });
            }
          }
          return;
        }

        // Main reload: raise token so racing reloads keep only the newest answer; failed read changes nothing.
        applyAction({ type: "MAIN_RELOAD_START", token });
        let fresh: Record<string, unknown> | undefined;
        try {
          if (propsRef.current.onReload) {
            const res = await propsRef.current.onReload();
            if (res && typeof res === "object") fresh = res as Record<string, unknown>;
          } else if (fetcher && config.entityPath && target.id !== undefined) {
            const url = joinBaseUrl(baseUrl, `${config.entityPath}/${encodeURIComponent(target.id)}`);
            const res = await jsonFetcher(fetcher, config.jsonNames)<Record<string, unknown>>(url);
            if (res && typeof res === "object") fresh = res;
          }
        } catch (err) {
          if (
            runRef.current !== null ||
            stateRef.current.identity !== startIdentity ||
            stateRef.current.main.id !== target.id ||
            stateRef.current.main.token !== token
          ) {
            return;
          }
          const parsed = extractServerFormError(err, {
            entity: config.entityName,
            action: "update",
            words,
            record: stateRef.current.main.baseline ?? undefined,
          });
          applyAction({ type: "MAIN_RELOAD_FAILED", refusal: parsed.message });
          return;
        }
        if (
          runRef.current !== null ||
          stateRef.current.identity !== startIdentity ||
          stateRef.current.main.id !== target.id ||
          stateRef.current.main.token !== token
        ) {
          return;
        }
        if (fresh !== undefined) {
          const nextState = applyAction({ type: "MAIN_REBASED", fresh });
          setSyncSeq((n) => n + 1);
          writeDraft(nextState);
        }
        return;
      }

      // Joined slot load or reload.
      const { sec, id: fkStr, mode: readMode } = target;
      if (!fetcher) return;

      if (readMode === "load") {
        startedLoadTokensRef.current[sec.key] = token;
        applyAction({ type: "JOINED_LOAD_START", key: sec.key, id: fkStr, token });
        try {
          const url = joinBaseUrl(baseUrl, `${sec.targetPath}/${encodeURIComponent(fkStr)}`);
          const row = await jsonFetcher(fetcher, sec.targetJsonNames)<Record<string, unknown> | null>(url);
          const curSlot = stateRef.current.joined[sec.key];
          if (
            stateRef.current.identity !== startIdentity ||
            curSlot === undefined ||
            curSlot.id !== fkStr ||
            curSlot.token !== token
          ) {
            return;
          }
          if (!row || typeof row !== "object") {
            const nextState = applyAction({ type: "JOINED_LOAD_NONE", key: sec.key, token });
            writeDraft(nextState);
            return;
          }
          const allowed = propsRef.current.canUpdateJoined?.[sec.key] ?? (can ? can(sec.targetUpdatePermission) : true);
          const pending = allowed ? curSlot.pendingDraft : undefined;
          let nextSlot = openSlot(fkStr, row, token);
          let appliedDraft = false;
          if (pending !== undefined) {
            nextSlot = applyDraft(nextSlot, pending);
            if (Object.keys(nextSlot.edits).length > 0) appliedDraft = true;
          }
          const nextState = applyAction({ type: "JOINED_LOADED", key: sec.key, slot: nextSlot, appliedDraft });
          if (curSlot.pendingDraft !== undefined) {
            writeDraft(nextState);
          }
        } catch (err) {
          const curSlot = stateRef.current.joined[sec.key];
          if (
            stateRef.current.identity !== startIdentity ||
            curSlot === undefined ||
            curSlot.id !== fkStr ||
            curSlot.token !== token
          ) {
            return;
          }
          const ps = partStateFromError(err);
          if (ps.status === "gone") {
            const nextState = applyAction({ type: "JOINED_LOAD_NONE", key: sec.key, token });
            writeDraft(nextState);
          } else {
            applyAction({
              type: "JOINED_LOAD_FAILED",
              key: sec.key,
              token,
              refusal: ps.message ?? "Could not load related record.",
            });
          }
        }
        return;
      }

      // Joined reload: raise token so racing reloads keep only the newest answer; failed read changes nothing.
      applyAction({ type: "JOINED_RELOAD_START", key: sec.key, token });
      try {
        const url = joinBaseUrl(baseUrl, `${sec.targetPath}/${encodeURIComponent(fkStr)}`);
        const row = await jsonFetcher(fetcher, sec.targetJsonNames)<Record<string, unknown> | null>(url);
        const curSlot = stateRef.current.joined[sec.key];
        if (
          runRef.current !== null ||
          stateRef.current.identity !== startIdentity ||
          curSlot === undefined ||
          curSlot.id !== fkStr ||
          curSlot.token !== token
        ) {
          return;
        }
        if (row && typeof row === "object") {
          const nextState = applyAction({ type: "JOINED_REBASED", key: sec.key, fresh: row });
          writeDraft(nextState);
        }
      } catch (err) {
        const curSlot = stateRef.current.joined[sec.key];
        if (
          runRef.current !== null ||
          stateRef.current.identity !== startIdentity ||
          curSlot === undefined ||
          curSlot.id !== fkStr ||
          curSlot.token !== token
        ) {
          return;
        }
        const parsed = extractServerFormError(err, {
          entity: sec.targetEntity,
          action: "update",
          words,
          record: curSlot.baseline ?? undefined,
        });
        applyAction({ type: "JOINED_RELOAD_FAILED", key: sec.key, refusal: parsed.message });
      }
    },
    [
      applyAction,
      baseUrl,
      can,
      config.entityName,
      config.entityPath,
      config.jsonNames,
      editableFields,
      fetcher,
      joinedConfigs,
      words,
      writeDraft,
    ],
  );

  // Open main record when update has only `id` (no `defaultValues`).
  useEffect(() => {
    if (!isEdit) return;
    if (stateRef.current.main.status !== "loading") return;
    const id = stateRef.current.main.id;
    if (id === undefined) return;
    void readSlot({ kind: "main", mode: "load", id });
  }, [activeState.identity, isEdit, readSlot]);

  // Open / re-open joined sections on mount, after main loads, or when the FK reference changes.
  const joinedFkSig = joinedConfigs
    .map((sec) => `${sec.key}:${toIdString(currentMainValues[sec.fkField]) ?? ""}`)
    .join("|");

  useEffect(() => {
    if (!isEdit || joinedConfigs.length === 0) return;
    if (stateRef.current.main.status !== "ready") return;

    for (const sec of joinedConfigs) {
      const fkStr = toIdString(slotValues(stateRef.current.main)[sec.fkField]);
      const curSlot = stateRef.current.joined[sec.key];

      if (curSlot !== undefined && curSlot.id === fkStr) {
        // Same id: if the slot opened as `loading` (not yet fetched), start its load once.
        if (
          curSlot.status === "loading" &&
          fkStr !== undefined &&
          fetcher !== undefined &&
          startedLoadTokensRef.current[sec.key] !== curSlot.token
        ) {
          void readSlot({ kind: "joined", mode: "load", sec, id: fkStr });
        }
        continue;
      }

      // Reference field changed to another record (or cleared): re-open the joined slot and drop old edits.
      if (fkStr === undefined || fetcher === undefined) {
        const nextSlot = openSlot(fkStr, null, ++nextTokenRef.current);
        const nextState = applyAction({ type: "JOINED_REOPEN", key: sec.key, slot: nextSlot });
        writeDraft(nextState);
      } else {
        const nextSlot = openSlot(fkStr, undefined, ++nextTokenRef.current);
        const nextState = applyAction({ type: "JOINED_REOPEN", key: sec.key, slot: nextSlot });
        writeDraft(nextState);
        void readSlot({ kind: "joined", mode: "load", sec, id: fkStr });
      }
    }
  }, [activeState.identity, activeState.main.status, applyAction, fetcher, isEdit, joinedConfigs, joinedFkSig, readSlot, writeDraft]);

  // Build public `joined` map derived from `activeState.joined`.
  const joined = useMemo(() => {
    const out: Record<string, JoinedSectionState> = {};
    for (const sec of joinedConfigs) {
      const slot = activeState.joined[sec.key] ?? openSlot(undefined, null);
      const allowed = props.canUpdateJoined?.[sec.key] ?? (can ? can(sec.targetUpdatePermission) : true);
      const readOnly = !allowed;
      const values = slotValues(slot);
      const heading = slot.status === "ready" && slot.baseline !== null
        ? (formatChoiceLabel(slot.baseline, sec.targetPkField, sec.targetChoiceFields) || sec.title)
        : sec.title;
      const rules = evaluateDependentFields(sec.dependentRules ?? [], values);
      const lockVal = sec.targetLockField !== undefined && slot.baseline !== null
        ? slot.baseline[sec.targetLockField]
        : undefined;
      const overwriteLabels = slot.overwrites.map((field) =>
        word(`${sec.targetEntity}.${field}.label`, sec.fieldLabels?.[field] ?? field, slot.baseline ?? undefined),
      );
      out[sec.key] = {
        key: sec.key,
        targetEntity: sec.targetEntity,
        status: slot.status,
        heading,
        readOnly,
        record: slot.baseline,
        values,
        overwrites: overwriteLabels,
        errors: slot.errors,
        dirty: !readOnly && isSlotDirty(slot),
        lockValue: lockVal,
        refusal: slot.refusal,
        isConflict: slot.isConflict,
        isVisible: (field: string) => !rules.hidden.has(field),
        isRequired: (field: string) => rules.required.has(field),
        setValue: (field: string, value: unknown) => {
          if (readOnly) return;
          const normalized = sec.blankFields.includes(field) && value === "" ? null : value;
          const nextState = applyAction({
            type: "JOINED_EDIT",
            key: sec.key,
            field,
            value: normalized,
            editable: sec.editableFields,
          });
          setSavedRecord(undefined);
          writeDraft(nextState);
        },
        reload: async () => {
          if (runRef.current !== null) return;
          const fkStr = toIdString(slotValues(stateRef.current.main)[sec.fkField]) ?? stateRef.current.joined[sec.key]?.id;
          if (fkStr === undefined) return;
          await readSlot({ kind: "joined", mode: "reload", sec, id: fkStr });
        },
      };
    }
    return out;
  }, [activeState.joined, applyAction, can, joinedConfigs, props.canUpdateJoined, readSlot, word, writeDraft]);

  const isDirty = isFormDirty(activeState);
  const hasDraft = hasFormDraft(activeState);

  // `warnUnsaved`: listen for `beforeunload` while `isDirty`.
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
  // Reload & Discard
  // ---------------------------------------------------------------------------
  const reload = useCallback(async () => {
    if (runRef.current !== null) return;
    const startIdentity = stateRef.current.identity;
    const mainId = stateRef.current.main.id;
    await readSlot({ kind: "main", mode: "reload", id: mainId });
    for (const sec of joinedConfigs) {
      if (runRef.current !== null || stateRef.current.identity !== startIdentity) return;
      const fkStr = toIdString(slotValues(stateRef.current.main)[sec.fkField]) ?? stateRef.current.joined[sec.key]?.id;
      if (fkStr !== undefined && fetcher !== undefined) {
        await readSlot({ kind: "joined", mode: "reload", sec, id: fkStr });
      }
    }
  }, [fetcher, joinedConfigs, readSlot]);

  const discardDraft = useCallback(() => {
    if (runRef.current !== null) return;
    applyAction({ type: "DISCARD" });
    setSavedRecord(undefined);
    setSyncSeq((n) => n + 1);
    draft?.clear(draftKey);
  }, [applyAction, draft, draftKey]);

  // ---------------------------------------------------------------------------
  // Single Save Pipeline (§3.4 Save steps 1–6 + save-ownership rule)
  // ---------------------------------------------------------------------------
  const refuseToSend = useCallback(
    (message: string) => {
      applyAction({ type: "MAIN_SAVE_FAILED", errors: {}, refusal: message, isConflict: false });
    },
    [applyAction],
  );

  // The sole place an answer from an in-flight save can update form state, inputs, or app callbacks.
  const settle = (run: SaveRun, step: SaveStep): void => {
    if (runRef.current !== run) {
      if (step.type === "saved") forgetSaved(run, step.request);
      return;
    }

    if (step.type === "saved") {
      const { request, answer } = step;
      if (request.slot === "main") {
        const effectiveBaseline = saved(stateRef.current.main, answer, request.patch, undefined, request.replaces, mainFields).baseline ?? undefined;
        const next = applyAction({
          type: "MAIN_SAVED",
          replaces: request.replaces,
          fields: mainFields,
          answer,
          patch: request.patch,
          typed: request.typed,
          savedLabel: word(`${config.entityName}.view.title`, config.entityName, effectiveBaseline),
        });
        setSyncSeq((n) => n + 1);
        writeDraft(next);
      } else {
        const next = applyAction({
          type: "JOINED_SAVED",
          replaces: request.replaces,
          key: request.slot,
          id: request.id,
          answer,
          patch: request.patch,
          typed: request.typed,
          savedLabel: request.heading ?? request.slot,
        });
        writeDraft(next);
      }
      return;
    }

    runRef.current = null;

    if (step.type === "failed") {
      const { request, error } = step;
      const isMain = request.slot === "main";
      const parsed = extractServerFormError(error, {
        entity: isMain ? config.entityName : (request.targetEntity ?? request.slot),
        action: isMain && !isEdit ? "create" : "update",
        words,
        record: request.record,
      });
      const fieldErrors: Record<string, string> = {};
      for (const issue of parsed.fieldIssues) {
        fieldErrors[issue.field] = issue.message;
        if (isMain) {
          rhf.setError(issue.field as Path<Partial<TRow>>, {
            type: "server",
            message: issue.message,
          });
        }
      }
      if (isMain) {
        applyAction({
          type: "MAIN_SAVE_FAILED",
          errors: fieldErrors,
          refusal: parsed.message,
          isConflict: parsed.isConflict,
        });
        return;
      }
      const savedParts = stateRef.current.save.saved;
      const heading = request.heading ?? request.slot;
      applyAction({
        type: "JOINED_SAVE_FAILED",
        key: request.slot,
        id: request.id,
        errors: fieldErrors,
        refusal: parsed.message,
        isConflict: parsed.isConflict,
        summary: savedParts.length > 0
          ? `${savedParts.join(", ")} saved, but ${heading} was not saved: ${parsed.message}`
          : `${heading} was not saved: ${parsed.message}`,
        savedLabels: [...savedParts],
      });
      return;
    }

    const doneRecord = (step.mainAnswer ?? stateRef.current.main.baseline) as TRow;
    let next: FormState;
    if (!isEdit) {
      const latest = propsRef.current;
      const createDefaults = mergeFormDefaults(
        config.modelDefaults,
        latest.parent as Readonly<Record<string, unknown>> | undefined,
        latest.initialValues as Readonly<Record<string, unknown>> | undefined,
        undefined,
      );
      next = applyAction({ type: "SAVE_DONE", reopenCreateDefaults: createDefaults });
      createdSinceLastEditRef.current = Object.keys(next.main.edits).length === 0;
      setSyncSeq((n) => n + 1);
    } else {
      next = applyAction({ type: "SAVE_DONE" });
    }
    writeDraft(next);
    setSavedRecord(typeof doneRecord === "object" && doneRecord !== null ? (doneRecord as Readonly<Record<string, unknown>>) : undefined);
    propsRef.current.onDone?.(doneRecord);
  };
  const settleRef = useRef(settle);
  settleRef.current = settle;

  // The state a guided edit was submitted in with nothing changed; any later edit ends the answer.
  const [unchangedAt, setUnchangedAt] = useState<FormState | undefined>(undefined);

  const onValidSubmit = useCallback(
    async (
      validatedValues: Partial<TRow>,
      event: unknown,
      pressed: FormState,
      run: SaveRun,
      requests: SaveRequest[],
    ): Promise<void> => {
      const live = runRef.current === run;
      const refuse = (message: string): void => {
        if (live) refuseToSend(message);
      };
      if (pressed.main.status !== "ready") {
        if (pressed.main.status !== "loading") {
          refuse(`${config.entityName}Form: record is not ready to save.`);
        }
        return;
      }
      if (!isEdit && createdSinceLastEditRef.current && Object.keys(pressed.main.edits).length === 0) {
        return;
      }

      const mainValues = validatedValues as Record<string, unknown>;

      // 1. Validate every ready, writable joined slot that has edits.
      const joinedWork: Array<{
        readonly sec: JoinedSectionConfig;
        readonly heading: string;
        readonly patch: Record<string, unknown>;
        readonly targetId: string;
        readonly lockVal: unknown;
        readonly record: Readonly<Record<string, unknown>>;
        readonly typed: Readonly<Record<string, unknown>>;
      }> = [];
      const joinedValidationErrors: Record<string, Record<string, string>> = {};

      for (const sec of joinedConfigs) {
        const slot = pressed.joined[sec.key];
        const jState = joined[sec.key];
        if (!slot || !jState || slot.status !== "ready" || jState.readOnly || slot.baseline === null) continue;
        const jVals = slotValues(slot);
        const { hidden, required } = evaluateDependentFields(sec.dependentRules ?? [], jVals);
        const rawPatch = patchOf(slot, jVals, {
          editableFields: sec.editableFields,
          blankFields: sec.blankFields,
          dependentRules: sec.dependentRules,
          isEdit: true,
        });
        if (Object.keys(rawPatch).length === 0) continue;

        const withoutHidden = stripHiddenDependentValues(jVals, hidden, true, slot.baseline);
        const normalized = normalizeFormBlanks(withoutHidden, sec.blankFields, true);
        const parsed = runSafeParse(sec.updateSchema, rawPatch);
        const errs: Record<string, string> = {};
        if (!parsed.ok) {
          for (const issue of parsed.issues) {
            const key = issue.path.length > 0 ? String(issue.path[0]) : "_section";
            if (hidden.has(key) || errs[key] !== undefined) continue;
            errs[key] = guided ? guidedIssueMessage(joinedMessages(sec, words), issue.raw, issue.path, jVals) : issue.message;
          }
        }
        for (const reqField of required) {
          if (!sec.editableFields.includes(reqField)) continue;
          if (normalized[reqField] == null || normalized[reqField] === "") {
            errs[reqField] = guided
              ? guidedProblemMessage(joinedMessages(sec, words), "required", reqField, jVals)
              : `${sec.fieldLabels?.[reqField] ?? reqField} is required`;
          }
        }
        if (Object.keys(errs).length > 0) {
          joinedValidationErrors[sec.key] = errs;
          continue;
        }
        const targetId = slot.id ?? toIdString(slot.baseline[sec.targetPkField]);
        if (targetId === undefined) continue;
        joinedWork.push({
          sec,
          heading: jState.heading,
          patch: parsed.ok ? parsed.data : rawPatch,
          targetId,
          lockVal: sec.targetLockField !== undefined ? slot.baseline[sec.targetLockField] : undefined,
          record: jVals,
          typed: { ...slot.edits },
        });
      }

      if (Object.keys(joinedValidationErrors).length > 0) {
        if (live) applyAction({ type: "JOINED_SET_ERRORS", errorsByKey: joinedValidationErrors });
        return;
      }

      // 2. Build work list in order: main first, then joined sections in section order.
      const mainPatch = patchOf(pressed.main, mainValues, {
        editableFields,
        blankFields,
        dependentRules,
        isEdit,
      });
      if (guided && isEdit && Object.keys(mainPatch).length === 0 && joinedWork.length === 0) {
        if (live) setUnchangedAt(pressed);
        return;
      }
      const shouldSendMain = !isEdit
        ? true
        : props.onSubmit !== undefined
          ? (joinedConfigs.length === 0 || Object.keys(mainPatch).length > 0)
          : Object.keys(mainPatch).length > 0;

      // 6. Nowhere to send: visible refusal, no request, `onDone` not called.
      if (joinedWork.length > 0 && !fetcher) {
        refuse("Not saved: no fetcher is configured to save the related record.");
        return;
      }
      if (!props.onSubmit && (!fetcher || !config.entityPath)) {
        refuse("Not saved: this form has nowhere to send its values.");
        return;
      }
      if (isEdit && !props.onSubmit && pressed.main.id === undefined && shouldSendMain) {
        refuse(`${config.entityName}Form: update requires a record id.`);
        return;
      }

      // 3. Plan every request now (capturing id, lock, typed edits, fetcher, onSubmit),
      //    then execute sequentially via `runSave` so every outcome passes through `settle`.
      const mainFetcher = fetcher && jsonFetcher(fetcher, config.jsonNames);
      const capturedBaseUrl = baseUrl;
      const capturedOnSubmit = props.onSubmit;

      if (shouldSendMain) {
        const mainSlot = pressed.main;
        const mainId = mainSlot.id;
        const lockVal = config.lockField !== undefined ? mainSlot.baseline?.[config.lockField] : undefined;
        const entityPath = config.entityPath;
        requests.push({
          slot: "main",
          replaces: capturedOnSubmit === undefined,
          id: mainId,
          typed: { ...mainSlot.edits },
          patch: isEdit ? mainPatch : mainValues,
          record: mainValues,
          send: async () => {
            if (capturedOnSubmit) {
              if (config.operationInput === true && isEdit) {
                const opValues: Record<string, unknown> = { ...mainValues };
                for (const key of blankFields) {
                  if (opValues[key] === null && !(key in mainPatch)) {
                    delete opValues[key];
                  }
                }
                return capturedOnSubmit(opValues as Partial<TRow>, event as never);
              }
              return capturedOnSubmit((guided && isEdit ? mainPatch : mainValues) as Partial<TRow>, event as never);
            }
            if (!isEdit) {
              return mainFetcher!<TRow>(joinBaseUrl(capturedBaseUrl, entityPath!), {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify(mainPatch),
              });
            }
            return mainFetcher!<Record<string, unknown>>(
              joinBaseUrl(capturedBaseUrl, `${entityPath!}/${encodeURIComponent(mainId!)}`),
              {
                method: "PATCH",
                headers: buildIfMatchHeaders(lockVal),
                body: JSON.stringify(mainPatch),
              },
            );
          },
        });
      }

      for (const item of joinedWork) {
        const targetUrl = joinBaseUrl(capturedBaseUrl, `${item.sec.targetPath}/${encodeURIComponent(item.targetId)}`);
        requests.push({
          slot: item.sec.key,
          replaces: true,
          id: item.targetId,
          typed: item.typed,
          patch: item.patch,
          record: item.record,
          heading: item.heading,
          targetEntity: item.sec.targetEntity,
          send: () =>
            jsonFetcher(fetcher!, item.sec.targetJsonNames)<Record<string, unknown>>(targetUrl, {
              method: "PATCH",
              headers: buildIfMatchHeaders(item.lockVal),
              body: JSON.stringify(item.patch),
            }),
        });
      }

      if (live) {
        setSavedRecord(undefined);
        applyAction({ type: "SAVE_START", token: ++nextTokenRef.current });
      }
      await runSave(run, (step) => settleRef.current(run, step));
    },
    [
      applyAction,
      baseUrl,
      blankFields,
      config.entityName,
      config.entityPath,
      config.jsonNames,
      config.lockField,
      dependentRules,
      editableFields,
      fetcher,
      guided,
      isEdit,
      joined,
      joinedConfigs,
      props.onSubmit,
      refuseToSend,
      words,
    ],
  );

  const submitFocusRef = useRef<Element | null>(null);
  const isSaving = activeState.save.phase === "saving";
  useEffect(() => {
    if (isSaving) return;
    const el = submitFocusRef.current;
    submitFocusRef.current = null;
    if (typeof HTMLElement !== "undefined" && el instanceof HTMLElement && el.isConnected && document.activeElement === document.body) el.focus();
  }, [isSaving]);

  const handleSubmit = useCallback(
    async (event?: unknown): Promise<void> => {
      if (runRef.current !== null) {
        (event as { preventDefault?: () => void } | undefined)?.preventDefault?.();
        return;
      }
      submitFocusRef.current = typeof document !== "undefined" ? document.activeElement : null;
      const pressed = stateRef.current;
      const requests: SaveRequest[] = [];
      const run: SaveRun = { draft, draftKey, requests };
      runRef.current = run;
      try {
        const validation = Promise.resolve(resolver(rhf.getValues(), undefined, { fields: {}, shouldUseNativeValidation: false }));
        validation.catch(() => undefined);
        let finishing: Promise<void> | undefined;
        const finish = (): Promise<void> =>
          (finishing ??= (async () => {
            const { values, errors } = await validation;
            if (Object.keys(errors).length === 0) {
              await onValidSubmit(values as Partial<TRow>, event, pressed, run, requests);
            }
          })());
        // react-hook-form calls neither callback when the form is reset during validation.
        await rhf.handleSubmit(finish, finish)(event as never);
        await finish();
        if (stateRef.current.identity !== pressed.identity && Object.keys((await validation).errors).length > 0) {
          rhf.clearErrors();
        }
      } finally {
        // Still unclaimed or held by this run when something threw: release it and unlock the form.
        if (runRef.current === run || runRef.current === null) {
          runRef.current = null;
          if (stateRef.current.save.phase === "saving") applyAction({ type: "SAVE_DONE" });
        }
      }
    },
    [applyAction, draft, draftKey, onValidSubmit, resolver, rhf],
  );

  const isVisible = useCallback((field: string) => !depEval.hidden.has(field), [depEval.hidden]);
  const isRequired = useCallback((field: string) => depEval.required.has(field), [depEval.required]);

  // Derived notices and overwrite labels (no separate state).
  const overwrites = useMemo(
    () =>
      activeState.main.overwrites.map((field) =>
        word(`${config.entityName}.${field}.label`, config.fieldLabels?.[field] ?? field, activeState.main.baseline ?? undefined),
      ),
    [activeState.main.baseline, activeState.main.overwrites, config.entityName, config.fieldLabels, word],
  );

  const error: ServerFormError | undefined = useMemo(() => {
    if (activeState.main.refusal === undefined) return undefined;
    return {
      state: { status: "failed", error: new Error(activeState.main.refusal), message: activeState.main.refusal },
      ...(activeState.main.isConflict ? { code: "stale_write" } : {}),
      message: activeState.main.refusal,
      isConflict: activeState.main.isConflict,
      fieldIssues: Object.entries(activeState.main.errors).map(([field, message]) => ({ field, message })),
    };
  }, [activeState.main.errors, activeState.main.isConflict, activeState.main.refusal]);

  const conflict: FormConflictState | undefined = useMemo(() => {
    if (!activeState.main.isConflict) return undefined;
    return {
      code: "stale_write",
      message: activeState.main.refusal ?? "Someone else changed this record since you opened it.",
    };
  }, [activeState.main.isConflict, activeState.main.refusal]);

  const partialSave: PartialSaveState | undefined = useMemo(() => {
    if (activeState.save.failedKey === undefined) return undefined;
    return {
      saved: activeState.save.saved,
      failedKey: activeState.save.failedKey,
      failedLabel: joined[activeState.save.failedKey]?.heading ?? activeState.save.failedKey,
      message: activeState.save.message ?? "",
      isConflict: activeState.save.isConflict ?? false,
    };
  }, [activeState.save, joined]);

  const savedNotice = useMemo(
    () => (savedRecord !== undefined ? lookupWordOverride(words, `${config.entityName}.${mode}.done`, savedRecord) : undefined),
    [config.entityName, mode, savedRecord, words],
  );

  const formId = `f${useId().replace(/\W/g, "")}`;
  const controlId = (name: string): string => `${formId}-${name}`;
  const testIdSetting = props.testId ?? screens?.form?.testId;
  const markOptional = props.optionalMark ?? screens?.form?.optionalMark ?? false;
  const naming = formNaming(messages, { testId: testIdSetting, optionalMark: markOptional });
  // A form that asks for none of it keeps the markup it always had.
  const marksParts = guided || testIdSetting !== undefined || markOptional;
  const problem = (name: string, label: string, message: string): FormProblem => ({
    name, label, message,
    focus: () => focusControl(controlId(name), name, () => rhf.setFocus(name as Path<Partial<TRow>>)),
  });
  const problems: FormProblem[] = listFormErrors(rhf.formState.errors as Record<string, unknown>, editableFields)
    .map(({ name, message }) => problem(name, name === "root" ? "" : guidedLabel(messages, name, currentMainValues), message));
  for (const sec of joinedConfigs) {
    const section = joined[sec.key];
    if (section === undefined) continue;
    for (const [field, message] of Object.entries(section.errors)) {
      const label = field in section.values || sec.editableFields.includes(field)
        ? guidedLabel(joinedMessages(sec, words), field, section.values)
        : section.heading;
      problems.push(problem(`${sec.key}.${field}`, label, message));
    }
  }
  const isUnchanged = unchangedAt !== undefined
    && unchangedAt.main === activeState.main && unchangedAt.joined === activeState.joined;
  const guide: FormGuide = {
    problems,
    problemsTitle: formSentence("problems", messages, problems.length),
    unchanged: isUnchanged ? formSentence("unchanged", messages) : undefined,
    testId: naming.testId,
  };

  const messageOf = (name: string): string | undefined => problems.find((p) => p.name === name)?.message;

  return {
    ...guide,
    guided,
    control: (name) => marksParts
      ? controlAttributes(controlId(name), naming.testId("field", name), messageOf(name) !== undefined)
      : {},
    fieldProps: (name, required = false) => ({
      ...(messageOf(name) !== undefined ? { error: messageOf(name) } : {}),
      ...(marksParts
        ? {
            htmlFor: controlId(name),
            errorId: controlErrorId(controlId(name)),
            testId: naming.testId("field", name),
            optional: naming.optionalMark(required),
          }
        : {}),
    }),
    optionalMark: naming.optionalMark,
    cancelLabel: naming.cancelLabel,
    cancel: props.onCancel,
    form,
    mode,
    status: activeState.main.status,
    isEdit,
    isDirty,
    isSubmitting: isSaving || rhf.formState.isSubmitting,
    isSaving,
    hasDraft,
    overwrites,
    hiddenFields: depEval.hidden,
    requiredFields: depEval.required,
    isVisible,
    isRequired,
    error,
    conflict,
    partialSave,
    savedNotice,
    record: activeState.main.baseline ?? undefined,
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
