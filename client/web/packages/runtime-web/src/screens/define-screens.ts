// `defineScreens({...})` — the one shared file per app and target (§7.1).
//
// Holds the fields of section 7.1: `fetcher`, `baseUrl`, `can`, `open`, `pages`, `page`,
// `parts`, `draw`, `grid`, `form`, `words`. There is no `menu` key (the menu is the
// frame's `opens` in the model) and no `places` key (`pages` binds a place to its
// component and optional address). `defineScreens` returns the typed value and does
// nothing else.

import type { PagePresentation } from "./page-presentation.js";
import type { FormTestId, FormWords } from "./form-messages.js";
import type { EntityFetcher } from "../fetcher.js";
import type { GridPresentation } from "./grid-presentation.js";
import type { GridStateAdapter, StorageLike } from "./grid-state.js";
import type { OpenFn } from "./place.js";
import type { WordsTable } from "./words.js";

/** Any callable or constructable component (React function/class component, Angular class, etc.). */
export type ScreenComponent = ((...args: never[]) => unknown) | (abstract new (...args: never[]) => unknown);

/** Object binding for a place in `pages`: overrides its address, its component, or both. */
export interface PageBindingObject<Comp = ScreenComponent> {
  /** Override the derived address (e.g. `"/"` or `"/admin/people"`). */
  readonly path?: string | undefined;
  /** Component that draws this place (required for a written page, optional for a derived place). */
  readonly component?: Comp | undefined;
}

/** A `pages` entry: either a component directly, or `{ path?, component? }`. */
export type PageBinding<Comp = ScreenComponent> = Comp | PageBindingObject<Comp>;

/** Map from place names to their component and/or address binding. */
export type ScreenPages<P extends string = string, Comp = ScreenComponent> = {
  readonly [K in P]?: PageBinding<Comp> | undefined;
};

/** The surfaces on which a `draw` entry may specialize (§7.1, §7.7). */
export type DrawSurface = "cell" | "grid" | "record" | "form";

/** Built-in value and view kinds accepted by `draw` (§7.4). */
export type BuiltinDrawKey =
  | "string"
  | "int"
  | "long"
  | "double"
  | "float"
  | "decimal"
  | "boolean"
  | "date"
  | "time"
  | "timestamp"
  | "currency"
  | "enum"
  | "uuid"
  | "object"
  | "text"
  | "textarea"
  | "password"
  | "hidden"
  | "checkbox"
  | "dropdown"
  | "radio"
  | "hotlink"
  | "image"
  | "number"
  | "id"
  | "empty"
  | "tone";

/** The attributes that tie a form control to its label, its message and its test id. */
export interface DrawControlAttributes {
  readonly id?: string;
  readonly "data-testid"?: string;
  readonly "aria-invalid"?: boolean;
  readonly "aria-describedby"?: string;
}

/** Context passed to a custom value renderer in `draw`. */
export interface DrawContext {
  readonly surface?: DrawSurface | undefined;
  readonly field?: string | undefined;
  readonly view?: string | undefined;
  readonly record?: Readonly<Record<string, unknown>> | undefined;
  readonly name?: string | undefined;
  readonly label?: string | undefined;
  readonly readOnly?: boolean | undefined;
  readonly onChange?: ((value: unknown) => void) | undefined;
  readonly onBlur?: (() => void) | undefined;
  /** On a form: spread on the control, so its label, its message and a test can find it. */
  readonly control?: DrawControlAttributes | undefined;
}

/** A function that draws one value. */
export type DrawRenderer<V = any, Out = unknown> = (value: V, context?: DrawContext) => Out;

/** Per-surface override map for a `draw` entry (e.g. `{ cell: Badge }`). */
export interface DrawSurfaces<R = DrawRenderer> {
  readonly cell?: R | undefined;
  readonly grid?: R | undefined;
  readonly record?: R | undefined;
  readonly form?: R | undefined;
}

/** One `draw` entry: either one renderer for all surfaces, or a per-surface map. */
export type DrawBinding<R = DrawRenderer> = R | DrawSurfaces<R>;

/** App-wide value drawings keyed by built-in or app-defined view/field kinds. */
export type ScreenDraw<Key extends string = BuiltinDrawKey, R = DrawRenderer> = {
  readonly [K in Key]?: DrawBinding<R> | undefined;
};

/** Paging modes supported by the list API contract (§7.5). */
export type GridPagingMode = "count" | "more" | "cursor";

/** Export formats supported by lists (§7.5; extended later with xlsx/pdf). */
export type GridExportFormat = "csv";

/** Which keyed actions a list renders on every row by default (§7.1, §7.4). */
export type GridRowActionsMode = "all" | "declared" | "none";

/** App-wide grid defaults in `defineScreens({ grid })`. */
export interface ScreenGridConfig {
  readonly paging?: GridPagingMode | undefined;
  /** Ask the server for the total too when a list pages by cursor (`withCount=1` in the same
   *  request). Without it a list shows a total only when the server sends one unasked. */
  readonly total?: boolean | undefined;
  readonly pageSizes?: readonly number[] | undefined;
  readonly defaultPageSize?: number | undefined;
  readonly state?: GridStateAdapter | undefined;
  readonly rowActions?: GridRowActionsMode | undefined;
  /** How every list draws its table: class names, test ids, phone cards. A list's own wins over it. */
  readonly table?: GridPresentation | undefined;
}

/** Persistence adapter for unsaved form drafts (`form.draft`). */
export interface FormDraftAdapter {
  load(formKey: string): Record<string, unknown> | undefined;
  save(formKey: string, values: Record<string, unknown>): void;
  clear(formKey: string): void;
}

export interface SessionDraftOptions {
  readonly storage?: StorageLike | undefined;
  readonly prefix?: string | undefined;
}

function defaultSessionStorage(): StorageLike | undefined {
  try {
    return typeof globalThis !== "undefined" && "sessionStorage" in globalThis
      ? (globalThis.sessionStorage as StorageLike)
      : undefined;
  } catch {
    return undefined;
  }
}

/** Form draft adapter backed by `sessionStorage` (or an injected {@link StorageLike}). */
export function sessionDraft(options: SessionDraftOptions = {}): FormDraftAdapter {
  const prefix = options.prefix ?? "metaobjects.draft.";
  const getStorage = (): StorageLike | undefined => options.storage ?? defaultSessionStorage();

  return {
    load(formKey: string): Record<string, unknown> | undefined {
      const store = getStorage();
      if (!store) return undefined;
      try {
        const raw = store.getItem(`${prefix}${formKey}`);
        if (raw === null) return undefined;
        const parsed = JSON.parse(raw);
        return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)
          ? (parsed as Record<string, unknown>)
          : undefined;
      } catch {
        return undefined;
      }
    },
    save(formKey: string, values: Record<string, unknown>): void {
      const store = getStorage();
      if (!store) return;
      try {
        store.setItem(`${prefix}${formKey}`, JSON.stringify(values));
      } catch {
        // Ignore storage quota / private-mode errors.
      }
    },
    clear(formKey: string): void {
      const store = getStorage();
      if (!store) return;
      try {
        store.removeItem(`${prefix}${formKey}`);
      } catch {
        // Ignore storage errors.
      }
    },
  };
}

/** App-wide form defaults in `defineScreens({ form })`. */
export interface ScreenFormConfig {
  readonly draft?: FormDraftAdapter | undefined;
  readonly warnUnsaved?: boolean | undefined;
  /**
   * Guide the person filling in the form: a summary of the problems with a link to each field,
   * plain messages made from the model, an answer when nothing has changed, and only the changed
   * fields sent on an edit. Generated forms carry their own setting (`formFile({ guided })`).
   */
  readonly guided?: boolean | undefined;
  /** Name the parts of every form for tests: a prefix, or a function for any other scheme. */
  readonly testId?: FormTestId | undefined;
  /** Mark the fields that may be left empty. Off by default. */
  readonly optionalMark?: boolean | undefined;
}

/**
 * Type-level description of a project's generated screen names.
 *
 * Later builds generate this interface from the model; tests and adopters can also write
 * one by hand. Every property is optional and defaults to the open base type.
 */
export interface ScreenModelSpec {
  readonly places?: string;
  readonly permissions?: string;
  readonly words?: string;
  readonly wordRecords?: Record<string, unknown>;
  readonly placeValues?: Partial<Record<string, Readonly<Record<string, unknown>>>>;
  readonly draw?: string;
  readonly component?: ScreenComponent;
  readonly parts?: unknown;
  readonly render?: DrawRenderer;
}

type PlaceOf<M extends ScreenModelSpec> = "places" extends keyof M
  ? M["places"] extends string
    ? M["places"]
    : string
  : string;
type PermissionOf<M extends ScreenModelSpec> = "permissions" extends keyof M
  ? M["permissions"] extends string
    ? M["permissions"]
    : string
  : string;
type WordKeyOf<M extends ScreenModelSpec> = "words" extends keyof M
  ? M["words"] extends string
    ? M["words"]
    : string
  : string;
type WordRecordsOf<M extends ScreenModelSpec> = "wordRecords" extends keyof M
  ? M["wordRecords"] extends Record<string, unknown>
    ? M["wordRecords"]
    : Record<string, unknown>
  : Record<string, unknown>;
/** A typed table also takes a form's sentences; an open one already takes every key. */
type FormWordsOf<M extends ScreenModelSpec> = string extends WordKeyOf<M> ? unknown : FormWords;
type PlaceValuesOf<M extends ScreenModelSpec> = "placeValues" extends keyof M
  ? M["placeValues"] extends Partial<Record<string, Readonly<Record<string, unknown>>>>
    ? M["placeValues"]
    : Record<string, Readonly<Record<string, unknown>>>
  : Record<string, Readonly<Record<string, unknown>>>;
type DrawKeyOf<M extends ScreenModelSpec> = "draw" extends keyof M
  ? M["draw"] extends string
    ? M["draw"]
    : BuiltinDrawKey | (string & {})
  : BuiltinDrawKey;
type ComponentOf<M extends ScreenModelSpec> = "component" extends keyof M
  ? M["component"] extends ScreenComponent
    ? M["component"]
    : ScreenComponent
  : ScreenComponent;
type PartsOf<M extends ScreenModelSpec> = "parts" extends keyof M
  ? unknown extends M["parts"]
    ? Readonly<Record<string, unknown>>
    : Exclude<M["parts"], undefined>
  : Readonly<Record<string, unknown>>;
type RenderOf<M extends ScreenModelSpec> = "render" extends keyof M
  ? M["render"] extends DrawRenderer
    ? M["render"]
    : DrawRenderer
  : DrawRenderer;

/**
 * The shared screen configuration file (`screens.ts`, §7.1).
 *
 * Only `fetcher` is required (there is no sensible default for transport/auth); every other
 * field is optional and takes a target default when omitted.
 */
export interface ScreensConfig<M extends ScreenModelSpec = ScreenModelSpec> {
  readonly fetcher: EntityFetcher;
  readonly baseUrl?: string | undefined;
  readonly can?: ((permission: PermissionOf<M>) => boolean) | undefined;
  readonly open?: OpenFn<PlaceOf<M>, PlaceValuesOf<M>> | undefined;
  readonly pages?: ScreenPages<PlaceOf<M>, ComponentOf<M>> | undefined;
  readonly parts?: PartsOf<M> | undefined;
  readonly draw?: ScreenDraw<DrawKeyOf<M>, RenderOf<M>> | undefined;
  readonly grid?: ScreenGridConfig | undefined;
  /** How the generated list pages, record pages and drawers look. */
  readonly page?: PagePresentation | undefined;
  readonly form?: ScreenFormConfig | undefined;
  readonly words?: (WordsTable<WordKeyOf<M>, WordRecordsOf<M>> & FormWordsOf<M>) | undefined;
}

/**
 * Declare an application's shared screens configuration.
 * Returns the typed configuration value unchanged and performs no side effects.
 */
export function defineScreens<M extends ScreenModelSpec = ScreenModelSpec>(
  config: ScreensConfig<M>,
): ScreensConfig<M> {
  return config;
}

/**
 * Look up a value renderer in `draw` for `key` on `surface`.
 *
 * - A single function binding applies to every surface (`grid`, `cell`, `form`, `record`).
 * - A per-surface object selects the surface's entry, with `grid` falling back to `cell`
 *   and `cell` falling back to `grid` so `{ cell: Badge }` works on generated grids.
 * - Returns `undefined` when no drawing is registered for that key and surface.
 */
export function resolveDraw<R = DrawRenderer>(
  draw: ScreenDraw<string, R> | undefined,
  key: string | undefined,
  surface: DrawSurface,
): R | undefined {
  if (draw === undefined || key === undefined || key.length === 0) return undefined;
  const binding = draw[key];
  if (binding === undefined) return undefined;
  if (typeof binding === "function") return binding as R;
  if (typeof binding !== "object" || binding === null) return undefined;
  const surfaces = binding as DrawSurfaces<R>;
  if (surface === "grid") return surfaces.grid ?? surfaces.cell;
  if (surface === "cell") return surfaces.cell ?? surfaces.grid;
  if (surface === "form") return surfaces.form;
  if (surface === "record") return surfaces.record;
  return undefined;
}

const SHARED_SCREENS_CONTEXT_KEY = Symbol.for("@metaobjectsdev/screens-context");
const SHARED_FETCHER_CONTEXT_KEY = Symbol.for("@metaobjectsdev/entity-fetcher-context");
const SHARED_META_MODEL_CONTEXT_KEY = Symbol.for("@metaobjectsdev/meta-model-context");

/**
 * Return the process-shared screens context slot, initializing it with `create` once.
 *
 * Keeps `@metaobjectsdev/runtime-web` free of React imports while allowing sibling
 * packages (`@metaobjectsdev/react` and `@metaobjectsdev/tanstack`) to read the same
 * React context provided by `<ScreensProvider>` without adding a dependency edge between
 * them (which would pull react-hook-form peers into grid-only installs).
 */
export function sharedScreensContext<C>(create: () => C): C {
  const store = globalThis as Record<symbol, unknown>;
  if (store[SHARED_SCREENS_CONTEXT_KEY] === undefined) {
    store[SHARED_SCREENS_CONTEXT_KEY] = create();
  }
  return store[SHARED_SCREENS_CONTEXT_KEY] as C;
}

/**
 * Return the process-shared entity fetcher context slot, initializing it with `create` once.
 * Allows `@metaobjectsdev/react` to read `<EntityFetcherProvider>` from `@metaobjectsdev/tanstack`
 * without adding a package dependency edge between the two packages.
 */
export function sharedEntityFetcherContext<C>(create: () => C): C {
  const store = globalThis as Record<symbol, unknown>;
  if (store[SHARED_FETCHER_CONTEXT_KEY] === undefined) {
    store[SHARED_FETCHER_CONTEXT_KEY] = create();
  }
  return store[SHARED_FETCHER_CONTEXT_KEY] as C;
}

/**
 * Return the process-shared loaded-model context slot, initializing it with `create` once.
 * Allows `<MetaList>` (`@metaobjectsdev/tanstack`) and `<MetaForm>` / `<MetaRecord>`
 * (`@metaobjectsdev/react`) to share one loaded `/_meta` model with no package coupling.
 */
export function sharedMetaModelContext<C>(create: () => C): C {
  const store = globalThis as Record<symbol, unknown>;
  if (store[SHARED_META_MODEL_CONTEXT_KEY] === undefined) {
    store[SHARED_META_MODEL_CONTEXT_KEY] = create();
  }
  return store[SHARED_META_MODEL_CONTEXT_KEY] as C;
}
