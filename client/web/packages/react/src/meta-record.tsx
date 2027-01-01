// Runtime record screen (`<MetaRecord>`) built from `/_meta` on top of `useRecordData`,
// `useReferenceBatchLookup`, `useRecordActions`, `RecordRelatedListSection`,
// `RecordToOneGroupSection`, `RecordStateNotice`, and the shared UI catalog.

import { useMemo, type ComponentType, type ReactElement, type ReactNode } from "react";
import {
  buildRecordDescriptor,
  type DrawRenderer, type KeyPrimitive, type MetaModelRead, type OpenFn,
  type RecordFieldDescriptor, type RecordKey, type RecordSectionBlockDescriptor,
  type ScreenDraw, type ScreensConfig, type UiRecordField, type UiRecordSection,
} from "@metaobjectsdev/runtime-web";
import { renderRecordFieldValue } from "./draw-value.js";
import { createMetaActionForm } from "./meta-form.js";
import { useOptionalMetaModel } from "./meta-model-context.js";
import {
  useRecordActions, type RecordActionFormProps, type RecordActionSpec, type RecordActionsSpec,
} from "./record-actions.js";
import {
  RecordRelatedListSection, RecordStateNotice, RecordToOneGroupSection,
  renderReferenceDisplay, resolveScreenWord, useRecordData, useReferenceBatchLookup,
  type ReferenceBatchRequest,
} from "./record-runtime.js";
import { useOptionalScreens } from "./screens-context.js";
import { defaultComponents, type UiComponentMap } from "./ui-components.js";

export interface MetaRecordProps<TRow extends Record<string, unknown> = Record<string, unknown>> {
  readonly entity: string;
  readonly model?: MetaModelRead | undefined;
  readonly id?: RecordKey | undefined;
  readonly record?: TRow | undefined;
  readonly maxLimit?: number | undefined;
  readonly guarded?: boolean | undefined;
  readonly actionForm?: ((inputObject: string) => ComponentType<RecordActionFormProps> | undefined) | undefined;
  readonly onActionDone?: ((action: string, result: unknown) => void) | undefined;
  readonly draw?: ScreenDraw<string, DrawRenderer<any, ReactNode>> | undefined;
  readonly screens?: ScreensConfig<any> | undefined;
  readonly components?: Partial<UiComponentMap> | undefined;
}

function keyPrimitiveOf(record: Readonly<Record<string, unknown>>, pkField: string): KeyPrimitive | undefined {
  const v = record[pkField];
  return typeof v === "string" || typeof v === "number" ? v : undefined;
}

/** Runtime single-record screen built from `/_meta`, on the same parts as generated records. */
export function MetaRecord<TRow extends Record<string, unknown> = Record<string, unknown>>(
  props: MetaRecordProps<TRow>,
): ReactElement {
  const {
    entity, model: propModel, id, record: initialRecord, maxLimit, guarded,
    actionForm, onActionDone, draw: propDraw, screens: propScreens, components,
  } = props;
  const ctxModel = useOptionalMetaModel();
  const ctxScreens = useOptionalScreens();
  const model = propModel ?? ctxModel;
  if (model === undefined) throw new Error("<MetaRecord> requires a `model` prop or an enclosing <MetaModelProvider>.");

  const screens = ctxScreens ?? propScreens;
  const parts = useMemo<Partial<UiComponentMap>>(
    () => ({ ...(screens?.parts as Partial<UiComponentMap> | undefined), ...components }),
    [screens?.parts, components],
  );
  const words = screens?.words;
  const open = screens?.open as OpenFn<any, any> | undefined;
  const draw = propDraw ?? (screens?.draw as ScreenDraw<string, DrawRenderer<any, ReactNode>> | undefined);
  const RecordPart = parts.Record ?? defaultComponents.Record;

  const descriptor = useMemo(
    () => buildRecordDescriptor(model, entity, { maxLimit, guarded }),
    [model, entity, maxLimit, guarded],
  );
  const { state, record } = useRecordData<TRow>(descriptor.path, id, { initialRecord, screens, jsonNames: descriptor.jsonNames });

  const refRequests = useMemo<ReferenceBatchRequest[]>(() => {
    if (record === undefined) return [];
    return descriptor.references.map((r) => ({ target: r.reference, ids: [record[r.fieldName]] }));
  }, [descriptor.references, record]);
  const refLookup = useReferenceBatchLookup(refRequests, { screens });

  const actionSpec = useMemo<RecordActionsSpec>(() => {
    const actions: RecordActionSpec[] = [];
    for (const act of descriptor.actions?.actions ?? []) {
      if (act.inputObject !== undefined) {
        const form = actionForm?.(act.inputObject) ?? createMetaActionForm(model, act.inputObject, { screens, components: parts });
        actions.push({ ...act, form });
      } else {
        actions.push(act as RecordActionSpec);
      }
    }
    return {
      object: descriptor.object,
      keyFields: descriptor.actions?.keyFields ?? [descriptor.pkField],
      actions,
      guarded: descriptor.actions?.guarded,
    };
  }, [descriptor, actionForm, model, screens, parts]);

  const recordActions = useRecordActions(actionSpec, record, {
    screens,
    components: parts,
    onDone: onActionDone,
  });

  if (state.status !== "ready" || record === undefined) {
    return (
      <RecordStateNotice
        state={state.status === "ready" ? { status: "gone" } : state}
        entity={descriptor.object}
        parts={parts}
        words={words}
      />
    );
  }

  const parentId = keyPrimitiveOf(record, descriptor.pkField);

  const toUiField = (f: RecordFieldDescriptor): UiRecordField<ReactNode> => ({
    key: f.key,
    label: resolveScreenWord(words, `${descriptor.object}.${f.field}.label`, record, f.label),
    value: f.reference !== undefined
      ? renderReferenceDisplay(record[f.field], f.reference, refLookup, { draw, open, link: f.link })
      : renderRecordFieldValue(draw, f.view, record[f.field], { field: f.key, record }, f.currency),
  });

  const renderBlock = (block: RecordSectionBlockDescriptor): UiRecordSection<ReactNode> => {
    if (block.kind === "fields") {
      return { key: block.key, title: "", fields: block.entries.map(toUiField) };
    }
    if (block.kind === "section") {
      return {
        key: block.key,
        title: resolveScreenWord(words, `${descriptor.object}.${block.groupName}.title`, record, block.title),
        fields: block.entries.map(toUiField),
        content: block.nestedBlocks.length > 0 ? (
          <>
            {block.nestedBlocks.map((child) => {
              const s = renderBlock(child);
              return (
                <section key={s.key} className="metaobjects-record-section">
                  {s.title && <h4>{s.title}</h4>}
                  {s.fields && s.fields.length > 0 && (
                    <dl className="metaobjects-record-fields">
                      {s.fields.map((cf) => (
                        <div key={cf.key} className="metaobjects-record-field">
                          <dt>{cf.label}</dt>
                          <dd>{cf.value}</dd>
                        </div>
                      ))}
                    </dl>
                  )}
                  {s.content}
                </section>
              );
            })}
          </>
        ) : undefined,
      };
    }
    if (block.kind === "toOneGroup") {
      const fkVal = keyPrimitiveOf(record, block.fkField);
      return {
        key: block.key,
        title: block.title,
        content: (
          <RecordToOneGroupSection
            targetEntity={block.targetEntity} targetPath={block.targetPath} targetGroup={block.targetGroup}
            jsonNames={block.jsonNames} fkValue={fkVal} fields={block.fields} draw={draw} parts={parts} screens={screens}
          />
        ),
      };
    }
    const spec = block.spec;
    return {
      key: block.key,
      title: "",
      content: (
        <RecordRelatedListSection
          parentEntity={descriptor.object} relationName={spec.relationName}
          targetEntity={spec.targetEntity} targetGroup={spec.targetGroup} targetPkField={spec.targetPkField}
          title={spec.title}
          fetchSpec={spec.kind === "oneToMany"
            ? { kind: "oneToMany", targetPath: spec.targetPath, fkField: spec.backRefField!, parentId, maxLimit, jsonNames: spec.jsonNames }
            : { kind: "manyToMany", sourcePath: spec.sourcePath, relationName: spec.relationName, parentId, maxLimit, jsonNames: spec.jsonNames }}
          columns={spec.columns} backRefField={spec.backRefField}
          createEntity={spec.createEntity} createParentField={spec.createParentField}
          createPermission={spec.createPermission}
          draw={draw} parts={parts} screens={screens}
        />
      ),
    };
  };

  const title = resolveScreenWord(words, `${descriptor.object}.view.title`, record, descriptor.title);
  return (
    <>
      {recordActions.panel}
      <RecordPart
        entity={descriptor.object}
        title={title}
        fields={descriptor.leadingFields.map(toUiField)}
        sections={descriptor.blocks.map(renderBlock)}
        actions={recordActions.buttons}
      />
    </>
  );
}
