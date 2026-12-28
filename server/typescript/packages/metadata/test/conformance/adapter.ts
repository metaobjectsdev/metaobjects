// adapter.ts — the TypeScript port's ConformanceAdapter implementation.
//
// Binds the metadata package's typed-tree API to the neutral
// ConformanceAdapter interface from @metaobjectsdev/conformance.

import { systemsCoreProvider } from "../../src/core/systems/systems-provider.js";
import { screensProvider } from "../../src/presentation/screens/screens-provider.js";
import { renamesProvider } from "../../src/core/renames/renames-provider.js";
import { MetaSource } from "../../src/persistence/source/meta-source.js";
import { MetaData as MetaDataBase } from "../../src/shared/meta-data.js";
import type {
  ConformanceAdapter,
  ErrorEnvelopeRecord,
  LoadOutcome,
  NodeHandle,
  NormalizedResult,
  TreeHandle,
} from "@metaobjectsdev/conformance";
import { UnknownCapabilityError } from "@metaobjectsdev/conformance";
import { relative } from "node:path";
import type { MetaDataTypeProvider } from "../../src/provider.js";
import { composeRegistry } from "../../src/provider.js";
import { coreTypesProvider } from "../../src/core-types.js";
import { dbProvider } from "../../src/persistence/db/db-provider.js";
import { docProvider } from "../../src/core/documentation/doc-provider.js";
import { promptProvider } from "../../src/template/prompt-provider.js";
import { uiProvider } from "../../src/presentation/ui/ui-provider.js";
import { uiWebProvider } from "../../src/presentation/ui-web/ui-web-provider.js";
import { rulesProvider } from "../../src/core/rules/rules-provider.js";
import { viewExpressionsProvider } from "../../src/persistence/view-expressions/view-expressions-provider.js";
import { reportingProvider } from "../../src/core/reporting/reporting-provider.js";
import { requirementsProvider } from "../../src/core/requirement/requirements-provider.js";
import { MetaDataLoader } from "../../src/loader/meta-data-loader.js";
import type { MetaData } from "../../src/shared/meta-data.js";
import { canonicalSerialize, canonicalSerializeEffective } from "../../src/serializer-json.js";
import { ParseError } from "../../src/errors.js";
import { TypeId } from "../../src/registry.js";
import { MetaTemplate } from "../../src/template/meta-template.js";
import { TYPE_TEMPLATE, TYPE_ATTR, TYPE_FIELD, TYPE_LAYOUT, TYPE_OBJECT, TYPE_GROUP, TYPE_SOURCE } from "../../src/shared/base-types.js";
import { CHILD_RULE_WILDCARD } from "../../src/shared/structural.js";
import { ATTR_SUBTYPE_BOOLEAN, ATTR_SUBTYPE_PROPERTIES, ATTR_SUBTYPE_STRING } from "../../src/core/attr/attr-constants.js";
import { MetaLayout } from "../../src/presentation/layout/meta-layout.js";
import { FIELD_SUBTYPE_STRING } from "../../src/core/field/field-constants.js";
import { navigate } from "./navigator.js";
import { binding } from "./binding.js";

// ---------------------------------------------------------------------------
// Test-only providers exercised by the provider-extension-* fixtures.
//
// These are NOT shipped — they live in test code to verify the cross-port
// composition contract end-to-end. Each adapter (TS / C# / Python) carries
// the same set so fixture-declared provider ids resolve identically.
// ---------------------------------------------------------------------------

/**
 * Adds a hypothetical `template.briefing` subtype with @payloadRef + @author
 * + @recipient. Fictional — not a real template kind that MO core ships. Used
 * only by the provider-extension-* fixtures to exercise the registry.register
 * machinery without colliding with real core subtypes.
 *
 * (Pre-ADR-0011 this fixture-only subtype was named "toolcall"; now that
 * template.toolcall is a real core subtype the test-only one had to move to
 * a different name so the fixture still meaningfully tests "registering a
 * NEW subtype works".)
 */
const exampleTemplateBriefingProvider: MetaDataTypeProvider = {
  id: "example-template-briefing",
  dependencies: ["metaobjects-core-types"],
  description: "Test-only — registers a fictional template.briefing subtype.",
  registerTypes(registry) {
    registry.register({
      typeId: new TypeId(TYPE_TEMPLATE, "briefing"),
      description: "Hypothetical briefing template — test-only.",
      factory: (typeId, name) => new MetaTemplate(typeId, name),
      childRules: [
        {
          childType: TYPE_ATTR,
          childSubType: CHILD_RULE_WILDCARD,
          childName: CHILD_RULE_WILDCARD,
        },
      ],
      attributes: [
        { name: "payloadRef", valueType: ATTR_SUBTYPE_STRING, required: true, description: "Briefing-input payload reference." },
        { name: "author",     valueType: ATTR_SUBTYPE_STRING, required: true, description: "Author of the briefing." },
        { name: "recipient",  valueType: ATTR_SUBTYPE_STRING, required: true, description: "Intended recipient role." },
      ],
    });
  },
};

/**
 * The project-vocabulary case (provider-custom-vocabulary-* fixtures): a
 * downstream project's own provider that REGISTERS one new subtype
 * (`layout.picker`, carrying its own `@displayField`) and EXTENDS an existing
 * type (`field.string`) with two optional attrs (`@searchable`,
 * `@valueLabels`). Every port carries the same provider, written in its own
 * language, so the same metadata loads clean with it and is refused without it.
 */
const exampleCustomVocabularyProvider: MetaDataTypeProvider = {
  id: "example-custom-vocabulary",
  dependencies: ["metaobjects-core-types"],
  description: "Test-only — a project's own vocabulary: layout.picker + field.string attrs.",
  registerTypes(registry) {
    registry.register({
      typeId: new TypeId(TYPE_LAYOUT, "picker"),
      description: "A picker that chooses one row of the owning object — test-only.",
      factory: (typeId, name) => new MetaLayout(typeId, name),
      childRules: [],
      attributes: [
        { name: "displayField", valueType: ATTR_SUBTYPE_STRING, required: false, description: "Field shown for each choice." },
        { name: "optionNotes", valueType: ATTR_SUBTYPE_PROPERTIES, required: false, description: "Optional note per option value." },
      ],
    });
    registry.extend(TYPE_FIELD, FIELD_SUBTYPE_STRING, {
      attributes: [
        { name: "searchable", valueType: ATTR_SUBTYPE_BOOLEAN, required: false, description: "Offer this field in search." },
        { name: "valueLabels", valueType: ATTR_SUBTYPE_STRING, isArray: true, required: false, description: "Display labels for the field's values." },
      ],
    });
  },
};

/**
 * Downstream project vocabulary case (ADR-0075 / group-beside-app-own-words):
 * registers `group.fields` (with `@fields` string array) and `action.delete`
 * (with `@confirm` string) on `object.*`, proving core's `group.views`
 * coexists cleanly beside an application's own `group.fields` and `action.*`.
 */
class AppOwnNode extends MetaDataBase {}

const exampleAppOwnGroupsProvider: MetaDataTypeProvider = {
  id: "example-app-own-groups",
  dependencies: ["metaobjects-core-types"],
  description: "Test-only — a downstream project's own group.fields and action.delete.",
  registerTypes(registry) {
    registry.register({
      typeId: new TypeId(TYPE_GROUP, "fields"),
      description: "Application-owned field list group — test-only.",
      factory: (typeId, name) => new AppOwnNode(typeId, name),
      childRules: [
        { childType: TYPE_ATTR, childSubType: CHILD_RULE_WILDCARD, childName: CHILD_RULE_WILDCARD },
      ],
      attributes: [
        { name: "fields", valueType: ATTR_SUBTYPE_STRING, isArray: true, required: false, description: "Field names." },
      ],
    });
    registry.register({
      typeId: new TypeId("action", "delete"),
      description: "Application-owned delete action — test-only.",
      factory: (typeId, name) => new AppOwnNode(typeId, name),
      childRules: [
        { childType: TYPE_ATTR, childSubType: CHILD_RULE_WILDCARD, childName: CHILD_RULE_WILDCARD },
      ],
      attributes: [
        { name: "confirm", valueType: ATTR_SUBTYPE_STRING, required: false, description: "Confirmation prompt." },
      ],
    });
    for (const def of registry.allTypes()) {
      if (def.type !== TYPE_OBJECT) continue;
      registry.extend(def.type, def.subType, {
        childRules: [
          { childType: TYPE_GROUP, childSubType: CHILD_RULE_WILDCARD, childName: CHILD_RULE_WILDCARD, min: 0, max: null },
          { childType: "action", childSubType: CHILD_RULE_WILDCARD, childName: CHILD_RULE_WILDCARD, min: 0, max: null },
        ],
      });
    }
  },
};

/**
 * A project's own provider that marks an attribute as a name (ADR-0076,
 * renamed-from-provider-marked-attr): `source.topic` with `@topic`, whose `names`
 * facet makes `topic` a legal `@renamedFrom` key. Every port carries the same
 * provider, written in its own language.
 */
const exampleMarkedNameProvider: MetaDataTypeProvider = {
  id: "example-marked-name",
  dependencies: ["metaobjects-core-types"],
  description: "Test-only — a project's own source.topic, whose @topic holds a name.",
  registerTypes(registry) {
    registry.register({
      typeId: new TypeId(TYPE_SOURCE, "topic"),
      description: "A message topic an object is read from — test-only.",
      factory: (typeId, name) => new MetaSource(typeId, name),
      childRules: [],
      attributes: [
        { name: "topic", valueType: ATTR_SUBTYPE_STRING, required: true, names: { form: "topic" }, description: "The topic's name." },
      ],
    });
  },
};

/** Two providers that name each other as a dependency — surfaces ERR_PROVIDER_DEPENDENCY_CYCLE. */
const cycleAProvider: MetaDataTypeProvider = {
  id: "cycle-a",
  dependencies: ["cycle-b"],
  registerTypes() {},
};
const cycleBProvider: MetaDataTypeProvider = {
  id: "cycle-b",
  dependencies: ["cycle-a"],
  registerTypes() {},
};

/** Provider declaring a dependency on a non-existent id — surfaces ERR_PROVIDER_MISSING_DEPENDENCY. */
const dependsOnMissingProvider: MetaDataTypeProvider = {
  id: "depends-on-missing",
  dependencies: ["does-not-exist"],
  registerTypes() {},
};

/** A pair that report the same id from two provider objects — surfaces ERR_PROVIDER_DUPLICATE_ID. */
const duplicateXProvider: MetaDataTypeProvider = {
  id: "duplicate-x",
  registerTypes() {},
};
// A second provider whose ALIAS-LIKE registered id collides with duplicate-x.
// Its lookup key in the adapter PROVIDERS map is "duplicate-x-clone", but its
// real `.id` is the same "duplicate-x" — the collision surfaces at compose.
const duplicateXCloneProvider: MetaDataTypeProvider = {
  id: "duplicate-x",
  registerTypes() {},
};

/**
 * Provider-id → provider object. The fixture corpus names providers by their
 * stable `id` (e.g. "metaobjects-core-types"). loadFixture maps those ids to
 * the actual provider objects to compose a registry. Test-only providers
 * (suffixed below) feed the provider-extension-* fixtures.
 */
export const PROVIDERS: Readonly<Record<string, MetaDataTypeProvider>> = {
  [coreTypesProvider.id]: coreTypesProvider, // "metaobjects-core-types"
  [dbProvider.id]: dbProvider,               // "metaobjects-db"
  [docProvider.id]: docProvider,             // "metaobjects-documentation"
  [promptProvider.id]: promptProvider,       // "metaobjects-prompt" (template.* / @responseRef / @xmlText / field teaching+extract — TS-pilot AI vocab)
  // Cross-port conformance fixtures (ai-trace-*) pin the pre-FR-033-S1 provider
  // id "metaobjects-template"; the non-TS ports still register under that id, so
  // the TS adapter keeps an alias to the renamed promptProvider for those fixtures.
  "metaobjects-template": promptProvider,
  [uiProvider.id]: uiProvider,               // "metaobjects-ui" (filter/sort field markers)
  [uiWebProvider.id]: uiWebProvider,         // "metaobjects-ui-web" (view control attrs)
  [rulesProvider.id]: rulesProvider,         // "metaobjects-rules" (api/operation/binding/transition)
  [viewExpressionsProvider.id]: viewExpressionsProvider, // "metaobjects-view-expressions" (origin.function, @union/@grain)
  [reportingProvider.id]: reportingProvider, // "metaobjects-reporting" (object.report, dimension/measure/segment)
  [requirementsProvider.id]: requirementsProvider, // "metaobjects-requirements" (requirement.*)
  [systemsCoreProvider.id]: systemsCoreProvider, // "metaobjects-systems-core" (organization/system/app/build/resource/role)
  [screensProvider.id]: screensProvider, // "metaobjects-screens" (group.views and validators under view.*)
  [renamesProvider.id]: renamesProvider, // "metaobjects-renames" (@renamedFrom)
  // Test-only — provider-extension-* fixtures.
  "example-template-briefing": exampleTemplateBriefingProvider,
  "example-custom-vocabulary": exampleCustomVocabularyProvider,
  "example-app-own-groups": exampleAppOwnGroupsProvider,
  "example-marked-name": exampleMarkedNameProvider,
  "cycle-a": cycleAProvider,
  "cycle-b": cycleBProvider,
  "depends-on-missing": dependsOnMissingProvider,
  "duplicate-x": duplicateXProvider,
  "duplicate-x-clone": duplicateXCloneProvider,
};

/** Pull a `.code` off a collected loader error, if it carries one. */
function errorCode(err: Error): string {
  const code = (err as { code?: unknown }).code;
  return typeof code === "string" ? code : "ERR_UNKNOWN";
}

/**
 * The adapter, composed over {@link PROVIDERS} plus `extraProviders`.
 *
 * `extraProviders` is how an independent pack's corpus runs through this port
 * (ADR-0069): scripts/pack-conformance.ts passes the pack's provider, keyed by
 * its id. An extra may add an id and never replace one, so a pack cannot stand
 * in for a bundled provider.
 */
export function createTsAdapter(
  extraProviders: Readonly<Record<string, MetaDataTypeProvider>> = {},
): ConformanceAdapter {
  for (const id of Object.keys(extraProviders)) {
    if (id in PROVIDERS) {
      throw new Error(`createTsAdapter: provider id "${id}" is already in the adapter's provider set`);
    }
  }
  const known: Readonly<Record<string, MetaDataTypeProvider>> = { ...PROVIDERS, ...extraProviders };
  return {
    language: "typescript",

    async loadFixture(
      inputDir: string,
      providers: readonly string[],
    ): Promise<LoadOutcome> {
      const resolved: MetaDataTypeProvider[] = providers.map((id) => {
        const provider = known[id];
        if (provider === undefined) {
          throw new Error(`Unknown provider id "${id}"`);
        }
        return provider;
      });
      // Provider composition errors (duplicate id / missing dep / cycle) are
      // first-class fixture outcomes: surface them as a code-only LoadOutcome
      // so the cross-port runner can compare expected-errors.json directly.
      let registry;
      try {
        registry = composeRegistry(resolved);
      } catch (err) {
        const code = (err as { code?: unknown }).code;
        const codeStr = typeof code === "string" ? code : "ERR_UNKNOWN";
        const compErr: ErrorEnvelopeRecord = {
          code: codeStr,
          source: { format: "code", files: [] },
        };
        return {
          tree: undefined as unknown as TreeHandle,
          errorCodes: [codeStr],
          warnings: [],
          errors: [compErr],
          warningEnvelopes: [],
        };
      }
      // ADR-0023 — the library's own conformance corpora load STRICT: an
      // undeclared @-attr is ERR_UNKNOWN_ATTR (no open-attr policy). The public
      // LoadOptions.strict default stays false so a downstream app can loosen.
      const result = await MetaDataLoader.fromDirectory(inputDir, { registry, strict: true });
      // FR5a — surface the full ParseError envelopes; normalize files[] to be
      // relative to the fixture's inputDir so the cross-port assertion has a
      // portable file token. Errors without an envelope (rare; only non-ParseError)
      // synthesize a minimal $-rooted shape.
      function relativize(f: string): string {
        const fwd = f.replace(/\\/g, "/");
        return f.startsWith(inputDir) ? relative(inputDir, f).replace(/\\/g, "/") : fwd;
      }
      const envelopes: ErrorEnvelopeRecord[] = result.errors.map((err) => {
        if (err instanceof ParseError) {
          const src = err.source;
          if (src.format === "json" || src.format === "yaml"
            || src.format === "merged" || src.format === "resolved") {
            const files = src.files.map(relativize);
            const jp = (src as { jsonPath?: string }).jsonPath;
            // FR5d — surface referrer + target on resolved envelopes so the
            // cross-port runner can assert byte-identical envelopes across all
            // four ports.
            const referrer = (src as { referrer?: string }).referrer;
            const target = (src as { target?: string }).target;
            const source: ErrorEnvelopeRecord["source"] = {
              format: src.format,
              files,
              ...(jp !== undefined ? { jsonPath: jp } : {}),
              ...(referrer !== undefined ? { referrer } : {}),
              ...(target !== undefined ? { target } : {}),
            };
            return { code: err.code, message: err.message, source };
          }
          return { code: err.code, message: err.message, source: { format: src.format, files: [] } };
        }
        const code = (err as { code?: unknown }).code;
        return {
          code: typeof code === "string" ? code : "ERR_UNKNOWN",
          source: { format: "json", files: [], jsonPath: "$" },
        };
      });
      // FR5c-finalize — surface warning envelopes (same envelope shape as
      // errors). Loader warnings already carry full `LoaderWarning` envelopes;
      // mirror the error-envelope normalization (relativize files; preserve
      // jsonPath / referrer / target when present on the source variant).
      const warningEnvelopes: ErrorEnvelopeRecord[] = result.warnings.map((w) => {
        const src = w.source;
        if (src.format === "json" || src.format === "yaml"
          || src.format === "merged" || src.format === "resolved") {
          const files = src.files.map(relativize);
          const jp = (src as { jsonPath?: string }).jsonPath;
          const referrer = (src as { referrer?: string }).referrer;
          const target = (src as { target?: string }).target;
          const source: ErrorEnvelopeRecord["source"] = {
            format: src.format,
            files,
            ...(jp !== undefined ? { jsonPath: jp } : {}),
            ...(referrer !== undefined ? { referrer } : {}),
            ...(target !== undefined ? { target } : {}),
          };
          return { code: w.code, source };
        }
        return { code: w.code, source: { format: src.format, files: [] } };
      });
      return {
        tree: result.root,
        errorCodes: result.errors.map(errorCode),
        // ConformanceAdapter.LoadOutcome.warnings is `string[]`; the loader now
        // returns LoaderWarning envelopes (FR5a). Extract the human-readable
        // message for cross-port string-equality comparison.
        warnings: result.warnings.map((w) => w.message),
        errors: envelopes,
        warningEnvelopes,
      };
    },

    canonicalSerialize(tree: TreeHandle): string {
      return canonicalSerialize(tree as MetaData);
    },

    canonicalSerializeEffective(tree: TreeHandle): string {
      return canonicalSerializeEffective(tree as MetaData);
    },

    navigate(tree: TreeHandle, path: readonly string[]): NodeHandle | undefined {
      return navigate(tree as MetaData, path);
    },

    invoke(
      node: NodeHandle,
      capabilityId: string,
      args: Record<string, string | number | boolean>,
    ): NormalizedResult {
      const fn = binding[capabilityId];
      if (fn === undefined) {
        throw new UnknownCapabilityError(capabilityId);
      }
      return fn(node as MetaData, args);
    },
  };
}

export const tsAdapter: ConformanceAdapter = createTsAdapter();
