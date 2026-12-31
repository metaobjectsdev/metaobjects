// The `@metaobjectsdev/react/record` entry: what a page that shows records and lists needs. It never
// loads the form library, in any bundler and in development (test/form-library-stays-out.test.ts).
// `MetaRecord` draws the forms of its actions, so it stays on the main entry.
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
