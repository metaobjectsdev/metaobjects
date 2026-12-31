// The per-field FORM descriptor — the one derivation of "what does this field look like
// in a UI", shared by everything that answers that question.
//
// Two consumers, and the reason they must share:
//
//   • `renderEntityConstants()` emits it as the `<Entity>` const in `<Entity>.meta.ts`,
//     which `useEntityForm` reads at RUNTIME to render the form;
//   • the `agent/ui.md` docs surface renders it as a table, which is what an agent reads
//     BEFORE it writes code against that form.
//
// If those two were derived separately, the page describing the form and the descriptor
// driving it could disagree — and the disagreement would be invisible, because the page
// looks authoritative and nothing compares them. That is the same "a name resolved twice
// is a name that can disagree with itself" rule `names.ts` states for physical names, one
// tier up.
//
// #356 — THE SURFACE IS THE FORM. `view` resolves through `inferViewKind(field, "form")`,
// which selects the view named for the form context, so a field declaring several views is
// described by the one the generated `<Entity>.form.tsx` actually renders. The grid tiers
// compute their own view kind at codegen time and never read this.
//
// RULES ARE AN ORDERED LIST, NOT A KEYED OBJECT, and that is load-bearing rather than
// stylistic: the emitted `rules: { ... }` object preserves the order the field's validator
// children were declared in, so a field whose `validator.regex` precedes its
// `validator.required` emits `pattern` first. A keyed shape would impose one fixed order
// and silently rewrite every such entity's descriptor.
//
// The pattern is carried RAW. Escaping it into a `/.../` literal is a TypeScript-emission
// concern and belongs to the emitter, not to the description of the field.

import type { MetaData, MetaField, MetaObject, MetaRoot, MetaView } from "@metaobjectsdev/metadata";
import {
  VIEW_SUBTYPE_TEXT,
  VIEW_SUBTYPE_TEXTAREA,
  VIEW_SUBTYPE_NUMBER,
  VIEW_SUBTYPE_CHECKBOX,
  VIEW_SUBTYPE_DATE,
  VIEW_SUBTYPE_PASSWORD,
  VIEW_SUBTYPE_HIDDEN,
  VIEW_SUBTYPE_DROPDOWN,
  VIEW_SUBTYPE_RADIO,
  FIELD_SUBTYPE_ENUM,
  FIELD_SUBTYPE_TIME,
  FIELD_SUBTYPE_TIMESTAMP,
  VALIDATOR_SUBTYPE_REQUIRED,
  VALIDATOR_SUBTYPE_LENGTH,
  VALIDATOR_SUBTYPE_REGEX,
  VALIDATOR_ATTR_MIN,
  VALIDATOR_ATTR_MAX,
  VALIDATOR_ATTR_PATTERN,
  FIELD_ATTR_MAX_LENGTH,
  FIELD_ATTR_REQUIRED,
  collectionSegment,
  groupViews,
} from "@metaobjectsdev/metadata";
import {
  inferViewKind,
  currencyMetaFor,
  labelFor,
  humanize,
  valueObjectFor,
  numericInputControl,
  viewKindForEntry,
  currencyMetaForEntry,
  labelForEntry,
} from "./field-meta.js";
import { flatSurfaceFields } from "../flattened.js";
import {
  VIEW_CONTEXT_FORM,
  hasAmbiguousNamedViewsForContext,
  viewForContext,
} from "../view-context.js";
import { enumValues } from "../enum-meta.js";
// `restPath` lives HERE rather than in api-surface.ts, which is where it used to sit and
// which now re-exports it. The descriptor is what emits `$path`, so the composition has to
// be reachable from this module; importing it back from `api-surface.js` would be a cycle,
// since that module imports `resourcePath` from this one. Neither of these two imports
// reaches back here, so moving the function down is the acyclic direction.
import { tphDiscriminatorBase, tphDiscriminatorPin } from "../tph.js";
import { tphRouteSegment } from "./tph-discriminator.js";

/** One validation rule, in the order its source was declared. */
export type UiRule =
  | { readonly kind: "required"; readonly message: string }
  | { readonly kind: "minLength"; readonly value: number; readonly message: string }
  | { readonly kind: "maxLength"; readonly value: number; readonly message: string }
  /** `pattern` is the RAW authored regex source — never pre-escaped. */
  | { readonly kind: "pattern"; readonly pattern: string; readonly message: string };

export interface UiFieldDescriptor {
  readonly name: string;
  readonly label: string;
  /** The MetaView subtype resolved for the FORM context. */
  readonly view: string;
  /** Present only when the view maps to a real HTML `<input type=…>`. Derived from the
   *  view subtype — there is no authored override (see `htmlTypeFromView`). */
  readonly htmlType?: string | undefined;
  /** `"any"` on a double/float number input so `12.5` passes native validation. */
  readonly step?: string | undefined;
  /** `"decimal"` on a decimal's text input (see `numericInputControl`). */
  readonly inputMode?: string | undefined;
  /** Empty when the field declares nothing to validate. */
  readonly rules: readonly UiRule[];
  /** Present only for a `field.currency`. */
  readonly currency?: { readonly currency: string; readonly locale: string } | undefined;
  /**
   * The member symbols, present exactly when the field is a `field.enum`.
   *
   * A descriptor that reports `view: "dropdown"` and carries no options tells a consumer
   * to render a `<select>` and gives it nothing to put in one. That was the shape between
   * 0.25.0 — which moved an enum field's form view from `text` to `dropdown` — and this,
   * and it forced every consumer to restate the member list the metadata already declares.
   * Found on the public reference app, where the same four symbols appeared as literals in
   * five hand-written files.
   */
  readonly options?: readonly string[] | undefined;
  /** Effective JSON wire name (`@jsonName` when set/inherited, else `name`, ADR-0079). */
  readonly jsonName?: string | undefined;
  /**
   * Present when the generated FORM renders this field as a nested value-object
   * sub-form rather than an input — a `field.object` whose `@objectRef` resolves (see
   * `valueObjectFor`). Computed only when `buildEntityUiDescriptor` is given the loaded
   * root; `renderEntityConstants` does not pass one and emits nothing for it, so the
   * `<Entity>` const is byte-identical either way.
   */
  readonly nested?: { readonly objectRef: string; readonly isArray: boolean } | undefined;
}

export interface NamedViewSummary {
  readonly name: string;
  readonly subType: string;
}

export interface AgentUiFieldDescriptor extends UiFieldDescriptor {
  /**
   * Populated only when a field declares multiple explicitly named views, none is named
   * `"form"`, and the owning object declares no `group.views`. A screen generator must
   * choose one view and still refuses this shape through `viewForContext`; a documentation
   * page (`agent/ui.md`) names all declared views instead.
   */
  readonly namedViews?: readonly NamedViewSummary[] | undefined;
}

export interface AgentEntityUiDescriptor {
  readonly entity: string;
  readonly path: string;
  readonly fields: readonly AgentUiFieldDescriptor[];
}

export interface UiGroupEntryDescriptor {
  /** The entry's text (`"id"`, `"id.link"`, `"orderNumber"`). */
  readonly key: string;
  /** The resolved field's name (`"id"`, `"orderNumber"`). */
  readonly field: string;
  /** The resolved view subtype (`"text"`, `"hotlink"`, `"badge"`, ...). */
  readonly view: string;
  /** The view's explicit name when declared (e.g. `"plain"`, `"link"`, `"entry"`). */
  readonly viewName?: string | undefined;
  readonly label: string;
  readonly htmlType?: string | undefined;
  readonly step?: string | undefined;
  readonly inputMode?: string | undefined;
  /** Field validators plus any validators declared under this entry's view. */
  readonly rules: readonly UiRule[];
  readonly currency?: { readonly currency: string; readonly locale: string } | undefined;
  readonly options?: readonly string[] | undefined;
}

export interface UiGroupDescriptor {
  readonly name: string;
  readonly title?: string | undefined;
  readonly description?: string | undefined;
  /** Ordered entry keys as declared in the group's `@views`. */
  readonly order: readonly string[];
  /** Unique entries keyed by entry text, in first-appearance order. */
  readonly entries: readonly UiGroupEntryDescriptor[];
}

export interface EntityUiDescriptor {
  readonly entity: string;
  /** The address the generated routes SERVE this object at — `/subscribers`, and
   *  `/vehicles/car` for a TPH subtype. Emitted as `$path`. See {@link restPath}. */
  readonly path: string;
  /** Every field, INHERITED INCLUDED (ADR-0039 resolving `fields()`). */
  readonly fields: readonly UiFieldDescriptor[];
}

/**
 * An object's OWN pluralized resource path — the one derivation of that spelling, and the
 * input {@link restPath} composes an address from. It is NOT `$path` on its own.
 *
 * ONE rule for entities and projections alike ({@link collectionSegment}): the declared
 * `@collectionName` or the configured `naming.collections` pluralizer, snake_cased; with neither,
 * snake_case the name, then pluralize.
 * A projection used to be KEBAB-cased here while an entity was SNAKE-cased, composed in
 * the opposite ORDER, and that split was grandfathered rather than designed — the only
 * reason recorded for it was that the projection const had always emitted it. It is
 * collapsed, so `OrderSummary` is `/order_summaries` whichever it is. That renamed every
 * multi-word projection's collection URL; see CHANGELOG.
 *
 *   "Subscriber"     → "/subscribers"
 *   "WorkoutEvent"   → "/workout_events"
 *   "ProgramSummary" → "/program_summaries"   (projection — same rule)
 *
 * A TPH SUBTYPE is not addressed by this path — it is mounted under its base — so this is
 * an INPUT to {@link restPath}, not the answer. `$path` carries `restPath`; call this only
 * when you specifically want an object's own pluralized name, never to build an address.
 */
export function resourcePath(entity: MetaData): string {
  // One rule, every object kind and every port (collection-segments.json): a declared
  // @collectionName, else a configured pluralizer, snake_cased; with neither, rc.18's
  // snake_case-then-pluralize, byte-identical (rc.19 R57, fix round I3).
  return `/${collectionSegment(entity)}`;
}

/**
 * THE address the generated routes serve this object at — and therefore what the
 * `<Entity>` const emits as `$path`.
 *
 * `resourcePath` answers a different question: an object's own pluralized name. The two
 * agree for everything EXCEPT a TPH subtype, which emits no routes file of its own —
 * `routes-file.ts` mounts the whole hierarchy from the discriminator BASE, giving the
 * union read-only routes at the base path and each subtype a full CRUD set at
 * `<base path>/<route segment>`.
 *
 * `$path` used to carry `resourcePath`, so a subtype's own `$path` named an endpoint that
 * did not exist. That was not confined to prose: `agent/ui.md` printed it as fact, and the
 * TanStack `grid-hook-file.ts` builds its fetch URL from `<Entity>.$path` with no TPH
 * branch at all, so an opted-in per-subtype grid requested an address nothing served.
 * Fixing it here fixes every consumer, because every consumer reads the const.
 *
 * The composition is the same one `routes-file.ts` and `hooks-file.ts` emit as CODE
 * (`Base.$path + "/car"`); they reference the const rather than a computed string, so this
 * is the one place it can be evaluated. The SEGMENT rule is not restated —
 * `tphRouteSegment` owns it, and all three read it from there.
 */
export function restPath(entity: MetaObject): string {
  const pin = tphDiscriminatorPin(entity);
  const base = tphDiscriminatorBase(entity);
  if (pin === undefined || base === undefined) return resourcePath(entity);
  return `${resourcePath(base)}/${tphRouteSegment(pin.value)}`;
}

/**
 * Map a MetaView subtype to a real HTML `<input type=…>` value. Returns undefined for
 * views that don't map to `<input>` at all (textarea, dropdown) — consumers render the
 * right element type themselves.
 *
 * THE MAPPING IS THE ONLY SOURCE. An `@htmlType` override used to be read off the view
 * node ahead of this switch; nothing registers that attribute, so the override was
 * unreachable and this mapping was always the answer. A consumer needing a different
 * `type=` edits the emitted `<Entity>.meta.ts`, whose hand edits the merge preserves.
 */
function htmlTypeFromView(view: string, fieldSubType: string): string | undefined {
  switch (view) {
    case VIEW_SUBTYPE_TEXT:
      return "text";
    case VIEW_SUBTYPE_NUMBER:
      return numericInputControl(fieldSubType)?.htmlType ?? "number";
    case VIEW_SUBTYPE_DATE:
      // The `date` VIEW is the default for all three calendar/clock subtypes, but only a
      // calendar date fits `<input type="date">`: a timestamp needs a time as well and a
      // time of day has no date at all. Same mapping as the nested sub-form's
      // `htmlTypeForSubType` in codegen-ts-react, so the two form tiers agree.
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

function stepAttrs(subType: string): { step?: string; inputMode?: string } {
  const c = numericInputControl(subType);
  return {
    ...(c?.step !== undefined ? { step: c.step } : {}),
    ...(c?.inputMode !== undefined ? { inputMode: c.inputMode } : {}),
  };
}

/**
 * The field's validation rules, in DECLARATION ORDER — see the ordering note at the top
 * of this file.
 *
 * The field-level `@required` / `@maxLength` attrs append only when no validator child
 * already supplied that rule, so the two authoring spellings never double up.
 */
function buildFieldRules(field: MetaField, view?: MetaView | undefined): UiRule[] {
  const rules: UiRule[] = [];
  let hasRequired = false;
  let hasMaxLength = false;

  const pushValidators = (validators: ReturnType<MetaField["validators"]>): void => {
    for (const child of validators) {
      if (child.subType === VALIDATOR_SUBTYPE_REQUIRED) {
        if (!hasRequired) {
          rules.push({ kind: "required", message: `${humanize(field.name)} is required` });
          hasRequired = true;
        }
      } else if (child.subType === VALIDATOR_SUBTYPE_LENGTH) {
        const min = child.attr(VALIDATOR_ATTR_MIN);
        const max = child.attr(VALIDATOR_ATTR_MAX);
        if (typeof min === "number") {
          rules.push({ kind: "minLength", value: min, message: `Must be at least ${min} characters` });
        }
        if (typeof max === "number") {
          rules.push({ kind: "maxLength", value: max, message: `Must be ${max} characters or fewer` });
          hasMaxLength = true;
        }
      } else if (child.subType === VALIDATOR_SUBTYPE_REGEX) {
        const pattern = child.attr(VALIDATOR_ATTR_PATTERN);
        if (typeof pattern === "string") {
          rules.push({ kind: "pattern", pattern, message: "Invalid format" });
        }
      }
    }
  };

  // ADR-0039: resolving — a validator may inherit its config attrs (@min/@max/@pattern)
  // via extends.
  //
  // THE MESSAGES ARE DERIVED, NOT AUTHORED. `@message` / `@minMessage` / `@maxMessage`
  // used to be read here as overrides; no provider registers any of them, so the reads
  // were unreachable and the defaults below were always what shipped. A consumer wanting
  // different wording edits the emitted `rules` object in `<Entity>.meta.ts`, which is a
  // generated file whose hand edits the three-way merge preserves. See ADR-0023.
  pushValidators(field.validators());

  // Field-level @required attr (if not already covered by validator).
  if (!hasRequired && field.attr(FIELD_ATTR_REQUIRED) === true) {
    rules.push({ kind: "required", message: `${humanize(field.name)} is required` });
    hasRequired = true;
  }

  // Field-level @maxLength attr (if not already covered). On a field.enum it is the column
  // length, not an input rule: the member list is the rule, and every member fits.
  const maxLenAttr = field.attr(FIELD_ATTR_MAX_LENGTH);
  if (!hasMaxLength && typeof maxLenAttr === "number" && field.subType !== FIELD_SUBTYPE_ENUM) {
    rules.push({
      kind: "maxLength",
      value: maxLenAttr,
      message: `Must be ${maxLenAttr} characters or fewer`,
    });
  }

  // ADR-0075 (§4.2): a view may carry validator.* children that hold when the field is
  // entered through that view. Appended after field-level rules so existing models with
  // no view validators stay byte-for-byte identical.
  if (view !== undefined) {
    const viewValidators = view.validators();
    if (viewValidators.length > 0) pushValidators(viewValidators);
  }

  return rules;
}

/**
 * Describe one field's form presentation.
 *
 * `root` is OPTIONAL and only decides whether `nested` is filled in: resolving a
 * `field.object`'s `@objectRef` needs the run's other objects, and the two callers differ
 * — `renderEntityConstants` has no root (it is also ejected into adopter repos with a
 * fixed signature) while the docs surface does. Passing one adds a member the const
 * emitter ignores; it never changes any member the const emits.
 */
export function buildUiFieldDescriptor(
  field: MetaField,
  root?: MetaRoot,
  owner?: MetaObject,
): UiFieldDescriptor {
  // `inferViewKind` IS the resolution: the view child declared for the FORM (own or
  // inherited) wins, else the field subtype's default. This module used to keep a
  // `resolveView` that returned the same string plus the view NODE, and the node existed
  // only to read `@placeholder` / `@helpText` / `@htmlType` off it — none of which any
  // provider registers, so all three reads were unreachable. With them gone the node has
  // no reader and the two functions were the same function.
  const formView = viewForContext(field, VIEW_CONTEXT_FORM, owner);
  const view = inferViewKind(field, VIEW_CONTEXT_FORM, owner);
  const currencyMeta = currencyMetaFor(field, VIEW_CONTEXT_FORM, owner);
  const vo = root === undefined ? undefined : valueObjectFor(field, root);
  return {
    name: field.name,
    jsonName: field.effectiveJsonName,
    label: labelFor(field, VIEW_CONTEXT_FORM, owner),
    view,
    htmlType: htmlTypeFromView(view, field.subType),
    // Only the number view carries them: a field authored with another view has its own control.
    ...(view === VIEW_SUBTYPE_NUMBER ? stepAttrs(field.subType) : {}),
    rules: buildFieldRules(field, formView),
    currency: currencyMeta === null
      ? undefined
      : { currency: currencyMeta.currency, locale: currencyMeta.locale },
    // Whatever the field's view resolves to, an enum's members belong on the descriptor:
    // they are declared metadata, and withholding them is what makes a consumer hard-code
    // them. Read through the RESOLVING accessor (ADR-0039) so a field that inherits
    // `@values` from an abstract enum via `extends` carries them too.
    options: enumValues(field),
    nested: vo === undefined
      ? undefined
      : { objectRef: vo.name, isArray: field.resolvedIsArray() },
  };
}

/**
 * Describe every effective `group.views` declared on (or inherited by) `obj`.
 * Returns `[]` when the object has no view groups, so objects without groups emit nothing new.
 */
export function buildUiGroupDescriptors(obj: MetaObject): readonly UiGroupDescriptor[] {
  const groups = obj.groups();
  if (groups.length === 0) return [];
  return groups.map((group) => {
    const resolved = groupViews(obj, group.name);
    const order: string[] = [];
    const entries: UiGroupEntryDescriptor[] = [];
    const seenKeys = new Set<string>();
    for (const item of resolved) {
      if (item.field === undefined) continue;
      order.push(item.text);
      if (seenKeys.has(item.text)) continue;
      seenKeys.add(item.text);
      const view = viewKindForEntry(item.field, item.view);
      const currencyMeta = currencyMetaForEntry(item.field, item.view);
      entries.push({
        key: item.text,
        field: item.field.effectiveJsonName,
        view,
        viewName: item.view !== undefined && item.view.name.length > 0 ? item.view.name : undefined,
        label: labelForEntry(item.field, item.view),
        htmlType: htmlTypeFromView(view, item.field.subType),
        ...(view === VIEW_SUBTYPE_NUMBER ? stepAttrs(item.field.subType) : {}),
        rules: buildFieldRules(item.field, item.view),
        currency: currencyMeta === null
          ? undefined
          : { currency: currencyMeta.currency, locale: currencyMeta.locale },
        options: enumValues(item.field),
      });
    }
    const title = group.attr("title");
    const description = group.attr("description");
    return {
      name: group.name,
      title: typeof title === "string" && title.length > 0 ? title : undefined,
      description: typeof description === "string" && description.length > 0 ? description : undefined,
      order,
      entries,
    };
  });
}

/** Describe one object's whole form surface. See {@link buildUiFieldDescriptor} for `root`. */
export function buildEntityUiDescriptor(obj: MetaObject, root?: MetaRoot): EntityUiDescriptor {
  return {
    entity: obj.name,
    // `restPath`, not `resourcePath`: `$path` is the address this object is SERVED at.
    // They differ only for a TPH subtype, and for that one case `resourcePath` names an
    // endpoint nothing mounts (see restPath's note).
    path: restPath(obj),
    // ADR-0039: resolving `fields()` so inherited fields appear, exactly as the emitted
    // descriptor has always done.
    fields: flatSurfaceFields(obj).map((f) => buildUiFieldDescriptor(f, root, obj)),
  };
}

/**
 * Describe one field for `agent/ui.md`. Delegates to {@link buildUiFieldDescriptor} so
 * every unambiguous field is the exact same derivation the runtime reads; ONLY when a field
 * declares several explicitly named views, none named `"form"`, on an object with no
 * `group.views` ({@link hasAmbiguousNamedViewsForContext}), returns all named views instead
 * of failing on view selection. Every other `CodegenError` propagates untouched.
 */
export function buildAgentUiFieldDescriptor(
  field: MetaField,
  root?: MetaRoot,
  owner?: MetaObject,
): AgentUiFieldDescriptor {
  if (!hasAmbiguousNamedViewsForContext(field, VIEW_CONTEXT_FORM, owner)) {
    return buildUiFieldDescriptor(field, root, owner);
  }
  const declared = field.views();
  const currencyMeta = currencyMetaForEntry(field, undefined);
  const vo = root === undefined ? undefined : valueObjectFor(field, root);
  return {
    name: field.name,
    jsonName: field.effectiveJsonName,
    label: labelForEntry(field, undefined),
    view: declared[0]!.subType,
    htmlType: undefined,
    rules: buildFieldRules(field, undefined),
    currency: currencyMeta === null
      ? undefined
      : { currency: currencyMeta.currency, locale: currencyMeta.locale },
    options: enumValues(field),
    nested: vo === undefined
      ? undefined
      : { objectRef: vo.name, isArray: field.resolvedIsArray() },
    namedViews: declared.map((v) => ({ name: v.name, subType: v.subType })),
  };
}

/** Describe one object's UI surface for `agent/ui.md`. See {@link buildAgentUiFieldDescriptor}. */
export function buildAgentEntityUiDescriptor(
  obj: MetaObject,
  root?: MetaRoot,
): AgentEntityUiDescriptor {
  return {
    entity: obj.name,
    path: restPath(obj),
    fields: flatSurfaceFields(obj).map((f) => buildAgentUiFieldDescriptor(f, root, obj)),
  };
}
