// Shared codegen walk for view-group sections, related lists (1:N and M:N), and
// reference-by-choice metadata (ADR-0075 build 11).
//
// Kept in its own small template module so sibling builds (`mo-ui-forms-whole`,
// `mo-ui-list-whole`) do not collide in `view-context.ts` or `field-meta.ts`.

import {
  apiPaginationOf,
  CARDINALITY_MANY,
  CARDINALITY_ONE,
  GROUP_ATTR_VIEWS,
  GROUP_NAME_CHOICE,
  GROUP_NAME_CREATE,
  GROUP_NAME_LIST,
  GROUP_NAME_UPDATE,
  GROUP_NAME_VIEW,
  IDENTITY_REFERENCE_ATTR_REFERENCES,
  OBJECT_SUBTYPE_ENTITY,
  RELATIONSHIP_ATTR_CARDINALITY,
  RELATIONSHIP_ATTR_OBJECT_REF,
  RELATIONSHIP_ATTR_SOURCE_REF_FIELD,
  RELATIONSHIP_ATTR_THROUGH,
  VIEW_SUBTYPE_HIDDEN,
  VIEW_SUBTYPE_HOTLINK,
  crudPermission,
  deriveM2MFields,
  groupViews,
  isMetaObject,
  refTarget,
  resolveRelationshipReference,
  type MetaData,
  type MetaField,
  type MetaObject,
  type MetaRelationship,
  type MetaRoot,
  type MetaView,
} from "@metaobjectsdev/metadata";
import { flatKeyOfPath, flatSurfaceFields } from "../flattened.js";
import { getPkInfo } from "../pk-resolver.js";
import { isProjection } from "../projection/projection-detector.js";
import type { RenderContext } from "../render-context.js";
import { resolveInverseFkField } from "../relation-resolver.js";
import { hasItemRoute, isCredentialField } from "../api-surface.js";
import { VIEW_CONTEXT_RECORD, viewForContext } from "../view-context.js";
import { restPath } from "./entity-ui-descriptor.js";
import {
  currencyMetaFor,
  currencyMetaForEntry,
  humanize,
  inferViewKind,
  labelFor,
  labelForEntry,
  viewKindForEntry,
} from "./field-meta.js";

/** True when any object in `root` declares or inherits at least one `group.views`. */
export function modelHasAnyGroup(root: MetaRoot | undefined): boolean {
  if (root === undefined) return false;
  return root.objects().some((obj) => obj.groups().length > 0);
}

/**
 * True when the generated forms of a model made of `objects` are whole forms, which load and save
 * by themselves: any object has a `group.views`, or a view carries a validator.
 */
export function drawsWholeForms(objects: readonly MetaObject[]): boolean {
  return objects.some((obj) =>
    obj.groups().length > 0
    || obj.fields().some((field) => field.views().some((view) => view.validators().length > 0)));
}

/** One entry of a target entity's `choice` group. */
export interface ChoiceEntryMeta {
  readonly key: string;
  readonly field: string;
  readonly view: string;
  readonly currency?: { readonly currency: string; readonly locale: string } | undefined;
}

/** Resolved metadata for a reference field's target entity and its `choice` display. */
export interface ReferenceTargetMeta {
  readonly entity: string;
  readonly target: MetaObject;
  readonly path: string;
  readonly pkField: string;
  readonly choice: readonly ChoiceEntryMeta[];
  /** The configured `api.pagination.maxLimit`, when one is set. */
  readonly maxLimit?: number | undefined;
}

/** Compute the ordered `choice` entries for `target` via `groupViews(target, "choice")`. */
export function choiceEntriesFor(target: MetaObject, ctx: RenderContext): ChoiceEntryMeta[] {
  const out: ChoiceEntryMeta[] = [];
  for (const entry of groupViews(target, GROUP_NAME_CHOICE)) {
    if (entry.field === undefined) continue;
    if (isCredentialField(entry.field)) continue;
    const viewKind = viewKindForEntry(entry.field, entry.view);
    if (viewKind === VIEW_SUBTYPE_HIDDEN) continue;
    const currency = currencyMetaForEntry(entry.field, entry.view) ?? undefined;
    out.push({
      key: entry.text,
      field: entry.field.effectiveJsonName,
      view: viewKind,
      ...(currency !== undefined ? { currency } : {}),
    });
  }
  if (out.length === 0) {
    const pkModel = getPkInfo(target, ctx).fieldName;
    const pkField = flatSurfaceFields(target).find((f) => f.name === pkModel)?.effectiveJsonName ?? pkModel;
    out.push({ key: pkField, field: pkField, view: "text" });
  }
  return out;
}

/**
 * Resolve reference-target metadata for `field` on `entity` when `field` is the sole
 * column of an `identity.reference` targeting a concrete object with an item route.
 */
export function referenceTargetForField(
  entity: MetaObject,
  field: MetaField,
  ctx: RenderContext,
): ReferenceTargetMeta | undefined {
  for (const ref of entity.referenceIdentities()) {
    if (ref.fields.length !== 1) continue;
    const fkField = flatKeyOfPath(entity, ref.fields[0]!);
    if (fkField !== field.name) continue;
    const target = refTarget(ref, IDENTITY_REFERENCE_ATTR_REFERENCES);
    if (!isMetaObject(target) || target.isAbstract) continue;
    if (!hasItemRoute(target)) continue;
    const pk = getPkInfo(target, ctx);
    const pkWire = flatSurfaceFields(target).find((f) => f.name === pk.fieldName)?.effectiveJsonName ?? pk.fieldName;
    return {
      entity: target.name,
      target,
      path: restPath(target),
      pkField: pkWire,
      choice: choiceEntriesFor(target, ctx),
      maxLimit: apiPaginationOf(ctx.loadedRoot)?.maxLimit,
    };
  }
  return undefined;
}

/**
 * Resolve a reference field's label (§7.4): explicit view/field `@title` wins; otherwise a
 * reference field takes the name of what it points to (or strips trailing `Id` for a
 * role-named reference such as `assignedToId`).
 */
export function referenceFieldLabel(
  field: MetaField,
  view: MetaView | undefined,
  refMeta: ReferenceTargetMeta,
): string {
  const viewTitle = view?.attr("title");
  if (typeof viewTitle === "string" && viewTitle.length > 0) return viewTitle;
  const fieldTitle = field.attr("title");
  if (typeof fieldTitle === "string" && fieldTitle.length > 0) return fieldTitle;
  const lowerField = field.name.toLowerCase();
  const lowerTarget = refMeta.entity.toLowerCase();
  if (lowerField === `${lowerTarget}id` || lowerField === lowerTarget) {
    const targetTitle = refMeta.target.attr("title");
    if (typeof targetTitle === "string" && targetTitle.length > 0) return targetTitle;
    return humanize(refMeta.entity);
  }
  if (field.name.endsWith("Id") && field.name.length > 2) {
    return humanize(field.name.slice(0, -2));
  }
  return humanize(field.name);
}

/** One column of a related list section rendered inside a record. */
export interface RelatedListColumnMeta {
  readonly key: string;
  readonly field: string;
  readonly wordName?: string | undefined;
  readonly label: string;
  readonly view: string;
  readonly currency?: { readonly currency: string; readonly locale: string } | undefined;
  readonly reference?: ReferenceTargetMeta | undefined;
  readonly link?: boolean | undefined;
  readonly linkTarget?: string | undefined;
}

/** Resolved metadata for one to-many related list entry in a record's `view` group. */
export interface RelatedListMeta {
  readonly entryKey: string;
  readonly relationName: string;
  readonly kind: "oneToMany" | "manyToMany";
  readonly targetEntity: string;
  readonly target: MetaObject;
  readonly targetPath: string;
  readonly targetGroup: string;
  readonly targetPkField: string;
  readonly title: string;
  readonly sourcePath: string;
  /** Set for 1:N: the inverse FK on `target` omitted from columns and used for filter / New. */
  readonly backRefField?: string | undefined;
  /** Entity opened by the "New" button (`target` for 1:N, `junction` for M:N); undefined when read-only. */
  readonly createEntity?: string | undefined;
  readonly createParentField?: string | undefined;
  readonly createPermission?: string | undefined;
  readonly columns: readonly RelatedListColumnMeta[];
}

function isWritableEntity(obj: MetaObject): boolean {
  return obj.subType === OBJECT_SUBTYPE_ENTITY && !obj.isAbstract && !isProjection(obj);
}

function buildTargetColumns(
  target: MetaObject,
  targetGroupName: string,
  omitField: string | undefined,
  ctx: RenderContext,
): RelatedListColumnMeta[] {
  const targetPk = getPkInfo(target, ctx).fieldName;
  const cols: RelatedListColumnMeta[] = [];
  for (const entry of groupViews(target, targetGroupName)) {
    if (entry.field === undefined) continue;
    if (isCredentialField(entry.field)) continue;
    if (omitField !== undefined && entry.field.name === omitField) continue;
    const viewKind = viewKindForEntry(entry.field, entry.view);
    if (viewKind === VIEW_SUBTYPE_HIDDEN) continue;
    const refMeta = referenceTargetForField(target, entry.field, ctx);
    const label =
      refMeta !== undefined
        ? referenceFieldLabel(entry.field, entry.view, refMeta)
        : labelForEntry(entry.field, entry.view);
    const currency = currencyMetaForEntry(entry.field, entry.view) ?? undefined;
    const isHotlink = viewKind === VIEW_SUBTYPE_HOTLINK;
    const linkTarget = isHotlink
      ? refMeta !== undefined
        ? `${refMeta.entity}.view`
        : entry.field.name === targetPk
          ? `${target.name}.view`
          : undefined
      : undefined;
    cols.push({
      key: entry.text,
      field: entry.field.effectiveJsonName,
      ...(entry.field.effectiveJsonName !== entry.field.name ? { wordName: entry.field.name } : {}),
      label,
      view: viewKind,
      ...(currency !== undefined ? { currency } : {}),
      ...(refMeta !== undefined ? { reference: refMeta } : {}),
      ...(linkTarget !== undefined ? { link: true, linkTarget } : {}),
    });
  }
  return cols;
}

/** Resolve a to-many `relationship` or `relationship.group` entry into a {@link RelatedListMeta}. */
export function resolveRelatedListMeta(
  source: MetaObject,
  entryKey: string,
  rel: MetaData,
  targetGroup: MetaData | undefined,
  ctx: RenderContext,
): RelatedListMeta | undefined {
  const cardinality = rel.attr(RELATIONSHIP_ATTR_CARDINALITY);
  if (cardinality !== CARDINALITY_MANY) return undefined;
  const target = refTarget(rel, RELATIONSHIP_ATTR_OBJECT_REF);
  if (!isMetaObject(target) || target.isAbstract) return undefined;

  const targetGroupName = targetGroup?.name ?? GROUP_NAME_LIST;
  const targetPkModel = getPkInfo(target, ctx).fieldName;
  const targetPkField = flatSurfaceFields(target).find((f) => f.name === targetPkModel)?.effectiveJsonName ?? targetPkModel;
  const relTitle = rel.attr("title");
  const grpTitle = targetGroup?.attr("title");
  const title =
    (typeof relTitle === "string" && relTitle.length > 0 ? relTitle : undefined) ??
    (typeof grpTitle === "string" && grpTitle.length > 0 ? grpTitle : undefined) ??
    humanize(rel.name);

  const throughRaw = rel.attr(RELATIONSHIP_ATTR_THROUGH);
  if (throughRaw !== undefined) {
    const m2mEntry = (ctx.relationMap.get(source.name) ?? []).find(
      (e) => e.name === rel.name && e.cardinality === "many" && e.junctionEntity !== undefined,
    );
    let junction: MetaObject | undefined = m2mEntry?.junction;
    let sourceJoinField = m2mEntry?.sourceJoinField;
    if (junction === undefined || sourceJoinField === undefined) {
      const boundJunction = refTarget(rel, RELATIONSHIP_ATTR_THROUGH);
      if (isMetaObject(boundJunction)) {
        junction = boundJunction;
        try {
          sourceJoinField = deriveM2MFields(rel as MetaRelationship, source, ctx.loadedRoot).sourceField;
        } catch {
          sourceJoinField = undefined;
        }
      }
    }
    const createEntity = junction !== undefined && isWritableEntity(junction) ? junction.name : undefined;
    const createPermission =
      junction !== undefined && isWritableEntity(junction)
        ? crudPermission(junction, "create")
        : undefined;
    const sourceJoinWire = sourceJoinField !== undefined && junction !== undefined
      ? (flatSurfaceFields(junction).find((f) => f.name === sourceJoinField)?.effectiveJsonName ?? sourceJoinField)
      : sourceJoinField;
    return {
      entryKey,
      relationName: rel.name,
      kind: "manyToMany",
      targetEntity: target.name,
      target,
      targetPath: restPath(target),
      targetGroup: targetGroupName,
      targetPkField,
      title,
      sourcePath: restPath(source),
      ...(createEntity !== undefined ? { createEntity } : {}),
      ...(createEntity !== undefined && sourceJoinWire !== undefined
        ? { createParentField: sourceJoinWire }
        : {}),
      ...(createPermission !== undefined ? { createPermission } : {}),
      columns: buildTargetColumns(target, targetGroupName, undefined, ctx),
    };
  }

  const backRefModel = resolveInverseFkField(source, rel, target);
  if (backRefModel === undefined) return undefined;
  const backRefField = flatSurfaceFields(target).find((f) => f.name === backRefModel)?.effectiveJsonName ?? backRefModel;

  const createEntity = isWritableEntity(target) ? target.name : undefined;
  const createPermission = isWritableEntity(target) ? crudPermission(target, "create") : undefined;
  return {
    entryKey,
    relationName: rel.name,
    kind: "oneToMany",
    targetEntity: target.name,
    target,
    targetPath: restPath(target),
    targetGroup: targetGroupName,
    targetPkField,
    title,
    sourcePath: restPath(source),
    backRefField,
    ...(createEntity !== undefined ? { createEntity, createParentField: backRefField } : {}),
    ...(createPermission !== undefined ? { createPermission } : {}),
    columns: buildTargetColumns(target, targetGroupName, backRefModel, ctx),
  };
}

/** One scalar/VO/reference field (or bare to-one relationship link) on a record. */
export interface RecordFieldEntryMeta {
  readonly key: string;
  readonly field: MetaField;
  readonly view: MetaView | undefined;
  readonly viewKind: string;
  readonly label: string;
  readonly currency: { currency: string; locale: string } | null;
  readonly reference?: ReferenceTargetMeta | undefined;
  readonly link?: boolean | undefined;
}

/** One field inside a to-one `relationship.group` section. */
export interface ToOneGroupFieldMeta {
  readonly key: string;
  readonly field: string;
  readonly wordName?: string | undefined;
  readonly label: string;
  readonly view: string;
  readonly currency?: { readonly currency: string; readonly locale: string } | undefined;
  readonly reference?: ReferenceTargetMeta | undefined;
}

/** An ordered section block on a record view. */
export type RecordSectionBlock =
  | {
      readonly kind: "fields";
      readonly key: string;
      readonly entries: readonly RecordFieldEntryMeta[];
    }
  | {
      readonly kind: "section";
      readonly key: string;
      readonly groupName: string;
      readonly title: string;
      readonly entries: readonly RecordFieldEntryMeta[];
      readonly nestedBlocks: readonly RecordSectionBlock[];
    }
  | {
      readonly kind: "relatedList";
      readonly key: string;
      readonly spec: RelatedListMeta;
    }
  | {
      readonly kind: "toOneGroup";
      readonly key: string;
      readonly title: string;
      readonly fkField: string;
      readonly targetEntity: string;
      readonly targetPath: string;
      readonly targetGroup: string;
      readonly fields: readonly ToOneGroupFieldMeta[];
    };

/** Structured layout of an entity's `view` group for `<Entity>Record` codegen. */
export interface RecordLayout {
  readonly hasViewGroup: boolean;
  readonly leadingFields: readonly RecordFieldEntryMeta[];
  readonly blocks: readonly RecordSectionBlock[];
  readonly entryKeys: readonly string[];
  readonly sectionKeys: readonly string[];
  readonly referenceEntries: readonly { readonly fieldName: string; readonly reference: ReferenceTargetMeta }[];
  readonly relatedLists: readonly RelatedListMeta[];
}

function readGroupViewTexts(group: MetaData): string[] {
  const raw = group.attr(GROUP_ATTR_VIEWS);
  if (!Array.isArray(raw)) return [];
  return raw.filter((v): v is string => typeof v === "string");
}

export function defaultRecordViewKind(field: MetaField, owner: MetaObject): string {
  return (
    viewForContext(field, VIEW_CONTEXT_RECORD, owner)?.subType ??
    (field.subType === "object" ? "object" : inferViewKind(field, VIEW_CONTEXT_RECORD, owner))
  );
}

/**
 * Build the structured record layout for `entity` from its `view` group (when declared) or
 * its effective visible fields (when no `view` group exists).
 */
export function buildRecordLayout(entity: MetaObject, ctx: RenderContext): RecordLayout {
  const viewGroup = entity.group(GROUP_NAME_VIEW);
  const fields = flatSurfaceFields(entity);
  const fieldMap = new Map<string, MetaField>(fields.map((f) => [f.name, f]));
  const entryKeys: string[] = [];
  const entryKeySet = new Set<string>();
  const sectionKeys: string[] = [];
  const sectionKeySet = new Set<string>();
  const referenceEntries: Array<{ fieldName: string; reference: ReferenceTargetMeta }> = [];
  const refSeen = new Set<string>();
  const relatedLists: RelatedListMeta[] = [];

  const recordEntryKey = (k: string): void => {
    if (!entryKeySet.has(k)) {
      entryKeySet.add(k);
      entryKeys.push(k);
    }
  };
  const recordSectionKey = (k: string): void => {
    if (!sectionKeySet.has(k)) {
      sectionKeySet.add(k);
      sectionKeys.push(k);
    }
  };
  const recordReference = (fieldName: string, reference: ReferenceTargetMeta): void => {
    const k = `${fieldName}\0${reference.path}`;
    if (!refSeen.has(k)) {
      refSeen.add(k);
      referenceEntries.push({ fieldName, reference });
    }
  };

  const makeFieldEntry = (
    key: string,
    field: MetaField,
    view: MetaView | undefined,
    fromGroup: boolean,
  ): RecordFieldEntryMeta | undefined => {
    if (isCredentialField(field)) return undefined;
    const viewKind = fromGroup
      ? view?.subType ?? (field.subType === "object" ? "object" : viewKindForEntry(field, view))
      : defaultRecordViewKind(field, entity);
    if (viewKind === VIEW_SUBTYPE_HIDDEN) return undefined;
    const refMeta = referenceTargetForField(entity, field, ctx);
    const label =
      refMeta !== undefined
        ? referenceFieldLabel(field, view, refMeta)
        : fromGroup
          ? labelForEntry(field, view)
          : labelFor(field, VIEW_CONTEXT_RECORD, entity);
    const currency = fromGroup
      ? currencyMetaForEntry(field, view)
      : currencyMetaFor(field, VIEW_CONTEXT_RECORD, entity);
    if (refMeta !== undefined) recordReference(field.effectiveJsonName, refMeta);
    recordEntryKey(key);
    return {
      key,
      field,
      view,
      viewKind,
      label,
      currency,
      ...(refMeta !== undefined ? { reference: refMeta } : {}),
      ...(refMeta !== undefined && viewKind === VIEW_SUBTYPE_HOTLINK ? { link: true } : {}),
    };
  };

  if (viewGroup === undefined) {
    const leading: RecordFieldEntryMeta[] = [];
    for (const field of fields) {
      const item = makeFieldEntry(field.name, field, viewForContext(field, VIEW_CONTEXT_RECORD, entity), false);
      if (item !== undefined) leading.push(item);
    }
    return {
      hasViewGroup: false,
      leadingFields: leading,
      blocks: [],
      entryKeys,
      sectionKeys,
      referenceEntries,
      relatedLists,
    };
  }

  const relationships = new Map<string, MetaData>(
    entity.relationships().map((r) => [r.name, r]),
  );
  const isEntity = entity.subType === OBJECT_SUBTYPE_ENTITY;
  const sectionGroups = new Map<string, MetaData>();
  for (const g of entity.groups()) {
    if (isEntity && (g.name === GROUP_NAME_CREATE || g.name === GROUP_NAME_UPDATE)) continue;
    sectionGroups.set(g.name, g);
  }

  let anonymousFieldRun = 0;

  const walkGroup = (
    group: MetaData,
    visiting: Set<string>,
  ): { leading: RecordFieldEntryMeta[]; blocks: RecordSectionBlock[] } => {
    const leading: RecordFieldEntryMeta[] = [];
    const blocks: RecordSectionBlock[] = [];
    let pendingFields: RecordFieldEntryMeta[] = [];

    const flushFields = (): void => {
      if (pendingFields.length === 0) return;
      if (blocks.length === 0) {
        leading.push(...pendingFields);
      } else {
        anonymousFieldRun += 1;
        blocks.push({
          kind: "fields",
          key: `__fields_${anonymousFieldRun}`,
          entries: pendingFields,
        });
      }
      pendingFields = [];
    };

    for (const text of readGroupViewTexts(group)) {
      const dotIdx = text.indexOf(".");

      // 1. Field or field.view
      if (dotIdx === -1) {
        const field = fieldMap.get(text);
        if (field !== undefined) {
          const defaultView = field.views()[0];
          const item = makeFieldEntry(text, field, defaultView, true);
          if (item !== undefined) pendingFields.push(item);
          continue;
        }
      } else {
        const fieldName = text.slice(0, dotIdx);
        const viewName = text.slice(dotIdx + 1);
        const field = fieldMap.get(fieldName);
        if (field !== undefined && viewName.length > 0 && !viewName.includes(".")) {
          const view = field.views().find((v) => v.name === viewName);
          if (view !== undefined) {
            const item = makeFieldEntry(text, field, view, true);
            if (item !== undefined) pendingFields.push(item);
            continue;
          }
        }
      }

      // 2. Relationship or relationship.group
      const relName = dotIdx === -1 ? text : text.slice(0, dotIdx);
      const targetGroupName = dotIdx === -1 ? undefined : text.slice(dotIdx + 1);
      const rel = relationships.get(relName);
      if (rel !== undefined) {
        const cardinality = rel.attr(RELATIONSHIP_ATTR_CARDINALITY);
        const target = refTarget(rel, RELATIONSHIP_ATTR_OBJECT_REF);
        if (isMetaObject(target)) {
          const targetGroup =
            targetGroupName !== undefined ? target.group(targetGroupName) : undefined;
          if (targetGroupName !== undefined && targetGroup === undefined) continue;

          if (cardinality === CARDINALITY_MANY) {
            const spec = resolveRelatedListMeta(entity, text, rel, targetGroup, ctx);
            if (spec !== undefined) {
              flushFields();
              recordSectionKey(text);
              relatedLists.push(spec);
              blocks.push({ kind: "relatedList", key: text, spec });
            }
            continue;
          }

          if (cardinality === CARDINALITY_ONE) {
            const declaredRefField = rel.attr(RELATIONSHIP_ATTR_SOURCE_REF_FIELD);
            const refId = resolveRelationshipReference(
              entity,
              rel.name,
              target,
              typeof declaredRefField === "string" ? declaredRefField : undefined,
            );
            const fkPath = refId?.fields.length === 1 ? refId.fields[0] : undefined;
            const fkFieldName = fkPath !== undefined ? flatKeyOfPath(entity, fkPath) : undefined;
            const fkField = fkFieldName !== undefined ? fieldMap.get(fkFieldName) : undefined;
            if (fkField !== undefined) {
              if (targetGroup === undefined) {
                // Bare to-one relationship: draw target's choice group linking to `<Target>.view`.
                const targetPkModel = getPkInfo(target, ctx).fieldName;
                const refMeta: ReferenceTargetMeta = {
                  entity: target.name,
                  target,
                  path: restPath(target),
                  pkField: flatSurfaceFields(target).find((f) => f.name === targetPkModel)?.effectiveJsonName ?? targetPkModel,
                  choice: choiceEntriesFor(target, ctx),
                  maxLimit: apiPaginationOf(ctx.loadedRoot)?.maxLimit,
                };
                const relTitle = rel.attr("title");
                const label =
                  typeof relTitle === "string" && relTitle.length > 0 ? relTitle : humanize(rel.name);
                recordReference(fkField.effectiveJsonName, refMeta);
                recordEntryKey(text);
                pendingFields.push({
                  key: text,
                  field: fkField,
                  view: undefined,
                  viewKind: VIEW_SUBTYPE_HOTLINK,
                  label,
                  currency: null,
                  reference: refMeta,
                  link: true,
                });
              } else {
                // To-one `relationship.group`: draw target group's fields in a section.
                flushFields();
                recordSectionKey(text);
                const grpTitle = targetGroup.attr("title");
                const relTitle = rel.attr("title");
                const title =
                  (typeof grpTitle === "string" && grpTitle.length > 0 ? grpTitle : undefined) ??
                  (typeof relTitle === "string" && relTitle.length > 0 ? relTitle : undefined) ??
                  humanize(rel.name);
                const targetFields: ToOneGroupFieldMeta[] = [];
                for (const te of groupViews(target, targetGroup.name)) {
                  if (te.field === undefined || isCredentialField(te.field)) continue;
                  const vk = viewKindForEntry(te.field, te.view);
                  if (vk === VIEW_SUBTYPE_HIDDEN) continue;
                  const subRef = referenceTargetForField(target, te.field, ctx);
                  const subCur = currencyMetaForEntry(te.field, te.view) ?? undefined;
                  targetFields.push({
                    key: te.text,
                    field: te.field.effectiveJsonName,
                    ...(te.field.effectiveJsonName !== te.field.name ? { wordName: te.field.name } : {}),
                    label: subRef !== undefined ? referenceFieldLabel(te.field, te.view, subRef) : labelForEntry(te.field, te.view),
                    view: vk,
                    ...(subCur !== undefined ? { currency: subCur } : {}),
                    ...(subRef !== undefined ? { reference: subRef } : {}),
                  });
                }
                blocks.push({
                  kind: "toOneGroup",
                  key: text,
                  title,
                  fkField: fkField.effectiveJsonName,
                  targetEntity: target.name,
                  targetPath: restPath(target),
                  targetGroup: targetGroup.name,
                  fields: targetFields,
                });
              }
            }
            continue;
          }
        }
      }

      // 3. Nested section group on the same object
      if (dotIdx === -1) {
        const sectionGroup = sectionGroups.get(text);
        if (sectionGroup !== undefined && !visiting.has(sectionGroup.name)) {
          flushFields();
          recordSectionKey(text);
          const nextVisiting = new Set(visiting);
          nextVisiting.add(sectionGroup.name);
          const inner = walkGroup(sectionGroup, nextVisiting);
          const rawTitle = sectionGroup.attr("title");
          const title =
            typeof rawTitle === "string" && rawTitle.length > 0
              ? rawTitle
              : humanize(sectionGroup.name);
          blocks.push({
            kind: "section",
            key: text,
            groupName: sectionGroup.name,
            title,
            entries: inner.leading,
            nestedBlocks: inner.blocks,
          });
          continue;
        }
      }
      // Actions and places are out of scope for the record view layout here (build 13 / build 9).
    }

    flushFields();
    return { leading, blocks };
  };

  const walked = walkGroup(viewGroup, new Set([viewGroup.name]));
  return {
    hasViewGroup: true,
    leadingFields: walked.leading,
    blocks: walked.blocks,
    entryKeys,
    sectionKeys,
    referenceEntries,
    relatedLists,
  };
}
