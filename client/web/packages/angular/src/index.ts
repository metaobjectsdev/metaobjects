// Public API surface for @metaobjectsdev/angular.
export { EntityFetcherToken, provideEntityFetcher, type EntityFetcherOptions } from "./entity-fetcher.token.js";
export {
  ScreensToken, provideScreens, resolveAngularFetcher, scopeAngularOpen,
  resolveRecordFieldValue, resolveNestedRecordValue, resolveGridCellValue, resolvePartNotice,
  type RecordFieldDescriptor, type ResolvedRecordNestedField, type ResolvedRecordValue,
  type ResolvedGridCell, type GridCellFormatMeta, type PartStateNotice,
} from "./screens.js";
export {
  DEFAULT_RELATED_LIST_LIMIT, RecordController, RelatedListController, ReferenceBatchController,
  type RecordControllerOptions, type RelatedListFetchSpec, type RelatedListMetaOptions,
  type ReferenceBatchRequest, type RenderedReference,
} from "./record.controller.js";
export {
  RecordActionsController,
  type RecordActionSpec, type RecordActionsSpec, type RecordActionsOptions,
} from "./record-actions.controller.js";
export {
  WholeFormController, ReferencePickerController,
  type WholeFormCheck, type JoinedSectionDescriptor, type WholeFormDescriptor,
  type WholeFormControllerOptions, type PartialSaveSummary, type ReferencePickerOptions,
} from "./form.controller.js";
export type { WholeFormGuideOptions, WholeFormProblem } from "./form-guide.js";
export {
  MAX_LIST_SORT_KEYS, EntityListController,
  type ListTextSort, type ListOpensSpec, type ListActionSpec, type ListPlaceSpec, type ListSpec,
  type ListSlotContext, type ListRowSlotContext, type ListNoticeState,
  type ListPendingConfirm, type ListPendingForm, type ListDoneNotice, type ListRowRefusal,
  type EntityListControllerOptions,
} from "./list.controller.js";
export { CurrencyInputComponent } from "./currency-input.component.js";
export { CellRendererRegistry, type CellRendererInputs, type CellRendererComponent } from "./cell-renderer.registry.js";
export {
  EntityGridComponent, resolveLinkKey, gridEntryField,
  type GridCellLink, type EntityGridColumnMeta, type EntityGridColumn,
  type EntityGridPageChange, type RenderedGridCell,
} from "./entity-grid.component.js";
export {
  WholeFormViewComponent,
  type WholeFormFieldNode, type WholeFormSectionNode, type WholeFormJoinedSectionNode,
  type WholeFormLayoutNode, type WholeFormLayout, type WholeFormPickerMeta,
} from "./whole-form-view.component.js";
export {
  EntityRecordViewComponent, collectRecordFieldDescriptors,
  type EntityRecordLayout, type RecordLayoutBlock,
  type RecordRelatedColumnSpec, type RecordRelatedListSpec,
} from "./record-view.component.js";
export { EntityListViewComponent } from "./list-view.component.js";
export { FrameComponent, filterMenuItems, type AngularMenuItem } from "./frame.component.js";

// Re-exports from runtime-web — single import path for consumers.
export type {
  EntityFetcher, GridConfig, JsonNames, ScreensConfig, ScreenModelSpec, PartState, RecordKey,
  DrawRenderer, ScreenDraw,
  ReferenceTargetSpec, ChoiceEntrySpec, ScreenActionSpec, AnyWordsTable,
  DependentFieldRule, FormDraftAdapter, UiChoiceOption,
  GridState, GridStateAdapter, GridSortKey, GridPagingMode, GridExportFormat,
  UiColumnFilterSpec, UiGridControls, UiGridPaging, Rule, Draft, DraftFilter,
} from "@metaobjectsdev/runtime-web";
export {
  formatCurrency, parseCurrency, minorUnitsFor, buildFilterQs, defineScreens,
  createWords, webOpen, sessionDraft, sendAction, recordsChanged, onRecordsChanged,
  createGridState, addressState, localStorageState, orderGridColumns,
  draftToFilter, readDraft, escapeLikeLiteral, manySeparator, rulesFor, saveExport, jsonFetcher,
} from "@metaobjectsdev/runtime-web";
