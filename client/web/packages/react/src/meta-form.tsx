// Runtime form screen (`<MetaForm>`) built from `/_meta` on top of `useWholeEntityForm`,
// `ReferencePickerField`, `CurrencyInput`, `TimestampInput`, and the shared UI catalog.

import { useMemo, type ComponentType, type ReactElement, type ReactNode, type SyntheticEvent } from "react";
import {
  buildFormDescriptor, entryCurrency, entryViewKind, humanizeWord, resolveDraw, resolveObjectRef,
  type MetaModelRead, type MetaRead, type RuntimeFormFieldEntry, type RuntimeFormLayoutNode,
  type RuntimeJoinedSectionDescriptor, type RuntimeReferencePickerSpec, type RuntimeTenancySettings,
  type ScreensConfig, type UiInputMode,
} from "@metaobjectsdev/runtime-web";
import { CurrencyInput } from "./currency-input.js";
import { renderRecordFieldValue } from "./draw-value.js";
import {
  ReferencePickerField, useWholeEntityForm, type FormSectionRenderer, type JoinedSectionState,
  type WholeFormOptions,
} from "./form-whole-runtime.js";
import { controlValueRef } from "./control-value-ref.js";
import { FormProblems, type FormControlAttributes, type FormFieldAttributes } from "./form-guide.js";
import { useOptionalMetaModel } from "./meta-model-context.js";
import type { RecordActionFormProps } from "./record-actions.js";
import { useResolvedEntityFetcher } from "./record-runtime.js";
import { useOptionalScreens } from "./screens-context.js";
import { TimestampInput } from "./timestamp-input.js";
import {
  defaultComponents, type DefaultUiComponents, type UiComponentMap, type UiControlRef,
} from "./ui-components.js";
import type { EntityFieldMeta, EntityMeta } from "./use-entity-form.js";

const INT_FIELDS = new Set<string>(["int", "long"]);
const FLOAT_FIELDS = new Set<string>(["double", "float"]);
const noopBlur = (): void => {};
const NO_ATTRIBUTES = {};

export interface MetaFormProps<TRow extends Record<string, unknown> = Record<string, unknown>>
  extends WholeFormOptions<TRow> {
  readonly entity: string;
  readonly model?: MetaModelRead | undefined;
  readonly maxLimit?: number | undefined;
  readonly lifecycleCreate?: "initial" | "any" | undefined;
  readonly tenancy?: RuntimeTenancySettings | undefined;
  readonly screens?: ScreensConfig<any> | undefined;
  readonly components?: Partial<UiComponentMap> | undefined;
  readonly sections?: Readonly<Record<string, FormSectionRenderer<Partial<TRow>>>> | undefined;
}

function errorMessageOf(errors: Record<string, unknown>, name: string): string | undefined {
  const entry = errors[name];
  if (typeof entry === "object" && entry !== null && "message" in entry) {
    const msg = (entry as { message?: unknown }).message;
    return typeof msg === "string" ? msg : undefined;
  }
  return undefined;
}

function mergeUiComponents(
  fromScreens?: Partial<UiComponentMap> | undefined,
  fromProps?: Partial<UiComponentMap> | undefined,
): DefaultUiComponents {
  const out: Record<string, unknown> = { ...defaultComponents };
  for (const src of [fromScreens, fromProps]) {
    if (src === undefined) continue;
    for (const [k, v] of Object.entries(src)) {
      if (v !== undefined) out[k] = v;
    }
  }
  return out as unknown as DefaultUiComponents;
}

function writableValue(next: unknown, isEdit: boolean): unknown {
  return isEdit && next === undefined ? null : next;
}

function renderControl(opts: {
  entry: RuntimeFormFieldEntry;
  value: unknown;
  onChange: (next: unknown) => void;
  disabled: boolean;
  required: boolean;
  label: string;
  picker?: RuntimeReferencePickerSpec | undefined;
  isEdit: boolean;
  fetcher?: WholeFormOptions["fetcher"] | undefined;
  baseUrl?: string | undefined;
  ui: DefaultUiComponents;
  model: MetaModelRead;
  ownerPkg?: string | undefined;
  fieldErrors?: Record<string, unknown> | undefined;
  inputName?: string | undefined;
  enclosing?: ReadonlySet<MetaRead> | undefined;
  /** What a guided form puts on the control of a field path. */
  control?: ((name: string) => FormControlAttributes) | undefined;
  /** The path `control` knows the field by, when it is not the input's name. */
  controlName?: string | undefined;
  /** What a guided form gives the shell of a field path. */
  fieldParts?: ((name: string, required: boolean) => FormFieldAttributes) | undefined;
}): ReactNode {
  const { entry, value, disabled, required, label, picker, isEdit, fetcher, baseUrl, ui, model, ownerPkg, fieldErrors, enclosing } = opts;
  const { field, view, viewKind, currency, options } = entry;
  const name = opts.inputName ?? field.name;
  const onChange = (next: unknown): void => opts.onChange(writableValue(next, isEdit));
  const attributes: FormControlAttributes | Record<string, never> = opts.control?.(opts.controlName ?? name) ?? NO_ATTRIBUTES;

  if (field.isArray) {
    const items = Array.isArray(value) ? value.map((v) => String(v)).join(", ") : "";
    return (
      <span className="metaobjects-form-readonly" data-array={name} {...attributes} tabIndex={"id" in attributes ? -1 : undefined}>
        {items || "—"}
      </span>
    );
  }

  if (picker !== undefined && fetcher !== undefined) {
    return (
      <ReferencePickerField
        name={name} label={label} value={value} onChange={onChange}
        targetPath={picker.targetPath} pkField={picker.pkField} choiceFields={picker.choiceFields}
        numericKey={picker.numericKey} maxLimit={picker.maxLimit} jsonNames={picker.jsonNames} isEdit={isEdit}
        required={required} disabled={disabled} fetcher={fetcher} baseUrl={baseUrl}
        ChoicePicker={ui.ChoicePicker}
        {...attributes}
      />
    );
  }
  if (viewKind === "checkbox" || field.subType === "boolean") {
    return (
      <ui.Checkbox
        {...attributes}
        name={name} disabled={disabled} aria-label={label}
        ref={controlValueRef(value)}
        onChange={(e: SyntheticEvent) => onChange((e.target as HTMLInputElement).checked)}
        onBlur={noopBlur}
      />
    );
  }
  if (viewKind === "currency" || currency !== undefined) {
    return (
      <CurrencyInput
        {...attributes}
        name={name} currency={currency?.currency ?? "USD"}
        {...(currency?.locale !== undefined ? { locale: currency.locale } : {})}
        value={typeof value === "number" ? value : null}
        onChange={(minor) => onChange(minor)}
        onClear={() => onChange(undefined)}
        required={required}
      />
    );
  }
  if (field.subType === "timestamp") {
    return (
      <TimestampInput
        {...attributes}
        name={name} localTime={field.attr("localTime") === true}
        value={typeof value === "string" ? value : undefined}
        onChange={(wire) => onChange(wire === "" ? undefined : wire)}
        as={ui.TextInput} aria-label={label}
      />
    );
  }
  if (viewKind === "radio" && options !== undefined && options.length > 0) {
    return (
      <ui.RadioGroup
        {...attributes}
        name={name} disabled={disabled} aria-label={label}
        options={options.map((v) => ({ value: v, label: humanizeWord(v) }))}
        ref={controlValueRef(value)}
        onChange={(e: SyntheticEvent) => onChange((e.target as HTMLInputElement).value)}
        onBlur={noopBlur}
      />
    );
  }
  if ((viewKind === "dropdown" || (options !== undefined && options.length > 0)) && options !== undefined) {
    return (
      <ui.Select
        {...attributes}
        name={name} disabled={disabled} aria-label={label}
        options={options.map((v) => ({ value: v, label: humanizeWord(v) }))}
        placeholder="—"
        ref={controlValueRef(value)}
        onChange={(e: SyntheticEvent) => {
          const raw = (e.target as HTMLSelectElement).value;
          onChange(raw === "" ? undefined : raw);
        }}
        onBlur={noopBlur}
      />
    );
  }
  if (viewKind === "textarea") {
    const rawRows = view?.attr("rows");
    return (
      <ui.TextArea
        {...attributes}
        name={name} disabled={disabled} aria-label={label}
        rows={typeof rawRows === "number" ? rawRows : 4}
        ref={controlValueRef(value)}
        onChange={(e: SyntheticEvent) => onChange((e.target as HTMLTextAreaElement).value)}
        onBlur={noopBlur}
      />
    );
  }
  if (field.subType === "object") {
    const vo: MetaRead | undefined = resolveObjectRef(model, field.attr("objectRef"), ownerPkg ?? model.package);
    if (vo !== undefined) {
      if (enclosing?.has(vo) === true) return <span className="metaobjects-form-readonly">—</span>;
      const inside = new Set(enclosing).add(vo);
      const obj = typeof value === "object" && value !== null && !Array.isArray(value)
        ? (value as Record<string, unknown>) : {};
      const nestedErrs = typeof fieldErrors?.[field.name] === "object" && fieldErrors[field.name] !== null
        ? (fieldErrors[field.name] as Record<string, unknown>) : {};
      return (
        <ui.FormSection legend={label}>
          {vo.fields().map((cf) => {
            const cName = `${name}.${cf.name}`;
            const cLabel = humanizeWord(cf.name);
            const cReq = cf.attr("required") === true;
            const cView = cf.views()[0];
            const cCurrency = entryCurrency(cf, cView);
            const cValues = cf.subType === "enum" ? cf.attr("values") : undefined;
            const cEntry: RuntimeFormFieldEntry = {
              key: cName, field: cf, view: cView, viewKind: entryViewKind(cf, cView), label: cLabel,
              mode: "input", required: cReq, duplicateOfInput: false,
              ...(cCurrency !== undefined ? { currency: cCurrency } : {}),
              ...(Array.isArray(cValues) ? { options: cValues.map(String) } : {}),
            };
            return (
              <ui.Field
                key={cf.name} name={cName} label={cLabel} required={cReq} error={errorMessageOf(nestedErrs, cf.name)}
                {...opts.fieldParts?.(cName, cReq || cf.subType === "boolean")}
              >
                {renderControl({
                  entry: cEntry, inputName: cName, value: obj[cf.name], disabled, required: cReq, label: cLabel,
                  isEdit, ui, model, ownerPkg: vo.package ?? ownerPkg, fieldErrors: nestedErrs, enclosing: inside,
                  control: opts.control, fieldParts: opts.fieldParts,
                  onChange: (next) => {
                    const updated: Record<string, unknown> = { ...obj };
                    if (next === undefined || next === null || next === "") delete updated[cf.name];
                    else updated[cf.name] = next;
                    onChange(Object.keys(updated).length === 0 ? undefined : updated);
                  },
                })}
              </ui.Field>
            );
          })}
        </ui.FormSection>
      );
    }
  }
  const isInt = INT_FIELDS.has(field.subType);
  const isFloat = FLOAT_FIELDS.has(field.subType);
  const isDecimal = field.subType === "decimal";
  const isNum = isInt || isFloat || (viewKind === "number" && !isDecimal);
  const inputType = viewKind === "date" || field.subType === "date" ? "date"
    : field.subType === "time" ? "time"
    : isNum ? "number" : "text";
  const inputMode: UiInputMode | undefined = isInt ? "numeric"
    : (isFloat || isDecimal) ? "decimal" : undefined;

  return (
    <ui.TextInput
      {...attributes}
      name={name} type={inputType} step={isFloat ? "any" : undefined} inputMode={inputMode} disabled={disabled} aria-label={label}
      ref={controlValueRef(value)}
      onChange={(e: SyntheticEvent) => {
        const raw = (e.target as HTMLInputElement).value;
        if (isInt || isFloat) {
          if (raw === "") onChange(undefined);
          else { const n = Number(raw); onChange(Number.isNaN(n) ? raw : n); }
        } else {
          onChange(raw);
        }
      }}
      onBlur={noopBlur}
    />
  );
}

function collectRequiredBooleanDefaults(
  nodes: readonly RuntimeFormLayoutNode[],
  existing: Readonly<Record<string, unknown>> | undefined,
  out: Record<string, unknown>,
): void {
  for (const node of nodes) {
    if (node.kind === "section") {
      collectRequiredBooleanDefaults(node.items, existing, out);
    } else if (node.kind === "field") {
      const { entry } = node;
      if (
        entry.mode === "input"
        && entry.required
        && !entry.field.isArray
        && entry.field.subType === "boolean"
        && (existing === undefined || !(entry.field.name in existing))
      ) {
        out[entry.field.name] = false;
      }
    }
  }
}

/** Runtime form screen built from `/_meta`, backed by `useWholeEntityForm` and the UI catalog. */
export function MetaForm<TRow extends Record<string, unknown> = Record<string, unknown>>(
  props: MetaFormProps<TRow>,
): ReactElement {
  const {
    entity, model: propModel, maxLimit, lifecycleCreate, tenancy,
    screens: propScreens, components, sections, ...formOpts
  } = props;
  const ctxModel = useOptionalMetaModel();
  const ctxScreens = useOptionalScreens();
  const model = propModel ?? ctxModel;
  if (model === undefined) throw new Error("<MetaForm> requires a `model` prop or an enclosing <MetaModelProvider>.");

  const screens = ctxScreens ?? propScreens;
  const resolvedFetcher = useResolvedEntityFetcher(propScreens);
  const effectiveFormOpts = useMemo<WholeFormOptions<TRow>>(() => {
    if (formOpts.fetcher !== undefined || screens?.fetcher !== undefined || resolvedFetcher === undefined) return formOpts;
    return { ...formOpts, fetcher: resolvedFetcher, baseUrl: "" };
  }, [formOpts, screens?.fetcher, resolvedFetcher]);
  const ui = useMemo(
    () => mergeUiComponents(screens?.parts as Partial<UiComponentMap> | undefined, components),
    [screens?.parts, components],
  );
  const descriptor = useMemo(
    () => buildFormDescriptor(model, entity, { maxLimit, lifecycleCreate, tenancy }),
    [model, entity, maxLimit, lifecycleCreate, tenancy],
  );
  const formConfig = useMemo(() => {
    const boolDefaults: Record<string, unknown> = {};
    collectRequiredBooleanDefaults(descriptor.createLayout, descriptor.config.modelDefaults, boolDefaults);
    if (Object.keys(boolDefaults).length === 0) return descriptor.config;
    return { ...descriptor.config, modelDefaults: { ...boolDefaults, ...descriptor.config.modelDefaults } };
  }, [descriptor]);
  const entityMeta = useMemo<EntityMeta>(() => {
    const out: Record<string, string | EntityFieldMeta | undefined> = {
      $entity: descriptor.entityMeta.name,
      $path: descriptor.config.entityPath,
    };
    for (const f of descriptor.entityMeta.fields) {
      const htmlType = !f.isArray
        ? f.subType === "boolean"
          ? "checkbox"
          : INT_FIELDS.has(f.subType) || FLOAT_FIELDS.has(f.subType)
            ? "number"
            : undefined
        : undefined;
      const currency = !f.isArray && f.subType === "currency"
        ? (descriptor.config.money?.[f.name]?.currency ?? "USD")
        : undefined;
      out[f.name] = {
        name: f.name,
        label: f.label,
        view: f.view ?? "text",
        ...(htmlType !== undefined ? { htmlType } : {}),
        ...(currency !== undefined ? { currency } : {}),
      };
    }
    return out as EntityMeta;
  }, [descriptor]);
  const wf = useWholeEntityForm<EntityMeta, TRow>(
    entityMeta, descriptor.createSchema, descriptor.updateSchema,
    formConfig, effectiveFormOpts, screens as never,
  );

  const objectMeta = useMemo(
    () => resolveObjectRef(model, entity, model.package) ?? model.object(entity),
    [model, entity],
  );
  const values = wf.form.watch() as Record<string, unknown>;
  const errors = wf.form.formState.errors as Record<string, unknown>;
  const givenKeys = useMemo(
    () => new Set(descriptor.isOperationInput && formOpts.given ? Object.keys(formOpts.given) : []),
    [descriptor.isOperationInput, formOpts.given],
  );
  const layout = wf.mode === "update" ? descriptor.updateLayout : descriptor.createLayout;

  if (wf.isEdit && wf.status !== "ready") {
    const tone = wf.status === "loading" ? "info" : wf.status === "none" ? "warning" : "error";
    const msg = wf.status === "loading" ? "Loading…"
      : wf.status === "none" ? "Not found."
      : wf.error?.message ?? "Could not load record.";
    return <ui.Notice tone={tone} message={msg} />;
  }

  const renderField = (entry: RuntimeFormFieldEntry): ReactNode => {
    const name = entry.field.name;
    if (givenKeys.has(name) || !wf.isVisible(name)) return null;
    const label = wf.word(`${descriptor.object}.${name}.label`, entry.label, values);
    const val = values[name];
    const req = entry.required || wf.isRequired(name);
    const err = errorMessageOf(errors, name);
    const customDraw = resolveDraw(wf.draw, entry.viewKind, "form");
    const isReadOnly = entry.mode === "readOnly" || (wf.isEdit && !descriptor.config.editable);

    let control: ReactNode;
    if (isReadOnly) {
      control = (
        <span className="metaobjects-form-readonly" data-readonly={name}>
          {renderRecordFieldValue(wf.draw, entry.viewKind, val, { field: entry.key, record: values }, entry.currency)}
        </span>
      );
    } else if (customDraw !== undefined) {
      control = customDraw(val, {
        field: entry.key, record: values, surface: "form", control: wf.control(name),
        onChange: (next) => wf.form.setValue(name as never, writableValue(next, wf.isEdit) as never, { shouldDirty: true, shouldValidate: true }),
      });
    } else {
      control = renderControl({
        entry, value: val, disabled: wf.isSaving, required: req, label,
        onChange: (next) => wf.form.setValue(name as never, next as never, { shouldDirty: true }),
        picker: descriptor.pickers[name], isEdit: wf.isEdit,
        fetcher: wf.fetcher, baseUrl: wf.baseUrl, ui, model, ownerPkg: objectMeta?.package,
        fieldErrors: errors, control: wf.control, fieldParts: wf.fieldProps,
      });
    }
    return (
      <ui.Field
        key={entry.key} name={name} label={label} required={req && !isReadOnly} error={err}
        {...(isReadOnly ? {} : wf.fieldProps(name, req || entry.field.subType === "boolean"))}
      >
        {control}
      </ui.Field>
    );
  };

  const renderJoined = (spec: RuntimeJoinedSectionDescriptor): ReactNode => {
    const js: JoinedSectionState | undefined = wf.joined[spec.key];
    if (js === undefined) return null;
    const defaultContent = js.status === "loading" ? <ui.Notice tone="info" message="Loading…" />
      : js.status === "none" ? <p className="metaobjects-empty">None</p>
      : js.status !== "ready" ? <ui.Notice tone="warning" message={js.refusal ?? "Could not load related record."} />
      : (
        <>
          {js.isConflict && (
            <ui.Notice
              tone="warning"
              message="This related record changed elsewhere."
              action={<ui.Button type="button" onClick={() => { void js.reload(); }}>Reload</ui.Button>}
            />
          )}
          {spec.entries.map((entry) => {
            const fname = entry.field.name;
            if (!js.isVisible(fname)) return null;
            const fVal = js.values[fname];
            const fLabel = wf.word(`${spec.targetEntity}.${fname}.label`, entry.label, js.values);
            const ro = js.readOnly || entry.mode === "readOnly";
            const req = entry.required || js.isRequired(fname);
            return (
              <ui.Field
                key={entry.key} name={`${spec.key}.${fname}`} label={fLabel} required={req && !ro} error={js.errors[fname]}
                {...(ro ? {} : wf.fieldProps(`${spec.key}.${fname}`, req || entry.field.subType === "boolean"))}
              >
                {ro ? (
                  <span className="metaobjects-form-readonly">
                    {renderRecordFieldValue(wf.draw, entry.viewKind, fVal, { field: entry.key, record: js.values }, entry.currency)}
                  </span>
                ) : renderControl({
                  entry, value: fVal, disabled: wf.isSaving, required: req, label: fLabel,
                  onChange: (next) => js.setValue(fname, next), isEdit: true,
                  fetcher: wf.fetcher, baseUrl: wf.baseUrl, ui, model,
                  control: wf.control, controlName: `${spec.key}.${fname}`,
                })}
              </ui.Field>
            );
          })}
        </>
      );
    const customSection = sections?.[spec.key];
    const body = customSection !== undefined
      ? customSection({ key: spec.key, title: js.heading, mode: wf.mode, values: values as Partial<TRow>, readOnly: js.readOnly, defaultContent, joined: js })
      : defaultContent;
    return <ui.FormSection key={spec.key} legend={js.heading}>{body}</ui.FormSection>;
  };

  const renderNode = (node: RuntimeFormLayoutNode): ReactNode => {
    if (node.kind === "field") return renderField(node.entry);
    if (node.kind === "joinedSection") return renderJoined(node.spec);
    const defaultContent = <>{node.items.map(renderNode)}</>;
    const customSection = sections?.[node.key];
    const body = customSection !== undefined
      ? customSection({ key: node.key, title: node.title, mode: wf.mode, values: values as Partial<TRow>, readOnly: wf.isEdit && !descriptor.config.editable, defaultContent })
      : defaultContent;
    return <ui.FormSection key={node.key} legend={node.title}>{body}</ui.FormSection>;
  };

  const submitLabel = formOpts.submitLabel ?? (wf.isEdit ? "Save" : "Create");
  const canSubmit = descriptor.isOperationInput || !wf.isEdit || descriptor.config.editable;

  return (
    <ui.Form entity={descriptor.object} onSubmit={wf.handleSubmit} className={formOpts.className} testId={wf.testId("form")} {...(wf.guided ? { noValidate: true } : {})}>
      {wf.guided && <FormProblems form={wf} components={ui} />}
      {wf.hasDraft && (
        <ui.Notice
          tone="info"
          message="Restored unsaved draft."
          action={<ui.Button type="button" onClick={wf.discardDraft}>Discard draft</ui.Button>}
        />
      )}
      {wf.conflict !== undefined && (
        <ui.Notice
          tone="warning"
          message={wf.conflict.message}
          action={<ui.Button type="button" onClick={() => { void wf.reload(); }}>Reload</ui.Button>}
        />
      )}
      {wf.partialSave !== undefined && (
        <ui.Notice tone="warning" message={`${wf.partialSave.failedLabel}: ${wf.partialSave.message}`} />
      )}
      {wf.error?.message !== undefined && <ui.Notice tone="error" message={wf.error.message} />}
      {wf.savedNotice !== undefined && <ui.Notice tone="info" message={wf.savedNotice} />}
      {layout.map(renderNode)}
      {canSubmit && (
        <ui.FormActions>
          <ui.Button type="submit" variant="primary" disabled={wf.isSaving} testId={wf.testId("save")}>
            {wf.isSaving ? "Saving…" : submitLabel}
          </ui.Button>
          {wf.cancel !== undefined && (
            <ui.Button type="button" onClick={wf.cancel} testId={wf.testId("cancel")}>{wf.cancelLabel}</ui.Button>
          )}
        </ui.FormActions>
      )}
    </ui.Form>
  );
}

/** Create a reusable command `@inputRef` form component backed by `<MetaForm>` for `<MetaList>` / `<MetaRecord>`. */
export function createMetaActionForm(
  model: MetaModelRead,
  inputObject: string,
  opts: { readonly screens?: ScreensConfig<any> | undefined; readonly components?: Partial<UiComponentMap> | undefined } = {},
): ComponentType<RecordActionFormProps> {
  function MetaActionForm({ given, draft, onSubmit, submitLabel }: RecordActionFormProps): ReactElement {
    return (
      <MetaForm
        entity={inputObject} model={model} given={given} draft={draft}
        onSubmit={onSubmit} submitLabel={submitLabel}
        screens={opts.screens} components={opts.components}
      />
    );
  }
  MetaActionForm.displayName = `MetaActionForm(${inputObject})`;
  return MetaActionForm;
}
