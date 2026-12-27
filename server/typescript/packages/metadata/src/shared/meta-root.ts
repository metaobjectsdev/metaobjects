// MetaRoot — concrete node class for the type=metadata root node.
//
// Extends MetaData directly: no model wrapper, no metaOf() indirection.
// Children are already concrete typed nodes; accessors filter by type constant.

import { MetaData } from "./meta-data.js";
import { TYPE_OBJECT, TYPE_FIELD } from "./base-types.js";
import type { MetaObject } from "../core/object/meta-object.js";
import type { MetaField } from "../core/field/meta-field.js";
import { DEFAULT_PHYSICAL_NAMING, type PhysicalNaming } from "../naming.js";
import { DEFAULT_WIRE_FORMAT, type WireFormat } from "../wire.js";
import { DEFAULT_ENUM_DEFAULTS, type EnumDefaults } from "../enum-length.js";
import type { ApiGuardMode, ApiPagination, ApiRowCheckMode, UnknownFieldsMode } from "../api-pagination.js";
import type { TimersConfig } from "../timers-config.js";
import type { TenancySettings } from "../tenancy.js";
import { DEFAULT_RULES_SETTINGS, type RulesSettings } from "../rules-settings.js";
import { PACKAGE_SEPARATOR } from "./structural.js";
import type { RegisteredModelRule } from "../model-rules.js";
import { lookupCanonical } from "../naming-refs.js";

export class MetaRoot extends MetaData {
  /**
   * The project's physical-naming rules (`naming` in `.metaobjects/config.json`, ADR-0058).
   * Set by the project-aware load (`loadMemory`, `resolveCollection`), read by every name
   * resolver through `physicalNamingOf`. A tree loaded with no project has the default.
   */
  physicalNaming: PhysicalNaming = DEFAULT_PHYSICAL_NAMING;

  /**
   * The project's wire format (`wire` in `.metaobjects/config.json`, ADR-0019 Amendment 2),
   * set by the project-aware load beside `physicalNaming` and read through `wireFormatOf`.
   */
  wireFormat: WireFormat = DEFAULT_WIRE_FORMAT;

  /**
   * The project's enum storage defaults (`enums` in `.metaobjects/config.json`), set by the
   * project-aware load beside `physicalNaming` and read through `enumDefaultsOf`.
   */
  enumDefaults: EnumDefaults = DEFAULT_ENUM_DEFAULTS;

  /**
   * The project's list page size (`api.pagination` in `.metaobjects/config.json`), set by the
   * project-aware load beside `physicalNaming` and read through `apiPaginationOf`. Undefined
   * when the project declares none.
   */
  apiPagination: ApiPagination | undefined = undefined;

  /**
   * What generated write routes do with an undeclared body key (`api.unknownFields` in
   * `.metaobjects/config.json`), set by the project-aware load and read through
   * `apiUnknownFieldsOf`. Undefined when the project declares none (the default, `reject`).
   */
  apiUnknownFields: UnknownFieldsMode | undefined = undefined;

  /**
   * Whether generated CRUD routes require a policy and actor resolver (`api.guard` in
   * `.metaobjects/config.json`, ADR-0066 Amendment 1), set by the project-aware load and read
   * through `apiGuardOf`. Undefined when the project declares none (behaves as `open`, with
   * `WARN_ROUTES_UNGUARDED` from `meta verify`).
   */
  apiGuard: ApiGuardMode | undefined = undefined;

  /**
   * Whether an operation on one record asks the policy again with the loaded row (`api.rowCheck`
   * in `.metaobjects/config.json`, ADR-0073), set by the project-aware load and read through
   * `apiRowCheckOf`. Undefined when the project declares none (behaves as `off`).
   */
  apiRowCheck: ApiRowCheckMode | undefined = undefined;

  /**
   * The project's tenant scoping (`tenancy` in `.metaobjects/config.json`, ADR-0072), set by
   * the project-aware load and read through `tenancyOf`. Undefined when the project declares
   * none, and then no generator's output changes.
   */
  tenancy: TenancySettings | undefined = undefined;

  /**
   * The objects whose rows are only ever added (`appendOnly` in `.metaobjects/config.json`,
   * ADR-0074), set by the project-aware load and read through `isAppendOnly`. Undefined when
   * the project lists none, and then no generator's output changes.
   */
  appendOnly: readonly string[] | undefined = undefined;

  /**
   * Whether generated code records timings (`timers` in `.metaobjects/config.json`), set by the
   * project-aware load and read through `timersGenerateOf`. Undefined when absent (off).
   */
  timers: TimersConfig | undefined = undefined;

  /**
   * The project's business-rules settings (`rules` and `verify.lifecycle` in
   * `.metaobjects/config.json`, ADR-0066 §5), set by the project-aware load and read through
   * `rulesSettingsOfModel`. A tree loaded with no project has the defaults.
   */
  rulesSettings: RulesSettings = DEFAULT_RULES_SETTINGS;

  /**
   * The whole-model rules the providers of the load registered (`model-rules.ts`), copied
   * from the loader's registry. `meta verify` runs them; nothing else reads them.
   */
  modelRules: readonly RegisteredModelRule[] = [];

  /**
   * The resolution keys of the top-level nodes only REFERENCE sources declare
   * (`{ "path": …, "reference": true }` in `.metaobjects/config.json`). They load and
   * resolve like any other node; no generator emits them, because another run owns them.
   * Set by the project-aware load; empty for a tree loaded with no reference source.
   */
  referenceNodes: ReadonlySet<string> = new Set<string>();

  /**
   * The packages the project's dependencies own (`resolveCollection(...).importedPackages`):
   * a top-level node in one of them came from a dependency, not from the project's own
   * sources. Read by the model rules that are scoped to the repository's own sources (an API
   * declared here has one provider, ADR-0070). Set by the project-aware load; empty for a
   * tree loaded with no dependencies.
   */
  importedPackages: ReadonlySet<string> = new Set<string>();

  /** Object entities defined at this root level. */
  objects(): MetaObject[] {
    return this.cached("objects", () =>
      // ADR-0039: own — the metadata root has no super chain (it never `extends`),
      // so own children ARE its effective children.
      this.ownChildren().filter((c): c is MetaObject => c.type === TYPE_OBJECT),
    );
  }

  /** Abstract / package-level fields defined at root (rare; e.g. shared id fields). */
  fields(): MetaField[] {
    return this.cached("fields", () =>
      // ADR-0039: own — the metadata root has no super chain (it never `extends`).
      this.ownChildren().filter((c): c is MetaField => c.type === TYPE_FIELD),
    );
  }

  /**
   * Find an object by name, or by a canonical reference (ADR-0059): a value with a
   * package separator (`acme::Program`, `::Program`) binds the object whose resolution
   * key matches exactly, so a reference the loader rewrote to canonical form still finds
   * its target. A bare name matches a root-level child by name, as before.
   */
  findObject(name: string): MetaObject | undefined {
    return this.cached(`findObject:${name}`, () => {
      if (name.includes(PACKAGE_SEPARATOR)) {
        const node = lookupCanonical(this, name, { ownerType: TYPE_OBJECT });
        return node !== undefined && node.type === TYPE_OBJECT ? (node as MetaObject) : undefined;
      }
      // ADR-0039: own — the metadata root has no super chain (it never `extends`).
      const child = this.ownChildByTypeAndName(TYPE_OBJECT, name);
      return child !== undefined ? (child as MetaObject) : undefined;
    });
  }
}
