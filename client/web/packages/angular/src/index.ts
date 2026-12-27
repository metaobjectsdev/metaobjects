// Public API surface for @metaobjectsdev/angular.
export { EntityFetcherToken, provideEntityFetcher, type EntityFetcherOptions } from "./entity-fetcher.token.js";
export {
  ScreensToken, provideScreens, resolveAngularFetcher, scopeAngularOpen,
  resolveRecordFieldValue, resolvePartNotice,
  type ResolvedRecordValue, type PartStateNotice,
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
export { CurrencyInputComponent } from "./currency-input.component.js";
export { CellRendererRegistry, type CellRendererInputs, type CellRendererComponent } from "./cell-renderer.registry.js";
export { EntityGridComponent, type EntityGridColumn, type EntityGridPageChange } from "./entity-grid.component.js";

// Re-exports from runtime-web — single import path for consumers.
export type {
  EntityFetcher, GridConfig, ScreensConfig, ScreenModelSpec, PartState, RecordKey,
  ReferenceTargetSpec, ChoiceEntrySpec, ScreenActionSpec, AnyWordsTable,
  DependentFieldRule, FormDraftAdapter, UiChoiceOption,
} from "@metaobjectsdev/runtime-web";
export {
  formatCurrency, parseCurrency, minorUnitsFor, buildFilterQs, defineScreens,
  createWords, webOpen, sessionDraft, sendAction, recordsChanged, onRecordsChanged,
} from "@metaobjectsdev/runtime-web";
