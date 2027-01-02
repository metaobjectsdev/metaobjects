// React form template — emits a per-entity Form component that delegates
// to useEntityForm from @metaobjectsdev/react. Each visible field is
// dispatched to a control by its declared view kind.
//
// What gets emitted:
//   - A `<EntityName>Form` component. A plain scalar field (no view kind)
//     spreads form.input.<field> onto a typed <input> (carries aria-label
//     via useEntityForm's `.input` accessor). A field with a view kind
//     (view.textarea/checkbox/radio, or an enum defaulting to a dropdown)
//     is dispatched by fieldControlFor to a <select>/<textarea>/checkbox
//     <input>/radio <fieldset>, bound via `{...form.register("<name>")}`
//     and given a matching explicit `aria-label`.
//   - Per-entity onSubmit/defaultValues typed against the Row type.
//
// Fields excluded from the form by default:
//   - Primary-identity fields (DB-generated)
//   - Fields with @formExclude: true on the metadata
//   - Fields auto-defaulted to CURRENT_TIMESTAMP at the DB
//
// Form generation is OPT-IN at PROJECT level: add `formFile()` to `generators`
// in metaobjects.config.ts. Most projects don't need stock forms. Narrow it to
// a subset with `formFile({ filter })`. There is no `@emitForm` metadata
// attribute — it was never registered vocabulary, so `meta verify` rejects it
// (ERR_UNKNOWN_ATTR); the doc line here used to claim it turned generation ON,
// while the filter beside it read it as an opt-OUT. Neither is true now.
//
// COMPONENT MAP (UI catalog v0). With `componentMap` set, every piece of markup above is
// asked of the application's map instead — `<ui.Form>`, `<ui.Field>`, `<ui.TextInput>`,
// `<ui.Select>`, ... — imported as `components` from that module. The catalog's names and
// props are `@metaobjectsdev/runtime-web`'s `UiCatalogProps`. Without a map the output is
// the plain markup.

import { arr, call, importType, localJsonNames, props, str, TsWriter, type Props } from "@metaobjectsdev/codegen-ts/engine";
import { MetaField, MetaObject, MetaRoot, MetaView } from "@metaobjectsdev/metadata";
import {
  IDENTITY_SUBTYPE_PRIMARY,
  IDENTITY_ATTR_FIELDS,
  databaseDefaultExpression,
  isCurrentTimestampExpression,
  hasStartingValue,
  FIELD_ATTR_CURRENCY,
  FIELD_ATTR_DB_COLUMN_TYPE,
  DB_COLUMN_TYPE_JSONB,
  FIELD_SUBTYPE_STRING,
  FIELD_SUBTYPE_CURRENCY,
  FIELD_SUBTYPE_OBJECT,
  FIELD_SUBTYPE_BOOLEAN,
  FIELD_SUBTYPE_DATE,
  FIELD_SUBTYPE_TIME,
  FIELD_SUBTYPE_TIMESTAMP,
  FIELD_ATTR_LOCAL_TIME,
  FIELD_ATTR_FORM_EXCLUDE,
  FIELD_ATTR_VALUES,
  FIELD_ATTR_REQUIRED,
  FIELD_SUBTYPE_ENUM,
  VIEW_SUBTYPE_TEXT,
  VIEW_SUBTYPE_TEXTAREA,
  VIEW_SUBTYPE_DROPDOWN,
  VIEW_SUBTYPE_CHECKBOX,
  VIEW_SUBTYPE_RADIO,
  VIEW_SUBTYPE_IMAGE,
  VIEW_SUBTYPE_NUMBER,
  VIEW_SUBTYPE_CURRENCY,
  VIEW_SUBTYPE_DATE,
  VIEW_SUBTYPE_PASSWORD,
  VIEW_SUBTYPE_HIDDEN,
  VIEW_CURRENCY_ATTR_LOCALE,
  VIEW_TEXTAREA_ATTR_ROWS,
  VIEW_IMAGE_ATTR_ASPECT_RATIO,
  VIEW_IMAGE_ATTR_MAX_EDGE,
  VIEW_IMAGE_ATTR_STORE,
  VIEW_IMAGE_ATTR_ACCEPT,
  VIEW_IMAGE_ATTR_MAX_BYTES,
  VALIDATOR_SUBTYPE_REQUIRED,
  VALIDATOR_SUBTYPE_LENGTH,
  VALIDATOR_SUBTYPE_REGEX,
  VALIDATOR_SUBTYPE_NUMERIC,
  VALIDATOR_SUBTYPE_ARRAY,
  VALIDATOR_ATTR_MIN,
  VALIDATOR_ATTR_MAX,
  VALIDATOR_ATTR_PATTERN,
  GROUP_NAME_CREATE,
  GROUP_NAME_UPDATE,
  groupViews,
  takesInput,
  tenantOwnerFieldOf,
} from "@metaobjectsdev/metadata";
import {
  type RenderContext,
  entityModuleSpecifier,
  GENERATED_HEADER,
  GENERATED_EDIT_NOTE,
  sidecarComment,
  viewForContext,
  VIEW_CONTEXT_FORM,
  entityAppOwnedViews,
  isAppOwnedView,
  effectivePackage,
  isAppendOnlyObject,
  isCredentialField,
  isRequired,
  flatSurfaceFields,
  relativeModuleSpecifier,
  assertNoProjectionWriteGroup,
  getPkFields,
  restPath,
} from "@metaobjectsdev/codegen-ts/engine";
import {
  collectJoinedSections,
  isJoinedDisplayOnly,
  collectLayoutSectionKeys,
  collectWholeViewValidatorChecks,
  extractDependentFieldRules,
  extractModelDefaults,
  isMovedByActions,
  extractReferencePickers,
  findLockField,
  flattenLayoutFields,
  hasGeneratedFormTarget,
  isOperationInputObject,
  isOperationUpdateInputObject,
  modelUsesWholeForms,
  resolveWholeFormLayout,
  type FormLayoutNode,
  type JoinedSectionSpec,
  type ReferencePickerSpec,
  type WholeFormFieldEntry,
  type WholeFormViewCheck,
} from "@metaobjectsdev/codegen-ts/templates/form-whole";
import {
  currencyMetaForEntry,
  humanize,
  inferViewKind,
  viewKindForEntry,
  labelForEntry,
  valueObjectFor,
  numericInputControl,
} from "@metaobjectsdev/codegen-ts/templates/field-meta";
import { tphDiscriminatorPin } from "@metaobjectsdev/codegen-ts/engine";
import {
  NUMERIC_FIELD_SUBTYPES,
  crossFieldRefinement,
  hasInsertRefinements,
  insertSchemaFields,
  updateSchemaFields,
  writeRefinementBody,
  type RefinementBuild,
} from "@metaobjectsdev/codegen-ts/templates/zod-validators";

export { hasGeneratedFormTarget, isOperationInputObject };

function primaryFieldNames(entity: MetaObject): Set<string> {
  const set = new Set<string>();
  // identities() returns effective identities, so inherited identities (from extends:/super:) are included.
  for (const child of entity.identities()) {
    if (child.subType !== IDENTITY_SUBTYPE_PRIMARY) continue;
    // ADR-0039: resolving — an identity may inherit @fields via extends.
    const fields = child.attr(IDENTITY_ATTR_FIELDS);
    const fieldsList = Array.isArray(fields) ? fields : (typeof fields === "string" ? [fields] : []);
    for (const f of fieldsList) if (typeof f === "string") set.add(f);
  }
  return set;
}

function isAutoManaged(field: MetaField): boolean {
  // The database stamps the current time, so the form does not ask for it.
  return isCurrentTimestampExpression(databaseDefaultExpression(field));
}

/** Visible form fields = all fields minus always-hidden fields (generated PK, @formExclude,
 *  tenant owner, credentials, DB-auto-defaulted timestamps, and a TPH subtype's discriminator).
 *  Each visible field's create/edit control is then decided by `takesInput(field, mode, entity)`:
 *  fields that take no input (joined `origin.*`, `@autoSet`, `@mutability: readOnly`) are not
 *  drawn on create and render as read-only values on edit; `@mutability: writeOnce` and assigned
 *  primary keys take input on create and render as read-only values on edit. */
function visibleFields(entity: MetaObject, discField?: string): MetaField[] {
  const pkNames = primaryFieldNames(entity);
  const tenantOwner = tenantOwnerFieldOf(entity);
  const out: MetaField[] = [];
  // fields() returns effective fields, so inherited fields (from extends:/super:) are included in forms.
  for (const child of flatSurfaceFields(entity)) {
    // ADR-0039: resolving — a field may inherit @formExclude via extends.
    if (child.attr(FIELD_ATTR_FORM_EXCLUDE) === true) continue;
    // ADR-0072: the server stamps the owner of a tenant's row; no input carries it.
    if (child.name === tenantOwner) continue;
    // A credential is never edited through a generated form: the generated write route
    // strips it, and a form has no way to set one correctly (no hashing seam).
    if (isCredentialField(child)) continue;
    if (pkNames.has(child.name) && !takesInput(child, "create", entity)) continue;
    if (isAutoManaged(child)) continue;
    if (discField !== undefined && child.name === discField) continue;
    out.push(child);
  }
  return out;
}

// ---------------------------------------------------------------------------
// Nested value-object sub-forms (issue #95)
// ---------------------------------------------------------------------------

/** The type of a names table in a file that runs in the browser. */
const JSON_NAMES_TYPE = importType("JsonNames", "@metaobjectsdev/runtime-web");

/** Max recursion depth for nested value objects — a backstop alongside the
 *  per-branch visited-set cycle guard. */
const MAX_VO_DEPTH = 5;

/** Resolve a `field.object`'s `@objectRef` to the referenced value object from the loaded
 *  root — `valueObjectFor`, in `@metaobjectsdev/codegen-ts`, because `agent/ui.md` has to
 *  ask the SAME question to document what this generator renders. When the two answered
 *  separately the page printed the field's view kind (`text`) as the control for a field
 *  this generator emits as a nested sub-form and no input at all. */
function resolveValueObject(field: MetaField, ctx: RenderContext): MetaObject | undefined {
  return valueObjectFor(field, ctx.loadedRoot);
}

/** A real HTML <input type=...> for a scalar field subtype, or undefined (text). */
function htmlTypeForSubType(subType: string): string | undefined {
  switch (subType) {
    case FIELD_SUBTYPE_BOOLEAN:
      return "checkbox";
    case FIELD_SUBTYPE_DATE:
      return "date";
    case FIELD_SUBTYPE_TIME:
      return "time";
    case FIELD_SUBTYPE_TIMESTAMP:
      return "datetime-local";
    default:
      return undefined;
  }
}

/** The react-hook-form `register(...)` argument for a nested field path. A
 *  static path is a plain string literal; a path threaded through an array
 *  element carries a runtime `${index}` and must be a template literal. */
function registerArg(path: string, dynamic: boolean): string {
  return dynamic ? `\`${path}\`` : str(path);
}

/** Whether a scalar field's schema takes a JS number (a decimal takes text). */
function submitsNumber(field: MetaField): boolean {
  return numericInputControl(field.subType)?.htmlType === "number" && !field.resolvedIsArray();
}

/** The `register` options for a number input `useEntityForm` does not bind as one. */
function numberOptions(w: TsWriter, isEdit: string): string {
  return `{ setValueAs: ${w.use("numberValueAs", "@metaobjectsdev/react")}(${isEdit}) }`;
}

/** The `register` options for a text fallback of an undrawn app-owned view on a boolean or scalar array. */
function appViewTextFallbackOptions(w: TsWriter, field: MetaField, isEdit: string): string | undefined {
  if (submitsNumber(field)) return numberOptions(w, isEdit);
  if (field.resolvedIsArray()) {
    const elemType = numericInputControl(field.subType)?.htmlType === "number"
      ? '"number"'
      : field.subType === FIELD_SUBTYPE_BOOLEAN
        ? '"boolean"'
        : undefined;
    return `{ setValueAs: ${w.use("arrayValueAs", "@metaobjectsdev/react")}(${isEdit}${elemType ? `, ${elemType}` : ""}) }`;
  }
  if (field.subType === FIELD_SUBTYPE_BOOLEAN) {
    return `{ setValueAs: ${w.use("booleanValueAs", "@metaobjectsdev/react")}(${isEdit}) }`;
  }
  return undefined;
}

/** A stable, identifier-safe useFieldArray hook variable for a static path. */
function arrayHookVar(path: string): string {
  return `${path.replace(/[^A-Za-z0-9]+/g, "_")}Array`;
}

/** One field's markup, written later, and the useFieldArray hooks it needs at the component top. */
interface FieldRender {
  write: (w: TsWriter) => void;
  hooks: FieldArrayHook[];
}

/** A useFieldArray declaration hoisted to the top of the component. */
interface FieldArrayHook {
  hookVar: string;
  path: string;
}

/** How a nested value object is titled and keyed; `entry` is set when a view group renders it. */
interface NestedHead {
  readonly key: string;
  /** The label as JSX text, as a JSX attribute value, and as a JS expression. */
  readonly label: { readonly text: string; readonly attr: string; readonly expr: string };
  readonly entry: FormGroupEntry | undefined;
}

/** The `draw` key of a field on the form: its view's subtype, else `object` or the subtype's default. */
function formDrawKey(field: MetaField, view: MetaView | undefined): string {
  if (view === undefined && field.subType === FIELD_SUBTYPE_OBJECT) return FIELD_SUBTYPE_OBJECT;
  return viewKindForEntry(field, view);
}

/** Whether `form.input.<field>` already submits a number: `useEntityForm` reads the default form view. */
function formInputSubmitsNumber(field: MetaField, owner: MetaObject): boolean {
  return field.subType === FIELD_SUBTYPE_CURRENCY || inferViewKind(field, VIEW_CONTEXT_FORM, owner) === VIEW_SUBTYPE_NUMBER;
}

/** `<fieldset>` with a legend: the shell every nested value object renders in. */
function writeFieldset(w: TsWriter, key: string, legend: NestedHead["label"], body: () => void, ui: string | undefined): void {
  if (ui !== undefined) {
    w.block(`<${ui}.FormSection key=${str(key)} legend=${legend.attr}>`, body, `</${ui}.FormSection>`);
    return;
  }
  w.block(`<fieldset className="metaobjects-fieldset" key=${str(key)}>`, () => {
    w.line(`<legend className="metaobjects-fieldset-legend">${legend.text}</legend>`);
    body();
  }, "</fieldset>");
}

/** A JSX attribute value for a form path: a string literal, or a template literal inside an array element. */
function pathAttr(path: string, dynamic: boolean): string {
  return dynamic ? `{\`${path}\`}` : str(path);
}

/** What the enclosing form gives a nested control. */
interface NestedForm {
  /** The record a custom draw reads. */
  readonly recordExpr: string;
  /** Whether this is the screens whole form, which shows an instant timestamp in local time. */
  readonly wholeForm: boolean;
  /** Whether each control and its shell take the parts of a guided form. */
  readonly guided: boolean;
}

/** {@link NestedForm} of the flat form, whose record is its `defaultValues`. */
function flatForm(editable: boolean): NestedForm {
  return {
    recordExpr: editable ? "props.defaultValues as Readonly<Record<string, unknown>> | undefined" : "undefined",
    wholeForm: false,
    guided: false,
  };
}

/** Whether a field is one timestamp drawn as a `datetime-local` input. */
function isDatetimeControl(field: MetaField, htmlType: string | undefined): boolean {
  return field.subType === FIELD_SUBTYPE_TIMESTAMP && !field.resolvedIsArray() && htmlType === "datetime-local";
}

/** A timestamp in the whole form's own values: an instant in local time, or a `@localTime` wall clock. */
function writeTimestampControl(w: TsWriter, field: MetaField, nameAttr: string, attrs: readonly string[], ui: string | undefined): void {
  const controller = w.use("Controller", "react-hook-form");
  const timestampInput = w.use("TimestampInput", "@metaobjectsdev/react");
  w.block(`<${controller} name=${nameAttr} control={form.control} render={({ field: f }) => (`, () => {
    w.open(`<${timestampInput}`);
    w.line("name={f.name}");
    w.line("value={f.value}");
    w.line("onChange={f.onChange}");
    w.line("onBlur={f.onBlur}");
    w.line("inputRef={f.ref}");
    if (field.attr(FIELD_ATTR_LOCAL_TIME) === true) w.line("localTime");
    w.line(ui !== undefined ? `as={${ui}.TextInput}` : `className="metaobjects-field-input"`);
    for (const a of attrs) w.line(a);
    w.close("/>");
  }, ")} />");
}

/** Wrap a nested field control in a `resolveDraw(draw, drawKey, "form")` check when `useDraw` is active. */
function writeNestedDrawBranch(
  w: TsWriter,
  field: MetaField,
  owner: MetaObject,
  path: string,
  dynamic: boolean,
  head: NestedHead,
  recordExpr: string,
  wrapLabeled: boolean,
  ui: string | undefined,
  guided: boolean,
  writeFallback: (w: TsWriter) => void,
): void {
  const resolveDraw = w.use("resolveDraw", "@metaobjectsdev/runtime-web");
  const controller = w.use("Controller", "react-hook-form");
  const { entry, label } = head;
  const drawKey = formDrawKey(
    field,
    entry !== undefined ? entry.view : viewForContext(field, VIEW_CONTEXT_FORM, owner),
  );
  const pathExpr = registerArg(path, dynamic);
  const fieldExpr = entry !== undefined ? str(entry.key) : pathExpr;
  const writeController = () => {
    w.block(`<${controller} name={${pathExpr} as never} control={form.control} render={({ field: f }) => (`, () => {
      w.line(`<>{customDraw(f.value, { surface: "form", field: ${fieldExpr}, view: ${str(drawKey)}, name: f.name, label: ${label.expr}, readOnly: false, record: ${recordExpr}, onChange: f.onChange, onBlur: f.onBlur${drawControlArg(guided, pathExpr)} })}</>`);
    }, ")} />");
  };
  w.block("{(() => {", () => {
    const override = entry !== undefined ? `props.fields?.[${str(entry.key)}] ?? ` : "";
    w.line(`const customDraw = ${override}${resolveDraw}(draw, ${str(drawKey)}, "form");`);
    w.block("if (customDraw !== undefined) {", () => {
      w.block("return (", () => {
        if (!wrapLabeled) {
          writeController();
        } else if (ui !== undefined) {
          w.block(`<${ui}.Field key=${str(head.key)} name=${pathAttr(path, dynamic)} label=${label.attr}>`, writeController, `</${ui}.Field>`);
        } else {
          w.block(`<div className="metaobjects-field" key=${str(head.key)}>`, () => {
            w.line(`<label className="metaobjects-field-label">${label.text}</label>`);
            writeController();
          }, "</div>");
        }
      }, ");");
    }, "}");
    w.block("return (", () => {
      writeFallback(w);
    }, ");");
  }, "})()}");
}

/**
 * Render one NESTED field inside a value-object sub-form. Dispatches on subtype:
 *  - a resolvable `field.object` (single) → a nested <fieldset> recursing into
 *    the value object's fields (or a custom `draw` Controller when drawn);
 *  - a resolvable `field.object` array → a useFieldArray repeatable group (when
 *    the path is static) or a degraded element-shape fieldset + TODO (when the
 *    path is already inside an array element, i.e. dynamic), consulting `draw` first;
 *  - anything else → a single <input> bound via a nested react-hook-form path (consulting
 *    `draw` first when `useDraw` is active).
 */
function renderNestedField(
  field: MetaField,
  path: string,
  dynamic: boolean,
  ctx: RenderContext,
  visited: Set<string>,
  depth: number,
  ui: string | undefined,
  form: NestedForm,
  useDraw: boolean,
  owner: MetaObject,
  groupEntry?: { readonly entry: FormGroupEntry; readonly entityRef: string },
): FieldRender {
  const vo = resolveValueObject(field, ctx);
  const label = humanize(field.name);
  const labelExpr =
    groupEntry !== undefined ? groupEntryLabelExpr(groupEntry.entry, groupEntry.entityRef) : undefined;
  const head: NestedHead = {
    key: groupEntry?.entry.key ?? path,
    label: labelExpr !== undefined
      ? { text: `{${labelExpr}}`, attr: `{${labelExpr}}`, expr: labelExpr }
      : { text: label, attr: str(label), expr: str(label) },
    entry: groupEntry?.entry,
  };
  if (vo === undefined) {
    // Scalar / enum / unresolved object → a single bound input.
    const view = viewForContext(field, VIEW_CONTEXT_FORM, owner);
    const appOwned = view !== undefined && isAppOwnedView(view.subType);
    const numeric = numericInputControl(field.subType);
    const htmlType = appOwned ? undefined : (numeric?.htmlType ?? htmlTypeForSubType(field.subType));
    const typeAttr = appOwned
      ? ""
      : (htmlType !== undefined ? ` type=${str(htmlType)}` : "") +
        (numeric?.step !== undefined ? ` step=${str(numeric.step)}` : "") +
        (numeric?.inputMode !== undefined ? ` inputMode=${str(numeric.inputMode)}` : "");
    // A nested blank is dropped from the object: the blank normalizer reads top-level keys only.
    const registerOpts = (w: TsWriter): string => {
      if (appOwned) {
        const opts = appViewTextFallbackOptions(w, field, "false");
        return opts !== undefined ? `, ${opts}` : "";
      }
      return submitsNumber(field) ? `, ${numberOptions(w, "false")}` : "";
    };
    const guide = controlSpread(form.guided, registerArg(path, dynamic));
    const writeDefaultInput = (w: TsWriter): void => {
      if (form.wholeForm && !appOwned && isDatetimeControl(field, htmlType)) {
        writeTimestampControl(w, field, pathAttr(path, dynamic), [...(ui !== undefined ? [`aria-label=${str(label)}`] : []), ...(form.guided ? [guide.trim()] : [])], ui);
        return;
      }
      if (ui !== undefined) {
        if (!appOwned && field.subType === FIELD_SUBTYPE_BOOLEAN) {
          w.line(`<${ui}.Checkbox {...form.register(${registerArg(path, dynamic)})} aria-label=${str(label)}${guide} />`);
          return;
        }
        w.line(`<${ui}.TextInput {...form.register(${registerArg(path, dynamic)}${registerOpts(w)})} aria-label=${str(label)}${typeAttr}${guide} />`);
        return;
      }
      w.line(`<input className="metaobjects-field-input"${typeAttr} {...form.register(${registerArg(path, dynamic)}${registerOpts(w)})}${guide} />`);
    };
    const required = field.attr(FIELD_ATTR_REQUIRED) === true;
    const fieldPropsExpr = `wf.fieldProps(${registerArg(path, dynamic)}, ${required || neverMarkedOptional(field)})`;
    if (ui !== undefined) {
      return {
        write: (w) =>
          w.block(`<${ui}.Field key=${str(path)} name=${pathAttr(path, dynamic)} label=${str(label)}${form.guided ? `${required ? " required" : ""} {...${fieldPropsExpr}}` : ""}>`, () => {
            if (!useDraw) {
              writeDefaultInput(w);
              return;
            }
            writeNestedDrawBranch(w, field, owner, path, dynamic, head, form.recordExpr, false, ui, form.guided, writeDefaultInput);
          }, `</${ui}.Field>`),
        hooks: [],
      };
    }
    return {
      write: (w) =>
        w.block(`<div className="metaobjects-field" key=${str(path)}>`, () => {
          if (form.guided) writeGuidedLabel(w, fieldPropsExpr, label, required ? "true" : "false");
          else w.line(`<label className="metaobjects-field-label">${label}</label>`);
          if (useDraw) writeNestedDrawBranch(w, field, owner, path, dynamic, head, form.recordExpr, false, ui, form.guided, writeDefaultInput);
          else writeDefaultInput(w);
          if (form.guided) writeGuidedMessage(w, fieldPropsExpr);
        }, "</div>"),
      hooks: [],
    };
  }

  const voKey = vo.fqn();
  if (visited.has(voKey) || depth >= MAX_VO_DEPTH) {
    // Cycle or too deep — emit a labeled shell + TODO instead of a flat input (still consulting `draw` when active).
    const writeFallback = (w: TsWriter) =>
      writeFieldset(w, head.key, head.label, () =>
        w.line(`{/* TODO(#95): nested value object ${vo.name} not expanded (recursion guard). Author this sub-form by hand. */}`),
      ui);
    return {
      write: (w) => {
        if (!useDraw) {
          writeFallback(w);
          return;
        }
        writeNestedDrawBranch(w, field, owner, path, dynamic, head, form.recordExpr, true, ui, form.guided, writeFallback);
      },
      hooks: [],
    };
  }
  const nextVisited = new Set(visited);
  nextVisited.add(voKey);

  if (!field.resolvedIsArray()) {
    // Single nested value object → a fieldset recursing into its fields (or a custom `draw` Controller when drawn).
    const inner = vo.fields().map((sub) =>
      renderNestedField(sub, `${path}.${sub.name}`, dynamic, ctx, nextVisited, depth + 1, ui, form, useDraw, vo),
    );
    const writeSubForm = (w: TsWriter) =>
      writeFieldset(w, head.key, head.label, () => {
        for (const r of inner) r.write(w);
      }, ui);
    return {
      write: (w) => {
        if (!useDraw) {
          writeSubForm(w);
          return;
        }
        writeNestedDrawBranch(w, field, owner, path, dynamic, head, form.recordExpr, true, ui, form.guided, writeSubForm);
      },
      hooks: inner.flatMap((r) => r.hooks),
    };
  }

  // Array of value objects.
  if (dynamic) {
    // Already inside an array element — a static useFieldArray name is impossible.
    // Degrade to the element shape + a single clear TODO (never a flat input), consulting `draw` first.
    const writeFallback = (w: TsWriter) =>
      writeFieldset(w, head.key, head.label, () => {
        w.line("{/* TODO(#95): arrays of value objects nested inside another array are not auto-wired");
        w.line("(the react-hook-form path is dynamic). Render this repeatable group by hand. */}");
      }, ui);
    return {
      write: (w) => {
        if (!useDraw) {
          writeFallback(w);
          return;
        }
        writeNestedDrawBranch(w, field, owner, path, dynamic, head, form.recordExpr, true, ui, form.guided, writeFallback);
      },
      hooks: [],
    };
  }

  // Static path → a useFieldArray-based repeatable group (or a custom `draw` Controller when drawn).
  const hookVar = arrayHookVar(path);
  const elementPath = `${path}.\${index}`;
  const inner = vo.fields().map((sub) =>
    renderNestedField(sub, `${elementPath}.${sub.name}`, true, ctx, nextVisited, depth + 1, ui, form, useDraw, vo),
  );
  const itemLabel = humanize(vo.name);
  const writeRepeatable = (w: TsWriter): void => {
    if (!form.guided) {
      writeRows(w);
      return;
    }
    w.block(`<div key=${str(head.key)} {...wf.control(${str(path)})}>`, () => {
      writeRows(w);
      writeGuidedMessage(w, `wf.fieldProps(${str(path)})`);
    }, "</div>");
  };
  const writeRows = (w: TsWriter): void => {
    if (ui !== undefined) {
      w.block(
        `<${ui}.FieldArray key=${str(head.key)} label=${head.label.attr} addLabel=${str(`Add ${itemLabel}`)} onAdd={() => ${hookVar}.append({} as never)}>`,
        () => {
          w.block(`{${hookVar}.fields.map((item, index) => (`, () => {
            w.block(
              `<${ui}.FormSection key={item.id} legend={\`${itemLabel} \${index + 1}\`} onRemove={() => ${hookVar}.remove(index)} removeLabel="Remove">`,
              () => { for (const r of inner) r.write(w); },
              `</${ui}.FormSection>`,
            );
          }, "))}");
        },
        `</${ui}.FieldArray>`,
      );
      return;
    }
    w.block(`<div className="metaobjects-field-array" key=${str(head.key)}>`, () => {
      w.line(`<span className="metaobjects-field-array-label">${head.label.text}</span>`);
      w.block(`{${hookVar}.fields.map((item, index) => (`, () => {
        w.block(`<fieldset className="metaobjects-fieldset" key={item.id}>`, () => {
          w.line(`<legend className="metaobjects-fieldset-legend">${itemLabel} {index + 1}</legend>`);
          for (const r of inner) r.write(w);
          w.block(
            `<button type="button" className="metaobjects-field-array-remove" onClick={() => ${hookVar}.remove(index)}>`,
            () => w.line("Remove"),
            "</button>",
          );
        }, "</fieldset>");
      }, "))}");
      w.block(
        `<button type="button" className="metaobjects-field-array-add" onClick={() => ${hookVar}.append({} as never)}>`,
        () => w.line(`Add ${itemLabel}`),
        "</button>",
      );
    }, "</div>");
  };
  return {
    write: (w) => {
      if (!useDraw) {
        writeRepeatable(w);
        return;
      }
      writeNestedDrawBranch(w, field, owner, path, dynamic, head, form.recordExpr, true, ui, form.guided, writeRepeatable);
    },
    hooks: [{ hookVar, path }, ...inner.flatMap((r) => r.hooks)],
  };
}

/** The view kind that drives control selection: an explicit view child wins;
 *  an enum with no view defaults to a dropdown; otherwise null (typed <input>).
 *  Takes the already-resolved view (callers that also need view attrs, like
 *  the textarea `@rows` lookup, fetch it once via `viewForContext(field,
 *  VIEW_CONTEXT_FORM)` and pass it through rather than re-deriving it here). */
function viewKindFor(field: MetaField, view: MetaView | undefined): string | null {
  if (view !== undefined) return view.subType;
  if (field.subType === FIELD_SUBTYPE_ENUM) return VIEW_SUBTYPE_DROPDOWN;
  return null;
}

/** The field's declared @values (enum member symbols), or [] when absent. */
function enumValues(field: MetaField): string[] {
  return (field.attr(FIELD_ATTR_VALUES) as string[] | undefined) ?? [];
}

/**
 * Fields whose control can submit a blank for "the user left it blank" (#223).
 *
 * An HTML control has no way to distinguish "empty" from "not provided" — a blank text,
 * date or number input, an unselected `<option value="">`, and an empty textarea all
 * yield the empty string. For a nullable date/timestamp column that is not a value at
 * all (it fails the column's type), and for every other nullable column it makes a
 * `!= null` check read a blank field as SET. A blank number or currency input yields
 * `undefined` on create, which is still a KEY: spread over a caller's defaults it erases them.
 *
 * Excluded because they cannot produce a blank, and naming one anyway would be a claim about
 * a control that does not exist:
 *   - a checkbox — always a boolean, and `false` is a real answer, never "blank";
 *   - a `view.image` — Controller-managed, and its value is an opaque storage key;
 *   - a nested `field.object` and any array field — rendered as a nested block or a
 *     `useFieldArray` list, so what they submit is an object or an array.
 * A `@required` field is excluded too: blank there is a validation error the schema
 * already owns, and rewriting it would turn a caught error into a silent null. An
 * assigned key without `@required` stays in: a blank one is omitted on create, so the
 * InsertSchema, which requires it, refuses it instead of saving an empty key.
 */
function blankableOptionalFields(fields: readonly MetaField[], owner: MetaObject): string[] {
  return fields
    .filter((f) => f.attr(FIELD_ATTR_REQUIRED) !== true)
    .filter((f) => f.subType !== FIELD_SUBTYPE_OBJECT && !f.resolvedIsArray())
    .filter((f) => {
      // #356 + ADR-0039: the view declared for the FORM, resolving through extends.
      const kind = viewKindFor(f, viewForContext(f, VIEW_CONTEXT_FORM, owner));
      return kind !== VIEW_SUBTYPE_CHECKBOX && kind !== VIEW_SUBTYPE_IMAGE;
    })
    .map((f) => f.name);
}

/**
 * Required scalar fields that carry a starting value (`@default` / `@dbDefault` / `@autoSet`)
 * so a blank on CREATE can be omitted for the default to apply, while EDIT keeps refusing blank.
 */
function blankableCreateDefaultFields(fields: readonly MetaField[], owner: MetaObject): string[] {
  return fields
    .filter((f) => f.attr(FIELD_ATTR_REQUIRED) === true && hasStartingValue(f))
    .filter((f) => f.subType !== FIELD_SUBTYPE_OBJECT && f.subType !== FIELD_SUBTYPE_BOOLEAN && !f.resolvedIsArray())
    .filter((f) => {
      const kind = viewKindFor(f, viewForContext(f, VIEW_CONTEXT_FORM, owner));
      return kind !== VIEW_SUBTYPE_CHECKBOX && kind !== VIEW_SUBTYPE_IMAGE;
    })
    .map((f) => f.name);
}

/**
 * Required scalar boolean fields with a server/DB default (`@dbDefault`, no literal `@default`):
 * on create an untouched checkbox is left out so the database default applies.
 */
function createOptionalBooleanFields(
  fields: readonly MetaField[],
  modelDefaults: Readonly<Record<string, unknown>>,
): string[] {
  const out: string[] = [];
  for (const f of fields) {
    if (f.subType !== FIELD_SUBTYPE_BOOLEAN || f.resolvedIsArray()) continue;
    if (!isRequired(f) || !hasStartingValue(f)) continue;
    if (f.name in modelDefaults) continue;
    if (!out.includes(f.name)) out.push(f.name);
  }
  return out;
}

/** Names of the symbols the blank-normalizer emits, kept out of the template string. */
const BLANK_FIELDS_CONST = "BLANK_OPTIONAL_FIELDS";
const CREATE_DEFAULT_FIELDS_CONST = "CREATE_DEFAULT_FIELDS";
const BLANK_NORMALIZER = "normalizeBlankOptionals";

/** Options of the form template. */
export interface FormFileRenderOpts {
  /**
   * The application's component map module (UI catalog v0), which exports `components`.
   * A package or alias specifier is used as written; a relative one (`./ui/component-map`)
   * is relative to the output root, like `dbImport`. Absent: plain markup.
   */
  componentMap?: string | undefined;
  /**
   * The application's shared screens module (`defineScreens({ draw, ... })`, exporting
   * `screens`), or `true` to read `draw` from `<ScreensProvider>` / the `draw` prop without
   * importing a module. When set, or when the entity declares an app-owned `view.<name>`,
   * the form looks up value drawings by view type on the `"form"` surface.
   */
  screens?: string | boolean | undefined;
  /** See `FormFileOpts.guided`. */
  guided?: boolean | undefined;
  /** Whether the object is an operation's input. Unset: read from the model's `operation.*` nodes. */
  operationInput?: boolean | undefined;
}

export type FormAppOwnedViewFallback = "text" | "sub-form" | "both";

function mergeFallback(
  map: Map<string, FormAppOwnedViewFallback>,
  subType: string,
  kind: "text" | "sub-form",
): void {
  const prev = map.get(subType);
  if (prev === undefined) map.set(subType, kind);
  else if (prev !== kind) map.set(subType, "both");
}

function collectNestedFormViews(
  vo: MetaObject,
  loadedRoot: MetaRoot,
  out: Map<string, FormAppOwnedViewFallback>,
  visited: Set<string>,
  depth: number,
  dynamic: boolean,
): void {
  const key = vo.fqn();
  if (visited.has(key) || depth >= MAX_VO_DEPTH) return;
  const nextVisited = new Set(visited);
  nextVisited.add(key);
  for (const sub of vo.fields()) {
    const subVo = valueObjectFor(sub, loadedRoot);
    const subView = viewForContext(sub, VIEW_CONTEXT_FORM, vo)?.subType;
    if (subView !== undefined && isAppOwnedView(subView)) {
      mergeFallback(out, subView, subVo !== undefined ? "sub-form" : "text");
    }
    if (subVo !== undefined) {
      if (sub.resolvedIsArray() && dynamic) continue;
      collectNestedFormViews(subVo, loadedRoot, out, nextVisited, depth + 1, dynamic || sub.resolvedIsArray());
    }
  }
}

// ---------------------------------------------------------------------------
// View-group entries and view-level validators (screens design §3.3, §4.2)
// ---------------------------------------------------------------------------

interface FormGroupEntry {
  readonly key: string;
  readonly field: MetaField;
  readonly view: MetaView | undefined;
  readonly mode: "input" | "readOnly";
  /** True when this read-only entry is a later repeat of an input field in the same group. */
  readonly duplicateOfInput: boolean;
  /** True when the entry came from a written `group.views` (not the unwritten fallback). */
  readonly fromGroup: boolean;
  readonly groupName: "create" | "update";
}

type ViewValidatorCheck =
  | { readonly kind: "required"; readonly fieldName: string; readonly nonEmptyString: boolean; readonly message: string }
  | { readonly kind: "minLength"; readonly fieldName: string; readonly value: number; readonly message: string }
  | { readonly kind: "maxLength"; readonly fieldName: string; readonly value: number; readonly message: string }
  | { readonly kind: "regex"; readonly fieldName: string; readonly pattern: string; readonly message: string }
  | { readonly kind: "numMin"; readonly fieldName: string; readonly value: number; readonly message: string }
  | { readonly kind: "numMax"; readonly fieldName: string; readonly value: number; readonly message: string }
  | { readonly kind: "arrMin"; readonly fieldName: string; readonly value: number; readonly message: string }
  | { readonly kind: "arrMax"; readonly fieldName: string; readonly value: number; readonly message: string };

function entryTakesInput(
  field: MetaField,
  mode: "create" | "update",
  entity: MetaObject,
  tenantOwner: string | undefined,
  discField: string | undefined,
): boolean {
  if (isCredentialField(field)) return false;
  if (field.name === tenantOwner) return false;
  if (discField !== undefined && field.name === discField) return false;
  if (isAutoManaged(field)) return false;
  return takesInput(field, mode, entity);
}

function resolveFormGroupEntries(
  entity: MetaObject,
  mode: "create" | "update",
  discField: string | undefined,
): FormGroupEntry[] {
  const groupName = mode === "create" ? GROUP_NAME_CREATE : GROUP_NAME_UPDATE;
  const written = entity.group(groupName);
  const tenantOwner = tenantOwnerFieldOf(entity);
  if (written === undefined) {
    const out: FormGroupEntry[] = [];
    for (const f of visibleFields(entity, discField)) {
      const canInput = takesInput(f, mode, entity);
      if (mode === "create" && !canInput) continue;
      out.push({
        key: f.name,
        field: f,
        view: viewForContext(f, VIEW_CONTEXT_FORM, entity),
        mode: canInput ? "input" : "readOnly",
        duplicateOfInput: false,
        fromGroup: false,
        groupName: mode,
      });
    }
    return out;
  }

  const out: FormGroupEntry[] = [];
  const seenInputFields = new Set<string>();
  for (const item of groupViews(entity, groupName)) {
    const field = item.field;
    if (field === undefined) continue;
    if (isCredentialField(field)) continue;
    if (field.name === tenantOwner) continue;
    if (discField !== undefined && field.name === discField) continue;

    const canInput = entryTakesInput(field, mode, entity, tenantOwner, discField);
    if (mode === "create" && !canInput) continue;

    if (!canInput) {
      out.push({
        key: item.text,
        field,
        view: item.view,
        mode: "readOnly",
        duplicateOfInput: false,
        fromGroup: true,
        groupName: mode,
      });
      continue;
    }

    if (!seenInputFields.has(field.name)) {
      seenInputFields.add(field.name);
      out.push({
        key: item.text,
        field,
        view: item.view,
        mode: "input",
        duplicateOfInput: false,
        fromGroup: true,
        groupName: mode,
      });
    } else {
      out.push({
        key: item.text,
        field,
        view: item.view,
        mode: "readOnly",
        duplicateOfInput: true,
        fromGroup: true,
        groupName: mode,
      });
    }
  }
  return out;
}

/**
 * Collect view-level validator checks for all editable fields in `entries`.
 * A validator attached to a view holds when the field is entered through that group.
 */
function collectViewValidatorChecks(entries: readonly FormGroupEntry[]): ViewValidatorCheck[] {
  const inputFieldNames = new Set(entries.filter((e) => e.mode === "input").map((e) => e.field.name));
  const checks: ViewValidatorCheck[] = [];
  const seenViews = new Set<string>();
  for (const entry of entries) {
    if (!inputFieldNames.has(entry.field.name)) continue;
    const view = entry.view;
    if (view === undefined) continue;
    const validators = view.validators();
    if (validators.length === 0) continue;
    const viewKey = `${entry.field.name}:${view.fqn()}:${view.name}`;
    if (seenViews.has(viewKey)) continue;
    seenViews.add(viewKey);

    const field = entry.field;
    const isJsonbBag = field.attr(FIELD_ATTR_DB_COLUMN_TYPE) === DB_COLUMN_TYPE_JSONB;
    const isArray = field.resolvedIsArray();
    const isText = !isArray && field.subType === FIELD_SUBTYPE_STRING && !isJsonbBag;
    const isNumber = !isArray && NUMERIC_FIELD_SUBTYPES.has(field.subType);
    const hasExplicitZeroMin = validators.some(
      (v) => v.subType === VALIDATOR_SUBTYPE_LENGTH && v.attr(VALIDATOR_ATTR_MIN) === 0,
    );

    for (const v of validators) {
      if (v.subType === VALIDATOR_SUBTYPE_REQUIRED) {
        checks.push({
          kind: "required",
          fieldName: field.name,
          nonEmptyString: isText && !hasExplicitZeroMin,
          message: `${labelForEntry(field, view)} is required`,
        });
      } else if (v.subType === VALIDATOR_SUBTYPE_LENGTH && isText) {
        const min = v.attr(VALIDATOR_ATTR_MIN);
        const max = v.attr(VALIDATOR_ATTR_MAX);
        if (typeof min === "number" && min > 0) {
          checks.push({
            kind: "minLength",
            fieldName: field.name,
            value: min,
            message: `Must be at least ${min} characters`,
          });
        }
        if (typeof max === "number") {
          checks.push({
            kind: "maxLength",
            fieldName: field.name,
            value: max,
            message: `Must be ${max} characters or fewer`,
          });
        }
      } else if (v.subType === VALIDATOR_SUBTYPE_REGEX && isText) {
        const pattern = v.attr(VALIDATOR_ATTR_PATTERN);
        if (typeof pattern === "string") {
          checks.push({
            kind: "regex",
            fieldName: field.name,
            pattern: `^(?:${pattern})$`,
            message: "Invalid format",
          });
        }
      } else if (v.subType === VALIDATOR_SUBTYPE_NUMERIC && isNumber) {
        const min = v.attr(VALIDATOR_ATTR_MIN);
        const max = v.attr(VALIDATOR_ATTR_MAX);
        if (typeof min === "number") {
          checks.push({
            kind: "numMin",
            fieldName: field.name,
            value: min,
            message: `Must be at least ${min}`,
          });
        }
        if (typeof max === "number") {
          checks.push({
            kind: "numMax",
            fieldName: field.name,
            value: max,
            message: `Must be at most ${max}`,
          });
        }
      } else if (v.subType === VALIDATOR_SUBTYPE_ARRAY && isArray) {
        const min = v.attr(VALIDATOR_ATTR_MIN);
        const max = v.attr(VALIDATOR_ATTR_MAX);
        if (typeof min === "number") {
          checks.push({
            kind: "arrMin",
            fieldName: field.name,
            value: min,
            message: `Must have at least ${min} items`,
          });
        }
        if (typeof max === "number") {
          checks.push({
            kind: "arrMax",
            fieldName: field.name,
            value: max,
            message: `Must have at most ${max} items`,
          });
        }
      }
    }
  }
  return checks;
}

function htmlTypeForEntryView(viewKind: string, fieldSubType: string): string | undefined {
  switch (viewKind) {
    case VIEW_SUBTYPE_TEXT:
      return "text";
    case VIEW_SUBTYPE_NUMBER:
      return numericInputControl(fieldSubType)?.htmlType ?? "number";
    case VIEW_SUBTYPE_DATE:
      if (fieldSubType === FIELD_SUBTYPE_TIMESTAMP) return "datetime-local";
      if (fieldSubType === FIELD_SUBTYPE_TIME) return "time";
      return "date";
    case VIEW_SUBTYPE_PASSWORD:
      return "password";
    case VIEW_SUBTYPE_CHECKBOX:
      return "checkbox";
    case VIEW_SUBTYPE_HIDDEN:
      return "hidden";
    case VIEW_SUBTYPE_RADIO:
      return "radio";
    case "month":
      return "month";
    case "email":
      return "email";
    case VIEW_SUBTYPE_TEXTAREA:
    case VIEW_SUBTYPE_DROPDOWN:
      return undefined;
    default:
      return undefined;
  }
}

/**
 * App-owned view subtypes the form of `entity` renders (including views on `field.object`
 * fields, members inside nested or repeated value objects, and written `create`/`update`
 * view groups), mapped to what the form actually falls back to when no `draw` entry exists.
 */
export function formAppOwnedViewFallbacks(
  entity: MetaObject,
  loadedRoot?: MetaRoot,
): Map<string, FormAppOwnedViewFallback> {
  const out = new Map<string, FormAppOwnedViewFallback>();
  const editable = !isAppendOnlyObject(entity)
    && !(modelUsesWholeForms(entity, loadedRoot) && getPkFields(entity).length > 1);
  const discField = tphDiscriminatorPin(entity)?.fieldName;
  const hasCreateGroup = entity.group(GROUP_NAME_CREATE) !== undefined;
  const hasUpdateGroup = entity.group(GROUP_NAME_UPDATE) !== undefined;
  if (hasCreateGroup || hasUpdateGroup) {
    const entries = [
      ...resolveFormGroupEntries(entity, "create", discField),
      ...(editable ? resolveFormGroupEntries(entity, "update", discField) : []),
    ];
    for (const e of entries) {
      const vo = loadedRoot !== undefined ? valueObjectFor(e.field, loadedRoot) : undefined;
      const isSubForm = vo !== undefined && e.mode === "input";
      const subType = e.view?.subType;
      if (subType !== undefined && isAppOwnedView(subType)) {
        mergeFallback(out, subType, isSubForm ? "sub-form" : "text");
      }
      if (isSubForm && loadedRoot !== undefined) {
        collectNestedFormViews(vo, loadedRoot, out, new Set<string>([entity.fqn()]), 0, e.field.resolvedIsArray());
      }
    }
    return out;
  }
  for (const f of visibleFields(entity, discField)) {
    const onCreate = takesInput(f, "create", entity);
    const onUpdate = editable && takesInput(f, "update", entity);
    if (!onCreate && !onUpdate && !editable) continue;
    const vo = loadedRoot !== undefined ? valueObjectFor(f, loadedRoot) : undefined;
    const isSubForm = vo !== undefined && (onCreate || onUpdate);
    const subType = viewForContext(f, VIEW_CONTEXT_FORM, entity)?.subType;
    if (subType !== undefined && isAppOwnedView(subType)) {
      mergeFallback(out, subType, isSubForm ? "sub-form" : "text");
    }
    if (isSubForm && loadedRoot !== undefined) {
      collectNestedFormViews(vo, loadedRoot, out, new Set<string>([entity.fqn()]), 0, f.resolvedIsArray());
    }
  }
  return out;
}

/** Human-readable fallback clause for an undrawn app-owned view on the form surface. */
export function formAppOwnedViewFallbackNote(kind: FormAppOwnedViewFallback | undefined): string {
  if (kind === "sub-form") return "keeping the nested sub-form";
  if (kind === "both") return "falling back to the value as text (and keeping the nested sub-form for value objects)";
  return "falling back to the value as text";
}

/** The React form for `entity`, as a file. */
export function renderFormFile(entity: MetaObject, ctx: RenderContext, opts: FormFileRenderOpts = {}): string {
  const w = new TsWriter();
  writeFormFile(w, entity, ctx, opts);
  return w.toString();
}

/** Write the React form for `entity` (header, imports and the component) into `w`. */
export function writeFormFile(w: TsWriter, entity: MetaObject, ctx: RenderContext, opts: FormFileRenderOpts = {}): void {
  assertNoProjectionWriteGroup(entity);
  if (opts.guided === true || opts.operationInput === true || modelUsesWholeForms(entity, ctx.loadedRoot)) {
    writeWholeFormFile(w, entity, ctx, opts);
    return;
  }
  const entityName = entity.name;
  // Import the entity's own file. Same target → relative "./Entity"; cross
  // target → importBase-qualified package path.
  const entityFileSpec = entityModuleSpecifier(
    ctx.selfTarget,
    ctx.entityModuleTarget,
    effectivePackage(entity),
    entityName,
    ctx.extStyle,
  );
  // FR-017 Tier 3: a TPH subtype's form omits the discriminator field (it's
  // implicit — the form is subtype-specific — and injected server-side). The
  // create schema correspondingly drops the pinned literal so RHF validation
  // doesn't require a field the user never fills.
  const tphPin = tphDiscriminatorPin(entity);
  const editable = !isAppendOnlyObject(entity);
  const hasCreateGroup = entity.group(GROUP_NAME_CREATE) !== undefined;
  const hasUpdateGroup = entity.group(GROUP_NAME_UPDATE) !== undefined;
  const hasFormGroup = hasCreateGroup || hasUpdateGroup;

  const createEntries = resolveFormGroupEntries(entity, "create", tphPin?.fieldName);
  const updateEntries = editable ? resolveFormGroupEntries(entity, "update", tphPin?.fieldName) : [];
  const createViewChecks = collectViewValidatorChecks(createEntries);
  const updateViewChecks = editable ? collectViewValidatorChecks(updateEntries) : [];

  const fields = hasFormGroup ? [] : visibleFields(entity, tphPin?.fieldName);
  // #227: the resolver must match the MODE. `defaultValues` is what distinguishes
  // edit from create everywhere else in this template, so it selects the schema too.
  // An edit submits a PATCH, so it validates against the PATCH schema: still enforcing
  // min/max/enum on present keys, but not demanding required keys the PATCH isn't
  // sending (FR-035 present-key).
  const omitTph = (schema: string) => tphPin !== undefined
    ? `${schema}.omit({ ${tphPin.fieldName}: true })`
    : schema;
  // A subtype's create leaves its discriminator out; a refined schema cannot be `.omit()`ed, so
  // codegen exports that one as `<Entity>InsertBodySchema`. The form sends no explicit null, and
  // its submit value goes to project code, so it reads the insert schema, not the one with nulls.
  const refinedTph = tphPin !== undefined && hasInsertRefinements(entity);
  // A create is checked against the fields the form accepts on create. A required field it does
  // not draw an input for could never pass here, and its refusal would have no input to appear
  // beside, so it leaves the form's check; the server's own check still asks for it.
  const shown = hasFormGroup
    ? new Set(createEntries.filter((e) => e.mode === "input").map((e) => e.field.name))
    : new Set(fields.filter((f) => takesInput(f, "create", entity)).map((f) => f.name));
  if (tphPin !== undefined) shown.add(tphPin.fieldName);
  const notShown = insertSchemaFields(entity).filter((f) => !f.optional && !shown.has(f.name)).map((f) => f.name);
  const shownRules = crossFieldRefinement(entity, shown);
  const ownCreateSchema = hasInsertRefinements(entity)
    && (notShown.length > 0 || shownRules.rules.length < crossFieldRefinement(entity).rules.length);
  const fromBody = refinedTph && !ownCreateSchema;
  const omitted = [...(tphPin !== undefined && !fromBody ? [tphPin.fieldName] : []), ...notShown];
  const entityRef = w.use(entityName, entityFileSpec);
  const insertSchemaName = w.use(fromBody ? `${entityName}InsertBodySchema` : `${entityName}InsertSchema`, entityFileSpec);
  // An append-only object has no edit mode: its form creates, and takes no `defaultValues`.
  const rowType = w.useType(entityName, entityFileSpec, `${entityName}Row`);
  const baseInsertSchema = ownCreateSchema
    ? CREATE_SCHEMA
    : omitted.length === 0 ? insertSchemaName : `${insertSchemaName}${omitCall(omitted)}`;
  const insertSchema = createViewChecks.length > 0
    ? CREATE_VIEW_SCHEMA
    : baseInsertSchema;

  const updateSchemaRef = editable ? w.use(`${entityName}UpdateSchema`, entityFileSpec) : "";
  const updateSchemaFieldSet = editable && hasUpdateGroup
    ? new Set(updateSchemaFields(entity).map((f) => f.name))
    : undefined;
  const updatePickNames = editable && hasUpdateGroup && updateSchemaFieldSet !== undefined
    ? [...new Set(updateEntries.filter((e) => e.mode === "input").map((e) => e.field.name))]
      .filter((name) => updateSchemaFieldSet.has(name))
    : undefined;
  const baseUpdateSchema = editable
    ? updatePickNames !== undefined
      ? `${omitTph(updateSchemaRef)}${pickCall(updatePickNames)}`
      : omitTph(updateSchemaRef)
    : "";
  const updateSchema = editable
    ? updateViewChecks.length > 0
      ? UPDATE_VIEW_SCHEMA
      : baseUpdateSchema
    : "";

  const formSchema = editable
    ? `props.defaultValues !== undefined ? ${updateSchema} : ${insertSchema}`
    : insertSchema;

  w.header(
    `// ${GENERATED_HEADER} — ${GENERATED_EDIT_NOTE}`,
    `// Source metadata: ${entityName} (${entity.fqn()})`,
    sidecarComment(`${entityName}.extra.tsx`),
  );

  // #223 — a blank optional control submits `""`, which is not what the user meant and,
  // on a nullable date/timestamp column, is not even a legal value. The correct handling
  // is a TRISTATE and it needs create-vs-edit awareness, which is why it cannot be the
  // blanket "strip empty strings" a downstream project reached for: under FR-035's
  // present-key PATCH semantics an ABSENT key means "leave untouched", so stripping a
  // cleared field on the edit path silently fails to clear it.
  //
  //   CREATE (no defaultValues) — omit the key, so the column's DEFAULT/NULL applies.
  //   EDIT   (defaultValues)    — send explicit null, which is what CLEARS the column.
  //
  // Emitted only when the entity actually has a blankable optional field, so an
  // all-required form is unchanged.
  const blankFields = hasFormGroup
    ? blankableOptionalGroupEntries([...createEntries, ...updateEntries], "update")
    : blankableOptionalFields(
        fields.filter((f) => takesInput(f, "create", entity) || (editable && takesInput(f, "update", entity))),
        entity,
      );
  const createDefaultBlankFields = hasFormGroup
    ? blankableCreateDefaultGroupEntries(createEntries)
    : blankableCreateDefaultFields(
        fields.filter((f) => takesInput(f, "create", entity)),
        entity,
      );
  const hasBlankNormalizer = blankFields.length > 0 || createDefaultBlankFields.length > 0;
  const rawModelDefaults = extractModelDefaults(entity);
  const modelDefaults: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(rawModelDefaults)) {
    if (shown.has(k) && k !== tphPin?.fieldName) modelDefaults[k] = v;
  }
  const hasModelDefaults = Object.keys(modelDefaults).length > 0;
  const createOptBooleans = createOptionalBooleanFields(
    hasFormGroup
      ? createEntries.filter((e) => e.mode === "input").map((e) => e.field)
      : fields.filter((f) => takesInput(f, "create", entity)),
    modelDefaults,
  );
  if (hasModelDefaults) {
    w.blank();
    w.line(`const MODEL_DEFAULTS = ${JSON.stringify(modelDefaults)};`);
  }
  if (hasBlankNormalizer) writeBlankNormalizer(w, blankFields, createDefaultBlankFields);
  if (ownCreateSchema) writeCreateSchema(w, insertSchemaName, omitted, shownRules);
  if (createViewChecks.length > 0) writeViewValidatedSchema(w, CREATE_VIEW_SCHEMA, baseInsertSchema, createViewChecks);
  if (editable && updateViewChecks.length > 0) writeViewValidatedSchema(w, UPDATE_VIEW_SCHEMA, baseUpdateSchema, updateViewChecks);

  const isEdit = editable ? "props.defaultValues !== undefined" : "false";
  // Blanks are normalized BEFORE validation too. react-hook-form runs the resolver on the
  // raw values ahead of the submit callback, and since 1.0.9 a date/timestamp schema
  // rejects `""` — so normalizing only in the callback left a blank optional date failing
  // validation and the submit never firing. The resolver's schema is preprocessed by the
  // same tristate rule; the callback's pass below is then a no-op kept for safety.
  const resolverSchema = !hasBlankNormalizer
    ? formSchema
    : call(`${w.use("z", "zod")}.preprocess`, [
        `(v) => ${BLANK_NORMALIZER}(v as Record<string, unknown>, ${isEdit})`,
        formSchema,
      ]);
  // The cast chain is unchanged in spirit from the previous `props.onSubmit as never`:
  // RHF's SubmitHandler is generic over the form's own inferred shape, which is not the
  // Row type this component's prop is declared against.
  const submitHandler = !hasBlankNormalizer
    ? "props.onSubmit as never"
    : [
        "((values: Record<string, unknown>, event?: unknown) => ",
        call("props.onSubmit", [`${BLANK_NORMALIZER}(values, ${isEdit}) as never`, "event as never"]),
        ") as never",
      ];

  // For each visible field: scalars keep the flat `form.input.<field>` block; a
  // `field.object` with a resolvable `@objectRef` recurses into the referenced
  // value object as a nested <fieldset> sub-form (issue #95). useFieldArray
  // declarations for array-of-value-object fields hoist to the component top.
  // The component map, when one is configured: every piece of markup below is asked of it.
  const ui = opts.componentMap === undefined
    ? undefined
    : w.use("components", relativeModuleSpecifier(ctx.outputLayout, effectivePackage(entity), opts.componentMap, ctx.extStyle), "ui");
  // Activate `draw` lookup only when the app opted in via `screens`, the entity (or a
  // referenced value object) uses an app-owned `view.<name>`, or the entity declares a
  // `create`/`update` view group — every other model stays byte-for-byte identical.
  const useDraw = Boolean(opts.screens) || entityAppOwnedViews(entity, ctx.loadedRoot).length > 0 || hasFormGroup;
  const appScreens = typeof opts.screens === "string"
    ? w.use("screens", relativeModuleSpecifier(ctx.outputLayout, effectivePackage(entity), opts.screens, ctx.extStyle), "appScreens")
    : undefined;

  const renders: FieldRender[] = [];
  const createRenders: FieldRender[] = [];
  const updateRenders: FieldRender[] = [];
  if (hasFormGroup) {
    const buildEntryRender = (entry: FormGroupEntry): FieldRender => {
      if (entry.mode === "readOnly") {
        return {
          write: (fw: TsWriter) => writeGroupReadOnlyField(fw, entry, entityRef, ui, editable),
          hooks: [],
        };
      }
      if (resolveValueObject(entry.field, ctx) !== undefined) {
        return renderNestedField(entry.field, entry.field.name, false, ctx, new Set<string>(), 0, ui, flatForm(editable), useDraw, entity, { entry, entityRef });
      }
      return {
        write: (fw: TsWriter) => writeGroupFieldControl(fw, entry, entity, entityRef, ui, editable),
        hooks: [],
      };
    };
    for (const e of createEntries) createRenders.push(buildEntryRender(e));
    for (const e of updateEntries) updateRenders.push(buildEntryRender(e));
  } else {
    for (const f of fields) {
      const onCreate = takesInput(f, "create", entity);
      const onUpdate = editable && takesInput(f, "update", entity);
      if (!onCreate && !onUpdate) {
        if (!editable) continue;
        renders.push({
          write: (fw: TsWriter) =>
            fw.block("{props.defaultValues !== undefined && (", () => {
              writeReadOnlyField(fw, f, entity, entityRef, ui, useDraw);
            }, ")}"),
          hooks: [],
        });
        continue;
      }
      const inputRender: FieldRender = resolveValueObject(f, ctx) === undefined
        ? { write: (fw: TsWriter) => writeFieldControl(fw, f, entity, entityRef, ui, editable, useDraw), hooks: [] }
        : renderNestedField(f, f.name, false, ctx, new Set<string>(), 0, ui, flatForm(editable), useDraw, entity);
      if (onCreate && editable && !onUpdate) {
        renders.push({
          write: (fw: TsWriter) => {
            fw.open("{props.defaultValues !== undefined ? (");
            writeReadOnlyField(fw, f, entity, entityRef, ui, useDraw);
            fw.reopen(") : (");
            // A nested object's draw branch is a braced expression, which needs an element around it here.
            if (useDraw && resolveValueObject(f, ctx) !== undefined) fw.block("<>", () => inputRender.write(fw), "</>");
            else inputRender.write(fw);
            fw.close(")}");
          },
          hooks: inputRender.hooks,
        });
        continue;
      }
      renders.push(inputRender);
    }
  }
  const allHooks = (hasFormGroup ? [...createRenders, ...updateRenders] : renders).flatMap((r) => r.hooks);
  const hooks: FieldArrayHook[] = [];
  const seenHookVars = new Set<string>();
  for (const h of allHooks) {
    if (seenHookVars.has(h.hookVar)) continue;
    seenHookVars.add(h.hookVar);
    hooks.push(h);
  }

  if (hasFormGroup) {
    const entryKeys = [...new Set([...createEntries, ...updateEntries].map((e) => e.key))];
    w.blank();
    w.line(`export type ${entityName}FormEntryKey = ${entryKeys.length === 0 ? "never" : entryKeys.map(str).join(" | ")};`);
  }

  w.blank();
  w.block(`export interface ${entityName}FormProps {`, () => {
    w.line(`onSubmit: ${w.useType("SubmitHandler", "react-hook-form")}<Partial<${rowType}>>;`);
    if (editable) w.line(`defaultValues?: Partial<${rowType}>;`);
    w.line(`initialValues?: Partial<${rowType}> | undefined;`);
    w.line("submitLabel?: string;");
    w.line("className?: string;");
    if (useDraw) {
      const screenDraw = w.useType("ScreenDraw", "@metaobjectsdev/runtime-web");
      const drawRenderer = w.useType("DrawRenderer", "@metaobjectsdev/runtime-web");
      const reactNode = w.useType("ReactNode", "react");
      w.line(`draw?: ${screenDraw}<string, ${drawRenderer}<any, ${reactNode}>> | undefined;`);
      if (hasFormGroup) {
        w.line(`fields?: Partial<Record<${entityName}FormEntryKey, ${drawRenderer}<any, ${reactNode}>>> | undefined;`);
      }
    }
  });
  w.blank();
  w.doc(
    `Generated React form for ${entityName}. All field metadata (name, label,`,
    "placeholder, html input type, RHF validation rules) comes from the",
    `${entityName} constants emitted alongside this file. Validation uses the`,
    "generated Zod schema, shared with the server-side Fastify route.",
    "",
    "Customize: this file is regenerated on every `forge gen`. If you need a",
    "custom layout, write your own component using useEntityForm + the",
    `${entityName} constants directly.`,
    ...(notShown.length === 0 ? [] : [
      "",
      `Not shown here, but required to create a ${entityName}: ${notShown.join(", ")}.`,
      "The server refuses a create without them, so add them in `onSubmit`.",
    ]),
  );
  const reactElement = w.useType("ReactElement", "react");
  const writeBodyRenders = (target: TsWriter): void => {
    if (!hasFormGroup) {
      for (const r of renders) r.write(target);
      return;
    }
    if (!editable) {
      for (const r of createRenders) r.write(target);
      return;
    }
    target.open("{props.defaultValues !== undefined ? (");
    target.block("<>", () => {
      for (const r of updateRenders) r.write(target);
    }, "</>");
    target.reopen(") : (");
    target.block("<>", () => {
      for (const r of createRenders) r.write(target);
    }, "</>");
    target.close(")}");
  };
  w.block(`export function ${entityName}Form(props: ${entityName}FormProps): ${reactElement} {`, () => {
    if (useDraw) {
      const useOptionalScreens = w.use("useOptionalScreens", "@metaobjectsdev/react");
      const screenDraw = w.useType("ScreenDraw", "@metaobjectsdev/runtime-web");
      const drawRenderer = w.useType("DrawRenderer", "@metaobjectsdev/runtime-web");
      const reactNode = w.useType("ReactNode", "react");
      const drawType = `${screenDraw}<string, ${drawRenderer}<any, ${reactNode}>> | undefined`;
      w.line(`const screens = ${useOptionalScreens}();`);
      const fallback = appScreens !== undefined ? ` ?? (${appScreens}.draw as ${drawType})` : "";
      w.line(`const draw = props.draw ?? (screens?.draw as ${drawType})${fallback};`);
    }
    const formOptsEntries: string[] = [];
    if (editable) formOptsEntries.push("...(props.defaultValues !== undefined ? { defaultValues: props.defaultValues } : {})");
    formOptsEntries.push("...(props.initialValues !== undefined ? { initialValues: props.initialValues } : {})");
    if (hasModelDefaults) formOptsEntries.push("modelDefaults: MODEL_DEFAULTS");
    if (createOptBooleans.length > 0) formOptsEntries.push(`createOptionalBooleans: ${JSON.stringify(createOptBooleans)}`);
    w.line("const form = ", call(w.use("useEntityForm", "@metaobjectsdev/react"), [
      entityRef,
      resolverSchema,
      `{ ${formOptsEntries.join(", ")} }`,
    ]), ";");
    for (const h of hooks) {
      w.line(`const ${h.hookVar} = ${w.use("useFieldArray", "react-hook-form")}({ control: form.control, name: ${str(h.path)} as never });`);
    }
    w.block("return (", () => {
      if (ui !== undefined) {
        w.open(`<${ui}.Form`);
        w.line(`entity={${entityRef}.$entity}`);
        w.line("className={props.className}");
        w.line("onSubmit={", call("form.handleSubmit", [submitHandler]), "}");
        w.reopen(">");
        writeBodyRenders(w);
        w.block(`<${ui}.FormActions>`, () => {
          w.block(`<${ui}.Button type="submit" variant="primary" disabled={form.formState.isSubmitting}>`, () => {
            w.line(`{props.submitLabel ?? "Submit"}`);
          }, `</${ui}.Button>`);
        }, `</${ui}.FormActions>`);
        w.close(`</${ui}.Form>`);
        return;
      }
      w.open("<form");
      w.line(`className={props.className ?? "metaobjects-form"}`);
      w.line(`data-entity={${entityRef}.$entity}`);
      w.line("onSubmit={", call("form.handleSubmit", [submitHandler]), "}");
      w.reopen(">");
      writeBodyRenders(w);
      w.block(`<div className="metaobjects-form-actions">`, () => {
        w.block(`<button className="metaobjects-form-submit" type="submit" disabled={form.formState.isSubmitting}>`, () => {
          w.line(`{props.submitLabel ?? "Submit"}`);
        }, "</button>");
      }, "</div>");
      w.close("</form>");
    }, ");");
  });
}

/** Name of the emitted create schema, for a form that cannot use the exported one. */
const CREATE_SCHEMA = "CREATE_FORM_SCHEMA";
const CREATE_VIEW_SCHEMA = "CREATE_VIEW_FORM_SCHEMA";
const UPDATE_VIEW_SCHEMA = "UPDATE_VIEW_FORM_SCHEMA";

function omitCall(names: readonly string[]): string {
  return `.omit({ ${names.map((n) => `${n}: true`).join(", ")} })`;
}

function pickCall(names: readonly string[]): string {
  return `.pick({ ${names.map((n) => `${n}: true`).join(", ")} })`;
}

function blankableOptionalGroupEntries(entries: readonly FormGroupEntry[], mode: "create" | "update" = "update"): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const e of entries) {
    if (e.mode !== "input" || seen.has(e.field.name)) continue;
    seen.add(e.field.name);
    const f = e.field;
    if (f.attr(FIELD_ATTR_REQUIRED) === true && !(mode === "create" && hasStartingValue(f))) continue;
    if (f.subType === FIELD_SUBTYPE_OBJECT || f.resolvedIsArray()) continue;
    if (mode === "create" && f.attr(FIELD_ATTR_REQUIRED) === true && f.subType === FIELD_SUBTYPE_BOOLEAN) continue;
    const kind = viewKindFor(f, e.view);
    if (kind === VIEW_SUBTYPE_CHECKBOX || kind === VIEW_SUBTYPE_IMAGE) continue;
    out.push(f.name);
  }
  return out;
}

function blankableCreateDefaultGroupEntries(entries: readonly FormGroupEntry[]): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const e of entries) {
    if (e.mode !== "input" || seen.has(e.field.name)) continue;
    seen.add(e.field.name);
    const f = e.field;
    if (f.attr(FIELD_ATTR_REQUIRED) !== true || !hasStartingValue(f)) continue;
    if (f.subType === FIELD_SUBTYPE_OBJECT || f.subType === FIELD_SUBTYPE_BOOLEAN || f.resolvedIsArray()) continue;
    const kind = viewKindFor(f, e.view);
    if (kind === VIEW_SUBTYPE_CHECKBOX || kind === VIEW_SUBTYPE_IMAGE) continue;
    out.push(f.name);
  }
  return out;
}

function writeViewValidatedSchema(
  w: TsWriter,
  constName: string,
  baseSchema: string,
  checks: readonly ViewValidatorCheck[],
  guided = false,
): void {
  // The rule and its limit, so the form can say it in the app's words.
  const params = (c: ViewValidatorCheck): string =>
    guided ? `, params: { rule: ${str(VIEW_CHECK_SLOT[c.kind])}${"value" in c ? `, limit: ${c.value}` : ""} }` : "";
  w.blank();
  w.doc("Enforces validators declared under the views named in this form's group (§4.2).");
  w.open(`const ${constName} = ${baseSchema}.superRefine((row: Record<string, any>, ctx) => {`);
  for (const c of checks) {
    w.block("{", () => {
      w.line(`const v: unknown = row[${str(c.fieldName)}];`);
      if (c.kind === "required") {
        const cond = c.nonEmptyString ? 'v == null || v === ""' : "v == null";
        w.block(`if (${cond}) {`, () => {
          w.line(`ctx.addIssue({ code: "custom", path: [${str(c.fieldName)}], message: ${str(c.message)}${params(c)} });`);
        });
      } else if (c.kind === "minLength") {
        w.block(`if (typeof v === "string" && v.length < ${c.value}) {`, () => {
          w.line(`ctx.addIssue({ code: "custom", path: [${str(c.fieldName)}], message: ${str(c.message)}${params(c)} });`);
        });
      } else if (c.kind === "maxLength") {
        w.block(`if (typeof v === "string" && v.length > ${c.value}) {`, () => {
          w.line(`ctx.addIssue({ code: "custom", path: [${str(c.fieldName)}], message: ${str(c.message)}${params(c)} });`);
        });
      } else if (c.kind === "regex") {
        w.block(`if (typeof v === "string" && !new RegExp(${str(c.pattern)}).test(v)) {`, () => {
          w.line(`ctx.addIssue({ code: "custom", path: [${str(c.fieldName)}], message: ${str(c.message)}${params(c)} });`);
        });
      } else if (c.kind === "numMin") {
        w.block(`if (typeof v === "number" && v < ${c.value}) {`, () => {
          w.line(`ctx.addIssue({ code: "custom", path: [${str(c.fieldName)}], message: ${str(c.message)}${params(c)} });`);
        });
      } else if (c.kind === "numMax") {
        w.block(`if (typeof v === "number" && v > ${c.value}) {`, () => {
          w.line(`ctx.addIssue({ code: "custom", path: [${str(c.fieldName)}], message: ${str(c.message)}${params(c)} });`);
        });
      } else if (c.kind === "arrMin") {
        w.block(`if (Array.isArray(v) && v.length < ${c.value}) {`, () => {
          w.line(`ctx.addIssue({ code: "custom", path: [${str(c.fieldName)}], message: ${str(c.message)}${params(c)} });`);
        });
      } else if (c.kind === "arrMax") {
        w.block(`if (Array.isArray(v) && v.length > ${c.value}) {`, () => {
          w.line(`ctx.addIssue({ code: "custom", path: [${str(c.fieldName)}], message: ${str(c.message)}${params(c)} });`);
        });
      }
    });
  }
  w.close("});");
}

/** Declares `name` as a view of a refined insert schema and returns a plain object over its shape. */
function writeUnrefinedObject(w: TsWriter, name: string, insertSchema: string): string {
  const z = w.use("z", "zod");
  w.line("// Zod 3 wraps a refined object, Zod 4 does not; both hold the same shape.");
  w.line(`const ${name} = ${insertSchema} as unknown as { innerType?: () => ${z}.ZodObject<any>; shape: ${z}.ZodRawShape };`);
  return `${z}.object((${name}.innerType?.() ?? ${name}).shape as ${z}.ZodRawShape)`;
}

/**
 * The create schema of an entity with cross-field rules, over the shown fields only. A refined
 * schema cannot be `.omit()`ed, so this rebuilds the object from its shape and applies the
 * rules that read nothing but shown fields.
 */
function writeCreateSchema(w: TsWriter, insertSchema: string, omitted: readonly string[], rules: RefinementBuild): void {
  w.blank();
  w.doc(
    "What a create is checked against here: the insert schema, less what this form does not",
    "show. The server checks the whole of it.",
  );
  const base = writeUnrefinedObject(w, "refinedInsert", insertSchema)
    + (omitted.length > 0 ? omitCall(omitted) : "");
  if (rules.rules.length === 0) {
    w.line(`const ${CREATE_SCHEMA} = ${base};`);
    return;
  }
  w.open(`const ${CREATE_SCHEMA} = ${base}.superRefine((row: Record<string, any>, ctx) => {`);
  writeRefinementBody(w, rules);
  w.close("});");
}

/** The module-level constant and function that normalize blank optional inputs (#223). */
function writeBlankNormalizer(
  w: TsWriter,
  blankFields: readonly string[],
  createDefaultFields: readonly string[] = [],
): void {
  w.blank();
  if (blankFields.length > 0) {
    w.line(`const ${BLANK_FIELDS_CONST} = `, arr(blankFields.map(str)), " as const;");
  }
  if (createDefaultFields.length > 0) {
    w.line(`const ${CREATE_DEFAULT_FIELDS_CONST} = `, arr(createDefaultFields.map(str)), " as const;");
  }
  w.blank();
  w.doc(
    "Normalize blank optional inputs on the way out of the form (#223).",
    "On create a blank field is OMITTED (the column defaults); on edit it is sent as",
    "explicit `null` (present-null clears, per the FR-035 PATCH tristate).",
  );
  w.block(`function ${BLANK_NORMALIZER}(values: Record<string, unknown>, isEdit: boolean): Record<string, unknown> {`, () => {
    w.line("const out: Record<string, unknown> = { ...values };");
    if (blankFields.length > 0) {
      w.block(`for (const key of ${BLANK_FIELDS_CONST}) {`, () => {
        w.block(`if (out[key] !== "" && (isEdit || out[key] !== undefined)) {`, () => w.line("continue;"));
        w.open("if (isEdit) {");
        w.line("out[key] = null;");
        w.reopen("} else {");
        w.line("delete out[key];");
        w.close("}");
      });
    }
    if (createDefaultFields.length > 0) {
      w.block("if (!isEdit) {", () => {
        w.block(`for (const key of ${CREATE_DEFAULT_FIELDS_CONST}) {`, () => {
          w.block(`if (out[key] === "" || out[key] === undefined) {`, () => w.line("delete out[key];"));
        });
      });
    }
    w.line("return out;");
  });
}

/**
 * The label + control + error wrapper every top-level field renders in. `control` writes the
 * control itself (an <input>, <select>, <textarea>, radio <fieldset> or image <Controller>).
 */
function writeLabelAndError(w: TsWriter, entityRef: string, name: string, control: () => void, ui: string | undefined): void {
  if (ui !== undefined) {
    const errors = `form.formState.errors.${name}`;
    w.open(`<${ui}.Field`);
    w.line(`key=${str(name)}`);
    w.line(`name=${str(name)}`);
    w.line(`label={${entityRef}.${name}.label}`);
    w.line(`htmlFor={${entityRef}.${name}.name}`);
    w.line(`error={${errors} !== undefined ? String(${errors}?.message ?? "") : undefined}`);
    w.reopen(">");
    control();
    w.close(`</${ui}.Field>`);
    return;
  }
  w.block(`<div className="metaobjects-field" key=${str(name)}>`, () => {
    w.line(`<label className="metaobjects-field-label" htmlFor={${entityRef}.${name}.name}>{${entityRef}.${name}.label}</label>`);
    control();
    w.block(`{form.formState.errors.${name} !== undefined && (`, () => {
      w.block(`<span className="metaobjects-field-error" role="alert">`, () => {
        w.line(`{String(form.formState.errors.${name}?.message ?? "")}`);
      }, "</span>");
    }, ")}");
  }, "</div>");
}

/** Display expression for a read-only field on edit (props.defaultValues is narrowed non-undefined). */
function readOnlyValueExpr(field: MetaField): string {
  const value = `props.defaultValues.${field.name}`;
  if (field.subType === FIELD_SUBTYPE_OBJECT || field.resolvedIsArray()) {
    return `{${value} == null ? "" : JSON.stringify(${value})}`;
  }
  return `{${value} == null ? "" : String(${value})}`;
}

/** A field that takes no input in edit mode: label and value only, no form input control. */
function writeReadOnlyField(w: TsWriter, field: MetaField, owner: MetaObject, entityRef: string, ui: string | undefined, useDraw: boolean): void {
  const name = field.name;
  const valueExpr = readOnlyValueExpr(field);
  const writeValue = (): void => {
    if (!useDraw) {
      w.line(`<span className="metaobjects-field-value">${valueExpr}</span>`);
      return;
    }
    const resolveDraw = w.use("resolveDraw", "@metaobjectsdev/runtime-web");
    const drawKey = formDrawKey(field, viewForContext(field, VIEW_CONTEXT_FORM, owner));
    w.block("{(() => {", () => {
      w.line(`const customDraw = ${resolveDraw}(draw, ${str(drawKey)}, "form");`);
      w.block("if (customDraw !== undefined) {", () => {
        w.line(`return customDraw(props.defaultValues.${name}, { surface: "form", field: ${str(name)}, view: ${str(drawKey)}, label: ${entityRef}.${name}.label, readOnly: true, record: props.defaultValues as Readonly<Record<string, unknown>> });`);
      }, "}");
      w.line(`return <span className="metaobjects-field-value">${valueExpr}</span>;`);
    }, "})()}");
  };
  if (ui !== undefined) {
    w.open(`<${ui}.Field`);
    w.line(`key=${str(name)}`);
    w.line(`name=${str(name)}`);
    w.line(`label={${entityRef}.${name}.label}`);
    w.reopen(">");
    writeValue();
    w.close(`</${ui}.Field>`);
    return;
  }
  w.block(`<div className="metaobjects-field" key=${str(name)}>`, () => {
    w.line(`<span className="metaobjects-field-label">{${entityRef}.${name}.label}</span>`);
    writeValue();
  }, "</div>");
}

function groupEntryLabelExpr(entry: FormGroupEntry, entityRef: string): string {
  if (entry.fromGroup) {
    return `${entityRef}.$groups.${entry.groupName}.entries[${str(entry.key)}].label`;
  }
  return `${entityRef}.${entry.field.name}.label`;
}

/** Read-only group entry: either a field that takes no input on update or a later repeat of an input field. */
function writeGroupReadOnlyField(
  w: TsWriter,
  entry: FormGroupEntry,
  entityRef: string,
  ui: string | undefined,
  editable: boolean,
): void {
  const field = entry.field;
  const name = field.name;
  const labelExpr = groupEntryLabelExpr(entry, entityRef);
  const drawKey = formDrawKey(field, entry.view);
  const resolveDraw = w.use("resolveDraw", "@metaobjectsdev/runtime-web");
  const rawExpr = entry.duplicateOfInput
    ? `form.watch(${str(name)} as never) as unknown`
    : `props.defaultValues.${name}`;
  const recordExpr = editable ? "props.defaultValues as Readonly<Record<string, unknown>> | undefined" : "undefined";
  const formatVal = field.subType === FIELD_SUBTYPE_OBJECT || field.resolvedIsArray()
    ? `rawVal == null ? "" : JSON.stringify(rawVal)`
    : `rawVal == null ? "" : String(rawVal)`;

  const writeValue = (): void => {
    w.block("{(() => {", () => {
      w.line(`const rawVal: unknown = ${rawExpr};`);
      w.line(`const customField = props.fields?.[${str(entry.key)}];`);
      w.block("if (customField !== undefined) {", () => {
        w.line(`return customField(rawVal, { surface: "form", field: ${str(entry.key)}, view: ${str(drawKey)}, label: ${labelExpr}, readOnly: true, record: ${recordExpr} });`);
      }, "}");
      w.line(`const customDraw = ${resolveDraw}(draw, ${str(drawKey)}, "form");`);
      w.block("if (customDraw !== undefined) {", () => {
        w.line(`return customDraw(rawVal, { surface: "form", field: ${str(entry.key)}, view: ${str(drawKey)}, label: ${labelExpr}, readOnly: true, record: ${recordExpr} });`);
      }, "}");
      w.line(`return <span className="metaobjects-field-value" data-entry=${str(entry.key)} data-view=${str(drawKey)}>{${formatVal}}</span>;`);
    }, "})()}");
  };

  if (ui !== undefined) {
    w.open(`<${ui}.Field`);
    w.line(`key=${str(entry.key)}`);
    w.line(`name=${str(entry.key)}`);
    w.line(`label={${labelExpr}}`);
    w.reopen(">");
    writeValue();
    w.close(`</${ui}.Field>`);
    return;
  }
  w.block(`<div className="metaobjects-field" key=${str(entry.key)} data-entry=${str(entry.key)}>`, () => {
    w.line(`<span className="metaobjects-field-label">{${labelExpr}}</span>`);
    writeValue();
  }, "</div>");
}

/** Input group entry: uses the entry's own view, label, key, and `fields` hook before `draw`. */
function writeGroupFieldControl(
  w: TsWriter,
  entry: FormGroupEntry,
  owner: MetaObject,
  entityRef: string,
  ui: string | undefined,
  editable: boolean,
): void {
  const field = entry.field;
  const name = field.name;
  const labelExpr = groupEntryLabelExpr(entry, entityRef);
  const isEdit = editable ? "props.defaultValues !== undefined" : "false";
  const registerCall = () => `{...form.register(${str(name)}${submitsNumber(field) ? `, ${numberOptions(w, isEdit)}` : ""})}`;
  const register = () => registerCall();
  const ariaLabel = `aria-label={${labelExpr}}`;
  const view = entry.view;
  const kind = viewKindFor(field, view);
  const drawKey = viewKindForEntry(field, view);
  const entryHtmlType = htmlTypeForEntryView(drawKey, field.subType);
  const bound = !submitsNumber(field) || formInputSubmitsNumber(field, owner);
  const rebind = () => bound ? "" : ` ${registerCall()}`;
  const numeric = drawKey === VIEW_SUBTYPE_NUMBER ? numericInputControl(field.subType) : undefined;
  const htmlTypeOverride =
    (entryHtmlType !== undefined ? ` type=${str(entryHtmlType)}` : "") +
    (numeric?.step !== undefined ? ` step=${str(numeric.step)}` : "") +
    (numeric?.inputMode !== undefined ? ` inputMode=${str(numeric.inputMode)}` : "");

  const writeDefaultControl = (): void => {
    if (view !== undefined && isAppOwnedView(view.subType)) {
      const fallbackOpts = appViewTextFallbackOptions(w, field, isEdit);
      const appRebind = fallbackOpts !== undefined
        ? ` {...form.register(${str(name)}, ${fallbackOpts})}`
        : "";
      if (ui !== undefined) {
        w.line(`<${ui}.TextInput {...form.input.${name}}${appRebind} ${ariaLabel} />`);
      } else {
        w.line(`<input className="metaobjects-field-input" {...form.input.${name}}${appRebind} ${ariaLabel} />`);
      }
      return;
    }
    if (field.subType === FIELD_SUBTYPE_CURRENCY && !field.resolvedIsArray()) {
      writeCurrencyControl(w, field, view, ui, isEdit);
      return;
    }
    if (ui !== undefined && kind !== VIEW_SUBTYPE_IMAGE) {
      if (kind === VIEW_SUBTYPE_DROPDOWN || kind === VIEW_SUBTYPE_TEXTAREA || kind === VIEW_SUBTYPE_CHECKBOX || kind === VIEW_SUBTYPE_RADIO || (kind === null && field.subType === FIELD_SUBTYPE_BOOLEAN)) {
        writeCatalogControl(w, field, kind, view, ui, register, ariaLabel, name, rebind);
      } else {
        w.line(`<${ui}.TextInput {...form.input.${name}}${rebind()}${htmlTypeOverride} ${ariaLabel} />`);
      }
      return;
    }
    if (kind === VIEW_SUBTYPE_DROPDOWN) {
      w.block(`<select ${ariaLabel} className="metaobjects-field-input" ${register()}>`, () => {
        if (field.attr(FIELD_ATTR_REQUIRED) !== true) w.line(`<option value="">Select…</option>`);
        for (const v of enumValues(field)) w.line(`<option value=${str(v)}>${v}</option>`);
      }, "</select>");
      return;
    }
    if (kind === VIEW_SUBTYPE_TEXTAREA) {
      const rows = (view?.attr(VIEW_TEXTAREA_ATTR_ROWS) as number | undefined) ?? 4;
      w.line(`<textarea ${ariaLabel} className="metaobjects-field-input" rows={${rows}} ${register()} />`);
      return;
    }
    if (kind === VIEW_SUBTYPE_CHECKBOX) {
      w.line(`<input ${ariaLabel} type="checkbox" className="metaobjects-field-checkbox" ${register()} />`);
      return;
    }
    if (kind === VIEW_SUBTYPE_RADIO) {
      w.block(`<fieldset ${ariaLabel} className="metaobjects-field-radios">`, () => {
        for (const v of enumValues(field)) {
          w.line(`<label className="metaobjects-field-radio"><input type="radio" value=${str(v)} ${register()} /> ${v}</label>`);
        }
      }, "</fieldset>");
      return;
    }
    if (kind === VIEW_SUBTYPE_IMAGE) {
      const controller = w.use("Controller", "react-hook-form");
      const imageUpload = w.use("ImageUpload", "@metaobjectsdev/react/image-upload");
      w.block(`<${controller} name=${str(name)} control={form.control} render={({ field: f }) => (`, () => {
        w.line(`<${imageUpload} value={f.value as string | null} onChange={f.onChange} meta={`, imageMeta(view), "} />");
      }, ")} />");
      return;
    }
    w.line(`<input className="metaobjects-field-input" {...form.input.${name}}${rebind()}${htmlTypeOverride} ${ariaLabel} />`);
  };

  const writeControl = (): void => {
    const resolveDraw = w.use("resolveDraw", "@metaobjectsdev/runtime-web");
    const controller = w.use("Controller", "react-hook-form");
    const recordExpr = editable ? "props.defaultValues as Readonly<Record<string, unknown>> | undefined" : "undefined";
    w.block("{(() => {", () => {
      w.line(`const customRender = props.fields?.[${str(entry.key)}] ?? ${resolveDraw}(draw, ${str(drawKey)}, "form");`);
      w.block("if (customRender !== undefined) {", () => {
        w.block("return (", () => {
          w.block(`<${controller} name=${str(name)} control={form.control} render={({ field: f }) => (`, () => {
            w.line(`<>{customRender(f.value, { surface: "form", field: ${str(entry.key)}, view: ${str(drawKey)}, name: f.name, label: ${labelExpr}, readOnly: false, record: ${recordExpr}, onChange: f.onChange, onBlur: f.onBlur })}</>`);
          }, ")} />");
        }, ");");
      }, "}");
      w.block("return (", () => {
        writeDefaultControl();
      }, ");");
    }, "})()}");
  };

  if (ui !== undefined) {
    const errors = `form.formState.errors.${name}`;
    w.open(`<${ui}.Field`);
    w.line(`key=${str(entry.key)}`);
    w.line(`name=${str(entry.key)}`);
    w.line(`label={${labelExpr}}`);
    w.line(`htmlFor={${entityRef}.${name}.name}`);
    w.line(`error={${errors} !== undefined ? String(${errors}?.message ?? "") : undefined}`);
    w.reopen(">");
    writeControl();
    w.close(`</${ui}.Field>`);
    return;
  }
  w.block(`<div className="metaobjects-field" key=${str(entry.key)} data-entry=${str(entry.key)}>`, () => {
    w.line(`<label className="metaobjects-field-label" htmlFor={${entityRef}.${name}.name}>{${labelExpr}}</label>`);
    writeControl();
    w.block(`{form.formState.errors.${name} !== undefined && (`, () => {
      w.block(`<span className="metaobjects-field-error" role="alert">`, () => {
        w.line(`{String(form.formState.errors.${name}?.message ?? "")}`);
      }, "</span>");
    }, ")}");
  }, "</div>");
}

/**
 * Dispatch a visible scalar field to its control by declared view kind: an
 * explicit view.textarea/checkbox/radio/image child, or an enum defaulting to a
 * dropdown when it carries no explicit view. Everything else is a typed <input>
 * bound via `form.input.<field>`, which carries the field's aria-label.
 */
function writeFieldControl(w: TsWriter, field: MetaField, owner: MetaObject, entityRef: string, ui: string | undefined, editable: boolean, useDraw: boolean): void {
  const name = field.name;
  const isEdit = editable ? "props.defaultValues !== undefined" : "false";
  const registerCall = () => `{...form.register(${str(name)}${submitsNumber(field) ? `, ${numberOptions(w, isEdit)}` : ""})}`;
  const register = () => registerCall();
  const ariaLabel = `aria-label={${entityRef}.${name}.label}`;
  // #356 + ADR-0039: the view declared for the FORM, resolving through extends.
  const view = viewForContext(field, VIEW_CONTEXT_FORM, owner);
  const kind = viewKindFor(field, view);
  // `form.input` already submits a number for a currency field or a number view; another view on a
  // numeric field (view.text, say) has to ask for it.
  const bound = !submitsNumber(field) || formInputSubmitsNumber(field, owner);
  const rebind = () => bound ? "" : ` ${registerCall()}`;
  const writeDefaultControl = (): void => {
    // An app-owned view with no `draw` entry on the form surface falls back to text,
    // converting booleans, numbers, and scalar arrays on submit so validation still passes.
    if (view !== undefined && isAppOwnedView(view.subType)) {
      const fallbackOpts = appViewTextFallbackOptions(w, field, isEdit);
      const appRebind = fallbackOpts !== undefined
        ? ` {...form.register(${str(name)}, ${fallbackOpts})}`
        : "";
      if (ui !== undefined) {
        w.line(`<${ui}.TextInput {...form.input.${name}}${appRebind} />`);
      } else {
        w.line(`<input className="metaobjects-field-input" {...form.input.${name}}${appRebind} />`);
      }
      return;
    }
    // An array of amounts is not one amount: it keeps the control other array scalars get.
    if (field.subType === FIELD_SUBTYPE_CURRENCY && !field.resolvedIsArray()) {
      writeCurrencyControl(w, field, view, ui, isEdit);
      return;
    }
    if (ui !== undefined && kind !== VIEW_SUBTYPE_IMAGE) {
      writeCatalogControl(w, field, kind, view, ui, register, ariaLabel, name, rebind);
      return;
    }
    if (kind === VIEW_SUBTYPE_DROPDOWN) {
      w.block(`<select ${ariaLabel} className="metaobjects-field-input" ${register()}>`, () => {
        if (field.attr(FIELD_ATTR_REQUIRED) !== true) w.line(`<option value="">Select…</option>`);
        for (const v of enumValues(field)) w.line(`<option value=${str(v)}>${v}</option>`);
      }, "</select>");
      return;
    }
    if (kind === VIEW_SUBTYPE_TEXTAREA) {
      const rows = (view?.attr(VIEW_TEXTAREA_ATTR_ROWS) as number | undefined) ?? 4;
      w.line(`<textarea ${ariaLabel} className="metaobjects-field-input" rows={${rows}} ${register()} />`);
      return;
    }
    if (kind === VIEW_SUBTYPE_CHECKBOX) {
      w.line(`<input ${ariaLabel} type="checkbox" className="metaobjects-field-checkbox" ${register()} />`);
      return;
    }
    if (kind === VIEW_SUBTYPE_RADIO) {
      w.block(`<fieldset ${ariaLabel} className="metaobjects-field-radios">`, () => {
        for (const v of enumValues(field)) {
          w.line(`<label className="metaobjects-field-radio"><input type="radio" value=${str(v)} ${register()} /> ${v}</label>`);
        }
      }, "</fieldset>");
      return;
    }
    if (kind === VIEW_SUBTYPE_IMAGE) {
      // A native <input> can't drive a file-upload control's value/onChange contract, so an
      // image field is wrapped in react-hook-form's <Controller>.
      const controller = w.use("Controller", "react-hook-form");
      const imageUpload = w.use("ImageUpload", "@metaobjectsdev/react/image-upload");
      w.block(`<${controller} name=${str(name)} control={form.control} render={({ field: f }) => (`, () => {
        w.line(`<${imageUpload} value={f.value as string | null} onChange={f.onChange} meta={`, imageMeta(view), "} />");
      }, ")} />");
      return;
    }
    w.line(`<input className="metaobjects-field-input" {...form.input.${name}}${rebind()} />`);
  };
  // Enum member symbols are validated to /^[A-Za-z_][A-Za-z0-9_]*$/, so raw
  // interpolation into JSX attribute/text positions is safe (no escaping).
  writeLabelAndError(w, entityRef, name, () => {
    if (!useDraw) {
      writeDefaultControl();
      return;
    }
    const resolveDraw = w.use("resolveDraw", "@metaobjectsdev/runtime-web");
    const controller = w.use("Controller", "react-hook-form");
    const drawKey = formDrawKey(field, view);
    const recordExpr = editable ? "props.defaultValues as Readonly<Record<string, unknown>> | undefined" : "undefined";
    w.block("{(() => {", () => {
      w.line(`const customDraw = ${resolveDraw}(draw, ${str(drawKey)}, "form");`);
      w.block("if (customDraw !== undefined) {", () => {
        w.block(`return (`, () => {
          w.block(`<${controller} name=${str(name)} control={form.control} render={({ field: f }) => (`, () => {
            w.line(`<>{customDraw(f.value, { surface: "form", field: ${str(name)}, view: ${str(drawKey)}, name: f.name, label: ${entityRef}.${name}.label, readOnly: false, record: ${recordExpr}, onChange: f.onChange, onBlur: f.onBlur })}</>`);
          }, ")} />");
        }, ");");
      }, "}");
      w.block("return (", () => {
        writeDefaultControl();
      }, ");");
    }, "})()}");
  }, ui);
}

/**
 * A currency field: `<CurrencyInput>` holds integer minor units, which is what the schema takes.
 * It is a controlled input, so react-hook-form binds it through `<Controller>`, as it binds an
 * image. Catalog v0 has no currency control, so a mapped form keeps it inside the map's `Field`.
 */
function writeCurrencyControl(w: TsWriter, field: MetaField, view: MetaView | undefined, ui: string | undefined, isEdit: string, guided = false): void {
  const controller = w.use("Controller", "react-hook-form");
  const currencyInput = w.use("CurrencyInput", "@metaobjectsdev/react");
  // ADR-0039: resolving — @currency and the view may be inherited via extends.
  const code = field.attr(FIELD_ATTR_CURRENCY);
  const locale = view?.subType === VIEW_SUBTYPE_CURRENCY ? view.attr(VIEW_CURRENCY_ATTR_LOCALE) : undefined;
  const attrs = [
    guided ? controlSpread(true, str(field.name)).trim() : "id={f.name}",
    "name={f.name}",
    "value={f.value as number | null | undefined}",
    "onChange={f.onChange}",
    `onClear={() => f.onChange(${isEdit === "false" ? "undefined" : `${isEdit} ? null : undefined`})}`,
  ];
  if (typeof code === "string") attrs.push(`currency=${str(code)}`);
  if (typeof locale === "string") attrs.push(`locale=${str(locale)}`);
  // A @default or @dbDefault fills a blank on create, so the browser must not refuse the blank first.
  if (field.attr(FIELD_ATTR_REQUIRED) === true) {
    if (!hasStartingValue(field)) attrs.push("required");
    else if (isEdit !== "false") attrs.push(`required={${isEdit}}`);
  }
  if (ui === undefined) attrs.push(`className="metaobjects-field-input"`);
  w.block(`<${controller} name=${str(field.name)} control={form.control} render={({ field: f }) => (`, () => {
    w.open(`<${currencyInput}`);
    for (const a of attrs) w.line(a);
    w.close("/>");
  }, ")} />");
}

/** The `options` prop of a catalog Select or RadioGroup: one `{ value, label }` per enum member. */
function optionsProp(field: MetaField): string {
  return `{[${enumValues(field).map((v) => `{ value: ${str(v)}, label: ${str(v)} }`).join(", ")}]}`;
}

/**
 * A top-level field's control asked of the component map: the same dispatch as the plain
 * markup, one catalog control per view kind, and a boolean with no view is a `Checkbox`. An
 * image field keeps its `<ImageUpload>` (catalog v0 has no file control), inside the map's
 * `Field` shell.
 */
function writeCatalogControl(
  w: TsWriter,
  field: MetaField,
  kind: string | null,
  view: MetaView | undefined,
  ui: string,
  register: () => string,
  ariaLabel: string,
  name: string,
  rebind: () => string,
): void {
  if (kind === VIEW_SUBTYPE_DROPDOWN) {
    const placeholder = field.attr(FIELD_ATTR_REQUIRED) !== true ? ` placeholder="Select…"` : "";
    w.line(`<${ui}.Select ${register()} ${ariaLabel} options=${optionsProp(field)}${placeholder} />`);
    return;
  }
  if (kind === VIEW_SUBTYPE_TEXTAREA) {
    const rows = (view?.attr(VIEW_TEXTAREA_ATTR_ROWS) as number | undefined) ?? 4;
    w.line(`<${ui}.TextArea ${register()} ${ariaLabel} rows={${rows}} />`);
    return;
  }
  if (kind === VIEW_SUBTYPE_CHECKBOX || (kind === null && field.subType === FIELD_SUBTYPE_BOOLEAN)) {
    w.line(`<${ui}.Checkbox ${register()} ${ariaLabel} />`);
    return;
  }
  if (kind === VIEW_SUBTYPE_RADIO) {
    w.line(`<${ui}.RadioGroup ${register()} ${ariaLabel} options=${optionsProp(field)} />`);
    return;
  }
  w.line(`<${ui}.TextInput {...form.input.${name}}${rebind()} />`);
}

/**
 * The `meta` object an image field's <ImageUpload> receives. ImageMeta declares every field
 * optional (not `| undefined`), so under exactOptionalPropertyTypes an explicit
 * `key: undefined` is a TS2375 error in a consumer's tsconfig: a member is written ONLY for an
 * attr that is actually present.
 */
function imageMeta(view: MetaView | undefined): Props {
  const meta = props();
  const num = (attrName: string, key: string): void => {
    const v = view?.attr(attrName);
    if (typeof v === "number") meta.set(key, String(v));
  };
  num(VIEW_IMAGE_ATTR_ASPECT_RATIO, "aspectRatio");
  num(VIEW_IMAGE_ATTR_MAX_EDGE, "maxEdge");
  const store = view?.attr(VIEW_IMAGE_ATTR_STORE);
  if (typeof store === "string") meta.set("store", str(store));
  const accept = view?.attr(VIEW_IMAGE_ATTR_ACCEPT);
  if (Array.isArray(accept)) meta.set("accept", arr(accept.map((a) => str(String(a)))));
  num(VIEW_IMAGE_ATTR_MAX_BYTES, "maxBytes");
  return meta;
}

// ---------------------------------------------------------------------------
// Whole forms (build 12): sections, joined record sections (§5.6 B), dependent
// fields (`presentIff` / `requiredWhen`), related-record picker (`choice`),
// defaults + `form.draft` + `form.warnUnsaved`, operation input forms,
// `fields`/`sections`/`onDone` + headless `use<Entity>Form()`, `If-Match` lock
// + 409 conflict, server field issues + `words` refusals.
// ---------------------------------------------------------------------------

function wholeEntryDefaultLabel(
  entry: WholeFormFieldEntry,
  entityRef: string,
  picker: ReferencePickerSpec | undefined,
): string {
  const viewTitle = entry.view?.attr("title");
  if (typeof viewTitle === "string" && viewTitle.length > 0) return str(viewTitle);
  const fieldTitle = entry.field.attr("title");
  if (typeof fieldTitle === "string" && fieldTitle.length > 0) return str(fieldTitle);
  if (picker !== undefined) return str(picker.targetLabel);
  if (entry.fromGroup) {
    return `${entityRef}.$groups.${entry.groupName}.entries[${str(entry.key)}].label`;
  }
  return `${entityRef}.${entry.field.name}.label`;
}

function writeWholeViewValidatedSchema(
  w: TsWriter,
  constName: string,
  baseSchema: string,
  checks: readonly WholeFormViewCheck[],
  guided: boolean,
): void {
  const mapped: ViewValidatorCheck[] = checks.map((c) => {
    switch (c.kind) {
      case "required":
        return { kind: "required", fieldName: c.fieldName, nonEmptyString: Boolean(c.nonEmptyString), message: c.message };
      case "minLength":
        return { kind: "minLength", fieldName: c.fieldName, value: c.value ?? 0, message: c.message };
      case "maxLength":
        return { kind: "maxLength", fieldName: c.fieldName, value: c.value ?? 0, message: c.message };
      case "regex":
        return { kind: "regex", fieldName: c.fieldName, pattern: c.pattern ?? "", message: c.message };
      case "numMin":
        return { kind: "numMin", fieldName: c.fieldName, value: c.value ?? 0, message: c.message };
      case "numMax":
        return { kind: "numMax", fieldName: c.fieldName, value: c.value ?? 0, message: c.message };
      case "arrMin":
        return { kind: "arrMin", fieldName: c.fieldName, value: c.value ?? 0, message: c.message };
      case "arrMax":
        return { kind: "arrMax", fieldName: c.fieldName, value: c.value ?? 0, message: c.message };
    }
  });
  writeViewValidatedSchema(w, constName, baseSchema, mapped, guided);
}

/** The message slot of each check a view declares. */
const VIEW_CHECK_SLOT: Readonly<Record<ViewValidatorCheck["kind"], string>> = {
  required: "required",
  minLength: "tooShort",
  maxLength: "tooLong",
  regex: "wrongFormat",
  numMin: "tooSmall",
  numMax: "tooBig",
  arrMin: "tooFew",
  arrMax: "tooMany",
};

/** In a guided form, what a control takes so its label, message and test id reach it. `nameExpr` is source text. */
function controlSpread(guided: boolean, nameExpr: string): string {
  return guided ? ` {...wf.control(${nameExpr})}` : "";
}

/** The same for a value the app draws itself: a member of the context it is given. */
function drawControlArg(guided: boolean, nameExpr: string): string {
  return guided ? `, control: wf.control(${nameExpr})` : "";
}

/** A tick is always answered, so it is never marked optional. */
function neverMarkedOptional(field: MetaField): boolean {
  return field.subType === FIELD_SUBTYPE_BOOLEAN && !field.resolvedIsArray();
}

/** A guided field's label in plain markup. */
function writeGuidedLabel(w: TsWriter, fieldPropsExpr: string, label: string, requiredExpr: string): void {
  w.block(`<label className="metaobjects-field-label" htmlFor={${fieldPropsExpr}.htmlFor}>`, () => {
    w.line(label);
    if (requiredExpr !== "false") w.line(`{${requiredExpr} && <span className="metaobjects-field-required" aria-hidden="true"> *</span>}`);
    w.line(`{${fieldPropsExpr}.optional !== undefined && <span className="metaobjects-field-optional"> {${fieldPropsExpr}.optional}</span>}`);
  }, "</label>");
}

/** A guided field's message in plain markup. */
function writeGuidedMessage(w: TsWriter, fieldPropsExpr: string): void {
  w.block(`{${fieldPropsExpr}.error !== undefined && (`, () => {
    w.line(`<span className="metaobjects-field-error" role="alert" id={${fieldPropsExpr}.errorId}>{${fieldPropsExpr}.error}</span>`);
  }, ")}");
}

interface PathField {
  readonly field: MetaField;
  readonly view: MetaView | undefined;
}

/** Every field below the shown ones, by its path without list positions (`lines.qty`). */
function walkNestedFields(
  fields: readonly PathField[],
  ctx: RenderContext,
  visit: (path: string, nested: PathField) => void,
  prefix = "",
  visited: ReadonlySet<string> = new Set(),
): void {
  for (const nested of fields) {
    const path = `${prefix}${nested.field.name}`;
    visit(path, nested);
    const vo = resolveValueObject(nested.field, ctx);
    if (vo === undefined || visited.has(vo.fqn()) || visited.size >= MAX_VO_DEPTH) continue;
    const children = vo.fields().map((field) => ({ field, view: viewForContext(field, VIEW_CONTEXT_FORM, vo) }));
    walkNestedFields(children, ctx, visit, `${path}.`, new Set([...visited, vo.fqn()]));
  }
}

function nestedFieldLabels(fields: readonly PathField[], ctx: RenderContext): Record<string, string> {
  const out: Record<string, string> = {};
  walkNestedFields(fields, ctx, (path, { field }) => {
    if (path.includes(".")) out[path] = humanize(field.name);
  });
  return out;
}

/** How the limits of the money fields are written. */
function moneyFormats(fields: readonly PathField[], ctx: RenderContext): Record<string, { currency: string; locale: string }> {
  const out: Record<string, { currency: string; locale: string }> = {};
  walkNestedFields(fields, ctx, (path, { field, view }) => {
    const money = currencyMetaForEntry(field, view);
    if (money !== null) out[path] = money;
  });
  return out;
}

/** One message above a whole form's fields; `when`, `message`, `onClick` and `label` are source text. */
interface FormNotice {
  readonly name: string;
  readonly when: string;
  readonly tone: "info" | "success" | "warning" | "error";
  readonly message: string;
  readonly action?: { readonly when?: string; readonly onClick: string; readonly label: string };
}

/** Write one notice: the map's `Notice` part (`NoticePart` in the generated form), or plain markup. */
function writeFormNotice(w: TsWriter, notice: FormNotice, ui: string | undefined): void {
  const { action, tone } = notice;
  w.block(`{${notice.when} && (`, () => {
    if (ui !== undefined) {
      if (action === undefined) {
        w.line(`<NoticePart tone="${tone}" message={${notice.message}} />`);
        return;
      }
      const button = `<${ui}.Button type="button" onClick={() => ${action.onClick}}>{${action.label}}</${ui}.Button>`;
      w.open(`<NoticePart tone="${tone}" message={${notice.message}}`);
      w.line(`action={${action.when === undefined ? button : `(${action.when}) ? (${button}) : undefined`}}`);
      w.close("/>");
      return;
    }
    const role = tone === "info" || tone === "success" ? "status" : "alert";
    w.block(`<div className="metaobjects-notice metaobjects-notice-${tone}" role="${role}" data-notice="${notice.name}">`, () => {
      w.line(`<p className="metaobjects-notice-message">{${notice.message}}</p>`);
      if (action === undefined) return;
      const writeButton = (): void => {
        w.line(`<button type="button" className="metaobjects-button metaobjects-button-secondary" onClick={() => ${action.onClick}}>{${action.label}}</button>`);
      };
      if (action.when === undefined) writeButton();
      else w.block(`{(${action.when}) && (`, writeButton, ")}");
    }, "</div>");
  }, ")}");
}

function writeWholeFormFile(
  w: TsWriter,
  entity: MetaObject,
  ctx: RenderContext,
  opts: FormFileRenderOpts,
): void {
  const isOpInput = opts.operationInput ?? isOperationInputObject(entity, ctx.loadedRoot);
  const opUpdate = isOpInput && isOperationUpdateInputObject(entity, ctx.loadedRoot);
  const guided = opts.guided ?? opts.componentMap !== undefined;
  const entityName = isOpInput ? ctx.valueObjectEmittedName(entity) : entity.name;
  const entityFileSpec = entityModuleSpecifier(
    ctx.selfTarget,
    ctx.entityModuleTarget,
    effectivePackage(entity),
    entityName,
    ctx.extStyle,
  );
  const tphPin = tphDiscriminatorPin(entity);
  const pkFields = isOpInput ? [] : getPkFields(entity);
  const compositePk = pkFields.length > 1;
  const editable = isOpInput || (!isAppendOnlyObject(entity) && !compositePk);
  const defaultVis = visibleFields(entity, tphPin?.fieldName);

  const createLayout = resolveWholeFormLayout(entity, "create", tphPin?.fieldName, defaultVis);
  const updateLayout = editable
    ? resolveWholeFormLayout(entity, "update", tphPin?.fieldName, defaultVis)
    : [];

  const createEntries = flattenLayoutFields(createLayout);
  const updateEntries = flattenLayoutFields(updateLayout);
  const createViewChecks = collectWholeViewValidatorChecks(createEntries);
  const updateViewChecks = editable ? collectWholeViewValidatorChecks(updateEntries) : [];
  const joinedSections = !isOpInput && editable ? collectJoinedSections(updateLayout) : [];
  const dependentRules = extractDependentFieldRules(entity);
  const presentIffFields = new Set(
    dependentRules.filter((r) => r.kind === "presentIff").map((r) => r.field),
  );
  const referencePickers = extractReferencePickers(entity, ctx.loadedRoot);
  const modelDefaults = extractModelDefaults(entity);
  const lockField = isOpInput ? undefined : findLockField(entity);
  const pkField = isOpInput || compositePk ? undefined : pkFields[0];
  const entityPath = isOpInput ? undefined : restPath(entity);
  const recordKeyField = !isOpInput && editable ? pkField : undefined;

  const omitTph = (schema: string) => tphPin !== undefined
    ? `${schema}.omit({ ${tphPin.fieldName}: true })`
    : schema;
  const refinedTph = tphPin !== undefined && hasInsertRefinements(entity);
  const shown = new Set(createEntries.filter((e) => e.mode === "input").map((e) => e.field.name));
  if (tphPin !== undefined) shown.add(tphPin.fieldName);
  // A state its actions move stays out of what a create sends, also when it has a default.
  const moved = new Set(flatSurfaceFields(entity).filter((f) => isMovedByActions(f, "create", entity)).map((f) => f.name));
  const notShown = insertSchemaFields(entity)
    .filter((f) => !shown.has(f.name) && (!f.optional || moved.has(f.name)))
    .map((f) => f.name);
  const toAdd = notShown.filter((name) => !moved.has(name));
  const shownRules = crossFieldRefinement(entity, shown);
  const ownCreateSchema = hasInsertRefinements(entity)
    && (notShown.length > 0 || shownRules.rules.length < crossFieldRefinement(entity).rules.length);
  const fromBody = refinedTph && !ownCreateSchema;
  const omitted = [...(tphPin !== undefined && !fromBody ? [tphPin.fieldName] : []), ...notShown];

  const entityRef = w.use(entityName, entityFileSpec);
  const insertSchemaName = w.use(
    fromBody ? `${entityName}InsertBodySchema` : `${entityName}InsertSchema`,
    entityFileSpec,
  );
  const importedRowType = w.useType(entityName, entityFileSpec, `${entityName}Row`);

  const baseInsertSchema = ownCreateSchema
    ? CREATE_SCHEMA
    : omitted.length === 0
      ? insertSchemaName
      : `${insertSchemaName}${omitCall(omitted)}`;
  const insertSchema = createViewChecks.length > 0 ? CREATE_VIEW_SCHEMA : baseInsertSchema;

  // Operation input value objects carry no `<Name>UpdateSchema`, so edit mode checks the insert
  // schema with `.nullable()` on each field that is not required.
  const requiredNames = new Set(flatSurfaceFields(entity).filter(isRequired).map((f) => f.name));
  const opNullFields = isOpInput
    ? insertSchemaFields(entity)
        .map((f) => f.name)
        .filter((name) => !omitted.includes(name) && !requiredNames.has(name))
    : [];
  const OP_UPDATE_SCHEMA = "UPDATE_BASE_SCHEMA";
  const opUpdateSchemaBase = opNullFields.length > 0 ? OP_UPDATE_SCHEMA : baseInsertSchema;

  const updateSchemaRef = !isOpInput && editable ? w.use(`${entityName}UpdateSchema`, entityFileSpec) : "";
  const updateSchemaFieldSet = !isOpInput && editable
    ? new Set(updateSchemaFields(entity).map((f) => f.name))
    : undefined;
  const hasUpdateGroup = entity.group(GROUP_NAME_UPDATE) !== undefined;
  const updatePickNames = !isOpInput && editable && hasUpdateGroup && updateSchemaFieldSet !== undefined
    ? [...new Set(updateEntries.filter((e) => e.mode === "input").map((e) => e.field.name))]
        .filter((name) => updateSchemaFieldSet.has(name))
    : undefined;
  const baseUpdateSchema = isOpInput
    ? opUpdateSchemaBase
    : editable
      ? updatePickNames !== undefined
        ? `${omitTph(updateSchemaRef)}${pickCall(updatePickNames)}`
        : omitTph(updateSchemaRef)
      : "";
  const updateSchema = editable
    ? updateViewChecks.length > 0
      ? UPDATE_VIEW_SCHEMA
      : baseUpdateSchema
    : "";

  const createEditableFields = [...new Set(createEntries.filter((e) => e.mode === "input").map((e) => e.field.name))];
  const updateEditableFields = [...new Set(updateEntries.filter((e) => e.mode === "input").map((e) => e.field.name))];
  const createBlankFields = blankableOptionalGroupEntries(createEntries, "create");
  const updateBlankFields = editable ? blankableOptionalGroupEntries(updateEntries, "update") : [];
  const createOptBooleans = createOptionalBooleanFields(
    createEntries.filter((e) => e.mode === "input").map((e) => e.field),
    modelDefaults,
  );

  w.header(
    `// ${GENERATED_HEADER} — ${GENERATED_EDIT_NOTE}`,
    `// Source metadata: ${entityName} (${entity.fqn()})`,
    sidecarComment(`${entityName}.extra.tsx`),
    ...(compositePk
      ? [`// Composite primary key (${pkFields.join(", ")}): single-id edit is omitted; create stays generated.`]
      : []),
  );

  if (ownCreateSchema) writeCreateSchema(w, insertSchemaName, omitted, shownRules);
  if (opNullFields.length > 0) {
    const refined = hasInsertRefinements(entity);
    const object = refined ? "insertObject" : baseInsertSchema;
    w.blank();
    if (refined) {
      const unrefined = writeUnrefinedObject(w, "refinedUpdate", insertSchemaName);
      w.line(`const ${object} = ${unrefined} as ${w.use("z", "zod")}.ZodObject<any>;`);
    }
    const omit = refined && omitted.length > 0 ? omitCall(omitted) : "";
    w.open(`const ${OP_UPDATE_SCHEMA} = ${object}${omit}.extend({`);
    for (const name of opNullFields) {
      w.line(`${name}: ${object}.shape.${name}.nullable(),`);
    }
    if (refined && shownRules.rules.length > 0) {
      w.reopen("}).superRefine((row: Record<string, any>, ctx) => {");
      writeRefinementBody(w, shownRules);
    }
    w.close("});");
  }
  if (createViewChecks.length > 0) writeWholeViewValidatedSchema(w, CREATE_VIEW_SCHEMA, baseInsertSchema, createViewChecks, guided);
  if (editable && updateViewChecks.length > 0) writeWholeViewValidatedSchema(w, UPDATE_VIEW_SCHEMA, baseUpdateSchema, updateViewChecks, guided);

  // Per joined-section update schemas (picked to the target group's editable fields + view checks).
  // An append-only record is only shown, so its section has none.
  const joinedSchemaConstNames: (string | undefined)[] = [];
  for (let i = 0; i < joinedSections.length; i += 1) {
    const sec = joinedSections[i]!;
    if (!sec.editable) {
      joinedSchemaConstNames.push(undefined);
      continue;
    }
    const targetSpec = entityModuleSpecifier(
      ctx.selfTarget,
      ctx.entityModuleTarget,
      effectivePackage(sec.target),
      sec.target.name,
      ctx.extStyle,
    );
    const targetUpdateSchema = w.use(`${sec.target.name}UpdateSchema`, targetSpec);
    const targetUpdateFieldSet = new Set(updateSchemaFields(sec.target).map((f) => f.name));
    const picked = sec.editableFields.filter((f) => targetUpdateFieldSet.has(f));
    const baseJoined = picked.length > 0 ? `${targetUpdateSchema}${pickCall(picked)}` : targetUpdateSchema;
    const constName = `JOINED_${i}_SCHEMA`;
    joinedSchemaConstNames.push(constName);
    if (sec.viewChecks.length > 0) {
      writeWholeViewValidatedSchema(w, constName, baseJoined, sec.viewChecks, guided);
    } else {
      w.blank();
      w.line(`const ${constName} = ${baseJoined};`);
    }
  }

  const ui = opts.componentMap === undefined
    ? undefined
    : w.use("components", relativeModuleSpecifier(ctx.outputLayout, effectivePackage(entity), opts.componentMap, ctx.extStyle), "ui");
  const appScreens = typeof opts.screens === "string"
    ? w.use("screens", relativeModuleSpecifier(ctx.outputLayout, effectivePackage(entity), opts.screens, ctx.extStyle), "appScreens")
    : undefined;

  // Build field labels map for dependent-field required messages.
  const fieldLabelsMap: Record<string, string> = {};
  for (const e of [...createEntries, ...updateEntries]) {
    if (fieldLabelsMap[e.field.name] !== undefined) continue;
    const picker = referencePickers.get(e.field.name);
    const viewTitle = e.view?.attr("title");
    const fieldTitle = e.field.attr("title");
    fieldLabelsMap[e.field.name] = typeof viewTitle === "string" && viewTitle.length > 0
      ? viewTitle
      : typeof fieldTitle === "string" && fieldTitle.length > 0
        ? fieldTitle
        : picker !== undefined
          ? picker.targetLabel
          : labelForEntry(e.field, e.view);
  }

  const nestedFields = [...createEntries, ...updateEntries].map((e) => ({ field: e.field, view: e.view }));
  if (guided) Object.assign(fieldLabelsMap, nestedFieldLabels(nestedFields, ctx));

  // Emit static whole-form config object.
  const wholeFormConfigType = w.useType("WholeFormConfig", "@metaobjectsdev/react");
  w.blank();
  w.block(`const WHOLE_FORM_CONFIG: ${wholeFormConfigType} = {`, () => {
    w.line(`entityName: ${str(entityName)},`);
    if (entityPath !== undefined) w.line(`entityPath: ${str(entityPath)},`);
    const names = isOpInput ? undefined : localJsonNames(w, entity, JSON_NAMES_TYPE);
    if (names !== undefined) w.line(`jsonNames: ${names},`);
    if (pkField !== undefined) w.line(`pkField: ${str(pkField)},`);
    if (lockField !== undefined) w.line(`lockField: ${str(lockField)},`);
    w.line(`editable: ${editable ? "true" : "false"},`);
    if (isOpInput) w.line("operationInput: true,");
    if (opUpdate) w.line("operationUpdate: true,");
    if (Object.keys(modelDefaults).length > 0) {
      w.line(`modelDefaults: ${JSON.stringify(modelDefaults)},`);
    }
    if (dependentRules.length > 0) {
      w.line(`dependentRules: ${JSON.stringify(dependentRules)},`);
    }
    w.line(`createEditableFields: ${JSON.stringify(createEditableFields)},`);
    w.line(`updateEditableFields: ${JSON.stringify(updateEditableFields)},`);
    w.line(`createBlankFields: ${JSON.stringify(createBlankFields)},`);
    w.line(`updateBlankFields: ${JSON.stringify(updateBlankFields)},`);
    if (createOptBooleans.length > 0) {
      w.line(`createOptionalBooleans: ${JSON.stringify(createOptBooleans)},`);
    }
    w.line(`fieldLabels: ${JSON.stringify(fieldLabelsMap)},`);
    if (guided) {
      const money = moneyFormats(nestedFields, ctx);
      if (Object.keys(money).length > 0) w.line(`money: ${JSON.stringify(money)},`);
      w.line("guided: true,");
    }
    if (joinedSections.length > 0) {
      w.block("joinedSections: [", () => {
        for (let i = 0; i < joinedSections.length; i += 1) {
          const sec = joinedSections[i]!;
          const secLabels: Record<string, string> = {};
          for (const je of sec.entries) secLabels[je.field.name] = labelForEntry(je.field, je.view);
          w.block("{", () => {
            w.line(`key: ${str(sec.key)},`);
            w.line(`relationship: ${str(sec.relationshipName)},`);
            w.line(`fkField: ${str(sec.fkField)},`);
            w.line(`targetEntity: ${str(sec.target.name)},`);
            w.line(`targetPath: ${str(sec.targetPath)},`);
            const targetNames = localJsonNames(w, sec.target, JSON_NAMES_TYPE);
            if (targetNames !== undefined) w.line(`targetJsonNames: ${targetNames},`);
            w.line(`targetPkField: ${str(sec.targetPkField)},`);
            w.line(`targetChoiceFields: ${JSON.stringify(sec.targetChoiceFields)},`);
            if (sec.targetLockField !== undefined) w.line(`targetLockField: ${str(sec.targetLockField)},`);
            w.line(`targetUpdatePermission: ${str(sec.targetUpdatePermission)},`);
            w.line(`title: ${str(sec.title)},`);
            w.line(`editableFields: ${JSON.stringify(sec.editableFields)},`);
            w.line(`blankFields: ${JSON.stringify(sec.blankFields)},`);
            const schemaConst = joinedSchemaConstNames[i];
            if (schemaConst !== undefined) w.line(`updateSchema: ${schemaConst},`);
            w.line(`fieldLabels: ${JSON.stringify(secLabels)},`);
            const secMoney = guided ? moneyFormats(sec.entries, ctx) : {};
            if (Object.keys(secMoney).length > 0) w.line(`money: ${JSON.stringify(secMoney)},`);
            if (sec.dependentRules.length > 0) w.line(`dependentRules: ${JSON.stringify(sec.dependentRules)},`);
          }, "},");
        }
      }, "],");
    }
  }, "};");

  // Entry keys and section keys (strictly typed hooks).
  const entryKeys = [
    ...new Set([
      ...createEntries.map((e) => e.key),
      ...updateEntries.map((e) => e.key),
      ...joinedSections.flatMap((s) => s.entries.map((je) => `${s.key}.${je.key}`)),
    ]),
  ];
  const sectionKeys = [
    ...new Set([
      ...collectLayoutSectionKeys(createLayout),
      ...collectLayoutSectionKeys(updateLayout),
    ]),
  ];

  w.blank();
  w.line(`export type ${entityName}FormEntryKey = ${entryKeys.length === 0 ? "never" : entryKeys.map(str).join(" | ")};`);
  w.line(`export type ${entityName}FormSectionKey = ${sectionKeys.length === 0 ? "never" : sectionKeys.map(str).join(" | ")};`);

  const wholeFormOptionsType = w.useType("WholeFormOptions", "@metaobjectsdev/react");
  const wholeEntityFormResultType = w.useType("WholeEntityFormResult", "@metaobjectsdev/react");
  const formSectionRendererType = w.useType("FormSectionRenderer", "@metaobjectsdev/react");
  const drawRendererType = w.useType("DrawRenderer", "@metaobjectsdev/runtime-web");
  const reactNodeType = w.useType("ReactNode", "react");
  const reactElementType = w.useType("ReactElement", "react");

  w.blank();
  const rowType = isOpInput ? `${entityName}FormValues` : importedRowType;
  if (isOpInput) {
    w.line(`export type ${rowType} = { [K in keyof ${importedRowType}]: undefined extends ${importedRowType}[K] ? ${importedRowType}[K] | null : ${importedRowType}[K] };`);
    w.blank();
  }
  const formOptionsType = compositePk
    ? `Omit<${wholeFormOptionsType}<${rowType}>, "mode" | "id" | "defaultValues">`
    : `${wholeFormOptionsType}<${rowType}>`;
  w.block(`export interface ${entityName}FormProps extends ${formOptionsType} {`, () => {
    w.line(`fields?: Partial<Record<${entityName}FormEntryKey, ${drawRendererType}<any, ${reactNodeType}>>> | undefined;`);
    w.line(`sections?: Partial<Record<${entityName}FormSectionKey, ${formSectionRendererType}<Partial<${rowType}>>>> | undefined;`);
    if (isOpInput) {
      w.line(`onSubmit: ${w.useType("SubmitHandler", "react-hook-form")}<Partial<${rowType}>>;`);
    }
  });

  // Headless data hook (`use<Entity>Form`) that draws nothing.
  const useWholeEntityFormFn = w.use("useWholeEntityForm", "@metaobjectsdev/react");
  w.blank();
  w.doc(
    `Headless form data hook for ${entityName}: owns defaults, drafts, unsaved-change`,
    "warnings, dependent fields, joined-record sections, `If-Match` concurrency locks,",
    "and server validation issue mapping without drawing any markup.",
    ...(recordKeyField === undefined ? [] : [
      "",
      "Its state belongs to one record: key the component that calls it by the record id.",
    ]),
  );
  w.block(
    `export function use${entityName}Form(props: ${entityName}FormProps${isOpInput ? "" : " = {}"}): ${wholeEntityFormResultType}<Partial<${rowType}>, typeof ${entityRef}> {`,
    () => {
      const updateSchemaArg = editable ? updateSchema : "undefined";
      const screensArg = appScreens !== undefined ? `, ${appScreens}` : "";
      w.line(
        `return ${useWholeEntityFormFn}<typeof ${entityRef}, ${rowType}>(${entityRef}, ${insertSchema}, ${updateSchemaArg}, WHOLE_FORM_CONFIG, props${screensArg});`,
      );
    },
  );

  // Collect useFieldArray hooks needed for nested value objects across both layouts.
  const hooks: FieldArrayHook[] = [];
  const seenHookVars = new Set<string>();
  const registerHooks = (list: readonly FieldArrayHook[]): void => {
    for (const h of list) {
      if (seenHookVars.has(h.hookVar)) continue;
      seenHookVars.add(h.hookVar);
      hooks.push(h);
    }
  };

  const buildLayoutWriters = (nodes: readonly FormLayoutNode[]): Array<(fw: TsWriter) => void> => {
    const out: Array<(fw: TsWriter) => void> = [];
    for (const node of nodes) {
      if (node.kind === "field") {
        const entry = node.entry;
        const wrapVisible = (inner: (fw: TsWriter) => void): ((fw: TsWriter) => void) => {
          const name = str(entry.field.name);
          const shownWhen = [
            // What the caller already knows (the row's key, the selected keys) is not asked for.
            ...(isOpInput ? [`props.given?.[${name}] === undefined`] : []),
            ...(presentIffFields.has(entry.field.name) ? [`wf.isVisible(${name})`] : []),
          ];
          if (shownWhen.length === 0) return inner;
          return (fw: TsWriter) => {
            fw.block(`{${shownWhen.join(" && ")} && (`, () => {
              if (resolveValueObject(entry.field, ctx) === undefined) inner(fw);
              // A nested object writes a braced expression, which needs an element around it here.
              else fw.block("<>", () => inner(fw), "</>");
            }, ")}");
          };
        };
        if (entry.mode === "readOnly") {
          out.push(wrapVisible((fw) => writeWholeReadOnlyEntry(fw, entry, entityName, entityRef, ui, referencePickers.get(entry.field.name))));
          continue;
        }
        if (resolveValueObject(entry.field, ctx) !== undefined) {
          const groupEntry: FormGroupEntry = {
            key: entry.key,
            field: entry.field,
            view: entry.view,
            mode: entry.mode,
            duplicateOfInput: entry.duplicateOfInput,
            fromGroup: entry.fromGroup,
            groupName: entry.groupName,
          };
          const nested = renderNestedField(entry.field, entry.field.name, false, ctx, new Set<string>(), 0, ui, { recordExpr: "recordObj", wholeForm: true, guided }, true, entity, { entry: groupEntry, entityRef });
          registerHooks(nested.hooks);
          out.push(wrapVisible(nested.write));
          continue;
        }
        const picker = referencePickers.get(entry.field.name);
        out.push(wrapVisible((fw) => writeWholeInputEntry(fw, entry, entity, entityName, entityRef, ui, editable, picker, guided)));
      } else if (node.kind === "section") {
        const childWriters = buildLayoutWriters(node.items);
        out.push((fw) => writeWholeSectionNode(fw, node.key, node.title, entityName, ui, childWriters));
      } else if (node.kind === "joinedSection") {
        out.push((fw) => writeWholeJoinedSectionNode(fw, node.spec, entityName, ui, guided));
      }
    }
    return out;
  };

  const createWriters = buildLayoutWriters(createLayout);
  const updateWriters = editable ? buildLayoutWriters(updateLayout) : [];

  w.blank();
  w.doc(
    `Generated React form for ${entityName}. Delegates state, validation, drafts,`,
    `joined sections, and \`If-Match\` saves to \`use${entityName}Form\`.`,
    ...(toAdd.length === 0 ? [] : [
      "",
      `Not shown here, but required to create a ${entityName}: ${toAdd.join(", ")}.`,
      "The server refuses a create without them, so add them in `onSubmit` or `initialValues`.",
    ]),
  );

  if (recordKeyField !== undefined) {
    w.block(`export function ${entityName}Form(props: ${entityName}FormProps): ${reactElementType} {`, () => {
      w.line(`const recordKey = props.id ?? (props.defaultValues as Record<string, unknown> | undefined)?.[${str(recordKeyField)}];`);
      w.line(`return <${entityName}FormFields key={String(recordKey ?? "")} {...props} />;`);
    }, "}");
    w.blank();
  }

  const formFn = recordKeyField === undefined ? `export function ${entityName}Form` : `function ${entityName}FormFields`;
  w.block(`${formFn}(props: ${entityName}FormProps): ${reactElementType} {`, () => {
    w.line(`const wf = use${entityName}Form(props);`);
    w.line("const { form, draw } = wf;");
    const openingValues = compositePk ? "props.initialValues" : "(props.defaultValues ?? props.initialValues)";
    w.line(`const recordObj = wf.record ?? (${openingValues} as Readonly<Record<string, unknown>> | undefined);`);
    for (const h of hooks) {
      w.line(`const ${h.hookVar} = ${w.use("useFieldArray", "react-hook-form")}({ control: form.control, name: ${str(h.path)} as never });`);
    }

    // Read once: a notice stands inside `{cond && (...)}`, where only an expression may go.
    if (ui !== undefined) {
      w.line(`const NoticePart = ${ui}.Notice ?? ${w.use("defaultComponents", "@metaobjectsdev/react")}.Notice;`);
    }

    const writeNotices = (fw: TsWriter): void => {
      const word = (slot: string, fallback: string): string =>
        `wf.word(${str(`${entityName}.update.${slot}`)}, ${fallback}, recordObj)`;
      const discard = { onClick: "wf.discardDraft()", label: word("discard", '"Discard"') };
      const notices: readonly FormNotice[] = [
        { name: "draft", when: "wf.hasDraft", tone: "info", message: word("draft", '"Restored unsaved draft."'), action: discard },
        {
          name: "overwrites",
          when: "wf.overwrites.length > 0",
          tone: "warning",
          message: word("overwrites", "`${wf.overwrites.join(\", \")} changed since you typed; saving will replace the newer value.`"),
          action: discard,
        },
        {
          name: "conflict",
          when: "wf.conflict !== undefined",
          tone: "warning",
          message: "wf.conflict.message",
          action: {
            when: "props.onReload !== undefined || wf.fetcher !== undefined",
            onClick: "{ void wf.reload(); }",
            label: word("reload", '"Reload latest"'),
          },
        },
        { name: "partial-save", when: "wf.partialSave !== undefined", tone: "warning", message: "wf.partialSave.message" },
        {
          name: "refusal",
          when: 'wf.error !== undefined && wf.conflict === undefined && wf.status !== "failed"',
          tone: "error",
          message: "wf.error.message",
        },
        { name: "saved", when: "wf.savedNotice !== undefined", tone: "success", message: "wf.savedNotice" },
      ];
      for (const notice of notices) writeFormNotice(fw, notice, ui);
    };

    const writeBody = (fw: TsWriter): void => {
      const writeFields = (): void => {
        if (!editable) {
          for (const fn of createWriters) fn(fw);
          return;
        }
        fw.open("{wf.isEdit ? (");
        fw.block("<>", () => {
          for (const fn of updateWriters) fn(fw);
        }, "</>");
        fw.reopen(") : (");
        fw.block("<>", () => {
          for (const fn of createWriters) fn(fw);
        }, "</>");
        fw.close(")}");
      };
      fw.line(`{wf.status === "loading" && <p className="metaobjects-form-loading" data-form-state="loading">Loading…</p>}`);
      fw.line(`{wf.status === "failed" && <p className="metaobjects-field-error" role="alert" data-form-state="failed">{wf.error?.message ?? "Could not load record."}</p>}`);
      fw.line(`{wf.isEdit && wf.status === "none" && <p className="metaobjects-form-none" data-form-state="none">{wf.word(${str(`${entityName}.view.empty`)}, "Record not found.", recordObj)}</p>}`);
      fw.block(`{wf.status === "ready" && (`, () => {
        fw.block("<>", () => {
          writeFields();
        }, "</>");
      }, ")}");
    };

    const writeControls = (fw: TsWriter): void => {
      fw.block(`<fieldset className="metaobjects-form-controls" disabled={wf.isSaving} style={{ display: "contents" }}>`, () => {
        if (guided) {
          fw.line(`<${w.use("FormProblems", "@metaobjectsdev/react")} form={wf}${ui !== undefined ? ` components={${ui}}` : ""} />`);
        }
        writeNotices(fw);
        writeBody(fw);
      }, "</fieldset>");
    };
    const submitText = `{wf.isSaving ? wf.word(${str(`${entityName}.save.saving`)}, "Saving…", recordObj) : (props.submitLabel ?? "Submit")}`;

    w.block("return (", () => {
      if (ui !== undefined) {
        w.open(`<${ui}.Form`);
        w.line(`entity={${entityRef}.$entity}`);
        w.line("className={props.className}");
        w.line("onSubmit={(e) => { void wf.handleSubmit(e); }}");
        if (guided) {
          w.line("noValidate={wf.guided}");
          w.line('testId={wf.testId("form")}');
        }
        w.reopen(">");
        writeControls(w);
        w.block(`<${ui}.FormActions>`, () => {
          w.block(`<${ui}.Button type="submit" variant="primary" disabled={wf.isSubmitting || wf.status !== "ready"}${guided ? ' testId={wf.testId("save")}' : ""}>`, () => {
            w.line(submitText);
          }, `</${ui}.Button>`);
          if (guided) {
            w.line(`{wf.cancel !== undefined && <${ui}.Button type="button" onClick={wf.cancel} testId={wf.testId("cancel")}>{wf.cancelLabel}</${ui}.Button>}`);
          }
        }, `</${ui}.FormActions>`);
        w.close(`</${ui}.Form>`);
        return;
      }
      w.open("<form");
      w.line(`className={props.className ?? "metaobjects-form"}`);
      w.line(`data-entity={${entityRef}.$entity}`);
      w.line("onSubmit={(e) => { void wf.handleSubmit(e); }}");
      if (guided) {
        w.line("noValidate={wf.guided}");
        w.line('data-testid={wf.testId("form")}');
      }
      w.reopen(">");
      writeControls(w);
      w.block(`<div className="metaobjects-form-actions">`, () => {
        w.block(`<button className="metaobjects-form-submit" type="submit" disabled={wf.isSubmitting || wf.status !== "ready"}${guided ? ' data-testid={wf.testId("save")}' : ""}>`, () => {
          w.line(submitText);
        }, "</button>");
        if (guided) {
          w.line(`{wf.cancel !== undefined && <button className="metaobjects-button metaobjects-button-secondary" type="button" onClick={wf.cancel} data-testid={wf.testId("cancel")}>{wf.cancelLabel}</button>}`);
        }
      }, "</div>");
      w.close("</form>");
    }, ");");
  });
}

function writeWholeReadOnlyEntry(
  w: TsWriter,
  entry: WholeFormFieldEntry,
  entityName: string,
  entityRef: string,
  ui: string | undefined,
  picker: ReferencePickerSpec | undefined,
): void {
  const field = entry.field;
  const name = field.name;
  const defaultLabel = wholeEntryDefaultLabel(entry, entityRef, picker);
  const labelExpr = `wf.word(${str(`${entityName}.${name}.label`)}, ${defaultLabel}, recordObj)`;
  const drawKey = viewKindForEntry(field, entry.view);
  const resolveDraw = w.use("resolveDraw", "@metaobjectsdev/runtime-web");
  const rawExpr = entry.duplicateOfInput
    ? `form.watch(${str(name)} as never) as unknown`
    : `(recordObj?.[${str(name)}] ?? (form.getValues() as Record<string, unknown>)[${str(name)}])`;
  const formatVal = field.subType === FIELD_SUBTYPE_OBJECT || field.resolvedIsArray()
    ? `rawVal == null ? "" : JSON.stringify(rawVal)`
    : `rawVal == null ? "" : String(rawVal)`;

  const writeValue = (): void => {
    w.block("{(() => {", () => {
      w.line(`const rawVal: unknown = ${rawExpr};`);
      w.line(`const customField = props.fields?.[${str(entry.key)}];`);
      w.block("if (customField !== undefined) {", () => {
        w.line(`return customField(rawVal, { surface: "form", field: ${str(entry.key)}, view: ${str(drawKey)}, label: ${labelExpr}, readOnly: true, record: recordObj });`);
      }, "}");
      w.line(`const customDraw = ${resolveDraw}(draw, ${str(drawKey)}, "form");`);
      w.block("if (customDraw !== undefined) {", () => {
        w.line(`return customDraw(rawVal, { surface: "form", field: ${str(entry.key)}, view: ${str(drawKey)}, label: ${labelExpr}, readOnly: true, record: recordObj });`);
      }, "}");
      w.line(`return <span className="metaobjects-field-value" data-entry=${str(entry.key)} data-view=${str(drawKey)}>{${formatVal}}</span>;`);
    }, "})()}");
  };

  if (ui !== undefined) {
    w.open(`<${ui}.Field`);
    w.line(`key=${str(entry.key)}`);
    w.line(`name=${str(entry.key)}`);
    w.line(`label={${labelExpr}}`);
    w.reopen(">");
    writeValue();
    w.close(`</${ui}.Field>`);
    return;
  }
  w.block(`<div className="metaobjects-field" key=${str(entry.key)} data-entry=${str(entry.key)}>`, () => {
    w.line(`<span className="metaobjects-field-label">{${labelExpr}}</span>`);
    writeValue();
  }, "</div>");
}

function writeWholeInputEntry(
  w: TsWriter,
  entry: WholeFormFieldEntry,
  owner: MetaObject,
  entityName: string,
  entityRef: string,
  ui: string | undefined,
  editable: boolean,
  picker: ReferencePickerSpec | undefined,
  guided: boolean,
): void {
  const field = entry.field;
  const name = field.name;
  const defaultLabel = wholeEntryDefaultLabel(entry, entityRef, picker);
  const labelExpr = `wf.word(${str(`${entityName}.${name}.label`)}, ${defaultLabel}, recordObj)`;
  const hintExpr = `wf.optionalWord(${str(`${entityName}.${name}.hint`)}, recordObj)`;
  const placeholderExpr = `wf.optionalWord(${str(`${entityName}.${name}.placeholder`)}, recordObj)`;
  const staticReq = field.attr(FIELD_ATTR_REQUIRED) === true;
  const reqOnCreate = staticReq && !hasStartingValue(field);
  const reqExpr = reqOnCreate
    ? "true"
    : staticReq
      ? (editable ? `(wf.isEdit || wf.isRequired(${str(name)}))` : `wf.isRequired(${str(name)})`)
      : `wf.isRequired(${str(name)})`;
  const isEditExpr = editable ? "wf.isEdit" : "false";
  const registerCall = () => `{...form.register(${str(name)}${submitsNumber(field) ? `, ${numberOptions(w, isEditExpr)}` : ""})}`;
  const guide = controlSpread(guided, str(name));
  const ariaLabel = `aria-label={${labelExpr}}${guide}`;
  const fieldPropsExpr = `wf.fieldProps(${str(name)}, ${neverMarkedOptional(field) ? "true" : reqExpr})`;
  const view = entry.view;
  const kind = viewKindFor(field, view);
  const drawKey = viewKindForEntry(field, view);
  const entryHtmlType = htmlTypeForEntryView(drawKey, field.subType);
  const bound = !submitsNumber(field) || formInputSubmitsNumber(field, owner);
  const rebind = () => bound ? "" : ` ${registerCall()}`;
  const numeric = drawKey === VIEW_SUBTYPE_NUMBER ? numericInputControl(field.subType) : undefined;
  const htmlTypeOverride =
    (entryHtmlType !== undefined ? ` type=${str(entryHtmlType)}` : "") +
    (numeric?.step !== undefined ? ` step=${str(numeric.step)}` : "") +
    (numeric?.inputMode !== undefined ? ` inputMode=${str(numeric.inputMode)}` : "");

  const writeDefaultControl = (): void => {
    if (view !== undefined && isAppOwnedView(view.subType)) {
      const fallbackOpts = appViewTextFallbackOptions(w, field, isEditExpr);
      const appRebind = fallbackOpts !== undefined
        ? ` {...form.register(${str(name)}, ${fallbackOpts})}`
        : "";
      if (ui !== undefined) {
        w.line(`<${ui}.TextInput {...form.input.${name}}${appRebind} ${ariaLabel} placeholder={${placeholderExpr}} />`);
      } else {
        w.line(`<input className="metaobjects-field-input" {...form.input.${name}}${appRebind} ${ariaLabel} placeholder={${placeholderExpr}} />`);
      }
      return;
    }
    if (isDatetimeControl(field, entryHtmlType)) {
      const attrs = [ariaLabel, `placeholder={${placeholderExpr}}`];
      if (ui === undefined) attrs.push(`aria-required={${reqExpr} || undefined}`);
      writeTimestampControl(w, field, str(name), attrs, ui);
      return;
    }
    if (field.subType === FIELD_SUBTYPE_CURRENCY && !field.resolvedIsArray()) {
      writeCurrencyControl(w, field, view, ui, isEditExpr, guided);
      return;
    }
    if (ui !== undefined && kind !== VIEW_SUBTYPE_IMAGE) {
      if (kind === VIEW_SUBTYPE_DROPDOWN) {
        const placeholder = !reqOnCreate ? ` placeholder={${placeholderExpr} ?? "Select…"}` : "";
        const optsExpr = `[${enumValues(field).map((v) => `{ value: ${str(v)}, label: wf.word(${str(`${entityName}.${name}.${v}`)}, ${str(v)}, recordObj) }`).join(", ")}]`;
        w.line(`<${ui}.Select ${registerCall()} ${ariaLabel} options={${optsExpr}}${placeholder} />`);
        return;
      }
      if (kind === VIEW_SUBTYPE_RADIO) {
        const optsExpr = `[${enumValues(field).map((v) => `{ value: ${str(v)}, label: wf.word(${str(`${entityName}.${name}.${v}`)}, ${str(v)}, recordObj) }`).join(", ")}]`;
        w.line(`<${ui}.RadioGroup ${registerCall()} ${ariaLabel} options={${optsExpr}} />`);
        return;
      }
      if (kind === VIEW_SUBTYPE_TEXTAREA || kind === VIEW_SUBTYPE_CHECKBOX || (kind === null && field.subType === FIELD_SUBTYPE_BOOLEAN)) {
        writeCatalogControl(w, field, kind, view, ui, registerCall, ariaLabel, name, rebind);
      } else {
        w.line(`<${ui}.TextInput {...form.input.${name}}${rebind()}${htmlTypeOverride} ${ariaLabel} placeholder={${placeholderExpr}} />`);
      }
      return;
    }
    if (kind === VIEW_SUBTYPE_DROPDOWN) {
      w.block(`<select ${ariaLabel} aria-required={${reqExpr} || undefined} className="metaobjects-field-input" ${registerCall()}>`, () => {
        if (!reqOnCreate) w.line(`<option value="">{${placeholderExpr} ?? "Select…"}</option>`);
        for (const v of enumValues(field)) {
          w.line(`<option value=${str(v)}>{wf.word(${str(`${entityName}.${name}.${v}`)}, ${str(v)}, recordObj)}</option>`);
        }
      }, "</select>");
      return;
    }
    if (kind === VIEW_SUBTYPE_TEXTAREA) {
      const rows = (view?.attr(VIEW_TEXTAREA_ATTR_ROWS) as number | undefined) ?? 4;
      w.line(`<textarea ${ariaLabel} aria-required={${reqExpr} || undefined} placeholder={${placeholderExpr}} className="metaobjects-field-input" rows={${rows}} ${registerCall()} />`);
      return;
    }
    if (kind === VIEW_SUBTYPE_CHECKBOX) {
      w.line(`<input ${ariaLabel} type="checkbox" className="metaobjects-field-checkbox" ${registerCall()} />`);
      return;
    }
    if (kind === VIEW_SUBTYPE_RADIO) {
      w.block(`<fieldset ${ariaLabel} className="metaobjects-field-radios">`, () => {
        for (const v of enumValues(field)) {
          w.line(`<label className="metaobjects-field-radio"><input type="radio" value=${str(v)} ${registerCall()} /> {wf.word(${str(`${entityName}.${name}.${v}`)}, ${str(v)}, recordObj)}</label>`);
        }
      }, "</fieldset>");
      return;
    }
    if (kind === VIEW_SUBTYPE_IMAGE) {
      const controller = w.use("Controller", "react-hook-form");
      const imageUpload = w.use("ImageUpload", "@metaobjectsdev/react/image-upload");
      const writeUpload = (): void => {
        w.block(`<${controller} name=${str(name)} control={form.control} render={({ field: f }) => (`, () => {
          w.line(`<${imageUpload} value={f.value as string | null} onChange={f.onChange} meta={`, imageMeta(view), "} />");
        }, ")} />");
      };
      if (guided) w.block(`<div {...wf.control(${str(name)})} tabIndex={-1}>`, writeUpload, "</div>");
      else writeUpload();
      return;
    }
    w.line(`<input className="metaobjects-field-input" {...form.input.${name}}${rebind()}${htmlTypeOverride} ${ariaLabel} aria-required={${reqExpr} || undefined} placeholder={${placeholderExpr}} />`);
  };

  const writeControl = (): void => {
    const resolveDraw = w.use("resolveDraw", "@metaobjectsdev/runtime-web");
    const controller = w.use("Controller", "react-hook-form");
    w.block("{(() => {", () => {
      w.line(`const customRender = props.fields?.[${str(entry.key)}] ?? ${resolveDraw}(draw, ${str(drawKey)}, "form");`);
      w.block("if (customRender !== undefined) {", () => {
        w.block("return (", () => {
          w.block(`<${controller} name=${str(name)} control={form.control} render={({ field: f }) => (`, () => {
            w.line(`<>{customRender(f.value, { surface: "form", field: ${str(entry.key)}, view: ${str(drawKey)}, name: f.name, label: ${labelExpr}, readOnly: false, record: recordObj, onChange: f.onChange, onBlur: f.onBlur${drawControlArg(guided, str(name))} })}</>`);
          }, ")} />");
        }, ");");
      }, "}");
      if (picker !== undefined) {
        const refPicker = w.use("ReferencePickerField", "@metaobjectsdev/react");
        w.block("if (wf.fetcher !== undefined) {", () => {
          w.line("const activeFetcher = wf.fetcher;");
          w.block("return (", () => {
            w.block(`<${controller} name=${str(name)} control={form.control} render={({ field: f }) => (`, () => {
              w.open(`<${refPicker}`);
              w.line(`name=${str(name)}`);
              w.line(`label={${labelExpr}}`);
              if (guided) w.line(guide.trim());
              w.line("value={f.value}");
              w.line("onChange={f.onChange}");
              w.line("onBlur={f.onBlur}");
              w.line(`targetPath=${str(picker.targetPath)}`);
              const targetNames = localJsonNames(w, picker.target, JSON_NAMES_TYPE);
              if (targetNames !== undefined) w.line(`jsonNames={${targetNames}}`);
              w.line(`pkField=${str(picker.pkField)}`);
              w.line(`choiceFields={${JSON.stringify(picker.choiceFields)}}`);
              w.line(`numericKey={${picker.numericKey ? "true" : "false"}}`);
              if (picker.maxLimit !== undefined) w.line(`maxLimit={${picker.maxLimit}}`);
              w.line(`isEdit={${isEditExpr}}`);
              w.line(`required={${reqExpr}}`);
              w.line(`placeholder={${placeholderExpr}}`);
              w.line("fetcher={activeFetcher}");
              w.line("baseUrl={wf.baseUrl}");
              if (ui !== undefined) w.line(`ChoicePicker={${ui}.ChoicePicker}`);
              w.close("/>");
            }, ")} />");
          }, ");");
        }, "}");
      }
      w.block("return (", () => {
        writeDefaultControl();
      }, ");");
    }, "})()}");
  };

  if (ui !== undefined) {
    const errors = `form.formState.errors.${name}`;
    w.open(`<${ui}.Field`);
    w.line(`key=${str(entry.key)}`);
    w.line(`name=${str(entry.key)}`);
    w.line(`label={${labelExpr}}`);
    w.line(`htmlFor={${entityRef}.${name}.name}`);
    w.line(`hint={${hintExpr}}`);
    w.line(`required={${reqExpr}}`);
    w.line(`error={${errors} !== undefined ? String(${errors}?.message ?? "") : undefined}`);
    if (guided) w.line(`{...${fieldPropsExpr}}`);
    w.reopen(">");
    writeControl();
    w.close(`</${ui}.Field>`);
    return;
  }
  w.block(`<div className="metaobjects-field" key=${str(entry.key)} data-entry=${str(entry.key)} data-required={${reqExpr} ? "true" : undefined}>`, () => {
    if (guided) writeGuidedLabel(w, fieldPropsExpr, `{${labelExpr}}`, reqExpr);
    else w.line(`<label className="metaobjects-field-label" htmlFor={${entityRef}.${name}.name}>{${labelExpr}}{${reqExpr} && <span className="metaobjects-field-required" aria-hidden="true"> *</span>}</label>`);
    writeControl();
    w.line(`{(() => { const h = ${hintExpr}; return h ? <span className="metaobjects-field-hint">{h}</span> : null; })()}`);
    if (guided) writeGuidedMessage(w, fieldPropsExpr);
    else w.block(`{form.formState.errors.${name} !== undefined && (`, () => {
      w.block(`<span className="metaobjects-field-error" role="alert">`, () => {
        w.line(`{String(form.formState.errors.${name}?.message ?? "")}`);
      }, "</span>");
    }, ")}");
  }, "</div>");
}

function writeWholeSectionNode(
  w: TsWriter,
  sectionKey: string,
  defaultTitle: string,
  entityName: string,
  ui: string | undefined,
  childWriters: ReadonlyArray<(fw: TsWriter) => void>,
): void {
  w.block("{(() => {", () => {
    w.line(`const sectionTitle = wf.word(${str(`${entityName}.${sectionKey}.title`)}, ${str(defaultTitle)}, recordObj);`);
    w.block("const defaultContent = (", () => {
      if (ui !== undefined) {
        w.block(`<${ui}.FormSection key=${str(sectionKey)} legend={sectionTitle}>`, () => {
          for (const fn of childWriters) fn(w);
        }, `</${ui}.FormSection>`);
      } else {
        w.block(`<fieldset className="metaobjects-fieldset" key=${str(sectionKey)} data-section=${str(sectionKey)}>`, () => {
          w.line(`<legend className="metaobjects-fieldset-legend">{sectionTitle}</legend>`);
          for (const fn of childWriters) fn(w);
        }, "</fieldset>");
      }
    }, ");");
    w.line(`const customSection = props.sections?.[${str(sectionKey)}];`);
    w.block("if (customSection !== undefined) {", () => {
      w.line(`return customSection({ key: ${str(sectionKey)}, title: sectionTitle, mode: wf.mode, values: form.getValues(), readOnly: false, defaultContent });`);
    }, "}");
    w.line("return defaultContent;");
  }, "})()}");
}

function writeWholeJoinedSectionNode(
  w: TsWriter,
  spec: JoinedSectionSpec,
  entityName: string,
  ui: string | undefined,
  guided: boolean,
): void {
  const resolveDraw = w.use("resolveDraw", "@metaobjectsdev/runtime-web");
  w.block("{(() => {", () => {
    w.line(`const jState = wf.joined[${str(spec.key)}];`);
    w.line("if (jState === undefined) return null;");
    w.block("const defaultContent = (", () => {
      const ruled = new Set(spec.dependentRules.map((r) => r.field));
      const writeInner = (): void => {
        w.line(`{jState.status === "loading" && <p className="metaobjects-joined-loading">Loading…</p>}`);
        w.line(`{jState.status === "none" && <p className="metaobjects-joined-none">{wf.word(${str(`${entityName}.${spec.key}.empty`)}, "none", recordObj)}</p>}`);
        w.line(`{jState.status === "failed" && <p className="metaobjects-field-error" role="alert">{jState.refusal ?? "Could not load related record."}</p>}`);
        w.block(`{jState.status === "ready" && (`, () => {
          w.block("<>", () => {
            w.block("{jState.overwrites.length > 0 && (", () => {
              w.block(`<div className="metaobjects-notice metaobjects-notice-warning" role="alert" data-joined-overwrites=${str(spec.key)}>`, () => {
                w.line(`<p className="metaobjects-notice-message">{wf.word(${str(`${spec.target.name}.update.overwrites`)}, \`\${jState.overwrites.join(", ")} changed since you typed; saving will replace the newer value.\`, jState.record ?? undefined)}</p>`);
              }, "</div>");
            }, ")}");
            w.block("{jState.refusal !== undefined && (", () => {
              w.block(`<div className="metaobjects-notice metaobjects-notice-error" role="alert" data-joined-refusal=${str(spec.key)}>`, () => {
                w.line(`<p className="metaobjects-notice-message">{jState.refusal}</p>`);
                w.block("{jState.isConflict && (", () => {
                  w.line(`<button type="button" className="metaobjects-button metaobjects-button-secondary" onClick={() => { void jState.reload(); }}>Reload</button>`);
                }, ")}");
              }, "</div>");
            }, ")}");
            for (const je of spec.entries) {
              const name = je.field.name;
              const writeEntry = (): void => writeJoinedFieldEntry(w, spec, je, ui, resolveDraw, ruled.has(name), guided);
              if (spec.dependentRules.some((r) => r.kind === "presentIff" && r.field === name)) {
                w.block(`{jState.isVisible(${str(name)}) && (`, writeEntry, ")}");
              } else {
                writeEntry();
              }
            }
          }, "</>");
        }, ")}");
      };
      if (ui !== undefined) {
        w.block(`<${ui}.FormSection key=${str(spec.key)} legend={jState.heading}>`, writeInner, `</${ui}.FormSection>`);
      } else {
        w.block(`<fieldset className="metaobjects-fieldset" key=${str(spec.key)} data-section=${str(spec.key)} data-joined=${str(spec.target.name)} data-readonly={jState.readOnly ? "true" : undefined}>`, () => {
          w.line(`<legend className="metaobjects-fieldset-legend">{jState.heading}</legend>`);
          writeInner();
        }, "</fieldset>");
      }
    }, ");");
    w.line(`const customSection = props.sections?.[${str(spec.key)}];`);
    w.block("if (customSection !== undefined) {", () => {
      w.line(`return customSection({ key: ${str(spec.key)}, title: jState.heading, mode: wf.mode, values: form.getValues(), readOnly: jState.readOnly, defaultContent, joined: jState });`);
    }, "}");
    w.line("return defaultContent;");
  }, "})()}");
}

function writeJoinedFieldEntry(
  w: TsWriter,
  spec: JoinedSectionSpec,
  je: WholeFormFieldEntry,
  ui: string | undefined,
  resolveDraw: string,
  hasDependentRule: boolean,
  guided: boolean,
): void {
  const field = je.field;
  const name = field.name;
  const fullKey = `${spec.key}.${je.key}`;
  const inputName = `${spec.key}.${name}`;
  const defaultLabel = labelForEntry(field, je.view);
  const labelExpr = `wf.word(${str(`${spec.target.name}.${name}.label`)}, ${str(defaultLabel)}, jState.record ?? undefined)`;
  const drawKey = viewKindForEntry(field, je.view);
  const kind = viewKindFor(field, je.view);
  const entryHtmlType = htmlTypeForEntryView(drawKey, field.subType) ?? "text";
  const displayOnly = isJoinedDisplayOnly(field, je.view);
  const reqExpr = `jState.isRequired(${str(name)})`;
  const guide = controlSpread(guided, str(inputName));
  const idAttr = guided ? guide.trim() : `id=${str(inputName)}`;
  const required = field.attr(FIELD_ATTR_REQUIRED) === true;
  const markReq = required ? "true" : reqExpr;
  const fieldPropsExpr = `wf.fieldProps(${str(inputName)}, ${neverMarkedOptional(field) ? "true" : markReq})`;

  const readOnlyExpr = `jState.readOnly || ${je.mode === "readOnly" ? "true" : "false"}`;

  const writeBody = (): void => {
    const shown = displayOnly
      ? `${w.use("renderRecordFieldValue", "@metaobjectsdev/react")}(draw, ${str(formDrawKey(field, je.view))}, val, { field: ${str(fullKey)}, record: jState.record ?? undefined })`
      : `val == null ? "" : String(val)`;
    w.block("{(() => {", () => {
      w.line(`const val: unknown = jState.values[${str(name)}];`);
      w.line(`const isRo = ${readOnlyExpr};`);
      w.line(`const customRender = props.fields?.[${str(fullKey)}] ?? ${resolveDraw}(draw, ${str(drawKey)}, "form");`);
      w.block("if (isRo) {", () => {
        w.block("if (customRender !== undefined) {", () => {
          w.line(`return customRender(val, { surface: "form", field: ${str(fullKey)}, view: ${str(drawKey)}, label: ${labelExpr}, readOnly: true, record: jState.record ?? undefined });`);
        }, "}");
        w.line(`return <span className="metaobjects-field-value" data-entry=${str(fullKey)} data-view=${str(drawKey)}>{${shown}}</span>;`);
      }, "}");
      w.block("if (customRender !== undefined) {", () => {
        w.line(`return customRender(val, { surface: "form", field: ${str(fullKey)}, view: ${str(drawKey)}, name: ${str(inputName)}, label: ${labelExpr}, readOnly: false, record: jState.record ?? undefined, onChange: (next: unknown) => jState.setValue(${str(name)}, next)${drawControlArg(guided, str(inputName))} });`);
      }, "}");
      if (guided && ui !== undefined && writeJoinedCatalogControl(w, spec, je, ui, kind, labelExpr, guide)) return;
      if (field.subType === FIELD_SUBTYPE_CURRENCY && !field.resolvedIsArray()) {
        const currencyInput = w.use("CurrencyInput", "@metaobjectsdev/react");
        const code = field.attr(FIELD_ATTR_CURRENCY);
        const locale = je.view?.subType === VIEW_SUBTYPE_CURRENCY ? je.view.attr(VIEW_CURRENCY_ATTR_LOCALE) : undefined;
        w.open(`return (<${currencyInput}`);
        w.line(idAttr);
        w.line(`name=${str(inputName)}`);
        w.line("value={val as number | null | undefined}");
        w.line(`onChange={(next) => jState.setValue(${str(name)}, next)}`);
        w.line(`onClear={() => jState.setValue(${str(name)}, null)}`);
        if (typeof code === "string") w.line(`currency=${str(code)}`);
        if (typeof locale === "string") w.line(`locale=${str(locale)}`);
        if (ui === undefined) w.line(`className="metaobjects-field-input"`);
        w.close("/>);");
      } else if (kind === VIEW_SUBTYPE_DROPDOWN) {
        w.block(`return (<select ${idAttr} name=${str(inputName)} aria-label={${labelExpr}} className="metaobjects-field-input" value={val == null ? "" : String(val)} onChange={(e) => jState.setValue(${str(name)}, e.target.value)}>`, () => {
          if (field.attr(FIELD_ATTR_REQUIRED) !== true) w.line(`<option value="">Select…</option>`);
          for (const v of enumValues(field)) {
            w.line(`<option value=${str(v)}>{wf.word(${str(`${spec.target.name}.${name}.${v}`)}, ${str(v)}, jState.record ?? undefined)}</option>`);
          }
        }, "</select>);");
      } else if (kind === VIEW_SUBTYPE_TEXTAREA) {
        const rows = (je.view?.attr(VIEW_TEXTAREA_ATTR_ROWS) as number | undefined) ?? 4;
        w.line(`return <textarea ${idAttr} name=${str(inputName)} aria-label={${labelExpr}} className="metaobjects-field-input" rows={${rows}} value={val == null ? "" : String(val)} onChange={(e) => jState.setValue(${str(name)}, e.target.value)} />;`);
      } else if (kind === VIEW_SUBTYPE_CHECKBOX || (kind === null && field.subType === FIELD_SUBTYPE_BOOLEAN)) {
        w.line(`return <input ${idAttr} name=${str(inputName)} aria-label={${labelExpr}} type="checkbox" className="metaobjects-field-checkbox" checked={Boolean(val)} onChange={(e) => jState.setValue(${str(name)}, e.target.checked)} />;`);
      } else if (kind === VIEW_SUBTYPE_RADIO) {
        w.block(`return (<fieldset aria-label={${labelExpr}}${guide} className="metaobjects-field-radios">`, () => {
          for (const v of enumValues(field)) {
            w.line(`<label className="metaobjects-field-radio"><input type="radio" name=${str(inputName)} value=${str(v)} checked={val === ${str(v)}} onChange={() => jState.setValue(${str(name)}, ${str(v)})} /> {wf.word(${str(`${spec.target.name}.${name}.${v}`)}, ${str(v)}, jState.record ?? undefined)}</label>`);
          }
        }, "</fieldset>);");
      } else if (isDatetimeControl(field, entryHtmlType)) {
        const timestampInput = w.use("TimestampInput", "@metaobjectsdev/react");
        w.open(`return (<${timestampInput}`);
        w.line(idAttr);
        w.line(`name=${str(inputName)}`);
        w.line(`aria-label={${labelExpr}}`);
        w.line("value={val}");
        w.line(`onChange={(next) => jState.setValue(${str(name)}, next)}`);
        if (field.attr(FIELD_ATTR_LOCAL_TIME) === true) w.line("localTime");
        w.line(guided && ui !== undefined ? `as={${ui}.TextInput}` : `className="metaobjects-field-input"`);
        w.close("/>);");
      } else if (submitsNumber(field)) {
        const numAs = w.use("numberValueAs", "@metaobjectsdev/react");
        const step = numericInputControl(field.subType)?.step;
        const stepAttr = step !== undefined ? ` step=${str(step)}` : "";
        w.line(`return <input ${idAttr} name=${str(inputName)} aria-label={${labelExpr}} type="number"${stepAttr} className="metaobjects-field-input" value={val == null ? "" : (val as number)} onChange={(e) => jState.setValue(${str(name)}, ${numAs}(true)(e.target.value))} />;`);
      } else {
        w.line(`return <input ${idAttr} name=${str(inputName)} aria-label={${labelExpr}} type=${str(entryHtmlType)} className="metaobjects-field-input" value={val == null ? "" : String(val)} onChange={(e) => jState.setValue(${str(name)}, e.target.value)} />;`);
      }
    }, "})()}");
  };

  if (ui !== undefined) {
    w.open(`<${ui}.Field`);
    w.line(`key=${str(fullKey)}`);
    w.line(`name=${str(inputName)}`);
    w.line(`label={${labelExpr}}`);
    w.line(`htmlFor=${str(inputName)}`);
    if (guided) w.line(`required={!(${readOnlyExpr}) && ${markReq}}`);
    else if (hasDependentRule) w.line(`required={${reqExpr}}`);
    w.line(`error={jState.errors[${str(name)}]}`);
    if (guided) w.line(`{...(${readOnlyExpr} ? {} : ${fieldPropsExpr})}`);
    w.reopen(">");
    writeBody();
    w.close(`</${ui}.Field>`);
    return;
  }
  w.block(`<div className="metaobjects-field" key=${str(fullKey)} data-entry=${str(fullKey)}>`, () => {
    const marker = hasDependentRule ? `{${reqExpr} && <span className="metaobjects-field-required" aria-hidden="true"> *</span>}` : "";
    if (guided) writeGuidedLabel(w, `(${readOnlyExpr} ? { htmlFor: undefined, optional: undefined } : ${fieldPropsExpr})`, `{${labelExpr}}`, `!(${readOnlyExpr}) && ${markReq}`);
    else w.line(`<label className="metaobjects-field-label" htmlFor=${str(inputName)}>{${labelExpr}}${marker}</label>`);
    writeBody();
    if (guided) writeGuidedMessage(w, fieldPropsExpr);
    else w.block(`{jState.errors[${str(name)}] !== undefined && (`, () => {
      w.line(`<span className="metaobjects-field-error" role="alert">{jState.errors[${str(name)}]}</span>`);
    }, ")}");
  }, "</div>");
}

/**
 * A joined record's control asked of the component map, whose values the form library does not
 * hold. False for the kinds the map has no control for.
 */
function writeJoinedCatalogControl(
  w: TsWriter,
  spec: JoinedSectionSpec,
  je: WholeFormFieldEntry,
  ui: string,
  kind: string | null,
  labelExpr: string,
  guide: string,
): boolean {
  const { field, view } = je;
  const htmlType = htmlTypeForEntryView(viewKindForEntry(field, view), field.subType) ?? "text";
  if (field.subType === FIELD_SUBTYPE_CURRENCY || isDatetimeControl(field, htmlType)) return false;
  const nameArg = str(field.name);
  const shared = `name=${str(`${spec.key}.${field.name}`)} aria-label={${labelExpr}}${guide} `
    + `ref={${w.use("controlValueRef", "@metaobjectsdev/react")}(val)} onBlur={() => {}}`;
  // The map types its events by element or not at all, so the value is read off the target.
  const onChange = (read: string): string =>
    `onChange={(e: unknown) => jState.setValue(${nameArg}, ${read})}`;
  const target = "(e as { target: HTMLInputElement }).target";
  if (kind === VIEW_SUBTYPE_DROPDOWN || kind === VIEW_SUBTYPE_RADIO) {
    const options = enumValues(field)
      .map((v) => `{ value: ${str(v)}, label: wf.word(${str(`${spec.target.name}.${field.name}.${v}`)}, ${str(v)}, jState.record ?? undefined) }`)
      .join(", ");
    const placeholder = kind === VIEW_SUBTYPE_DROPDOWN && field.attr(FIELD_ATTR_REQUIRED) !== true ? ` placeholder="Select…"` : "";
    w.line(`return <${ui}.${kind === VIEW_SUBTYPE_DROPDOWN ? "Select" : "RadioGroup"} ${shared} ${onChange(`${target}.value`)} options={[${options}]}${placeholder} />;`);
  } else if (kind === VIEW_SUBTYPE_TEXTAREA) {
    const rows = (view?.attr(VIEW_TEXTAREA_ATTR_ROWS) as number | undefined) ?? 4;
    w.line(`return <${ui}.TextArea ${shared} ${onChange(`${target}.value`)} rows={${rows}} />;`);
  } else if (kind === VIEW_SUBTYPE_CHECKBOX || (kind === null && field.subType === FIELD_SUBTYPE_BOOLEAN)) {
    w.line(`return <${ui}.Checkbox ${shared} ${onChange(`${target}.checked`)} />;`);
  } else if (submitsNumber(field)) {
    const step = numericInputControl(field.subType)?.step;
    const numAs = w.use("numberValueAs", "@metaobjectsdev/react");
    w.line(`return <${ui}.TextInput ${shared} ${onChange(`${numAs}(true)(${target}.value)`)} type="number"${step !== undefined ? ` step=${str(step)}` : ""} />;`);
  } else {
    w.line(`return <${ui}.TextInput ${shared} ${onChange(`${target}.value`)} type=${str(htmlType)} />;`);
  }
  return true;
}
