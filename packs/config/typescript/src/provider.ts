/**
 * The config pack's provider (ADR-0069): an independent pack, outside the default bundle.
 * A project opts in by naming it (`defineConfig({ providers: [configProvider] })`).
 *
 * It owns `object.settings`, adds the optional `@envName` and `@phase` attributes to every field
 * subtype registered when it is composed (`@secret` was promoted to core), and adds the optional
 * `@settings` typed link onto every `app.*` subtype (`object.settings` concrete groups only).
 * Leave it out and these settings-only symbols are unknown to the loader, which refuses a model
 * that uses them by name.
 */
import {
  MetaObject,
  REF_WRONG_KIND_CODE,
  SYSTEMS_CORE_PROVIDER_ID,
  TYPE_APP,
  TYPE_OBJECT,
  effectivePackageOf,
  topLevelNodeOf,
  type MetaData,
  type MetaDataTypeProvider,
  type NodeValidator,
  type ReferenceFacet,
} from "@metaobjectsdev/metadata";
import { CONFIG_DEFINITION } from "./config-definition.embedded.js";
import { APP_ATTR_SETTINGS, CONFIG_PROVIDER_ID, OBJECT_SUBTYPE_SETTINGS } from "./constants.js";
import { registerDefinition } from "./definition.js";

const APP_SETTINGS_FACET: ReferenceFacet = {
  targetType: TYPE_OBJECT,
  targetSubTypes: [OBJECT_SUBTYPE_SETTINGS],
};

/** The node that physically declares `attr` for `node` (walking `extends`). */
function declaringNode(node: MetaData, attr: string): MetaData {
  let declarer: MetaData | undefined = node;
  const seen = new Set<MetaData>();
  // ADR-0039: own — locating the layer that physically declares the attr.
  while (declarer !== undefined && !declarer.ownHasAttr(attr) && !seen.has(declarer)) {
    seen.add(declarer);
    declarer = declarer.superResolved;
  }
  return declarer ?? node;
}

/** An app's `@settings` may name concrete settings groups (including concrete children of an abstract group), never an abstract group. */
const validateAppSettings: NodeValidator = (node, ctx) => {
  const raw = node.attr(APP_ATTR_SETTINGS);
  const values =
    typeof raw === "string"
      ? [raw]
      : Array.isArray(raw)
        ? raw.filter((v): v is string => typeof v === "string")
        : [];
  if (values.length === 0) return;
  const declarer = declaringNode(node, APP_ATTR_SETTINGS);
  const refPkg = effectivePackageOf(topLevelNodeOf(declarer));
  const qname = node.parent?.name ? `${node.parent.name}.${node.name}` : node.name;
  for (const value of values) {
    if (value === "") continue;
    const target = ctx.symbols.lookup(declarer, value, APP_SETTINGS_FACET, refPkg).path?.at(-1);
    if (target !== undefined && target.type === TYPE_OBJECT && target.subType === OBJECT_SUBTYPE_SETTINGS && target.isAbstract) {
      ctx.error(
        REF_WRONG_KIND_CODE,
        node,
        `${node.type}.${node.subType} "${qname}" @${APP_ATTR_SETTINGS} "${value}" names abstract object.settings "${target.resolutionKey()}": an app may name an abstract group's concrete children, never an abstract group.`,
      );
    }
  }
};

export const configProvider: MetaDataTypeProvider = {
  id: CONFIG_PROVIDER_ID,
  // After core-types and systems-core: `field.*` and `app.*` in the definition's `extends`
  // mean the field and app subtypes registered by then.
  dependencies: ["metaobjects-core-types", SYSTEMS_CORE_PROVIDER_ID],
  description:
    "Settings and secrets (config pack): object.settings, @settings on apps, @envName / @phase on fields.",
  registerTypes(registry) {
    registerDefinition(registry, CONFIG_DEFINITION, {
      [`${TYPE_OBJECT}.${OBJECT_SUBTYPE_SETTINGS}`]: (typeId, name) => new MetaObject(typeId, name),
    });
    for (const subType of registry.allSubTypesOf(TYPE_APP)) {
      const def = registry.find(TYPE_APP, subType);
      if (def === undefined) continue;
      const prior = def.validate;
      def.validate = (node, ctx) => {
        prior?.(node, ctx);
        validateAppSettings(node, ctx);
      };
    }
  },
};
