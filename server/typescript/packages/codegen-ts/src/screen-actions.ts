// The actions the generated screens of an object offer, read from the model: edit, its state
// changes, the commands that target it, and delete. A list and a record draw the same ones.
// Nothing here is declared for a screen; it all follows from the API's operations, the declared
// transitions, the groups and the references.

import {
  ACTION_ATTR_CONFIRM,
  API_GUARD_REQUIRED,
  GROUP_NAME_LIST,
  GROUP_NAME_UPDATE,
  GROUP_NAME_VIEW,
  IDENTITY_REFERENCE_ATTR_REFERENCES,
  ORIGIN_PASSTHROUGH_ATTR_FROM,
  ORIGIN_SUBTYPE_PASSTHROUGH,
  TYPE_API,
  TYPE_OPERATION,
  TYPE_ORIGIN,
  actionPlaceTarget,
  apiGuardOf,
  crudPermission,
  derivedPlaceName,
  entityTransitions,
  groupPlaceName,
  groupViews,
  isMetaObject,
  refTarget,
  resolveGroupPlaceEntry,
  type MetaData,
  type MetaField,
  type MetaObject,
  type MetaRoot,
  type PlaceTarget,
} from "@metaobjectsdev/metadata";
import { crossEntitySpecifier } from "./import-path.js";
import { effectivePackage } from "./docs-paths.js";
import { CodegenError } from "./errors.js";
import { flatKeyOfPath, flatSurfaceFields } from "./flattened.js";
import { currencyMetaFor } from "./templates/field-meta.js";
import { actionJsonNames, hasJsonNames } from "./templates/json-names.js";
import { VIEW_CONTEXT_RECORD } from "./view-context.js";
import type { GenContext } from "./generator.js";
import type { RenderContext } from "./render-context.js";
import {
  serviceModelOf,
  type ServiceEntity,
  type ServiceOperation,
  type ServiceTransitionCommand,
} from "./service-walk.js";
import { importType } from "./writer/ts-fragment.js";
import { json, props, str, type Props, type TsWriter } from "./writer/ts-writer.js";

/** The names a row of `obj` carries its key under. */
export function keyFieldsOf(obj: MetaObject): string[] {
  return (obj.primaryIdentity()?.fields ?? []).map((f) => flatKeyOfPath(obj, f));
}

/** `field` and every field it extends, nearest first. */
function lineageOf(field: MetaField): MetaData[] {
  const out: MetaData[] = [];
  for (let f: MetaData | undefined = field; f !== undefined; f = f.superResolved) out.push(f);
  return out;
}

/** True when a row's `field` holds the key of one `target`. */
export function carriesKeyOf(obj: MetaObject, field: MetaField, target: MetaObject): boolean {
  const pk = target.primaryIdentity()?.fields ?? [];
  if (pk.length !== 1) return false;
  const isTargetKey = (f: MetaData | undefined): boolean =>
    f !== undefined && f.name === pk[0] && (f.parent === target || target.fields().some((own) => own === f));

  const lineage = lineageOf(field);
  // It extends the target's key.
  if (lineage.some((f) => f !== field && isTargetKey(f))) return true;
  // It reads the target's key through a relationship.
  for (const origin of field.children()) {
    if (origin.type !== TYPE_ORIGIN || origin.subType !== ORIGIN_SUBTYPE_PASSTHROUGH) continue;
    if (isTargetKey(refTarget(origin, ORIGIN_PASSTHROUGH_ATTR_FROM))) return true;
  }
  // It, or the entity field a projection borrows it from, is a reference to the target.
  return lineage.some((f) => {
    const owner = f === field ? obj : f.parent;
    if (owner === undefined || !isMetaObject(owner)) return false;
    return owner.referenceIdentities().some((ref) =>
      ref.fields.length === 1
      && flatKeyOfPath(owner, ref.fields[0]!) === f.name
      && refTarget(ref, IDENTITY_REFERENCE_ATTR_REFERENCES) === target);
  });
}

/** Whether opening `target` needs to know which record. */
export function takesKey(target: PlaceTarget): boolean {
  return target.screenKind === undefined || target.screenKind === GROUP_NAME_VIEW || target.screenKind === GROUP_NAME_UPDATE;
}

/**
 * Which fields of a row of `obj` are the key of `target`'s object: its own key, or the one field
 * that refers to it. Undefined when no field, or more than one, could be meant.
 */
export function keyCarriersIn(obj: MetaObject, target: MetaObject): string[] | undefined {
  if (obj === target) return keyFieldsOf(obj);
  const carriers = flatSurfaceFields(obj).filter((f) => carriesKeyOf(obj, f, target));
  return carriers.length === 1 ? [carriers[0]!.name] : undefined;
}

/** Where an action goes once it succeeded, and what says which record. */
export interface ScreenActionOpens {
  place: string;
  from?: "result" | "row";
  key?: string[];
  replace?: true;
}

/** One action a screen of an object offers. `ScreenActionSpec` of `runtime-web` is its emitted form. */
export interface ScreenActionEntry {
  name: string;
  word: string;
  title?: string;
  on: "row" | "list" | "selection";
  method?: string;
  path?: string;
  keyField?: string;
  keysField?: string;
  permission?: string;
  confirm?: true;
  danger?: true;
  when?: { field: string; in: string[] };
  /** The input whose generated form asks for what the command needs. */
  form?: MetaObject;
  place?: string;
  opens?: ScreenActionOpens;
  showResult?: true;
  /** How the money in the answer is written, by the answer's field. */
  money?: Record<string, { currency: string; locale: string }>;
  /** What it sends and answers, when either has a field whose JSON name differs. */
  jsonNames?: { readonly input?: MetaObject; readonly result?: MetaObject };
}

/** Whether this run generates the form of a command's input beside the screens that offer it. */
export type HasInputForm = (input: MetaObject) => boolean;

/**
 * The inputs `formFile()` writes a form for in this run. A screen imports the form as a sibling,
 * so only a `formFile()` that writes to the screen's own target counts.
 */
export function inputFormsOf(ctx: GenContext, target: string | undefined): HasInputForm {
  const forms = ctx.generators?.find((g) => g.name === "form-file" && g.target === target);
  return (input) => forms !== undefined && (forms.filter?.(input) ?? true);
}

function titleOf(node: MetaData): { title?: string } {
  const title = node.attr("title");
  return typeof title === "string" && title !== "" ? { title } : {};
}

/** What the button to the `update` place says when `words` has nothing. */
const EDIT_LABEL = "Edit";

const PATH_KEY = /:[A-Za-z_]\w*/;

/**
 * The input field that takes the keys of the selected rows: the list that borrows the key of
 * `entity` by `extends`, else one named `ids`, `<key>s` or `<entity><Key>s`.
 */
function keysFieldOf(op: ServiceOperation, entity: MetaObject): MetaField | undefined {
  const input = op.input!;
  if (op.inputKeyListField !== undefined) return input.fields().find((f) => f.name === op.inputKeyListField);
  const key = entity.fields().find((f) => f.name === entity.primaryIdentity()?.fields[0]);
  if (key === undefined || entity.primaryIdentity()?.fields.length !== 1) return undefined;
  const lcEntity = entity.name.charAt(0).toLowerCase() + entity.name.slice(1);
  const names = new Set(["ids", `${key.name}s`, `${lcEntity}${key.name.charAt(0).toUpperCase()}${key.name.slice(1)}s`]);
  return input.fields().find((f) => f.resolvedIsArray() && f.subType === key.subType && names.has(f.name));
}

function operationNodes(root: MetaRoot): Map<string, MetaData> {
  const out = new Map<string, MetaData>();
  for (const api of root.childrenOfType(TYPE_API)) {
    for (const op of api.childrenOfType(TYPE_OPERATION)) {
      const key = `${effectivePackage(api)}\0${op.name}`;
      if (!out.has(key)) out.set(key, op);
    }
  }
  return out;
}

function opensOf(
  what: string,
  entity: MetaObject,
  answer: MetaObject | undefined,
  row: MetaObject | undefined,
  node: MetaData,
  root: MetaRoot,
): ScreenActionOpens | undefined {
  const target = actionPlaceTarget(root, node);
  if (target === undefined) return undefined;
  if (!takesKey(target)) return { place: target.place };
  const object = target.object;
  if (object === undefined || !isMetaObject(object)) {
    return row === undefined ? { place: target.place } : { place: target.place, from: "row", key: keyFieldsOf(row) };
  }
  for (const [from, source] of [["result", answer], ["row", row]] as const) {
    const key = source === undefined ? undefined : keyCarriersIn(source, object);
    if (key !== undefined && key.length > 0) return { place: target.place, from, key };
  }
  throw new CodegenError(
    `${what} opens ${target.place}, but neither its answer nor the ${entity.name} it acts on has exactly one ` +
      `field that says which ${object.name}. Let it answer ${object.name}, or open a place that needs no key.`,
  );
}

/** The renamed types of what an action sends and answers. */
function jsonNamesOfAction(input: MetaObject | undefined, result: MetaObject | undefined): Pick<ScreenActionEntry, "jsonNames"> {
  const renamed = {
    ...(input !== undefined && hasJsonNames(input) ? { input } : {}),
    ...(result !== undefined && hasJsonNames(result) ? { result } : {}),
  };
  return Object.keys(renamed).length === 0 ? {} : { jsonNames: renamed };
}

/** The currency and locale of each money field of a command's answer, as a record writes them. */
function moneyOf(answer: MetaObject): { money?: Record<string, { currency: string; locale: string }> } {
  const money = answer.fields().flatMap((f) => {
    const meta = currencyMetaFor(f, VIEW_CONTEXT_RECORD, answer);
    return meta === null ? [] : [[f.name, { currency: meta.currency, locale: meta.locale }] as const];
  });
  return money.length === 0 ? {} : { money: Object.fromEntries(money) };
}

function commandAction(
  op: ServiceOperation,
  node: MetaData,
  entity: MetaObject,
  root: MetaRoot,
  hasInputForm: HasInputForm,
  warnings: string[],
): ScreenActionEntry | undefined {
  const keys = !op.keyed && op.input !== undefined ? keysFieldOf(op, entity) : undefined;
  const asked = (op.input?.fields() ?? []).filter((f) => f.name !== op.inputKeyField && f !== keys);
  if (asked.length > 0 && !hasInputForm(op.input!)) {
    warnings.push(
      `no screen offers command ${op.name}: it asks for ${op.input!.name}, and this run generates no form for it. ` +
        `Add formFile() to the generators, writing to the same target.`,
    );
    return undefined;
  }
  const fields = new Set(op.transitions.map((t) => t.field));
  const from = [...new Set(op.transitions.flatMap((t) => [...t.from]))];
  const answer = op.many ? undefined : op.output;
  const opens = opensOf(`command ${op.name}`, entity, answer, op.keyed ? entity : undefined, node, root);
  return {
    name: op.name,
    word: `${entity.name}.${op.name}`,
    ...titleOf(node),
    on: op.keyed ? "row" : keys !== undefined ? "selection" : "list",
    method: op.method,
    path: op.keyed ? op.path.replace(PATH_KEY, ":key") : op.path,
    ...(op.keyed && op.inputKeyField !== undefined ? { keyField: op.inputKeyField } : {}),
    ...(keys !== undefined ? { keysField: keys.name } : {}),
    ...(op.permission !== undefined ? { permission: op.permission } : {}),
    ...(node.attr(ACTION_ATTR_CONFIRM) === true ? { confirm: true as const } : {}),
    ...(fields.size === 1 && from.length > 0 ? { when: { field: [...fields][0]!, in: from } } : {}),
    ...(asked.length > 0 ? { form: op.input! } : {}),
    ...(opens !== undefined ? { opens } : {}),
    ...(op.output !== undefined && op.output !== entity && opens === undefined
      ? { showResult: true as const, ...moneyOf(op.output) }
      : {}),
    ...jsonNamesOfAction(op.input, op.output),
  };
}

/** The button of a state change no command claims: it takes the record's key and makes the move. */
function transitionAction(
  command: ServiceTransitionCommand,
  node: MetaData,
  service: ServiceEntity,
  root: MetaRoot,
): ScreenActionEntry {
  const { name, field, from } = command.transition;
  const entity = service.obj;
  const opens = opensOf(`state change ${entity.name}.${name}`, entity, entity, entity, node, root);
  return {
    name,
    word: `${entity.name}.${name}`,
    ...titleOf(node),
    on: "row",
    method: "POST",
    path: `${service.path}/:key/${name}`,
    ...(command.permission !== undefined ? { permission: command.permission } : {}),
    ...(node.attr(ACTION_ATTR_CONFIRM) === true ? { confirm: true as const } : {}),
    when: { field, in: [...from] },
    ...(opens !== undefined ? { opens } : {}),
    ...jsonNamesOfAction(undefined, entity),
  };
}

/** The service of `entity`: what its routes serve, and the state changes they run. */
export function serviceEntityOf(entity: MetaObject, root: MetaRoot): ServiceEntity | undefined {
  return serviceModelOf(root).flatMap((p) => [...p.entities]).find((e) => e.obj === entity);
}

/** The API refuses what no permission allows, so a screen without `can` offers nothing guarded. */
export function isApiGuarded(root: MetaRoot): boolean {
  return apiGuardOf(root) === API_GUARD_REQUIRED;
}

/**
 * Every action the screens of `entity` offer, in the order they are drawn: edit, the state
 * changes, the commands, delete. What the run cannot offer is said in `warnings`.
 */
export function screenActionsOf(
  entity: MetaObject,
  root: MetaRoot,
  hasInputForm: HasInputForm,
  warnings: string[],
): ScreenActionEntry[] {
  const service = serviceEntityOf(entity, root);
  if (service === undefined) return [];
  const actions: ScreenActionEntry[] = [];

  const updatePlace = derivedPlaceName(root, entity, GROUP_NAME_UPDATE);
  if (updatePlace !== undefined && service.verbs.includes("update")) {
    actions.push({ name: "update", word: `${entity.name}.update`, title: EDIT_LABEL, on: "row", place: updatePlace, permission: crudPermission(entity, "update") });
  }
  const transitions = new Map(entityTransitions(entity).map((t) => [t.name, t]));
  for (const command of service.commands) {
    const node = transitions.get(command.transition.name);
    if (node !== undefined) actions.push(transitionAction(command, node, service, root));
  }
  const nodes = operationNodes(root);
  for (const pkg of serviceModelOf(root)) {
    for (const op of pkg.operations) {
      if (op.kind !== "command" || op.target?.obj !== entity) continue;
      const node = nodes.get(`${pkg.package}\0${op.name}`);
      if (node === undefined) continue;
      const action = commandAction(op, node, entity, root, hasInputForm, warnings);
      if (action !== undefined) actions.push(action);
    }
  }
  if (service.verbs.includes("delete")) {
    actions.push({
      name: "delete",
      word: `${entity.name}.delete`,
      on: "row",
      method: "DELETE",
      path: `${service.path}/:key`,
      confirm: true,
      danger: true,
      permission: crudPermission(entity, "delete"),
    });
  }
  return actions;
}

/** What one group of `entity` names among its actions, and the pages it opens. */
export interface GroupActions {
  /** The names, in the group's order; undefined when it names no action, so the defaults apply. */
  readonly named: string[] | undefined;
  /** A button for each page the group names. */
  readonly pages: ScreenActionEntry[];
}

export function groupActionsOf(entity: MetaObject, root: MetaRoot, group: string, warnings: string[]): GroupActions {
  if (entity.group(group) === undefined) return { named: undefined, pages: [] };
  const drawn = new Set(serviceEntityOf(entity, root)?.commands.map((c) => c.transition.name));
  const named: string[] = [];
  const pages: ScreenActionEntry[] = [];
  let namesAny = false;
  for (const entry of groupViews(entity, group)) {
    if (entry.kind === "action") {
      namesAny = true;
      if (entry.actionKind === "transition" && !drawn.has(entry.text)) {
        warnings.push(
          `group "${group}" of ${entity.name} names the state change "${entry.text}", which has no route of its own: ` +
            `a command makes it, or ${entity.name} is read-only here. Name the command that makes it.`,
        );
      } else {
        named.push(entry.text);
      }
      continue;
    }
    const target = entry.kind === "unresolved" ? resolveGroupPlaceEntry(root, entity, entry.text) : undefined;
    const place = target === undefined ? undefined : groupPlaceName(root, entity, entry.text);
    if (target === undefined || place === undefined) continue;
    namesAny = true;
    named.push(entry.text);
    pages.push({ name: entry.text, word: entry.text, ...titleOf(target), on: "list", place });
  }
  return { named: namesAny ? named : undefined, pages };
}

/** Where the parts of an action come from in one UI framework. */
export interface ScreenActionParts {
  /** The module the file imports `JsonNames` from. */
  readonly runtime: string;
  /** What the generated form of `input` is called, and the file it is in. */
  readonly form: (input: string) => { readonly name: string; readonly file: string };
}

const REACT_ACTION_PARTS: ScreenActionParts = {
  runtime: "@metaobjectsdev/runtime-web",
  form: (input) => ({ name: `${input}Form`, file: `${input}.form` }),
};

export const ANGULAR_ACTION_PARTS: ScreenActionParts = {
  runtime: "@metaobjectsdev/angular",
  form: (input) => ({ name: `${input}FormComponent`, file: `${input}.form.component` }),
};

/** `action` as the members of the emitted `ScreenActionSpec`, importing the form it names. */
export function writeScreenAction(
  w: TsWriter, action: ScreenActionEntry, entity: MetaObject, ctx: RenderContext, parts = REACT_ACTION_PARTS,
): Props {
  const { form, jsonNames, ...rest } = action;
  const out = props();
  for (const [key, value] of Object.entries(rest)) out.set(key, typeof value === "string" ? str(value) : json(value));
  if (form !== undefined) {
    const { name, file } = parts.form(ctx.valueObjectEmittedName(form));
    out.set("form", w.use(name, crossEntitySpecifier(ctx.outputLayout, effectivePackage(entity), effectivePackage(form), file, ctx.extStyle)));
  }
  const names = actionJsonNames(w, jsonNames?.input, jsonNames?.result, importType("JsonNames", parts.runtime));
  if (names !== undefined) out.set("jsonNames", names);
  return out;
}

/** The actions of one record of `entity`, as a generated record draws them. */
export interface RecordActions {
  readonly keyFields: string[];
  readonly actions: ScreenActionEntry[];
  readonly guarded: boolean;
}

/**
 * What a record of `entity` offers: everything that acts on one record, or exactly the actions its
 * `view` group names. Undefined when that is nothing. A deleted record gives way to its list.
 */
export function recordActionsOf(
  entity: MetaObject,
  root: MetaRoot,
  hasInputForm: HasInputForm,
  warnings: string[],
): RecordActions | undefined {
  const { named, pages } = groupActionsOf(entity, root, GROUP_NAME_VIEW, warnings);
  const listPlace = derivedPlaceName(root, entity, GROUP_NAME_LIST);
  const own = screenActionsOf(entity, root, hasInputForm, warnings)
    .filter((a) => a.on === "row" && (named === undefined || named.includes(a.name)))
    .map((a): ScreenActionEntry =>
      a.name === "delete" && listPlace !== undefined ? { ...a, opens: { place: listPlace, replace: true } } : a);
  const actions = [...own, ...pages.filter((page) => !own.some((a) => a.name === page.name))];
  for (const name of named ?? []) {
    if (actions.some((a) => a.name === name)) continue;
    warnings.push(
      `group "${GROUP_NAME_VIEW}" of ${entity.name} names "${name}", which does not act on one ${entity.name}, so a record cannot offer it.`,
    );
  }
  const keyFields = keyFieldsOf(entity);
  return actions.length === 0 || keyFields.length === 0
    ? undefined
    : { keyFields, actions, guarded: isApiGuarded(root) };
}
