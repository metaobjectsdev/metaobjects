// Runtime record screen descriptor builder over `MetaModelRead`.
// Produces the same leading fields, nested sections, 1:N & M:N related lists, to-one group
// sections, batched references, and `RecordActionsSpec` that `codegen-ts-react` emits.

import {
  CARDINALITY_MANY, CARDINALITY_ONE, DOC_ATTR_TITLE, FIELD_SUBTYPE_OBJECT, GROUP_ATTR_VIEWS,
  GROUP_NAME_LIST, GROUP_NAME_VIEW, IDENTITY_ATTR_FIELDS, IDENTITY_REFERENCE_ATTR_REFERENCES,
  IDENTITY_SUBTYPE_REFERENCE, RELATIONSHIP_ATTR_CARDINALITY, RELATIONSHIP_ATTR_OBJECT_REF,
  RELATIONSHIP_ATTR_SOURCE_REF_FIELD, RELATIONSHIP_ATTR_THROUGH, VIEW_SUBTYPE_HIDDEN,
  VIEW_SUBTYPE_HOTLINK, effectiveJsonNameOf,
} from "@metaobjectsdev/metadata/constants";
import type { MetaFieldRead, MetaModelRead, MetaNodeRead, MetaRead, MetaViewRead } from "../meta-read.js";
import {
  choiceEntriesFor, crudPermissionFor, entryCurrency, entryLabel, entryViewKind, findGroup, findSectionGroup, groupViews,
  isCredentialField, pkFieldsOf, referenceTargetFor, resolveObjectRef, strList, wireFieldName, wordNameOf,
} from "./group-views.js";
import { buildActionsDescriptor, type RuntimeActionDescriptor } from "./list-descriptor.js";
import type { ReferenceTargetSpec } from "./references.js";
import {
  derivedPlaceNameFor, objectAddressOf, objectVerbsOf, resolveWrittenPlace, writtenPlaceNameFor,
} from "./surface-rules.js";
import { humanizeWord } from "./words.js";

export interface RecordFieldDescriptor {
  readonly key: string; readonly field: string; readonly label: string; readonly view: string;
  readonly wordName?: string | undefined;
  readonly isArray: boolean;
  readonly currency?: { readonly currency: string; readonly locale: string } | undefined;
  readonly reference?: ReferenceTargetSpec | undefined;
  readonly link?: boolean | undefined;
}

export interface RelatedListColumnDescriptor {
  readonly key: string; readonly field: string; readonly label: string; readonly view: string;
  readonly wordName?: string | undefined;
  readonly currency?: { readonly currency: string; readonly locale: string } | undefined;
  readonly reference?: ReferenceTargetSpec | undefined;
  readonly link?: boolean | undefined; readonly linkTarget?: string | undefined;
}

export interface RelatedListDescriptor {
  readonly entryKey: string; readonly relationName: string; readonly kind: "oneToMany" | "manyToMany";
  readonly targetEntity: string; readonly targetPath: string; readonly targetGroup: string;
  readonly targetPkField: string; readonly title: string; readonly sourcePath: string;
  readonly backRefField?: string | undefined; readonly createEntity?: string | undefined;
  readonly createParentField?: string | undefined; readonly createPermission?: string | undefined;
  readonly columns: readonly RelatedListColumnDescriptor[];
}

export type RecordSectionBlockDescriptor =
  | { readonly kind: "fields"; readonly key: string; readonly entries: readonly RecordFieldDescriptor[] }
  | { readonly kind: "section"; readonly key: string; readonly groupName: string; readonly title: string; readonly entries: readonly RecordFieldDescriptor[]; readonly nestedBlocks: readonly RecordSectionBlockDescriptor[] }
  | { readonly kind: "relatedList"; readonly key: string; readonly spec: RelatedListDescriptor }
  | { readonly kind: "toOneGroup"; readonly key: string; readonly title: string; readonly fkField: string; readonly targetEntity: string; readonly targetPath: string; readonly targetGroup: string; readonly fields: readonly RecordFieldDescriptor[] };

export interface RecordActionsDescriptor {
  readonly keyFields: readonly string[];
  readonly actions: readonly RuntimeActionDescriptor[];
  readonly guarded?: boolean | undefined;
}

export interface RecordScreenDescriptor {
  readonly object: string; readonly path: string; readonly pkField: string; readonly title: string;
  readonly hasViewGroup: boolean;
  readonly leadingFields: readonly RecordFieldDescriptor[];
  readonly blocks: readonly RecordSectionBlockDescriptor[];
  readonly references: readonly { readonly fieldName: string; readonly reference: ReferenceTargetSpec }[];
  readonly relatedLists: readonly RelatedListDescriptor[];
  readonly actions?: RecordActionsDescriptor | undefined;
}

function titleOf(node: MetaNodeRead | undefined, fallback: string): string {
  const t = node?.attr(DOC_ATTR_TITLE);
  return typeof t === "string" && t.length > 0 ? t : humanizeWord(fallback);
}

function stripTarget(ref: ReferenceTargetSpec & { readonly target: MetaRead }): ReferenceTargetSpec {
  return {
    entity: ref.entity, path: ref.path, pkField: ref.pkField, choice: ref.choice,
    ...(ref.maxLimit !== undefined ? { maxLimit: ref.maxLimit } : {}),
  };
}

function resolveFkOn(model: MetaModelRead, owner: MetaRead, target: MetaRead, explicit?: unknown): string | undefined {
  if (typeof explicit === "string" && explicit.length > 0) return explicit;
  for (const id of owner.identities?.() ?? []) {
    if (id.subType !== IDENTITY_SUBTYPE_REFERENCE) continue;
    const fields = strList(id.attr(IDENTITY_ATTR_FIELDS));
    if (fields.length === 1 && resolveObjectRef(model, id.attr(IDENTITY_REFERENCE_ATTR_REFERENCES), owner.package ?? model.package) === target) {
      return fields[0];
    }
  }
  return undefined;
}

/** Build the runtime record descriptor for `objectOrName`, matching generated `<Entity>Record`. */
export function buildRecordDescriptor(
  model: MetaModelRead, objectOrName: string | MetaRead,
  opts: { readonly maxLimit?: number | undefined; readonly guarded?: boolean | undefined } = {},
): RecordScreenDescriptor {
  const object = typeof objectOrName === "string"
    ? (resolveObjectRef(model, objectOrName, model.package) ?? model.object(objectOrName))
    : objectOrName;
  if (object === undefined) throw new Error(`Model declares no object "${String(objectOrName)}".`);

  const references: { fieldName: string; reference: ReferenceTargetSpec }[] = [];
  const refSeen = new Set<string>();
  const relatedLists: RelatedListDescriptor[] = [];

  const trackReference = (fieldName: string, reference: ReferenceTargetSpec): void => {
    if (refSeen.has(`${fieldName}\0${reference.path}`)) return;
    refSeen.add(`${fieldName}\0${reference.path}`);
    references.push({ fieldName, reference });
  };

  const makeField = (owner: MetaRead, key: string, field: MetaFieldRead, view: MetaViewRead | undefined, trackRef: boolean): RecordFieldDescriptor | undefined => {
    if (isCredentialField(field)) return undefined;
    const viewKind = view?.subType ?? (field.subType === FIELD_SUBTYPE_OBJECT ? FIELD_SUBTYPE_OBJECT : entryViewKind(field, view));
    if (viewKind === VIEW_SUBTYPE_HIDDEN) return undefined;
    const ref = referenceTargetFor(model, owner, field, opts.maxLimit);
    const refSpec = ref !== undefined ? stripTarget(ref) : undefined;
    const refTitle = ref?.target.attr(DOC_ATTR_TITLE);
    const label = entryLabel(field, view, ref !== undefined ? { entity: ref.entity, title: typeof refTitle === "string" && refTitle.length > 0 ? refTitle : undefined } : undefined);
    const currency = entryCurrency(field, view);
    const wire = effectiveJsonNameOf(field);
    if (trackRef && refSpec !== undefined) trackReference(wire, refSpec);
    return {
      key, field: wire, ...wordNameOf(field), label, view: viewKind, isArray: field.isArray === true,
      ...(currency !== undefined ? { currency } : {}), ...(refSpec !== undefined ? { reference: refSpec } : {}),
      ...(refSpec !== undefined && viewKind === VIEW_SUBTYPE_HOTLINK ? { link: true } : {}),
    };
  };

  const buildRelatedList = (entryKey: string, rel: MetaNodeRead, targetGroup?: MetaNodeRead): RelatedListDescriptor | undefined => {
    if (rel.attr(RELATIONSHIP_ATTR_CARDINALITY) !== CARDINALITY_MANY) return undefined;
    const target = resolveObjectRef(model, rel.attr(RELATIONSHIP_ATTR_OBJECT_REF), object.package ?? model.package);
    if (target === undefined || target.isAbstract) return undefined;
    const targetGroupName = targetGroup?.name ?? GROUP_NAME_LIST;
    const targetPkModel = pkFieldsOf(target)[0] ?? "id";
    const targetPk = wireFieldName(target, targetPkModel);
    const title = titleOf(rel.attr(DOC_ATTR_TITLE) ? rel : targetGroup, rel.name);
    const through = rel.attr(RELATIONSHIP_ATTR_THROUGH);
    const buildCols = (omit?: string): RelatedListColumnDescriptor[] =>
      groupViews(model, target, targetGroupName).flatMap((e) => {
        if (e.kind !== "field" || e.field === undefined || isCredentialField(e.field) || e.field.name === omit) return [];
        const vk = entryViewKind(e.field, e.view);
        if (vk === VIEW_SUBTYPE_HIDDEN) return [];
        const ref = referenceTargetFor(model, target, e.field, opts.maxLimit);
        const refSpec = ref !== undefined ? stripTarget(ref) : undefined;
        const refTitle = ref?.target.attr(DOC_ATTR_TITLE);
        const label = entryLabel(e.field, e.view, ref !== undefined ? { entity: ref.entity, title: typeof refTitle === "string" && refTitle.length > 0 ? refTitle : undefined } : undefined);
        const currency = entryCurrency(e.field, e.view);
        const linkTarget = vk === VIEW_SUBTYPE_HOTLINK
          ? (ref !== undefined ? derivedPlaceNameFor(model, ref.target, GROUP_NAME_VIEW) : e.field.name === targetPkModel ? derivedPlaceNameFor(model, target, GROUP_NAME_VIEW) : undefined)
          : undefined;
        return [{ key: e.text, field: effectiveJsonNameOf(e.field), ...wordNameOf(e.field), label, view: vk, ...(currency ? { currency } : {}), ...(refSpec ? { reference: refSpec } : {}), ...(linkTarget ? { link: true, linkTarget } : {}) }];
      });

    if (typeof through === "string" && through.length > 0) {
      const junction = resolveObjectRef(model, through, object.package ?? model.package);
      const createParentModel = junction !== undefined ? resolveFkOn(model, junction, object) : undefined;
      const createParentField = createParentModel !== undefined && junction !== undefined ? wireFieldName(junction, createParentModel) : undefined;
      const canCreate = junction !== undefined && objectVerbsOf(model, junction).has("create");
      return {
        entryKey, relationName: rel.name, kind: "manyToMany", targetEntity: target.name, targetPath: objectAddressOf(model, target),
        targetGroup: targetGroupName, targetPkField: targetPk, title, sourcePath: objectAddressOf(model, object),
        ...(canCreate ? { createEntity: junction.name, createPermission: crudPermissionFor(model, junction, "create"), ...(createParentField ? { createParentField } : {}) } : {}),
        columns: buildCols(),
      };
    }
    const backRefModel = resolveFkOn(model, target, object, rel.attr(RELATIONSHIP_ATTR_SOURCE_REF_FIELD));
    if (backRefModel === undefined) return undefined;
    const backRefField = wireFieldName(target, backRefModel);
    const canCreate = objectVerbsOf(model, target).has("create");
    return {
      entryKey, relationName: rel.name, kind: "oneToMany", targetEntity: target.name, targetPath: objectAddressOf(model, target),
      targetGroup: targetGroupName, targetPkField: targetPk, title, sourcePath: objectAddressOf(model, object), backRefField,
      ...(canCreate ? { createEntity: target.name, createParentField: backRefField, createPermission: crudPermissionFor(model, target, "create") } : {}),
      columns: buildCols(backRefModel),
    };
  };

  const viewGroup = findGroup(object, GROUP_NAME_VIEW);
  const leadingFields: RecordFieldDescriptor[] = [];
  const blocks: RecordSectionBlockDescriptor[] = [];

  if (viewGroup === undefined) {
    for (const f of object.fields()) {
      const views = f.views();
      const recView = views.length <= 1 ? views[0] : (views.find((v) => v.name === "record") ?? views[0]);
      const e = makeField(object, f.name, f, recView, true);
      if (e !== undefined) leadingFields.push(e);
    }
  } else {
    const fieldMap = new Map(object.fields().map((f) => [f.name, f] as const));
    const relMap = new Map((object.relationships?.() ?? []).map((r) => [r.name, r] as const));
    const visiting = new Set<string>([viewGroup.name]);

    const walk = (g: MetaNodeRead, topLevel: boolean): { entries: RecordFieldDescriptor[]; blocks: RecordSectionBlockDescriptor[] } => {
      const ownEntries: RecordFieldDescriptor[] = [];
      const ownBlocks: RecordSectionBlockDescriptor[] = [];
      let pending: RecordFieldDescriptor[] = [];
      let seenBlock = false;
      const flush = () => {
        if (pending.length === 0) return;
        if (topLevel && !seenBlock) leadingFields.push(...pending);
        else if (!topLevel && ownBlocks.length === 0) ownEntries.push(...pending);
        else ownBlocks.push({ kind: "fields", key: pending[0]!.key, entries: pending });
        pending = [];
      };
      for (const text of strList(g.attr(GROUP_ATTR_VIEWS))) {
        const dot = text.indexOf(".");
        if (dot < 0) {
          const f = fieldMap.get(text);
          if (f !== undefined) { const e = makeField(object, text, f, f.views()[0], true); if (e) pending.push(e); continue; }
          const rel = relMap.get(text);
          if (rel !== undefined) {
            if (rel.attr(RELATIONSHIP_ATTR_CARDINALITY) === CARDINALITY_MANY) {
              const spec = buildRelatedList(text, rel);
              if (spec) { flush(); seenBlock = true; relatedLists.push(spec); ownBlocks.push({ kind: "relatedList", key: text, spec }); }
            } else {
              const target = resolveObjectRef(model, rel.attr(RELATIONSHIP_ATTR_OBJECT_REF), object.package ?? model.package);
              const fk = target ? resolveFkOn(model, object, target, rel.attr(RELATIONSHIP_ATTR_SOURCE_REF_FIELD)) : undefined;
              const fkField = fk ? fieldMap.get(fk) : undefined;
              if (target !== undefined && fkField !== undefined && !isCredentialField(fkField)) {
                const reference: ReferenceTargetSpec = {
                  entity: target.name, path: objectAddressOf(model, target), pkField: wireFieldName(target, pkFieldsOf(target)[0] ?? "id"),
                  choice: choiceEntriesFor(model, target), ...(opts.maxLimit !== undefined ? { maxLimit: opts.maxLimit } : {}),
                };
                const fkWire = effectiveJsonNameOf(fkField);
                trackReference(fkWire, reference);
                pending.push({ key: text, field: fkWire, ...wordNameOf(fkField), label: titleOf(rel, rel.name), view: VIEW_SUBTYPE_HOTLINK, isArray: fkField.isArray === true, reference, link: true });
              }
            }
            continue;
          }
          const sub = findSectionGroup(object, text);
          if (sub !== undefined && !visiting.has(sub.name)) {
            flush(); seenBlock = true; visiting.add(sub.name);
            const inner = walk(sub, false);
            visiting.delete(sub.name);
            ownBlocks.push({ kind: "section", key: sub.name, groupName: sub.name, title: titleOf(sub, sub.name), entries: inner.entries, nestedBlocks: inner.blocks });
          }
        } else {
          const left = text.slice(0, dot); const right = text.slice(dot + 1);
          const f = fieldMap.get(left); const v = f?.views().find((x) => x.name === right);
          if (f !== undefined && v !== undefined) { const e = makeField(object, text, f, v, true); if (e) pending.push(e); continue; }
          const rel = relMap.get(left);
          const target = rel ? resolveObjectRef(model, rel.attr(RELATIONSHIP_ATTR_OBJECT_REF), object.package ?? model.package) : undefined;
          const tg = target ? findGroup(target, right) : undefined;
          if (rel && target && tg) {
            if (rel.attr(RELATIONSHIP_ATTR_CARDINALITY) === CARDINALITY_MANY) {
              const spec = buildRelatedList(text, rel, tg);
              if (spec) { flush(); seenBlock = true; relatedLists.push(spec); ownBlocks.push({ kind: "relatedList", key: text, spec }); }
            } else if (rel.attr(RELATIONSHIP_ATTR_CARDINALITY) === CARDINALITY_ONE) {
              const fkField = resolveFkOn(model, object, target, rel.attr(RELATIONSHIP_ATTR_SOURCE_REF_FIELD));
              if (fkField) {
                flush(); seenBlock = true;
                const fields: RecordFieldDescriptor[] = [];
                for (const e of groupViews(model, target, tg.name)) {
                  if (e.kind !== "field" || e.field === undefined) continue;
                  const built = makeField(target, e.text, e.field, e.view, false);
                  if (built !== undefined) fields.push(built);
                }
                ownBlocks.push({ kind: "toOneGroup", key: text, title: titleOf(tg.attr(DOC_ATTR_TITLE) ? tg : rel, rel.name), fkField: wireFieldName(object, fkField), targetEntity: target.name, targetPath: objectAddressOf(model, target), targetGroup: tg.name, fields });
              }
            }
          }
        }
      }
      flush();
      return { entries: ownEntries, blocks: ownBlocks };
    };
    blocks.push(...walk(viewGroup, true).blocks);
  }

  const namedViewActions: string[] = [];
  const viewPages: RuntimeActionDescriptor[] = [];
  if (viewGroup !== undefined) {
    for (const e of groupViews(model, object, GROUP_NAME_VIEW)) {
      if (e.kind === "action") namedViewActions.push(e.text);
      else if (e.kind === "unresolved") {
        const place = resolveWrittenPlace(model, e.text, object.package ?? model.package);
        if (place !== undefined) {
          namedViewActions.push(e.text);
          const pt = place.attr(DOC_ATTR_TITLE);
          viewPages.push({ name: e.text, word: e.text, ...(typeof pt === "string" && pt.length > 0 ? { title: pt } : {}), on: "list", place: writtenPlaceNameFor(model, place) });
        }
      }
    }
  }
  const listPlace = derivedPlaceNameFor(model, object, GROUP_NAME_LIST);
  const ownActions = buildActionsDescriptor(model, object)
    .filter((a) => a.on === "row" && (namedViewActions.length === 0 || namedViewActions.includes(a.name)))
    .map((a): RuntimeActionDescriptor => (a.name === "delete" && listPlace !== undefined ? { ...a, opens: { place: listPlace, replace: true } } : a));
  const mergedActions = [...ownActions, ...viewPages.filter((p) => !ownActions.some((a) => a.name === p.name))];
  const keyFields = pkFieldsOf(object).map((k) => wireFieldName(object, k));

  return {
    object: object.name, path: objectAddressOf(model, object), pkField: keyFields[0] ?? "id", title: titleOf(object, object.name),
    hasViewGroup: viewGroup !== undefined, leadingFields, blocks, references, relatedLists,
    ...(mergedActions.length > 0 && keyFields.length > 0
      ? { actions: { keyFields, actions: mergedActions, ...(opts.guarded === true ? { guarded: true } : {}) } }
      : {}),
  };
}
