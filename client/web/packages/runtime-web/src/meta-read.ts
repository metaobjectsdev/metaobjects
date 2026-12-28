// The narrow, read-only metadata surface a runtime UI consumer needs.
//
// Declared here rather than imported from @metaobjectsdev/metadata because this
// package must satisfy it with a browser-built model too: the metadata package's
// root barrel exports MetaDataLoader, which transitively imports `node:url`, so
// it cannot be bundled for a browser (#287). A real MetaObject satisfies these
// interfaces structurally, so server-side callers are unaffected.
//
// ADR-0039: every accessor here is the RESOLVING one. `attr()` must answer with
// inherited values, and `views()`/`fields()` must include inherited members.

/** A metadata attribute reader. Returns `undefined` for an unset OR unregistered name. */
export type AttrReader = (name: string) => unknown;

/** Any named child node (`group.views`, `identity.*`, `relationship.*`, `validator.*`, `source.*`, `origin.*`, `transition.*`, `binding.*`). */
export interface MetaNodeRead {
  readonly name: string;
  readonly subType: string;
  readonly package?: string | undefined;
  readonly extends?: string | undefined;
  attr: AttrReader;
}

export interface MetaViewRead {
  readonly name?: string | undefined;
  readonly subType: string;
  attr: AttrReader;
  validators?(): MetaNodeRead[];
}

export interface MetaFieldRead {
  readonly name: string;
  readonly subType: string;
  readonly isArray?: boolean | undefined;
  readonly extends?: string | undefined;
  attr: AttrReader;
  views(): MetaViewRead[];
  validators?(): MetaNodeRead[];
  origins?(): MetaNodeRead[];
  transitions?(): MetaNodeRead[];
}

export interface MetaLayoutRead {
  readonly name: string;
  readonly subType: string;
  attr: AttrReader;
}

/** One declared `operation.*` under an `api.*` node, with its optional `binding.*` children. */
export interface MetaOperationRead extends MetaNodeRead {
  bindings(): MetaNodeRead[];
}

/** One declared `api.*` node (e.g. `api.operational`). */
export interface MetaApiRead extends MetaNodeRead {
  operations(): MetaOperationRead[];
}

/** One declared `place.page` node, with any nested step `place.page` children. */
export interface MetaPlaceRead extends MetaNodeRead {
  places(): MetaPlaceRead[];
}

/** One declared `app.*` node (e.g. `app.client` with `@shell`). */
export interface MetaAppRead extends MetaNodeRead {
  readonly system?: string | undefined;
}

/** One object (entity / value / projection / report) as a runtime UI reads it. */
export interface MetaRead {
  readonly name: string;
  /**
   * The node's OWN package, when declared. Undefined for a node that inherits its
   * package from the declaring file's default rather than declaring one itself —
   * the same "own, not resolved" reading `MetaData.package` carries server-side
   * (objects never auto-inherit a file's default package; see parser-core.ts).
   *
   * `object(name)` and the model's `byName` lookup key on the SHORT name only, so
   * two same-named objects in different packages (a shape this repo models
   * deliberately — see `fixtures/conformance/xpkg-collision-*`) are NOT
   * disambiguated by `object()`. A caller that might see a cross-package
   * collision should walk `objects()` and filter on `package` itself.
   *
   * `| undefined` (not just `?`): `MetaData.package` is an accessor, so a real
   * `MetaObject` carries the property as required-but-possibly-undefined, and
   * `exactOptionalPropertyTypes` refuses to assign that to a plain optional.
   */
  readonly package?: string | undefined;
  readonly subType: string;
  readonly isAbstract?: boolean | undefined;
  readonly extends?: string | undefined;
  attr: AttrReader;
  fields(): MetaFieldRead[];
  layouts(): MetaLayoutRead[];
  groups?(): MetaNodeRead[];
  identities?(): MetaNodeRead[];
  relationships?(): MetaNodeRead[];
  validators?(): MetaNodeRead[];
  sources?(): MetaNodeRead[];
}

/** Optional project tenancy settings matching `.metaobjects/config.json`'s `tenancy` block. */
export interface RuntimeTenancySettings {
  readonly tenant: string;
  readonly shared?: readonly string[] | undefined;
  readonly ownedBy?: Readonly<Record<string, string>> | undefined;
  readonly sharedDefaults?: readonly string[] | undefined;
}

/** The whole model, as returned by `loadMetaModel`. */
export interface MetaModelRead {
  readonly package?: string | undefined;
  readonly tenancy?: RuntimeTenancySettings | undefined;
  objects(): MetaRead[];
  object(name: string): MetaRead | undefined;
  places?(): MetaPlaceRead[];
  apps?(): MetaAppRead[];
  apis?(): MetaApiRead[];
}
