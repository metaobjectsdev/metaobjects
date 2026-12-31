// Public API surface for @metaobjectsdev/runtime-web.
export { formatCurrency, parseCurrency, minorUnitsFor, currencyDecimalSeparator } from "./currency.js";
export { formatFieldValue, type FormatFieldValueOptions, type FormattedFieldValue } from "./format-value.js";
export { buildFilterQs, combineFilters } from "./filter-qs.js";
export type {
  ListSortParam, ListPageParams, ListPageResponse,
} from "./filter-qs.js";
export type { EntityFetcher, GridConfig } from "./fetcher.js";
export { jsonFetcher } from "./json-fetcher.js";
export type { JsonNames } from "@metaobjectsdev/metadata/json-names";
export { joinBaseUrl } from "./join-base-url.js";
export { buildGrid, resolveRuntimeGridDefaultSort } from "./grid-from-metadata.js";
export type { MetaColumn, MetaGrid } from "./grid-from-metadata.js";
export type {
  MetaRead, MetaFieldRead, MetaViewRead, MetaLayoutRead, MetaModelRead, AttrReader,
  MetaNodeRead, MetaOperationRead, MetaApiRead, MetaPlaceRead, MetaAppRead,
  RuntimeTenancySettings,
} from "./meta-read.js";
export { loadMetaModel } from "./load-meta-model.js";
export { canvasToJpegBlob } from "./canvas-to-jpeg-blob.js";
export { reencodeJpeg } from "./reencode-jpeg.js";
export type { ImageUploadAdapter, ImageMeta } from "./image-adapter.js";
export {
  UI_CATALOG_VERSION,
  UI_CATALOG_V0_COMPONENTS,
  UI_CATALOG_V1_COMPONENTS,
  UI_CATALOG_COMPONENTS,
} from "./ui-catalog.js";
export type {
  UiCatalogV0Name, UiCatalogV1Name, UiCatalogName, UiCatalogProps,
  UiFormProps, UiFormActionsProps, UiFieldProps, UiFormSectionProps, UiFieldArrayProps,
  UiControlBinding, UiOption, UiInputMode, UiTextInputProps, UiTextAreaProps, UiSelectProps, UiCheckboxProps,
  UiRadioGroupProps, UiButtonProps,
  UiGridSort, UiGridColumnFilter, UiGridPagination, UiGridState, UiGridChange, UiCellRenderer, UiDataGridProps,
  UiColumnFilterKind, UiColumnFilterSpec, UiGridPaging, UiGridSelection, UiGridControls,
  UiPageProps, UiPanelProps,
  UiMenuItem, UiBreadcrumbItem, UiFrameProps,
  UiRecordField, UiRecordSection, UiRecordProps,
  UiRelatedListProps, UiActionProps,
  UiChoiceOption, UiChoicePickerProps,
  UiNoticeTone, UiNoticeProps,
} from "./ui-catalog.js";

// Shared screen file contract (`defineScreens`, `Place`, `open`, grid state, five states, `words`).
export {
  collectionSegmentFor,
  encodeRecordKey,
  decodeRecordKey,
  isCompositeKey,
  parsePlaceName,
  scopeOpen,
  memoryAddress,
  browserAddress,
  webOpen,
  opensPlace,
} from "./screens/place.js";
export type {
  KeyPrimitive, RecordKey, PlaceKind, DerivedPlaceAction, Place, DerivedPlace,
  OpenPresentation, OpenOptions, PlaceValues, OpenFn,
  OpensMap, AllowedOpens, ScopedOpen, UseOpenHook,
  ResolvedPlace, AddressAdapter, MemoryAddressAdapter, WebOpenOptions, WebOpen,
} from "./screens/place.js";
export { hashAddress, type HashAddressOptions } from "./screens/hash-address.js";
export { rangeWords, type GridPagingRange } from "./screens/grid-range.js";
export {
  NO_FETCHER_MESSAGE,
  PART_STATES,
  partStateFromError,
  partStateFromResult,
  toPartState,
} from "./screens/part-state.js";
export type {
  PartStatus, PartRefusalReason, PartValidationIssue, PartState, PartErrorState, FetchResultLike,
} from "./screens/part-state.js";
export {
  GRID_STATE_VERSION,
  createGridState,
  normalizeGridState,
  gridFiltersToListFilter,
  gridStateToListQuery,
  serializeGridStateQuery,
  parseGridStateQuery,
  addressState,
  localStorageState,
  orderGridColumns,
} from "./screens/grid-state.js";
export {
  draftToFilter,
  readDraft,
  escapeLikeLiteral,
  manySeparator,
  rulesFor,
  type Rule,
  type Draft,
  type DraftFilter,
} from "./screens/column-filter-value.js";
export { saveExport } from "./screens/save-export.js";
export type {
  GridSortKey, GridFilterMap, GridState, GridStateAdapter, StorageLike,
  AddressStateOptions, AddressStateNames, AddressSortStyle, LocalStorageStateOptions,
} from "./screens/grid-state.js";
export {
  actionFormError,
  actionDone, actionLabel,
  actionRefusal,
  actionResultLines,
  isActionOffered,
  onRecordsChanged,
  openAfterAction,
  recordKeyOf,
  readAgainOnConflict,
  recordsChanged,
  sendAction,
} from "./screens/actions.js";
export type { ActionInput, ActionOpensSpec, ScreenActionSpec } from "./screens/actions.js";
export { humanizeWord, createWords } from "./screens/words.js";
export type {
  GroupWordSlot, FieldWordSlot, ActionWordSlot,
  GroupWordKey, FieldWordKey, EnumWordKey, ActionWordKey,
  RecordlessWordKey, WordValue, WordRecordForKey, WordValueForKey, WordsTable, CreateWordsOptions, WordsLookup,
} from "./screens/words.js";
export {
  defineScreens,
  resolveDraw,
  sessionDraft,
  sharedScreensContext,
  sharedEntityFetcherContext,
  sharedMetaModelContext,
} from "./screens/define-screens.js";
export {
  groupViews, takesInput, restPathFor, crudPermissionFor, pkFieldsOf,
  choiceEntriesFor, referenceTargetFor, entryViewKind, entryLabel, entryCurrency,
  isCredentialField, isFilterableField, isSortableField, isTextSortField,
  resolveObjectRef, commandTargetOf, hasItemRouteFor, strList,
} from "./screens/group-views.js";
export type {
  RuntimeGroupEntryKind, RuntimeGroupActionKind, RuntimeGroupViewEntry,
} from "./screens/group-views.js";
export { buildActionsDescriptor, buildListDescriptor } from "./screens/list-descriptor.js";
export {
  objectAddressOf, isAppendOnlyObject, objectVerbsOf, isPolymorphicBase, tphBaseOf,
  isDrawnObject, objectQualifierOf, derivedPlaceNameFor, writtenPlaceNameFor,
  screenKindOf, canonicalOpensTarget, transitionDeclaringPackageOf,
} from "./screens/surface-rules.js";
export type { SurfaceCrudVerb, ResolvedOpensTarget } from "./screens/surface-rules.js";
export type {
  ListColumnLinkDescriptor, ListColumnDescriptor, RuntimeActionDescriptor,
  ListScreenDescriptor, BuildListDescriptorOptions,
} from "./screens/list-descriptor.js";
export { buildFormDescriptor, buildFormSchema } from "./screens/form-descriptor.js";
export type {
  RuntimeFormIssue, RuntimeFormSchema, RuntimeFormSchemaOptions, RuntimeFormFieldEntry,
  RuntimeJoinedSectionDescriptor, RuntimeFormLayoutNode, RuntimeReferencePickerSpec,
  RuntimeEntityFieldMeta, RuntimeEntityMeta, RuntimeWholeFormConfig, BuildFormDescriptorOptions,
  FormScreenDescriptor,
} from "./screens/form-descriptor.js";
export { buildRecordDescriptor } from "./screens/record-descriptor.js";
export type {
  RecordFieldDescriptor, RelatedListColumnDescriptor, RelatedListDescriptor,
  RecordSectionBlockDescriptor, RecordActionsDescriptor, RecordScreenDescriptor,
} from "./screens/record-descriptor.js";
export { buildPlacesDescriptor } from "./screens/places-descriptor.js";
export type {
  RuntimePlaceKind, RuntimePlaceDescriptor, RuntimeScreenArrow,
  RuntimeMenuNode, RuntimeFrameDescriptor, PlacesScreenDescriptor,
} from "./screens/places-descriptor.js";
export type {
  ScreenComponent, PageBindingObject, PageBinding, ScreenPages,
  DrawSurface, BuiltinDrawKey, DrawContext, DrawControlAttributes, DrawRenderer, DrawSurfaces, DrawBinding, ScreenDraw,
  GridPagingMode, GridExportFormat, GridRowActionsMode, ScreenGridConfig,
  FormDraftAdapter, SessionDraftOptions, ScreenFormConfig,
  ScreenModelSpec, ScreensConfig,
} from "./screens/define-screens.js";
export {
  lookupWordOverride,
  formatChoiceOption,
  formatChoiceLabel,
  extractListRows,
  buildIfMatchHeaders,
  isFormValueEqual,
  diffChangedFields,
  matchesDependentGate,
  evaluateDependentFields,
  stripHiddenDependentValues,
  mergeFormDefaults,
  extractServerFormError,
} from "./screens/form-helpers.js";
export type {
  AnyWordsTable,
  DependentFieldRule,
  DependentFieldEvaluation,
  ServerFieldIssue,
  ServerFormError,
  ExtractServerFormErrorOptions,
} from "./screens/form-helpers.js";
export {
  normalizeFormBlanks,
  openSlot,
  slotValues,
  edit,
  rebase,
  applyDraft,
  saved,
  toStoredDraft,
  parseStoredDraft,
  patchOf,
  isSlotDirty,
  isFormDirty,
  hasFormDraft,
} from "./screens/form-state.js";
export type {
  RecordSlotStatus,
  SlotDraft,
  StoredDraft,
  RecordSlot,
  FormSaveState,
  FormState,
  PatchConfig,
} from "./screens/form-state.js";
export { runSave, pruneSavedDraft, forgetSaved } from "./screens/form-save.js";
export type { SaveRequest, SaveRun, SaveStep } from "./screens/form-save.js";
export { timestampInputValue, timestampWireValue } from "./timestamp-input.js";
export {
  MAX_REFERENCE_BATCH_SIZE,
  chunkReferenceIds,
  buildReferenceBatchUrl,
  fetchReferenceRows,
  formatChoiceValue,
} from "./screens/references.js";
export type { ChoiceEntrySpec, ReferenceTargetSpec } from "./screens/references.js";
export { RouteError, flatListParams, readListRequest, routeFetcher } from "./screens/route-fetcher.js";
export type {
  FetchRoute,
  FlatListParamsOptions,
  ListRequest,
  ListRequestFilter,
  ListRequestSort,
  ListRouteAnswer,
  RouteFetcherOptions,
  WriteRequest,
} from "./screens/route-fetcher.js";
export { DEFAULT_GRID_LABELS, mergeGridPresentation } from "./screens/grid-presentation.js";
export type {
  GridFilterChip,
  GridLabels,
  GridPart,
  GridPartAttributes,
  GridPartAttributesOf,
  GridPartContext,
  GridPresentation,
} from "./screens/grid-presentation.js";
export { filterWords } from "./screens/filter-words.js";
export { narrowerThan } from "./screens/media.js";
export type { MediaWatch } from "./screens/media.js";
export { addressParameter, setAddressParameter, withAddressParameter, withoutAddressFilter } from "./screens/address-parameter.js";
export { DEFAULT_PAGE_LABELS, mergePagePresentation } from "./screens/page-presentation.js";
export type {
  PageLabels,
  PagePart,
  PagePartAttributesOf,
  PagePartContext,
  PagePresentation,
  RecordPageLayout,
} from "./screens/page-presentation.js";
export {
  FORM_PROBLEM_SLOTS, FORM_SENTENCE_SLOTS,
  formFieldLabel, formFieldPath, formIssueMessage, formProblemMessage, formSentence, formTestId,
} from "./screens/form-messages.js";
export type {
  FormIssueLike, FormMessageFacts, FormMoneyFormat, FormProblemContext, FormProblemSlot,
  FormSentenceSlot, FormTestId, FormTestIdPart, FormWords,
} from "./screens/form-messages.js";
