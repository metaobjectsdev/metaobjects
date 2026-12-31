// Public API surface for @metaobjectsdev/react.
export {
  useEntityForm,
  numberValueAs,
  booleanValueAs,
  arrayValueAs,
  type EntityFieldMeta,
  type EntityGroupEntryMeta,
  type EntityGroupMeta,
  type EntityMeta,
  type BoundInputProps,
  type InputAccessor,
  type UseEntityFormOptions,
  type UseEntityFormReturn,
} from "./use-entity-form.js";
export {
  defaultComponents,
  RecordSection,
  type UiComponentMap,
  type FullUiComponentMap,
  type DefaultUiComponents,
  type ReactUiCatalogProps,
  type UiControlRef,
} from "./ui-components.js";
export {
  ScreensProvider,
  useScreens,
  useOptionalScreens,
  createUseOpen,
  type ScreensProviderProps,
} from "./screens-context.js";
export { renderRecordFieldValue, type RecordFieldValueOptions } from "./draw-value.js";
export {
  ReferencePickerField,
  useWholeEntityForm,
  type SafeParseableSchema,
  type ReferencePickerFieldProps,
  type FormScreensSource,
  type FormSectionContext,
  type FormSectionRenderer,
  type JoinedSectionConfig,
  type WholeFormConfig,
  type WholeFormOptions,
  type JoinedSectionState,
  type PartialSaveState,
  type FormConflictState,
  type WholeEntityFormResult,
} from "./form-whole-runtime.js";
export { controlValueRef } from "./control-value-ref.js";
export {
  FormProblems,
  type FormControlAttributes,
  type FormFieldAttributes,
  type FormGuide,
  type FormProblem,
  type FormProblemsProps,
} from "./form-guide.js";
export {
  MetaModelProvider,
  useOptionalMetaModel,
  type MetaModelProviderProps,
} from "./meta-model-context.js";
export {
  MetaForm,
  createMetaActionForm,
  type MetaFormProps,
} from "./meta-form.js";
export {
  MetaRecord,
  type MetaRecordProps,
} from "./meta-record.js";
export {
  DEFAULT_RELATED_LIST_LIMIT,
  useResolvedEntityFetcher,
  resolveScreenWord,
  useRecordData,
  useRelatedListData,
  useReferenceBatchLookup,
  renderChoiceDisplay,
  renderReferenceDisplay,
  RecordStateNotice,
  RecordRelatedListSection,
  RecordToOneGroupSection,
  type UseRecordDataOptions,
  type UseRecordDataResult,
  type RelatedListFetchSpec,
  type UseRelatedListDataOptions,
  type UseRelatedListDataResult,
  type ReferenceBatchRequest,
  type ReferenceRowLookup,
  type RelatedListColumnSpec,
  type RecordRelatedListSectionProps,
  type ToOneGroupFieldSpec,
} from "./record-runtime.js";
export {
  useRecordActions,
  type RecordActionFormProps,
  type RecordActionSpec,
  type RecordActionsSpec,
  type UseRecordActionsOptions,
  type UseRecordActionsResult,
} from "./record-actions.js";
export { CurrencyInput, type CurrencyInputProps } from "./currency-input.js";
export { TimestampInput, type TimestampInputProps } from "./timestamp-input.js";
export {
  ImageUploadAdapterProvider,
  useImageUploadAdapter,
  type ImageUploadAdapterProviderProps,
} from "./image-adapter-provider.js";
// <ImageUpload> and cropToBlob live on the `@metaobjectsdev/react/image-upload` subpath, which
// needs the optional peer react-easy-crop (see src/image-upload.tsx).
export {
  RecordPage,
  type RecordFact,
  type RecordPageProps,
  type RecordPageSlots,
  type RecordPageSpec,
  type RecordTab,
  type RecordTabContext,
  type RecordTabSpec,
} from "./record-page.js";
export {
  FormPage,
  ListPage,
  RecordDrawer,
  ScreenRoutes,
  joinListHooks,
  useOpenRecord,
  type FormPageProps,
  type FormPageSlots,
  type FormPageSpec,
  type ListPageProps,
  type ListPageSlots,
  type ListPageSpec,
  type OpenRowHooks,
  type RecordDrawerProps,
  type ScreenRoutePageProps,
  type ScreenRoutesProps,
  type UseOpenRecordOptions,
  type UseOpenRecordResult,
} from "./list-page.js";
export { useAddressParameter } from "./page-kit.js";
